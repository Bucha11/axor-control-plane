"""Calls that fail: counted on the Fleet and in the agent's runs, and the same
call failing over and over is an incident — for a production agent only."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
import pytest
from axor_backend.app import create_app

NODE = "billing-bot"


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/f.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        yield c


async def _run(c: httpx.AsyncClient, run: str, calls: list[tuple[str, str]],
               node: str = NODE) -> None:
    """One run: each call's command and how it ended, as a wrapped agent sends
    them — no call id, the answer right after its call."""
    ts = datetime.now(UTC).isoformat()
    lines, seq = [], 0
    for command, status in calls:
        for kind, payload in (
                ("tool_call", {"tool": "Bash", "args": {"command": command}}),
                ("tool_result", {"tool": "Bash", "status": status, "value_ref": f"r{seq}",
                                 **({"preview": "Exit code 2"} if status == "error" else {})})):
            lines.append({"schema_version": "1.0", "seq": seq, "node_id": node, "kind": kind,
                          "ts": ts, "causal_root": None, "gate": None,
                          "verdict": "pass" if kind == "tool_call" else None, "payload": payload})
            seq += 1
    r = await c.post(f"/v1/plane/{node}/telemetry", json={"run_id": run, "events": lines})
    assert r.status_code < 300, r.text


async def _listed(c: httpx.AsyncClient, node: str) -> None:
    """On the Fleet: the agent sent a heartbeat."""
    r = await c.post(f"/v1/plane/{node}/telemetry", json={"run_id": f"{node}-link", "events": [
        {"schema_version": "1.0", "seq": 0, "node_id": node, "kind": "heartbeat",
         "ts": datetime.now(UTC).isoformat(), "causal_root": None, "gate": None, "verdict": None,
         "payload": {"node_id": node, "applied_version": 0, "paused": False, "stopped": False}}]})
    assert r.status_code < 300, r.text


async def _failing(c: httpx.AsyncClient) -> list[dict]:
    return (await c.get("/v1/incidents", params={"kind": "failing"})).json()["items"]


async def test_failed_calls_are_counted(client: httpx.AsyncClient) -> None:
    await _listed(client, NODE)
    await _run(client, "r1", [("make a", "error"), ("make b", "ok"), ("make c", "error")])
    fleet = (await client.get("/v1/plane/fleet")).json()
    assert [n["failed"] for n in fleet["nodes"] if n["node_id"] == NODE] == [2]
    assert fleet["totals"]["failed"] == 2
    [run] = (await client.get(f"/v1/plane/{NODE}/runs")).json()["runs"]
    assert (run["failed"], run["tool_calls"]) == (2, 3)


async def test_the_same_call_failing_across_runs_is_one_item_in_the_inbox(
        client: httpx.AsyncClient) -> None:
    for i in range(4):
        await _run(client, f"r{i}", [("make deploy", "error"), (f"make {i}", "error")])
    assert await _failing(client) == []       # an ordinary retry
    await _run(client, "r4", [("make deploy", "error")])
    [item] = await _failing(client)
    assert (item["count"], item["what"], item["detail"]) == (5, "Bash", "make deploy")
    assert (item["run_id"], item["seq"], item["reason"]) == ("r4", 0, "Exit code 2")
    listed = (await client.get("/v1/inbox")).json()["incidents"]
    assert "failing" in str(listed)


async def test_a_success_ends_it(client: httpx.AsyncClient) -> None:
    await _run(client, "r1", [("make deploy", "error")] * 6)
    assert len(await _failing(client)) == 1
    await _run(client, "r2", [("make deploy", "ok"), ("make deploy", "error")])
    assert await _failing(client) == []


async def test_a_coding_sessions_failed_commands_are_its_work(client: httpx.AsyncClient) -> None:
    node = "claude-code-box-1"
    r = await client.post(f"/v1/plane/{node}/profile", json={"kind": "coding", "agent": "claude",
                                                                 "developer": "dev-1"})
    assert r.status_code < 300, r.text
    await _listed(client, node)
    await _run(client, "c1", [("pytest", "error")] * 8, node)
    assert await _failing(client) == []
    assert (await client.get("/v1/plane/fleet")).json()["totals"]["failed"] == 0
    assert (await client.get(f"/v1/plane/{node}/runs")).json()["runs"][0]["failed"] == 0
