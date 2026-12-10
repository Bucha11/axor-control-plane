"""L3 (swarm plan phase 4): a stop is a phase per node — running, applied,
drained — and a subtree is as far as its least-far node. A node that is silent
or never said makes the answer `unknown`, never `drained`."""
from __future__ import annotations

import pathlib

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.plane import subtree_stop_status


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> httpx.AsyncClient:
    from axor_backend.ee.license import License
    from axor_backend.tenancy import PUBLIC_ORG

    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/axor.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://backend.test") as c:
        async with app.router.lifespan_context(app):
            app.state.licenses[PUBLIC_ORG] = License(
                organization="T", workspace_tier="team", governed_node_ceiling=10,
                expires_at="2999-01-01")
            yield c


def _spawn(seq: int, parent: str, child: str) -> dict:
    return {"schema_version": "1.0", "seq": seq, "node_id": parent,
            "kind": "node_spawned", "ts": "t", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"child_id": child, "parent_id": parent,
                                         "depth": 1, "edge_kind": "delegation"}}


async def _beat(c: httpx.AsyncClient, node: str, phase: str | None) -> None:
    payload = {"applied_version": 0, "level": "NORMAL"}
    if phase is not None:
        payload["stop_phase"] = phase
    r = await c.post(f"/v1/plane/{node}/telemetry", json={
        "run_id": f"{node}-hb", "events": [{"seq": 0, "kind": "heartbeat", "payload": payload}]})
    assert r.status_code < 300, r.text


async def _tree(c: httpx.AsyncClient) -> None:
    await c.post("/v1/plane/lead/telemetry", json={"run_id": "r_tree", "events": [
        _spawn(0, "lead", "w1"), _spawn(1, "lead", "w2"), _spawn(2, "w1", "w1a")]})


async def test_the_subtree_is_as_far_as_its_least_far_node(client: httpx.AsyncClient) -> None:
    await _tree(client)
    for node in ("lead", "w1", "w2", "w1a"):
        await _beat(client, node, "drained")
    await _beat(client, "w1a", "applied")          # one worker mid-intent
    body = (await client.get("/v1/plane/lead/stop-status")).json()
    assert set(body["nodes"]) == {"lead", "w1", "w2", "w1a"}
    assert body["status"] == "applied"
    await _beat(client, "w1a", "drained")
    assert (await client.get("/v1/plane/lead/stop-status")).json()["status"] == "drained"
    # a sibling subtree is not part of the answer
    await _beat(client, "w2", "running")
    assert (await client.get("/v1/plane/w1/stop-status")).json()["status"] == "drained"


async def test_a_node_that_never_said_is_unknown(client: httpx.AsyncClient) -> None:
    await _tree(client)
    for node in ("lead", "w1", "w2"):
        await _beat(client, node, "drained")
    await _beat(client, "w1a", None)                 # an older adapter
    assert (await client.get("/v1/plane/lead/stop-status")).json()["status"] == "unknown"


def test_a_silent_node_is_unknown_never_drained() -> None:
    assert subtree_stop_status({"a": ("drained", 1.0), "b": ("drained", 99.0)}, 30) == "unknown"
    assert subtree_stop_status({"a": ("drained", 1.0), "b": ("running", 2.0)}, 30) == "running"
    assert subtree_stop_status({}, 30) == "unknown"
    assert subtree_stop_status({"a": ("bogus", 1.0)}, 30) == "unknown"


async def test_a_supervised_exit_is_final_and_a_node_cannot_claim_one(
        client: httpx.AsyncClient) -> None:
    await _tree(client)
    for node in ("lead", "w1", "w2"):
        await _beat(client, node, "drained")
    await _beat(client, "w1a", "exited")             # its own claim: not taken
    assert (await client.get("/v1/plane/lead/stop-status")).json()["status"] == "unknown"
    # the parent's runner saw the process end
    r = await client.post("/v1/plane/w1/telemetry", json={"run_id": "r_exit", "events": [
        # plane telemetry: no schema_version, as the adapter sends it
        {"seq": 0, "node_id": "w1", "kind": "node_exited",
         "ts": "t", "causal_root": None, "gate": None, "verdict": None,
         "payload": {"child_node_id": "w1a", "returncode": 0, "observed_by": "runner"}}]})
    assert r.status_code == 202, r.text
    body = (await client.get("/v1/plane/lead/stop-status")).json()
    assert body["nodes"]["w1a"]["stop_phase"] == "exited" and body["status"] == "drained"


def test_an_exited_node_is_not_stale() -> None:
    assert subtree_stop_status({"a": ("exited", 10**6), "b": ("drained", 1.0)}, 30) == "drained"
