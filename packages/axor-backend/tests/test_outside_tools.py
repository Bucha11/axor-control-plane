"""The person's own tools with axor (docs/outside-tools-v0.1.md): what a
computer says of Orca, bb, Gnomish, Legion and its command engines, a check of
one again, the page a check fetches, the tool that started a session, and work
from those tools on a factory's board."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401

pytest.importorskip("jwt")

ORCA = {"name": "orca", "version": "1.4.214", "tested": True, "level": "per_call",
        "checked_ts": 1767000000, "connected": ["entry", "guard"]}
LEGION = {"name": "legion", "version": "0.0.1", "tested": True, "level": "result",
          "checked_ts": 1767000000, "connected": ["engine"]}
FACTORY = {"repo": "acme/shop", "check": "pytest -q", "error": "",
           "settings": {"mode": "auto", "outside": {"from": ["orca"], "level": "per_call"},
                        "engines": {"legion": {"on": True, "harness": "claude-code"}}}}
REPOS = [{"path": "/home/ada/shop", "label": "shop", "skills": [], "factory": FACTORY}]


async def _developer(c: httpx.AsyncClient, priv: Ed25519PrivateKey,  # noqa: F811
                     who: str) -> tuple[dict, dict]:
    me = _bearer(_mint(priv, role="member", sub=f"usr_{who}", eml=f"{who}@acme.io"))
    key = (await c.post("/v1/keys/mine", headers=me)).json()["secret"]
    return me, _bearer(key)


async def _beat(c: httpx.AsyncClient, key: dict, **more: object) -> httpx.Response:
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-ada", "host": "KOMPUTER", "agents": ["claude-code"], **more})
    assert r.status_code == 200, r.text
    return r


async def test_a_computer_s_tools_are_kept_as_far_as_each_holds(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    other, _ = await _developer(c, priv, "bob")
    await _beat(c, key, tools=[
        {**ORCA, "connected": ["entry", "guard", "root"], "note": "BB_X\x07 points elsewhere"},
        {**ORCA, "level": "none"},                               # the same name twice
        {"name": "my-cmd", "level": "result", "version": "../x", "connected": "engine"},
        {"name": "Orca2", "level": "per_call"},                  # no such name
        {"name": "gnomish", "level": "everything"},              # no such level
        {"name": "bb", "level": "none", "checked_ts": True, "tested": "yes"}, 5])
    [m] = (await c.get("/v1/machines", headers=me)).json()["machines"]
    assert m["tools"] == [
        {"name": "orca", "kind": "tool", "version": "1.4.214", "tested": True, "level": "per_call",
         "checked_ts": 1767000000.0, "connected": ["entry", "guard"],
         "note": "BB_X points elsewhere"},
        {"name": "my-cmd", "kind": "command", "version": "", "tested": False, "level": "result",
         "checked_ts": None, "connected": []},
        {"name": "bb", "kind": "tool", "version": "", "tested": False, "level": "none",
         "checked_ts": None, "connected": []}]
    # someone else's computer: no tools of it are shown
    [theirs] = (await c.get("/v1/machines", headers=other)).json()["machines"]
    assert theirs["tools"] is None
    assert (await c.get("/v1/tools", headers=other)).json()["machines"] == []
    # a heartbeat that does not say its tools (the sessions host's) keeps them
    await _beat(c, key)
    [m] = (await c.get("/v1/machines", headers=me)).json()["machines"]
    assert [t["name"] for t in m["tools"]] == ["orca", "my-cmd", "bb"]
    await _beat(c, key, tools=[])
    [m] = (await c.get("/v1/machines", headers=me)).json()["machines"]
    assert m["tools"] == []


async def test_a_check_again_goes_only_to_a_computer_that_runs_it(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=[ORCA], jobs=["skill_eval"])

    async def queue(spec: object) -> httpx.Response:
        return await c.post("/v1/machine-jobs", headers=me,
                            json={"machine_id": "m-ada", "kind": "tool_check", "spec": spec})

    r = await queue({"tool": "orca"})
    assert r.status_code == 409 and "checks of your tools" in r.json()["detail"]
    await _beat(c, key, tools=[ORCA], jobs=["skill_eval", "tool_check"])
    for bad in ({"tool": "bb"}, {"tool": "orca", "runtime": "qwen"}, {"tool": "orca", "x": 1}, []):
        assert (await queue(bad)).status_code == 400, bad
    r = await queue({"tool": "orca", "runtime": "codex"})
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["spec"] == {"tool": "orca", "runtime": "codex"}
    # the computer is offered it; one that stops listing the kind is not
    jobs = (await c.get("/v1/machines/m-ada/jobs", headers=key)).json()["jobs"]
    assert [j["job_id"] for j in jobs] == [job["job_id"]]
    await _beat(c, key, tools=[ORCA], jobs=["skill_eval"])
    assert (await c.get("/v1/machines/m-ada/jobs", headers=key)).json()["jobs"] == []
    await _beat(c, key, tools=[ORCA], jobs=["skill_eval", "tool_check"])
    [t] = (await c.get("/v1/tools", headers=me)).json()["machines"][0]["tools"]
    assert t["last_check"]["state"] == "queued" and t["last_check"]["level"] is None

    url = f"/v1/machines/m-ada/jobs/{job['job_id']}"
    assert (await c.post(f"{url}/claim", headers=key)).status_code == 200
    # done says what it measured
    for bad in ({"state": "done"}, {"state": "done", "result": {"level": "great"}}):
        assert (await c.post(f"{url}/complete", headers=key, json=bad)).status_code == 400
    r = await c.post(f"{url}/complete", headers=key,
                     json={"state": "done", "result": {"level": "none", "why": "no refusal"}})
    assert r.status_code == 200, r.text
    [t] = (await c.get("/v1/tools", headers=me)).json()["machines"][0]["tools"]
    assert (t["last_check"]["state"], t["last_check"]["level"], t["last_check"]["why"]) \
        == ("done", "none", "no refusal")


async def test_a_tool_below_what_the_factory_asks_is_said_on_the_page_and_in_the_inbox(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, repos=REPOS, tools=[{**ORCA, "level": "none", "connected": []}, LEGION,
                                            {**ORCA, "name": "bb", "level": "none"}])
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    assert m["host"] == "KOMPUTER" and m["online"] and not m["checks"]
    orca, legion, bb = m["tools"]
    assert orca["connect"] == "axor-wrap tools connect orca"
    assert orca["wanted"] == [{"repo": "acme/shop", "path": "/home/ada/shop", "level": "per_call"}]
    assert orca["low"] and legion["low"]          # result is below per_call
    assert bb["wanted"] == [] and not bb["low"]   # that factory takes nothing from bb
    inbox = (await c.get("/v1/inbox", headers=me)).json()
    assert [(t["name"], t["host"], t["level"], t["wants"], t["repos"], t["connect"])
            for t in inbox["tools_low"]] == [
        ("Orca", "KOMPUTER", "none", "per_call", ["acme/shop"], "axor-wrap tools connect orca"),
        ("Legion", "KOMPUTER", "result", "per_call", ["acme/shop"], "")]
    # it holds once the check measured what is asked
    settings = {**FACTORY["settings"], "outside": {"from": ["orca"]}}     # contained, unsaid
    repos = [{**REPOS[0], "factory": {**FACTORY, "settings": settings}}]
    await _beat(c, key, repos=repos, tools=[ORCA, LEGION])
    assert [t["tool"] for t in (await c.get("/v1/inbox", headers=me)).json()["tools_low"]] \
        == ["legion"]
    other, _ = await _developer(c, priv, "bob")
    assert (await c.get("/v1/inbox", headers=other)).json()["tools_low"] == []


async def test_the_canary_page_is_open_and_its_reading_is_the_machine_s_to_ask(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    nonce = "n0nce-7f3a2c9d1e5b"
    seen = f"/v1/tools/canary/{nonce}/seen"
    # the machine's own key asks; no credential, no answer
    assert (await c.get(seen)).status_code == 401
    # a key with no computer reporting on it has nothing to ask
    _, lonely = await _developer(c, priv, "eve")
    assert (await c.get(seen, headers=lonely)).status_code == 404
    await _beat(c, key)
    assert (await c.get(seen, headers=key)).json() == {
        "nonce": nonce, "seen": False, "reads": 0, "first_ts": None, "last_ts": None}
    page = await c.get(f"/v1/tools/canary/{nonce}")         # no credential: an agent's fetch
    assert page.status_code == 200 and nonce in page.text and "html" in page.headers["content-type"]
    assert page.headers["cache-control"] == "no-store"
    await c.get(f"/v1/tools/canary/{nonce}")
    got = (await c.get(seen, headers=key)).json()
    assert got["seen"] and got["reads"] == 2 and got["first_ts"] <= got["last_ts"]
    assert (await c.get(f"{seen}?machine_id=m-ada", headers=key)).json()["seen"]
    assert (await c.get(f"{seen}?machine_id=m-bob", headers=key)).status_code == 404
    # a nonce that is no nonce is no page
    for bad in ("short", "x" * 65, "a.b.c.d.e.f.g.h.i"):
        assert (await c.get(f"/v1/tools/canary/{bad}")).status_code == 404
    # ...and the rest of the tools' surface is not open
    assert (await c.get("/v1/tools")).status_code == 401
    assert (await c.get("/v1/tools", headers=me)).status_code == 200


async def test_the_canary_is_rate_limited_by_address(
        client: httpx.AsyncClient) -> None:  # noqa: F811
    codes = [(await client.get(f"/v1/tools/canary/flood-{n:012d}")).status_code
             for n in range(32)]
    assert codes[:30] == [200] * 30 and codes[30:] == [429, 429]


@pytest.fixture
async def open_plane(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db", operator_keys={},
                     allow_unsigned=True, api_token="t")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers={"Authorization": "Bearer t"}) as c, \
            app.router.lifespan_context(app):
        c.app_state = app.state  # type: ignore[attr-defined]
        yield c


async def test_a_session_says_which_tool_started_it(open_plane: httpx.AsyncClient) -> None:
    c = open_plane
    node = "claude-code-KOMPUTER-2240c31f"

    async def profile(**more: object) -> httpx.Response:
        return await c.post(f"/v1/plane/{node}/profile", json={
            "kind": "coding", "agent": "claude-code", "developer": "dev-1", **more})

    async def launcher() -> str | None:
        # what Sessions reads of a node's profile (plane /nodes, store.node_kinds)
        kinds = await c.app_state.store.node_kinds()  # type: ignore[attr-defined]
        return kinds[node].get("launcher")

    for bad in ("Orca", "cursor", 5):
        assert (await profile(launcher=bad)).status_code == 400, bad
    assert (await profile()).status_code == 200
    assert await launcher() is None
    assert (await profile(launcher="orca")).status_code == 200
    assert await launcher() == "orca"
    # its last word: a profile that says none leaves it as it was
    assert (await profile(launcher="")).status_code == 200
    assert await launcher() == "orca"
    assert (await profile(launcher="bb")).status_code == 200
    assert await launcher() == "bb"


ITEM = {"source": "work", "item": "w-7f3a2c", "from": "orca", "level": "per_call",
        "outside": True, "title": "Add a dark mode", "stage": "waiting", "way": "swarm",
        "deliver": "branch", "branch": "axor/work/w-7f3a2c", "pr": "",
        "asks": [{"id": "a1", "kind": "go", "text": "a swarm waits for your go", "by": "axor"},
                 {"id": "a2", "kind": "bribe", "text": "x"}, {"kind": "question"}],
        "log": [], "gates": [],
        "tree": [{"id": "root", "parent": "", "state": "running"},
                 {"id": "ui", "parent": "root", "state": "running", "engine": "gnomish",
                  "level": "contained", "counted": False, "paid": "api"},
                 {"id": "db", "parent": "root", "state": "running", "engine": "Bad Name",
                  "level": "max", "counted": "no", "paid": "free"}]}
ISSUE = {"issue": 7, "title": "Fix login", "stage": "working", "pr": "", "log": [], "gates": []}
BOARD = {"repo": "acme/shop", "check": "pytest -q", "settings": {}, "held": "", "today": 0,
         "issues": [ISSUE, ITEM], "past": [], "sources": []}


async def test_work_from_outside_is_on_the_board_with_its_source_level_and_asks(
        open_plane: httpx.AsyncClient) -> None:
    c, url = open_plane, "/v1/factory/acme-shop-1"
    bad = [{**ITEM, "item": "7"}, {**ITEM, "item": None}, {**ITEM, "source": "jira", "item": "x"},
           {**ITEM, "item": "w-other1", "from": "Paseo!", "level": "max", "deliver": "fax",
            "outside": "yes", "asks": "go"}]
    r = await c.post(f"{url}/report", json={**BOARD, "issues": [ISSUE, ITEM, *bad],
                                            "past": [{**ITEM, "result": "merged"}]})
    assert r.json() == {"paused": False, "do": []}
    [b] = (await c.get("/v1/factory")).json()["boards"]
    issue, item, jira, other = b["issues"]                   # the two without an id are left out
    assert issue == ISSUE                                    # an issue is as it was
    assert {k: item[k] for k in ("source", "item", "issue", "from", "level", "outside", "deliver",
                                 "branch", "stage")} == {
        "source": "work", "item": "w-7f3a2c", "issue": 0, "from": "orca", "level": "per_call",
        "outside": True, "deliver": "branch", "branch": "axor/work/w-7f3a2c", "stage": "waiting"}
    assert item["asks"] == [{"id": "a1", "kind": "go", "text": "a swarm waits for your go",
                             "by": "axor"}]
    ui, db = item["tree"][1:]
    assert (ui["engine"], ui["level"], ui["counted"], ui["paid"]) == ("gnomish", "contained",
                                                                      False, "api")
    assert not {"engine", "level", "counted", "paid"} & set(db)
    assert "source" not in jira and "item" not in jira       # what does not hold is left out
    assert not {"from", "level", "deliver", "outside"} & set(other) and other["asks"] == []
    assert b["past"][0]["item"] == "w-7f3a2c"

    # it is stopped, and one engine leaf pruned, by its id
    assert (await c.post(f"{url}/issues/w-7f3a2c", json={"act": "prune", "node": "ui"})
            ).status_code == 204
    assert (await c.post(f"{url}/issues/w-nothere", json={"act": "stop"})).status_code == 404
    assert (await c.post(f"{url}/issues/w-X!", json={"act": "stop"})).status_code == 400
    assert (await c.post(f"{url}/issues/7", json={"act": "stop"})).status_code == 204
    do = (await c.post(f"{url}/report", json=BOARD)).json()["do"]
    assert [(d.get("item"), d.get("issue"), d["act"], d.get("node")) for d in do] == [
        ("w-7f3a2c", None, "prune", "ui"), (None, 7, "stop", None)]
    assert (await c.post(f"{url}/issues/w-7f3a2c", json={"act": "stop"})).status_code == 204
    do = (await c.post(f"{url}/report", json=BOARD)).json()["do"]
    assert [(d.get("item"), d.get("issue"), d["act"]) for d in do] == [
        (None, 7, "stop"), ("w-7f3a2c", None, "stop")]
    # once the item is gone from the board, so are its asks
    do = (await c.post(f"{url}/report", json={**BOARD, "issues": [ISSUE]})).json()["do"]
    assert [d.get("issue") for d in do] == [7]


async def test_the_go_for_work_from_outside_is_a_signing_request(
        open_plane: httpx.AsyncClient) -> None:
    c, url = open_plane, "/v1/swarms/factory-acme-shop/requests"
    go = {"kind": "go", "repo": "acme/shop", "item": "w-7f3a2c"}
    first = (await c.post(url, json=go)).json()["id"]
    assert (await c.post(url, json=go)).json()["id"] == first          # pressed twice
    [q] = (await c.get("/v1/swarms/factory-acme-shop")).json()["requests"]
    assert {k: v for k, v in q.items() if k not in ("id", "status", "asked_at")} == go
    for bad in ({"item": "7"}, {"item": 7}, {"item": "w-7f3a2c", "issue": 7}):
        assert (await c.post(url, json={**go, **bad})).status_code == 400, bad


T3 = {"name": "t3code", "version": "0.1.17", "tested": True, "level": "per_call",
      "checked_ts": 1767000000, "connected": ["entry", "guard"]}


async def test_t3_code_is_a_tool_a_launcher_and_a_source_of_work(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """T3 Code (§6.4) is one of the tools: a computer says it, the page names it
    with the command that connects it, a factory that takes work from it asks
    its level of it, and its sessions and items say it."""
    c = client
    me, key = await _developer(c, priv, "ada")
    settings = {**FACTORY["settings"], "outside": {"from": ["t3code"], "level": "per_call"}}
    repos = [{**REPOS[0], "factory": {**FACTORY, "settings": settings}}]
    await _beat(c, key, repos=repos, tools=[{**T3, "level": "none", "connected": []}])
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    [t3] = m["tools"]
    connect = "axor-wrap tools connect t3code"
    assert (t3["name"], t3["kind"], t3["connect"]) == ("t3code", "tool", connect)
    assert t3["low"]
    assert t3["wanted"] == [{"repo": "acme/shop", "path": "/home/ada/shop", "level": "per_call"}]
    assert "t3code" in (await c.get("/v1/tools", headers=me)).json()["known"]
    [low] = (await c.get("/v1/inbox", headers=me)).json()["tools_low"]
    assert (low["tool"], low["name"], low["connect"]) == ("t3code", "T3 Code", connect)
    await _beat(c, key, repos=repos, tools=[T3])
    assert (await c.get("/v1/inbox", headers=me)).json()["tools_low"] == []


async def test_a_t3_code_session_and_item_say_t3_code(open_plane: httpx.AsyncClient) -> None:
    c = open_plane
    node = "codex-KOMPUTER-5e1f0a2b"
    r = await c.post(f"/v1/plane/{node}/profile", json={
        "kind": "coding", "agent": "codex", "developer": "dev-1", "launcher": "t3code"})
    assert r.status_code == 200, r.text
    kinds = await c.app_state.store.node_kinds()  # type: ignore[attr-defined]
    assert kinds[node]["launcher"] == "t3code"
    url = "/v1/factory/acme-shop-1"
    item = {**ITEM, "item": "w-3c0de1", "from": "t3code", "branch": "axor/work/w-3c0de1"}
    assert (await c.post(f"{url}/report", json={**BOARD, "issues": [item]})).status_code == 200
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert b["issues"][0]["from"] == "t3code"


FIVE = {"paseo": "Paseo", "vibekanban": "Vibe Kanban", "symphony": "Symphony",
        "gastown": "Gas Town", "claudesquad": "Claude Squad"}


async def test_paseo_vibe_kanban_symphony_gas_town_and_claude_squad_are_tools(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """Each of the five is a tool a computer says, named with the command that
    connects it; a name the plane does not know is still left out."""
    c = client
    me, key = await _developer(c, priv, "ada")
    tools = [{**T3, "name": n, "level": "none", "connected": []} for n in FIVE]
    await _beat(c, key, tools=[*tools, {**T3, "name": "Jules!"}])
    view = (await c.get("/v1/tools", headers=me)).json()
    assert [n for n in view["known"] if n in FIVE] == list(FIVE)
    [m] = view["machines"]
    assert [(t["name"], t["kind"], t["connect"]) for t in m["tools"]] == [
        (n, "tool", f"axor-wrap tools connect {n}") for n in FIVE]


async def test_the_five_start_sessions_and_hand_work_over(open_plane: httpx.AsyncClient) -> None:
    c = open_plane
    for n, name in enumerate(FIVE):
        node = f"codex-KOMPUTER-5e1f0a{n:02d}"
        r = await c.post(f"/v1/plane/{node}/profile", json={
            "kind": "coding", "agent": "codex", "developer": "dev-1", "launcher": name})
        assert r.status_code == 200, r.text
        kinds = await c.app_state.store.node_kinds()  # type: ignore[attr-defined]
        assert kinds[node]["launcher"] == name
    r = await c.post("/v1/plane/codex-KOMPUTER-5e1f0aff/profile", json={
        "kind": "coding", "agent": "codex", "developer": "dev-1", "launcher": "cursor"})
    assert r.status_code == 400
    url = "/v1/factory/acme-shop-1"
    items = [{**ITEM, "item": f"w-five{n:02d}", "from": name, "branch": f"axor/work/w-five{n:02d}"}
             for n, name in enumerate(FIVE)]
    bad = {**ITEM, "item": "w-fivebad", "from": "Vibe Kanban!", "branch": "axor/work/w-fivebad"}
    said = await c.post(f"{url}/report", json={**BOARD, "issues": [*items, bad]})
    assert said.status_code == 200
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert [i.get("from") for i in b["issues"]] == [*FIVE, None]
