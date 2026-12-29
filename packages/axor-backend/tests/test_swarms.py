"""The hosted swarm controller (plans M2, M3, M13): the plane decides, the
client's signer signs, hosts take only signed orders."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.storage import Store, init_db, make_engine
from sqlalchemy import text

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


async def test_a_refused_spawn_is_not_asked_again_at_once(client: httpx.AsyncClient) -> None:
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


LED = {"kind": "spec", "swarm": "bot", "seq": 1, "pools": ["laptop"],
       "agents": 8, "run_tokens": 4_000_000, "lead": "lead@1", "review": "review",
       "templates": {"lead@1": {"runtime": "claude-code", "provider": "anthropic"},
                     "codex@1": {"runtime": "codex", "provider": "openai", "model": "g"}},
       "lanes": {"codex": {"template": "codex@1", "share": 50, "tokens": 60,
                           "hosts": ["self", "bob"]},
                 "review": {"template": "lead@1", "share": 10, "min": 1, "tokens": 15}}}


async def test_the_lanes_of_a_swarm_that_an_agent_leads(client: httpx.AsyncClient) -> None:
    """Shown as they are in force; a command only lowers them, a version may raise."""
    c, url = client, "/v1/swarms/bot"
    launch = {"kind": "launch", "spec": LED, "checkout": "/home/ada/app", "check": "pytest -q",
              "program": {"feature": "SSO", "repo": "acme/app", "workstreams": {"work": ["**"]}}}
    assert (await c.post(f"{url}/requests", json=launch)).status_code == 200
    [q] = (await c.get(url)).json()["requests"]
    assert q["slots"] == 1 and q["spec"]["lanes"] == LED["lanes"]
    none = {**LED["lanes"], "review": {"template": "lead@1", "share": 10, "tokens": 15}}
    r = await c.post(f"{url}/requests", json={**launch, "spec": {**LED, "lanes": none}})
    assert r.status_code == 400 and "10% of 8 agents is none" in r.text

    async def lanes() -> dict:
        got = (await c.get(url)).json()["composition"]
        return {x["name"]: (x["cap"], x["tokens"], x["held"]) for x in got["lanes"]}

    assert (await c.post(f"{url}/spec", json=env(LED))).status_code == 204
    assert await lanes() == {"codex": (4, 2_400_000, False), "review": (1, 600_000, False)}
    shown = (await c.get(url)).json()["composition"]
    assert (shown["agents"], shown["spawns_total"], shown["run_tokens"]) == (8, 48, 4_000_000)
    codex = shown["lanes"][0]
    assert (codex["runs"], codex["model"], codex["hosts"]) == ("codex", "g", ["self", "bob"])
    assert [x["reads"] for x in shown["lanes"]] == [False, True]

    async def ask(action: str, selector: dict, params: dict) -> int:
        cmd = {"kind": "command", "action": action, "selector": selector, "params": params}
        return (await c.post(f"{url}/requests", json=cmd)).status_code

    assert await ask("scale_down", {"lane": "codex"}, {"share": 25}) == 200
    assert await ask("scale_down", {"lane": "codex"}, {"share": 75}) == 400       # only down
    assert await ask("throttle", {}, {"run_tokens": 2_000_000}) == 200
    for n, (action, selector, params) in enumerate((
            ("scale_down", {"lane": "codex"}, {"share": 25}),
            ("throttle", {}, {"run_tokens": 2_000_000}),
            ("pause", {"lane": "review"}, {}))):
        cmd = {"kind": "command", "swarm": "bot", "spec_seq": 1, "doc_id": f"c{n}",
               "action": action, "selector": selector, "params": params}
        assert (await c.post(f"{url}/commands", json=env(cmd))).status_code == 204
    assert await lanes() == {"codex": (2, 1_200_000, False), "review": (1, 300_000, True)}
    codex = {**LED["lanes"]["codex"], "share": 75}
    more = {**LED, "seq": 2, "lanes": {**LED["lanes"], "codex": codex}}
    assert (await c.post(f"{url}/spec", json=env(more))).status_code == 204
    assert await lanes() == {"codex": (6, 2_400_000, False), "review": (1, 600_000, False)}


async def test_a_repository_s_issues_are_handed_to_the_factory(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/swarms/factory-app/requests"
    take = {"kind": "factory", "on": True, "repo": "acme/app", "checkout": "/home/ada/app",
            "check": "pytest -q", "settings": {"mode": "single", "who": ["ada"]}}
    assert (await c.post(url, json=take)).status_code == 200
    [q] = (await c.get("/v1/swarms/factory-app")).json()["requests"]
    assert {k: q[k] for k in take} == take
    # left empty, its machine finds it
    assert (await c.post(url, json={**take, "check": ""})).status_code == 200
    for bad in ({"repo": "app"}, {"check": None}, {"checkout": ""}, {"settings": None},
                {"settings": {"notes": "x" * 9000}}):
        assert (await c.post(url, json={**take, **bad})).status_code == 400
    off = {"kind": "factory", "on": False, "repo": "acme/app"}
    assert (await c.post(url, json=off)).status_code == 200


async def test_an_issue_s_go_waits_for_a_signature_once(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/swarms/factory-app/requests"
    go = {"kind": "go", "repo": "acme/app", "issue": 7}
    first = (await c.post(url, json={**go, "action": "x"})).json()["id"]
    assert (await c.post(url, json=go)).json()["id"] == first          # pressed twice
    [q] = (await c.get("/v1/swarms/factory-app")).json()["requests"]
    assert {k: v for k, v in q.items() if k not in ("id", "status", "asked_at")} == go
    assert (await c.post(url, json={**go, "issue": 8})).json()["id"] != first
    assert (await c.post(f"{url}/{first}/close", json={"status": "done"})).status_code == 204
    assert (await c.post(url, json=go)).json()["id"] != first          # it waits anew: asked anew
    for bad in ({"issue": "7"}, {"issue": 0}, {"issue": True}, {"repo": "app"}):
        assert (await c.post(url, json={**go, **bad})).status_code == 400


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


def _rounds(replicas: int):  # noqa: ANN202
    from axor_backend import swarms as sw

    doc = sw.new_doc()
    doc["spec"] = env({**SPEC, "lanes": {"answers": {"replicas": replicas}}})

    def said(host: str, free: int, now: float, **slots: int) -> list[tuple[str, int, str]]:
        """A host's report and the round after it: the agents it places."""
        sw.report(doc, host, {"pool": "laptops", "free": free, "slots": {
            f"answers/default/{k[1:]}": {"attempt": v} for k, v in slots.items()}}, now)
        return [(e["slot"][-1], e["attempt"], e["host"]) for e in sw.advance(doc, now)
                if e["kind"] == "slot_spawn"]

    def sign(now: float) -> None:
        for o in sw.for_signer(doc):
            assert sw.signed(doc, o["n"], {"signed": env({**o["order"], "not_after": now + 900})},
                             now) is None

    return sw, doc, said, sign


