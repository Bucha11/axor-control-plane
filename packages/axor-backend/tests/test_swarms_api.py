"""The plane's part of a mass swarm (docs/swarm-fleet-v0.1.md §2a, §9, §10)."""
from __future__ import annotations

import pathlib

import httpx
import pytest
from axor_backend.app import create_app


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> httpx.AsyncClient:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/axor.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://backend.test") as c:
        async with app.router.lifespan_context(app):
            yield c


def _signed(version: int, swarm: str = "bot") -> dict:
    return {"doc": {"swarm": swarm, "version": version}, "pubkey": "ab", "sig": "cd"}


async def test_a_spec_only_moves_forward_and_reaches_controller_and_signer(
        client: httpx.AsyncClient) -> None:
    assert (await client.post("/v1/swarms/bot/spec", json=_signed(1))).status_code == 201
    assert (await client.post("/v1/swarms/bot/spec", json=_signed(1))).status_code == 409
    assert (await client.post("/v1/swarms/bot/spec", json=_signed(2, "x"))).status_code == 400
    assert (await client.post("/v1/swarms/bot/spec", json={"doc": {}})).status_code == 400
    assert (await client.post("/v1/swarms/bot/spec", json=_signed(2))).status_code == 201
    assert (await client.get("/v1/swarms/bot/spec")).json()["doc"]["version"] == 2
    for box in ("controller", "signer"):
        msgs = (await client.get(f"/v1/swarms/bot/mail/{box}")).json()["messages"]
        assert [m["body"]["signed"]["doc"]["version"] for m in msgs] == [1, 2]
    assert (await client.get("/v1/swarms")).json()["swarms"][0]["spec_version"] == 2


async def test_the_relay_carries_orders_and_commands_only_from_operators(
        client: httpx.AsyncClient) -> None:
    await client.post("/v1/swarms/bot/spec", json=_signed(1))
    for i in range(3):
        await client.post("/v1/swarms/bot/mail/host.h1", json={"order": i})
    got = (await client.get("/v1/swarms/bot/mail/host.h1?after=1")).json()
    assert [m["body"]["order"] for m in got["messages"]] == [1, 2] and got["last"] == 3
    assert (await client.post("/v1/swarms/bot/mail/elsewhere", json={})).status_code == 400
    gate = await client.post("/v1/swarms/bot/mail/gate.g1", json={"kind": "pr"})
    assert gate.status_code == 202
    assert (await client.post("/v1/swarms/bot/mail/commands", json={})).status_code == 403
    assert (await client.post("/v1/swarms/bot/commands", json=_signed(1))).status_code == 202
    assert (await client.post("/v1/swarms/none/commands", json=_signed(1))).status_code == 404
    [cmd] = (await client.get("/v1/swarms/bot/mail/commands")).json()["messages"]
    assert cmd["body"]["kind"] == "command"


async def test_the_controller_reports_lanes_exceptions_and_inbox(
        client: httpx.AsyncClient) -> None:
    await client.post("/v1/swarms/bot/spec", json=_signed(1))
    r = await client.post("/v1/swarms/bot/report", json={
        "lanes": {"answers": {"agents": 4}}, "inbox": [{"kind": "breaker", "lane": "answers"}],
        "exceptions": [{"lane": "answers", "level": "LOCKED"}], "spec_version": 1})
    assert r.status_code == 204
    await client.post("/v1/swarms/bot/report", json={
        "lanes": {"answers": {"agents": 3}},
        "sources": {"levels": {"file:/shared/notes.md": "WATCH"},
                    "traced": ["file:/shared/notes.md"]}})
    state = (await client.get("/v1/swarms/bot")).json()["state"]
    assert state["lanes"] == {"answers": {"agents": 3}}
    assert state["sources"]["levels"] == {"file:/shared/notes.md": "WATCH"}
    await client.post("/v1/swarms/bot/report", json={
        "exfil": {"levels": {"file:/shared/data.csv": "FLAGGED"}, "facts": {}, "agents": {}}})
    state = (await client.get("/v1/swarms/bot")).json()["state"]
    assert state["exfil"]["levels"] == {"file:/shared/data.csv": "FLAGGED"}
    assert state["sources"]["levels"] == {"file:/shared/notes.md": "WATCH"}   # kept
    await client.post("/v1/swarms/bot/report", json={"peers": {"g1": {
        "hosts": {"h2": {"score": 0.5, "signals": ["assertion_forged"]}}, "unverified": {}}}})
    state = (await client.get("/v1/swarms/bot")).json()["state"]
    assert state["peers"]["g1"]["hosts"]["h2"]["score"] == 0.5
    await client.post("/v1/swarms/bot/report", json={
        "spend": {"usd_cents_total": 600, "usd_cents_last_hour": 600, "budget_out": True},
        "commands": {"stop": {"confirmed": ["answers/0#1"], "unknown": ["answers/1#1"]}}})
    state = (await client.get("/v1/swarms/bot")).json()["state"]
    assert state["spend"]["budget_out"] is True
    assert state["commands"]["stop"]["unknown"] == ["answers/1#1"]
    assert [e["kind"] for e in state["inbox"]] == ["breaker"]
    assert len(state["exceptions"]) == 1
    assert (await client.post("/v1/swarms/none/report", json={})).status_code == 404


async def test_the_pre_launch_check_sees_which_machines_poll(client: httpx.AsyncClient) -> None:
    spec = {"swarm": "new", "version": 1, "lanes": [{"name": "a", "replicas": 10}],
            "pools": [{"name": "p", "hosts": ["h1", "h2"], "slots_per_host": 6}],
            "gate_pool": ["g1"]}
    await client.get("/v1/swarms/new/mail/host.h1")
    await client.get("/v1/swarms/new/mail/gate.g1")
    got = (await client.post("/v1/swarms/new/check", json={"doc": spec})).json()
    assert got["hosts"]["h1"]["online"] and not got["hosts"]["h2"]["online"]
    assert got["gates"]["g1"]["online"] and not got["signer"]["online"]
    assert (got["replicas"], got["capacity"], got["capacity_online"]) == (10, 12, 6)
    assert got["main"] == {}
    signed = {"doc": {"type": "main", "main_sha": "a" * 40, "invariants": 2,
                      "invariants_failed": ["make check"]}, "pubkey": "b" * 64, "sig": "c" * 128}
    assert (await client.post("/v1/swarms/new/mail/main.g1",
                              json={"kind": "main", "signed": signed})).status_code == 202
    got = (await client.post("/v1/swarms/new/check", json={"doc": spec})).json()
    assert got["main"] == {"g1": signed}
