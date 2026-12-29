"""Plan PG10: the plane shows a program as its gateway reports it."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app

TOKEN = "master-secret-xyz"
PROGRAM = {
    "kind": "program", "org": "acme", "doc_id": "program/auth", "seq": 1, "issued_at": 1,
    "not_after": 2**40, "namespace": "program/auth", "scope": {"program": "auth"},
    "program": {"id": "auth", "feature": "SSO", "repo": "acme/app"},
    "route": {"route_id": "auth", "version": 1, "gates": [
        {"id": "api", "world": [{"kind": "tests_pass", "args": {"path": "server"}}]},
        {"id": "ship", "after": ["api"],
         "world": [{"kind": "approved_by", "args": {"who": "ada"}}]}]},
    "ceiling": {},
    "workstreams": {"api": {"paths": ["server/**"], "gates": ["api"],
                            "members": ["ada", "bob"], "fallback_member": "bob"}},
    "members": {"ada": {"operator": "ada", "workstreams": ["api"]},
                "bob": {"operator": "bob", "workstreams": ["api"]}}}


def env(body: dict) -> dict:
    return {"doc": {"body": body, "sigs": []}, "chain": []}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test",
                                 headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        yield c


async def test_pg10_the_program_view_shows_gates_legs_members_and_reviews(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    r = await c.post("/v1/programs/auth/report", json={
        "seq": PROGRAM["seq"], "integration_head": "abc", "reached": {"api": "abc"},
        "gates": {"api": {"reached": True, "saw": "api: exit 0; no test lost",
                          "verdict": "context_lag",
        "misread": ["The limit? Answered: 9. Expected: 10"], "more": "never shown"}, "x": 1},
        "legs": [{"workstream": "api", "member": "bob", "attempt": 2, "status": "live"}],
        "members": {"ada": {"state": "asleep", "capacity": "ada: 2 sessions",
                            "secret": "never shown"},
                    "bob": {"state": "working", "breaker": None}},
        "reviews": [{"author": "bob", "reviewer": "ada"}] * 2})
    assert r.status_code == 204, r.text
    v = (await c.get("/v1/programs/auth")).json()
    assert v["program"]["branch"] == "program/auth"
    assert [(g["id"], g["reached"], g["open"]) for g in v["gates"]] == \
        [("api", "abc", False), ("ship", None, True)]
    assert [g["seen"] for g in v["gates"]] == [
        {"reached": True, "saw": "api: exit 0; no test lost", "verdict": "context_lag",
        "misread": ["The limit? Answered: 9. Expected: 10"]}, None]
    assert v["workstreams"][0]["legs"][0]["attempt"] == 2
    ada = next(m for m in v["members"] if m["id"] == "ada")
    assert ada["state"] == "asleep" and "secret" not in ada
    assert next(m for m in v["members"] if m["id"] == "bob")["spend"] is None
    assert v["reviews"] == [{"author": "bob", "reviewer": "ada", "count": 2}]
    listed = (await c.get("/v1/programs")).json()
    assert listed["programs"] == ["auth"]
    assert [(r["id"], r["parts_in"], r["parts"], r["stuck"]) for r in listed["rows"]] == \
        [("auth", 1, 1, False)]
    assert "@p/auth" not in (await c.get("/v1/swarms")).json()["swarms"]


async def test_pg10_a_program_only_moves_forward_and_names_itself(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 409
    assert (await c.post("/v1/programs/other", json=env(PROGRAM))).status_code == 409
    assert (await c.post("/v1/programs/nope/report", json={})).status_code == 404


async def test_stop_is_kept_for_the_machine_that_runs_the_program(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] is None
    assert (await c.post("/v1/programs/auth/stop")).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] > 0
    # a new Start (a new version, signed) runs again
    nxt = {**PROGRAM, "seq": 2}
    assert (await c.post("/v1/programs/auth", json=env(nxt))).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] is None


async def test_a_new_version_starts_with_no_result_of_the_one_before(
        client: httpx.AsyncClient) -> None:
    """...and a late report of the old process, or a malformed one, changes nothing."""
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    done = {"seq": PROGRAM["seq"], "reached": {"api": "abc"}, "integration_head": "abc",
            "legs": [{"workstream": "api", "history": 5}]}
    assert (await c.post("/v1/programs/auth/report", json=done)).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["gates"][0]["reached"] == "abc"
    nxt = {**PROGRAM, "seq": PROGRAM["seq"] + 1}
    assert (await c.post("/v1/programs/auth", json=env(nxt))).status_code == 204
    assert (await c.post("/v1/programs/auth/report", json=done)).status_code >= 400
    v = (await c.get("/v1/programs/auth")).json()
    assert v["gates"][0]["reached"] is None and v["reported_ago"] is None


async def test_the_way_to_main_is_shown_and_its_owner_told(client: httpx.AsyncClient,
        monkeypatch: pytest.MonkeyPatch) -> None:
    c = client
    sent = []

    async def to_owner(_self: object, owner: str, message: dict) -> int:
        sent.append((owner, message["body"], message["url"]))
        return 1

    async def owner(_request: object) -> str:
        return "u-ada"

    from axor_backend.push import Push
    from axor_backend.routers import machines_api

    monkeypatch.setattr(Push, "to_owner", to_owner)
    monkeypatch.setattr(machines_api, "_owner", owner)
    seq = PROGRAM["seq"]
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204

    async def report(**more: object) -> None:
        r = await c.post("/v1/programs/auth/report", json={"seq": seq, **more})
        assert r.status_code == 204

    async def finish(status: int = 204, **more: object) -> None:
        r = await c.post("/v1/programs/auth/finish", json={"seq": seq, **more})
        assert r.status_code == status

    await report(legs=[{"workstream": "api", "refused": ["stopped after 5 attempts: press Start"]}])
    await report(legs=[{"workstream": "api", "refused": ["stopped after 5 attempts: press Start"]}])
    await report(reached={"api": "abc"})
    await report(reached={"api": "abc"})
    await finish(state="checking", head="abc")
    await finish(state="refused", head="abc", why="api: exit 1")
    await finish(state="opened", head="abc", url="https://github.com/acme/app/pull/7")
    assert [s[1].split(":")[0] for s in sent] == [
        "api ran out of attempts and waits for you", "all the work is in",
        "the pull request was not opened", "its pull request is open"]
    question = "its agent's run failed: asks you: " + "Is it a typo? " * 50
    await report(legs=[{"workstream": "api", "refused": [
        question, "stopped after 1 attempts: its agent asks you; answer in the task"]}])
    assert sent[-1][1] == "api: its agent asks you a question"
    [leg] = (await c.get("/v1/programs/auth")).json()["workstreams"][0]["legs"]
    assert leg["refused"][0] == question
    assert sent[0][0] == "u-ada" and sent[0][2] == "/#/govern/program/auth"
    got = (await c.get("/v1/programs/auth")).json()["finish"]
    assert got["state"] == "opened" and got["url"].endswith("/pull/7")
    await finish(409, state="opened", seq=seq + 1)
    await finish(409, state="nope")
    await finish(state="opened", url="javascript:alert(1)")
    assert (await c.get("/v1/programs/auth")).json()["finish"]["url"] == ""
    assert (await c.post("/v1/swarms/auth/requests", json={"kind": "finish"})).status_code == 200


async def test_a_lead_s_tree_is_shown_and_one_agent_of_it_stopped(
        client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/programs/auth"
    node = {"parent": "root", "kind": "leaf", "name": "api", "state": "running",
            "does": "the api", "paths": ["server/**"], "agents": 1, "lane": "codex", "host": "bob",
            "tokens": 0,
            "used": 1200, "at": 5, "ended": 0, "why": ""}
    assert (await c.post(url, json=env(PROGRAM))).status_code == 204
    assert (await c.post(f"{url}/report", json={"seq": 1, "tree": [
        {**node, "id": "root", "parent": "", "kind": "root"},
        {**node, "id": "api", "secret": "never shown", "paths": "not a list"},
        "junk"], "composition": {
            "agents": 8, "live": 2, "run_tokens": 4_000_000,
            "decided": [{"at": 5, "kind": "SPAWN_REFUSED", "lane": "codex",
                         "why": "2 of 2 work in it", "x": 1}],
            "lanes": [{"name": "codex", "cap": 2, "live": 1, "hosts": ["self", "bob"],
                       "held": True, "secret": "never shown"}, "junk"]}})).status_code == 204
    shown = (await c.get(url)).json()
    tree, lanes = shown["tree"], shown["composition"]
    assert [n["id"] for n in tree] == ["root", "api"]
    assert (tree[1]["lane"], tree[1]["host"]) == ("codex", "bob")
    assert (lanes["agents"], lanes["live"], lanes["used"]) == (8, 2, 0)
    [lane] = lanes["lanes"]
    assert (lane["name"], lane["cap"], lane["held"]) == ("codex", 2, True)
    assert lane["hosts"] == ["self", "bob"]
    assert "secret" not in lane and lanes["decided"][0]["why"] == "2 of 2 work in it"
    assert "secret" not in tree[1] and tree[1]["paths"] == []
    for none in ("root", "nobody", None, ["api"]):
        assert (await c.post(f"{url}/prune", json={"node": none})).status_code == 409
    for _ in range(2):
        assert (await c.post(f"{url}/prune", json={"node": "api"})).status_code == 204
    assert (await c.get(url)).json()["prune"] == ["api"]
    # a new Start is a new tree
    assert (await c.post(url, json=env({**PROGRAM, "seq": 2}))).status_code == 204
    assert (await c.get(url)).json()["prune"] == []


ROUTE = {"version": 2, "hash": "h" * 64,
         "refused": {"version": 3, "why": "it is not signed", "x": 1},
         "gates": [{"id": "one", "goal": "a test shows it",
                    "world": [{"kind": "tests_pass", "args": {}}],
                    "outputs": [], "attempts": 2, "ask": True, "state": "reached",
                    "saw": "green",
                    "secret": "never shown",
                    "questions": [{"id": "q0", "text": "Does exactly 100 get it?",
                                   "schema": "yesno", "expected": "no", "sure": True, "x": 1}]},
                   {"id": "two", "state": "who knows", "questions": []}, "junk"],
         "answers": [{"key": "one.q0", "who": "api", "said": "yes", "right": False}, "junk"],
         "misled": ["api: Does exactly 100 get it? yes", 5], "again": 1, "tokens": 900}


async def test_a_swarm_s_checkpoints_are_shown_as_its_computer_walks_them(
        client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/programs/auth"
    assert (await c.post(url, json=env(PROGRAM))).status_code == 204
    assert (await c.post(f"{url}/report", json={"seq": 1, "route": ROUTE})).status_code == 204
    route = (await c.get(url)).json()["route"]
    assert route["version"] == 2 and route["refused"] == {"version": 3, "why": "it is not signed"}
    [gate] = route["gates"]
    assert "secret" not in gate and gate["state"] == "reached"
    assert gate["questions"] == [{"id": "q0", "text": "Does exactly 100 get it?", "schema": "yesno",
                                  "expected": "no", "sure": True}]
    assert route["answers"] == [{"key": "one.q0", "who": "api", "said": "yes", "right": False}]
    assert route["misled"] == ["api: Does exactly 100 get it? yes"]
    assert (route["again"], route["tokens"]) == (1, 900)
    assert (await c.post(f"{url}/report", json={"seq": 1})).status_code == 204
    assert (await c.get(url)).json()["route"] is None