def test_a_host_is_given_no_more_agents_than_it_has_places() -> None:
    sw, doc, said, sign = _rounds(4)
    assert said("h1", 2, 1000.0) == [("0", 1, "h1"), ("1", 1, "h1")]
    # it has not heard of them, so it still calls both places free
    assert sw.advance(doc, 1001.0) == [] and said("h1", 2, 1005.0) == []
    sign(1006.0)
    assert sw.advance(doc, 1006.0) == [] and said("h1", 2, 1007.0) == []
    assert said("h2", 2, 1008.0) == [("2", 1, "h2"), ("3", 1, "h2")]
    # it runs them now: its own count holds, and nothing is taken off twice
    assert said("h1", 0, 1010.0, s0=1, s1=1) == []
    assert [s["host"] for s in doc["slots"].values()] == ["h1", "h1", "h2", "h2"]


def test_an_agent_the_host_runs_or_ran_takes_no_second_place() -> None:
    _, doc, said, sign = _rounds(1)
    said("h1", 3, 1000.0)
    sign(1000.0)
    said("h1", 2, 1005.0, s0=1)
    doc["spec"] = env({**SPEC, "seq": 2, "lanes": {"answers": {"replicas": 4}}})
    assert len(said("h1", 2, 1010.0, s0=1)) == 2                     # both places, and no third
    sign(1011.0)
    # the first one ended: its place is free before its slot is placed again
    assert said("h1", 1, 1020.0, s1=1, s2=1) == [("3", 1, "h1")]


def test_a_refused_or_fenced_order_gives_its_place_back() -> None:
    sw, doc, said, sign = _rounds(2)
    said("h1", 2, 1000.0)
    for o in sw.for_signer(doc):
        sw.signed(doc, o["n"], {"refused": "not now"}, 1001.0)
    assert len(said("h1", 2, 1000.0 + sw.REFUSAL_BACKOFF_S + 2)) == 2


