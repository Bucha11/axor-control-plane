"""The hosted swarm controller (plans M2, M3, M13): the plane decides, the
client's signer signs, hosts take only signed orders."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app

TOKEN = "master-secret-xyz"
SPEC = {"kind": "spec", "swarm": "bot", "seq": 1,
        "lanes": {"answers": {"replicas": 2}},
        "template": {"id": "worker", "version": "7"}, "pools": ["laptops"]}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test",
                                 headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        yield c


def env(body: dict) -> dict:
    """A signed document as the plane carries it (the plane verifies
    nothing: the signer and the hosts do)."""
    return {"doc": {"body": body, "sigs": []}, "chain": []}


async def _sign_all(c: httpx.AsyncClient, refuse: str = "") -> list[dict]:
    orders = (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    for o in orders:
        body = o["order"]
        answer = ({"refused": refuse} if refuse else
                  {"signed": env({**body, "not_after": 9_999_999_999})})
        r = await c.post(f"/v1/swarms/bot/orders/{o['n']}/answer", json=answer)
        assert r.status_code == 204, r.text
    return orders


async def test_a_swarm_spawns_its_replicas_on_signed_orders_only(client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/swarms/bot/spec", json=env(SPEC))).status_code == 204
    # no host yet: nothing to place
    assert (await c.get("/v1/swarms/bot/orders")).json()["orders"] == []
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    await c.post("/v1/swarms/bot/hosts/g1/report", json={"pool": "laptops", "free": 9,
                                                        "gate": True})
    pending = (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    assert [o["order"]["kind"] for o in pending] == ["spawn_order", "spawn_order"]
    assert {o["order"]["host"] for o in pending} == {"h1"}       # never the gate host
    # unsigned orders never reach the host
    assert (await c.get("/v1/swarms/bot/hosts/h1/orders")).json()["orders"] == []
    await _sign_all(c)
    got = (await c.get("/v1/swarms/bot/hosts/h1/orders")).json()["orders"]
    assert [o["kind"] for o in got] == ["spawn_order", "spawn_order"]
    view = (await c.get("/v1/swarms/bot")).json()
    assert [s["state"] for s in view["slots"]] == ["signed", "signed"]
    assert view["slots"][0]["labels"]["lane"] == "answers"


async def test_a_refused_spawn_holds_its_lane_back(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    await _sign_all(c, refuse="beyond replicas")
    assert (await c.get("/v1/swarms/bot/orders")).json()["orders"] == []
    view = (await c.get("/v1/swarms/bot")).json()
    assert view["refusals"][0]["why"] == "beyond replicas"


async def test_a_stop_command_fences_and_tells_the_host(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    await _sign_all(c)
    stop = env({"kind": "command", "action": "stop", "swarm": "bot", "spec_seq": 1,
                "doc_id": "c1", "selector": {"lane": "answers"}})
    assert (await c.post("/v1/swarms/bot/commands", json=stop)).status_code == 204
    got = (await c.get("/v1/swarms/bot/hosts/h1/orders?after=0")).json()["orders"]
    assert [o["kind"] for o in got].count("fence") == 2
    # a widening "command" is refused at the door
    resume = env({"kind": "command", "action": "resume", "swarm": "bot", "spec_seq": 1,
                  "doc_id": "c2", "selector": {"lane": "answers"}})
    assert (await c.post("/v1/swarms/bot/commands", json=resume)).status_code == 409


async def test_a_host_s_report_never_names_a_slot_s_identity(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    await _sign_all(c)
    slot = (await c.get("/v1/swarms/bot")).json()["slots"][0]["slot"]
    await c.post("/v1/swarms/bot/hosts/h1/report", json={
        "pool": "laptops", "free": 2,
        "slots": {slot: {"attempt": 1, "turns": 3, "lane": "safety"}}})
    s = (await c.get("/v1/swarms/bot")).json()["slots"][0]
    assert s["turns"] == 3 and s["lane"] == "answers"
    # another host cannot speak for it
    await c.post("/v1/swarms/bot/hosts/h2/report", json={
        "pool": "laptops", "free": 0, "slots": {slot: {"attempt": 1, "turns": 99}}})
    assert (await c.get("/v1/swarms/bot")).json()["slots"][0]["turns"] == 3


async def test_a_host_that_started_again_gets_its_slots_placed_at_once(
        client: httpx.AsyncClient) -> None:
    c = client
    at = "/v1/swarms/bot/hosts/h1/report"
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post(at, json={"pool": "laptops", "free": 4})
    await _sign_all(c)
    before = {s["slot"] for s in (await c.get("/v1/swarms/bot")).json()["slots"]}
    kept = sorted(before)[0]
    await c.post(at, json={"pool": "laptops", "free": 4, "fresh": True,
                           "slots": {kept: {"attempt": 1}}})
    await _sign_all(c)
    got = {s["slot"]: s["attempt"] for s in (await c.get("/v1/swarms/bot")).json()["slots"]}
    assert got[kept] == 1 and len(before) > 1
    assert all(got[slot] == 2 for slot in before - {kept}), got


async def test_an_older_spec_is_refused(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env({**SPEC, "seq": 2}))
    assert (await c.post("/v1/swarms/bot/spec", json=env(SPEC))).status_code == 409


def _scale(c_seq: int, n: int) -> dict:
    return env({"kind": "command", "action": "scale_down", "swarm": "bot", "spec_seq": 1,
                "doc_id": f"s{c_seq}", "selector": {"lane": "answers"},
                "params": {"replicas": n}})


async def test_a_slot_scaled_away_keeps_its_place_and_resumes_at_its_next_attempt(
        client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    await _sign_all(c)
    await c.post("/v1/swarms/bot/commands", json=_scale(1, 1))
    await _sign_all(c)                              # the signer takes the fence
    wider = env({**SPEC, "seq": 2})
    await c.post("/v1/swarms/bot/spec", json=wider)
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    spawns = [o["order"] for o in (await c.get("/v1/swarms/bot/orders")).json()["orders"]
              if o["order"]["kind"] == "spawn_order"]
    assert [(o["slot"], o["attempt"]) for o in spawns] == [("answers/default/1", 2)]


async def test_after_a_refusal_the_plane_follows_what_the_signer_holds(
        client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    orders = (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    # the signer holds attempt 1 of the first slot live already (an answer lost)
    first = orders[0]
    await c.post(f"/v1/swarms/bot/orders/{first['n']}/answer",
                 json={"refused": "live: fence it first",
                       "held": {"attempt": 1, "live": True}})
    pending = (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    assert {"kind": "fence", "slot": first["order"]["slot"], "attempt": 1} in \
        [o["order"] for o in pending]


async def test_a_host_never_misses_an_order_signed_after_a_later_fence(
        client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    orders = (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    a, b = orders
    await c.post(f"/v1/swarms/bot/orders/{a['n']}/answer",
                 json={"signed": env({**a["order"], "not_after": 9_999_999_999})})
    await c.post("/v1/swarms/bot/commands", json=_scale(1, 1))      # a fence lands
    seen = (await c.get("/v1/swarms/bot/hosts/h1/orders")).json()["orders"]
    cursor = max(o["pub"] for o in seen)
    await c.post(f"/v1/swarms/bot/orders/{b['n']}/answer",
                 json={"signed": env({**b["order"], "not_after": 9_999_999_999})})
    later = (await c.get(f"/v1/swarms/bot/hosts/h1/orders?after={cursor}")).json()["orders"]
    assert [o["kind"] for o in later][:1] == ["spawn_order"]


async def test_a_bad_report_is_a_400(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    r = await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": "x"})
    assert r.status_code == 400


async def test_a_gate_result_is_kept_for_the_console(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    gate = env({"kind": "gate_result", "doc_id": "g1", "repo": "acme/bot", "lane": "answers",
                "head_sha": "b" * 40, "base_sha": "a" * 40, "verdict": "fail",
                "checks": [{"kind": "beats_main", "holds": False, "reason": "no gain"}]})
    assert (await c.post("/v1/swarms/bot/gates", json=gate)).status_code == 204
    assert (await c.post("/v1/swarms/bot/gates", json=gate)).status_code == 204
    gates = (await c.get("/v1/swarms/bot")).json()["gates"]
    assert len(gates) == 1 and gates[0]["checks"][0]["reason"] == "no gain"


@pytest.mark.parametrize("body", [
    {"kind": "gate_result", "verdict": "pass", "checks": "zz", "head_sha": 5},
    {"kind": "gate_result", "verdict": "pass", "doc_id": "g", "head_sha": "b", "base_sha": "a",
     "checks": [{"kind": {}, "holds": True, "reason": "x"}]},
    "x",
])
async def test_an_ill_formed_gate_result_is_refused(client: httpx.AsyncClient, body) -> None:  # noqa: ANN001
    c = client
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    r = await c.post("/v1/swarms/bot/gates", json={"doc": {"body": body}, "chain": []})
    assert r.status_code == 409
    assert (await c.get("/v1/swarms/bot")).json()["gates"] == []


async def test_the_signer_reads_what_was_signed_with_the_org_s_word(
        client: httpx.AsyncClient) -> None:
    c = client
    bundle = {"root": [], "freshness": []}
    assert (await c.post("/v1/swarms/bot/spec", json={**env(SPEC), "org": bundle})
            ).status_code == 204
    stop = {"kind": "command", "swarm": "bot", "spec_seq": 1, "doc_id": "c1",
            "action": "pause", "selector": {}}
    assert (await c.post("/v1/swarms/bot/commands", json=env(stop))).status_code == 204
    got = (await c.get("/v1/swarms/bot/documents")).json()
    assert got["spec"]["doc"]["body"]["seq"] == 1 and "org" not in got["spec"]
    assert got["org"] == bundle
    assert [e["doc"]["body"]["doc_id"] for e in got["commands"]] == ["c1"]
    assert (await c.get("/v1/swarms/nope/documents")).status_code == 404


async def test_the_console_asks_keys_to_sign_and_keys_closes_the_request(
        client: httpx.AsyncClient) -> None:
    c = client
    # a new swarm: the request comes before any spec
    r = await c.post("/v1/swarms/bot/requests", json={"kind": "spec", "spec": SPEC})
    assert r.status_code == 200, r.text
    rid = r.json()["id"]
    v = (await c.get("/v1/swarms/bot")).json()
    assert v["spec_seq"] is None and [q["id"] for q in v["requests"]] == [rid]
    assert v["requests"][0]["spec"]["swarm"] == "bot"
    # nothing to command yet; a spec that does not hold is refused
    assert (await c.post("/v1/swarms/bot/requests", json={
        "kind": "command", "action": "pause", "selector": {}})).status_code == 400
    bad = {"kind": "spec", "spec": {**SPEC, "lanes": {"answers": {"replicas": -1}}}}
    assert (await c.post("/v1/swarms/bot/requests", json=bad)).status_code == 400

    assert (await c.post("/v1/swarms/bot/spec", json=env(SPEC))).status_code == 204
    assert (await c.post(f"/v1/swarms/bot/requests/{rid}/close",
                         json={"status": "done"})).status_code == 204
    assert (await c.post(f"/v1/swarms/bot/requests/{rid}/close",
                         json={"status": "done"})).status_code == 409
    # a command is checked against the spec in force: only narrowing
    ok = {"kind": "command", "action": "scale_down", "selector": {"lane": "answers"},
          "params": {"replicas": 1}}
    assert (await c.post("/v1/swarms/bot/requests", json=ok)).status_code == 200
    up = {**ok, "params": {"replicas": 5}}
    assert (await c.post("/v1/swarms/bot/requests", json=up)).status_code == 400
    assert [q["kind"] for q in (await c.get("/v1/swarms/bot")).json()["requests"]] == ["command"]


async def test_h1_a_variant_s_runtime_is_in_the_plane_s_spawn_labels(
        client: httpx.AsyncClient) -> None:
    c = client
    mix = {**SPEC, "lanes": {"answers": {"replicas": {"gpt": 1}}},
           "variants": {"gpt": {"runtime": "codex", "provider": "openai", "model": "gpt-5"}}}
    bad = {**mix, "variants": {"gpt": {"runtime": "codex", "provider": "anthropic"}}}
    assert (await c.post("/v1/swarms/bot/spec", json=env(bad))).status_code >= 400
    assert (await c.post("/v1/swarms/bot/spec", json=env(mix))).status_code == 204
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    (slot,) = (await c.get("/v1/swarms/bot")).json()["slots"]
    assert (slot["labels"]["runtime"], slot["labels"]["model"]) == ("codex", "gpt-5")


async def test_o2_the_org_ceiling_caps_what_the_plane_proposes(client: httpx.AsyncClient) -> None:
    c = client
    await c.post("/v1/swarms/bot/spec", json=env({**SPEC, "lanes": {"answers": {"replicas": 5}}}))
    ceiling = {"kind": "org_ceiling", "seq": 1, "ceiling": {"max_replicas_per_lane": 2}}
    assert (await c.post("/v1/swarms/bot/ceiling", json=env(ceiling))).status_code == 204
    assert (await c.post("/v1/swarms/bot/ceiling", json=env(ceiling))).status_code == 204
    bad = {**ceiling, "seq": 2, "ceiling": {"max_agents": 1}}
    assert (await c.post("/v1/swarms/bot/ceiling", json=env(bad))).status_code == 409
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 9})
    assert len((await c.get("/v1/swarms/bot/orders")).json()["orders"]) == 2
    docs = (await c.get("/v1/swarms/bot/documents")).json()
    assert docs["ceiling"]["doc"]["body"]["seq"] == 1
    # a command is checked against the spec's own numbers, not the capped ones
    cmd = {"kind": "command", "swarm": "bot", "spec_seq": 1, "doc_id": "c1",
           "action": "scale_down", "selector": {"lane": "answers"}, "params": {"replicas": 4}}
    assert (await c.post("/v1/swarms/bot/commands", json=env(cmd))).status_code == 204


async def test_start_asks_keys_to_launch_a_single_swarm_program(client: httpx.AsyncClient) -> None:
    c = client
    spec = {**SPEC, "lanes": {"build": {"replicas": 3}, "review": {"replicas": 2}},
            "variants": {"default": {"runtime": "claude-code", "provider": "anthropic"}}}
    launch = {"kind": "launch", "spec": spec, "checkout": "/home/ada/app", "check": "pytest -q",
              "program": {"feature": "SSO", "repo": "acme/app",
                          "workstreams": {"api": ["server/**"], "ui": ["web/**"]},
                          "after": {"ui": ["api"]}, "checks": {"api": ["make api"]},
                          "asks": {"api": [{"q": "The limit?", "a": "10"}]}}}
    r = await c.post("/v1/swarms/bot/requests", json=launch)
    assert r.status_code == 200, r.text
    [q] = (await c.get("/v1/swarms/bot")).json()["requests"]
    assert q["kind"] == "launch" and q["slots"] == 5 and q["check"] == "pytest -q"
    assert q["program"]["workstreams"] == {"api": ["server/**"], "ui": ["web/**"]}
    assert q["program"] == launch["program"]
    for bad in ({"check": ""}, {"checkout": None}, {"spec": SPEC},      # no agent named to run
                {"program": {**launch["program"], "after": {"ui": ["nope"]}}},
                {"program": {**launch["program"], "asks": {"api": [{"q": "?"}]}}},
                {"program": {**launch["program"], "repo": "nope"}},
                {"program": {**launch["program"], "workstreams": {}}}):
        assert (await c.post("/v1/swarms/bot/requests", json={**launch, **bad})).status_code \
            == 400, bad


async def test_an_issue_asks_for_a_start_of_its_own_and_its_owner_hears(
        client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend.push import Push
    from axor_backend.routers import machines_api

    c, told = client, []

    async def to_owner(_self: object, owner: str, message: dict) -> int:
        told.append((owner, message))
        return 1

    async def owner(_request: object) -> str:
        return "u-ada"

    monkeypatch.setattr(Push, "to_owner", to_owner)
    monkeypatch.setattr(machines_api, "_owner", owner)
    spec = {**SPEC, "variants": {"default": {"runtime": "claude-code", "provider": "anthropic"}}}
    here = {"spec": spec, "checkout": "/home/ada/app", "check": "pytest -q"}
    url, take = "/v1/swarms/factory-app/requests", {
        "kind": "factory", "on": True, "repo": "acme/app", "checkout": "/home/ada/app",
        "check": "pytest -q", "mode": "single", "agent": {"runtime": "codex", "provider": "openai"}}
    assert (await c.post(url, json=take)).status_code == 200
    [q] = (await c.get("/v1/swarms/factory-app")).json()["requests"]
    assert (q["kind"], q["on"], q["mode"], q["agent"]) == ("factory", True, "single", take["agent"])
    for bad in ({"repo": "app"}, {"check": ""}, {"agent": {}}, {"mode": "crowd"}):
        assert (await c.post(url, json={**take, **bad})).status_code == 400
    off = {"kind": "factory", "on": False, "repo": "acme/app"}
    assert (await c.post(url, json=off)).status_code == 200

    url, launch = "/v1/swarms/issue-12/requests", {
        "kind": "launch", **here, "issue": 12, "program": {
            "feature": "Fix login\n\nBEGIN", "repo": "acme/app", "workstreams": {"work": ["**"]}}}
    assert (await c.post(url, json={**launch, "issue": "x"})).status_code == 400
    assert not told
    for _ in range(2):                       # its answer lost: posted again, told once
        assert (await c.post(url, json=launch)).status_code == 200
    assert len((await c.get("/v1/swarms/issue-12")).json()["requests"]) == 1
    assert (await c.get("/v1/swarms/issue-12")).json()["requests"][0]["issue"] == 12
    [w] = (await c.get("/v1/swarms")).json()["waiting"]
    assert (w["id"], w["issue"], w["repo"]) == ("issue-12", 12, "acme/app")
    [(who, message)] = told
    assert who == "u-ada" and message["url"] == "/#/govern/swarm/live/issue-12"
    assert "Fix login" not in str(message)              # outside text stays off a lock screen


def test_a_slot_whose_computer_went_quiet_is_not_shown_running() -> None:
    from axor_backend import swarms as sw

    doc = sw.new_doc()
    doc["spec"] = env(SPEC)
    doc["hosts"]["h1"] = {"pool": "laptops", "free": 0, "gate": False, "seen": 1000.0}
    doc["slots"]["a/0"] = {"slot": "a/0", "lane": "answers", "variant": "default", "attempt": 1,
                           "host": "h1", "state": "signed", "turns": 0, "tokens": 0, "labels": {},
                           "lease_until": 1900.0}
    assert sw.view(doc, 1010.0)["slots"][0]["state"] == "signed"
    assert sw.view(doc, 1500.0)["slots"][0]["state"] == "silent"
    doc["hosts"]["h1"]["seen"] = 2000.0
    assert sw.view(doc, 2000.0)["slots"][0]["state"] == "silent"