def _refuse(sw, doc, n: str, now: float, **held) -> None:  # noqa: ANN001, ANN003
    [o] = [o for o in sw.for_signer(doc)
           if (o["order"]["kind"], o["order"]["slot"][-1]) == ("spawn_order", n)]
    assert sw.signed(doc, o["n"], {"refused": "not now", **held}, now) is None


def test_a_refusal_in_one_slot_does_not_hold_the_others() -> None:
    sw, doc, said, sign = _rounds(3)
    assert len(said("h1", 3, 1000.0)) == 3
    _refuse(sw, doc, "0", 1001.0)
    sign(1001.0)
    said("h1", 1, 1005.0, s1=1, s2=1)
    # one of the others ends: it is placed again now; the refused one waits its time
    doc["slots"]["answers/default/1"]["lease_until"] = 1010.0
    assert said("h1", 2, 1011.0, s2=1) == [("1", 2, "h1")]
    sign(1012.0)
    assert said("h1", 1, 1600.0, s1=2, s2=1) == []
    assert said("h1", 1, 1602.0, s1=2, s2=1) == [("0", 1, "h1")]


@pytest.mark.parametrize("held", [{}, {"held": {"attempt": 1, "live": True}}])
def test_a_refused_slot_leaves_the_host_s_last_place_to_the_next(held: dict) -> None:
    sw, doc, said, sign = _rounds(2)
    assert said("h1", 1, 1000.0) == [("0", 1, "h1")]                 # the only place
    _refuse(sw, doc, "0", 1001.0, **held)
    assert said("h1", 1, 1002.0) == [("1", 1, "h1")]
    sign(1003.0)
    assert said("h1", 0, 1005.0, s1=1) == [] and said("h1", 0, 1700.0, s1=1) == []
    assert said("h1", 1, 1701.0, s1=1) == [("0", 2 if held else 1, "h1")]


def test_a_slot_held_back_is_not_started_by_what_it_did_before() -> None:
    sw, doc, said, sign = _rounds(1)
    doc["spec"]["doc"]["body"]["lifetime"] = {"turns": 5}
    doc["slots"]["answers/default/0"] = {
        "slot": "answers/default/0", "lane": "answers", "variant": "default", "attempt": 3,
        "host": "h1", "state": "refused", "labels": {}, "heartbeat": 0.0, "lease_until": 0.0,
        "started": 900.0, "turns": 9, "tokens": 0}
    # by lane: as an older version kept it
    doc["backoff"] = {"answers/default/0": 1100.0, "answers": 9000.0}
    assert said("h1", 1, 1000.0) == []
    doc["commands"] = [env({"kind": "command", "action": "recycle", "swarm": "bot", "spec_seq": 1,
                            "doc_id": "r1", "selector": {"lane": "answers"}, "issued_at": 1006})]
    assert said("h1", 1, 1010.0) == []
    assert said("h1", 1, 1100.0) == [("0", 4, "h1")]


def test_a_slot_that_starts_again_where_it_runs_takes_its_own_place() -> None:
    sw, doc, said, sign = _rounds(2)
    said("h1", 3, 1000.0)
    sign(1000.0)
    said("h1", 1, 1005.0, s0=1, s1=1)
    doc["commands"] = [env({"kind": "command", "action": "recycle", "swarm": "bot", "spec_seq": 1,
                            "doc_id": "r1", "selector": {"slot": "answers/default/0"},
                            "issued_at": 1006})]
    assert said("h1", 1, 1010.0, s0=1, s1=1) == [("0", 2, "h1")]      # the one before still runs
    assert sw._coming(doc, "h1") == 0
    said("h1", 1, 1015.0, s0=1, s1=1)
    assert sw._coming(doc, "h1") == 0
    said("h1", 2, 1020.0, s1=1)                                      # it ended first
    assert sw._coming(doc, "h1") == 1


# ── how it lies in the database ──────────────────────────────────────────────


@pytest.fixture
async def store(tmp_path: pathlib.Path) -> AsyncIterator[Store]:
    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path}/s.db")
    await init_db(engine)
    yield Store(engine)
    await engine.dispose()


async def _rows(store: Store) -> dict[tuple[str, str], str]:
    async with store.engine.connect() as conn:
        rows = {(r.kind, r.key): r.body for r in await conn.execute(text(
            "SELECT kind, key, body FROM swarm_rows"))}
        head = (await conn.execute(text("SELECT doc FROM swarms"))).scalar_one()
    return {("head", ""): head, **rows}


async def test_a_big_swarm_writes_no_more_as_hours_pass(store: Store) -> None:
    """300 agents on 10 computers for two hours. A computer's report writes
    its own agents, and what the swarm takes up does not grow with time."""
    from axor_backend import swarms as sw

    doc = sw.new_doc()
    doc["spec"] = env({**SPEC, "lanes": {"answers": {"replicas": 300}}})
    chain = ["c" * 1500]                                 # what a real envelope carries
    await store.put_swarm("bot", doc, "t")
    now, seen, written, size = 1000.0, await _rows(store), {}, {}
    for minute in range(121):
        host, now = f"h{minute % 10}", 1000.0 + 60 * minute
        doc = await store.get_swarm("bot")
        for h in (f"h{i}" for i in range(10)):           # each says it is there
            mine = {s["slot"]: {"attempt": s["attempt"]} for s in doc["slots"].values()
                    if s["host"] == h and s["state"] == "signed"}
            if h == host or minute % 4 == 0:
                sw.report(doc, h, {"pool": "laptops", "free": 30 - len(mine), "slots": mine}, now)
        sw.advance(doc, now)
        for o in sw.for_signer(doc):
            until = {"not_after": now + 900} if o["order"]["kind"] == "spawn_order" else {}
            assert sw.signed(doc, o["n"], {"signed": {
                "doc": {"body": {**o["order"], **until}, "sigs": []}, "chain": chain}}, now) is None
        await store.put_swarm("bot", doc, "t")
        after = await _rows(store)
        written[minute] = sum(len(v) for k, v in after.items() if seen.get(k) != v)
        size[minute], seen = sum(map(len, after.values())), after
    doc = await store.get_swarm("bot")
    assert {s["state"] for s in doc["slots"].values()} == {"signed"} and len(doc["slots"]) == 300
    assert max(size[m] for m in range(60, 121)) < 1.1 * max(size[m] for m in range(31, 60))
    assert len(seen["head", ""]) < 10_000
    # one computer's word: its 30 agents, not the swarm's 300
    doc = await store.get_swarm("bot")
    mine = {s["slot"]: {"attempt": s["attempt"]} for s in doc["slots"].values()
            if s["host"] == "h3"}
    sw.report(doc, "h3", {"pool": "laptops", "free": 0, "slots": mine}, now + 1)
    await store.put_swarm("bot", doc, "t")
    after = await _rows(store)
    assert {k[0] for k in after if after[k] != seen.get(k)} == {"head", "slots"}
    assert len([k for k in after if after[k] != seen.get(k)]) == 31


async def test_a_swarm_is_read_as_it_was_written(store: Store) -> None:
    from axor_backend import swarms as sw

    doc = {**sw.new_doc(), "rounds": 2,
           "slots": {k: {"slot": k, "turns": 0} for k in ("b/1", "a/0", "c/2")},
           "orders": [{"n": n, "status": "pending"} for n in (9, 10, 11)],
           "gates": [{"doc_id": "z"}, {"doc_id": "a"}], "refusals": [{"n": 7}],
           "trace": [{"n": 1}, {"n": 2}]}
    await store.put_swarm("bot", doc, "t")
    got = await store.get_swarm("bot")
    assert got == {**doc, "trace": []} and list(got["slots"]) == ["b/1", "a/0", "c/2"]
    # an item keeps its place when it changes, one that is gone leaves, a new one comes last
    got["slots"]["a/0"] = {"slot": "a/0", "turns": 5}
    got["slots"]["0/0"] = {"slot": "0/0", "turns": 0}
    del got["slots"]["b/1"], got["orders"][0]
    await store.put_swarm("bot", got, "t")
    again = await store.get_swarm("bot")
    assert list(again["slots"]) == ["a/0", "c/2", "0/0"]
    assert [o["n"] for o in again["orders"]] == [10, 11]
    # read in part, the rest is not there, and a write leaves it as it is
    part = await store.get_swarm("bot", ("orders",))
    assert "slots" not in part and len(part["orders"]) == 2
    part["next"] = 77
    await store.put_swarm("bot", part, "t")
    assert await store.get_swarm("bot") == {**again, "next": 77}
    # a document that was not read from here takes the place of the one there
    await store.put_swarm("bot", {**sw.new_doc(), "slots": {"n/0": {"slot": "n/0"}}}, "t")
    assert list((await store.get_swarm("bot"))["slots"]) == ["n/0"]
    # another swarm's rows are its own
    await store.put_swarm("other", sw.new_doc(), "t")
    assert (await store.get_swarm("other"))["slots"] == {}


async def test_the_trace_keeps_its_last_rounds(
        store: Store, monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend import swarm_state
    from axor_backend import swarms as sw

    monkeypatch.setattr(swarm_state, "TRACE_MAX", 3)
    await store.put_swarm("bot", sw.new_doc(), "t")
    for n in range(1, 7):
        doc = await store.get_swarm("bot")
        doc["trace"].append({"n": n, "ts": float(n)})
        await store.put_swarm("bot", doc, "t")
    assert sorted(k for kind, k in await _rows(store) if kind == "trace") == ["4", "5", "6"]


def test_an_answered_order_goes_once_no_host_can_use_it() -> None:
    sw, doc, said, sign = _rounds(1)
    said("h1", 1, 1000.0)
    sign(1001.0)
    sw.advance(doc, 1001.0)
    for now in (1400.0, 1700.0, 2000.0):               # renewed: the last one says it all
        said("h1", 0, now, s0=1)
        for o in sw.for_signer(doc):
            assert sw.signed(doc, o["n"], {"signed": env(o["order"])}, now) is None
        sw.advance(doc, now)
    assert [o["kind"] for o in doc["orders"]] == ["spawn_order", "lease_order"]
    [spawn, lease] = sw.for_host(doc, "h1", 0)
    assert lease["signed"]["doc"]["body"]["until"] == 2870
    sw.advance(doc, 1001.0 + sw.ORDER_KEEP_S + 1)      # a host away this long has ended its agents
    assert [o["kind"] for o in doc["orders"] if o["status"] != "pending"] == ["lease_order"]
    # what waits for a signature is never dropped
    sw.advance(doc, 90_000.0)
    assert {o["status"] for o in doc["orders"]} == {"pending"}


GATE = {"id": "rule", "goal": "an order from 100 costs 10% less",
        "world": [{"kind": "tests_pass"}], "outputs": [],
        "questions": [{"text": "Does exactly 100 get it?", "schema": "yesno",
                       "expected": "no", "sure": True}], "attempts": 3}


async def test_a_new_version_of_a_swarm_s_checkpoints_is_asked_for_and_handed_on_as_signed(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/swarms/bot/spec", json=env(SPEC))).status_code == 204
    r = await c.post("/v1/swarms/bot/requests", json={"kind": "route", "gates": [GATE]})
    assert r.status_code == 200, r.text
    [asked] = (await c.get("/v1/swarms/bot")).json()["requests"]
    assert asked["kind"] == "route" and asked["gates"][0]["questions"][0] == {
        "id": "q0", "text": "Does exactly 100 get it?", "schema": "yesno", "expected": "no",
        "sure": True}
    for bad in ([], [{**GATE, "world": [{"kind": "judge"}]}], [{**GATE, "attempts": 0}],
                [{**GATE, "questions": [{"text": "why?", "schema": "text", "expected": "x"}]}],
                [{**GATE, "goal": "two\nlines"}]):
        r = await c.post("/v1/swarms/bot/requests", json={"kind": "route", "gates": bad})
        assert r.status_code == 400, bad
    route = {"route_id": "bot", "version": 2, "gates": [
        {"id": "rule", "world": [{"kind": "tests_pass", "args": {}}]},
        {"id": "approved", "after": ["rule"],
         "world": [{"kind": "approved_by", "args": {"operator": "ada"}}]}]}
    version = {"kind": "route", "run_id": "bot/r1", "previous": "a" * 64, "route": route}
    assert (await c.post("/v1/swarms/bot/route", json=env(version))).status_code == 204
    assert (await c.post("/v1/swarms/bot/route",
                         json=env({**version, "run_id": ""}))).status_code == 409
    assert (await c.post("/v1/swarms/bot/route",
                         json=env({**version, "route": {"gates": []}}))).status_code == 409
    got = (await c.get("/v1/swarms/bot/documents")).json()
    assert [e["doc"]["body"]["route"]["version"] for e in got["routes"]] == [2]
