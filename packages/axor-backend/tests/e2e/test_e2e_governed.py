"""The deepest integration: the proxy spawns a REAL axor-core governed node
(IntentLoop), uploads its adapter-fidelity trace to the backend, and keeps a
PlaneClient heartbeating — so the node shows up live on the plane and an operator
cascade-stop reaches it. Proxy + axor-core + backend, all real.
"""
from __future__ import annotations

import asyncio

import httpx
import pytest

pytestmark = pytest.mark.e2e


async def _nodes(http: httpx.AsyncClient) -> list[dict]:
    return (await http.get("/v1/plane/nodes")).json()


async def test_spawned_governed_node_goes_live_and_uploads_its_run(
    proxy_http: httpx.AsyncClient, http: httpx.AsyncClient,
) -> None:
    spawn = (await proxy_http.post("/axor/governed/spawn")).json()
    node_id, run_id = spawn["node_id"], spawn["run_id"]
    assert spawn["events"] >= 1
    # The governed session enforces per-value taint, so at least one egress denial.
    assert spawn["denials"] >= 1

    # Its adapter-fidelity trace was uploaded and is replayable.
    scrub = (await http.get(f"/v1/replay/{run_id}")).json()
    assert len(scrub["steps"]) >= 1

    # The PlaneClient heartbeats — the node appears live within a few seconds.
    for _ in range(40):
        if any(n["node_id"] == node_id for n in await _nodes(http)):
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"governed node {node_id} never became live on the plane")

    # An operator cascade-stop reaches the live node.
    out = (await http.post(f"/v1/plane/{node_id}/cascade-stop")).json()
    assert node_id in out["stopped"]


async def test_qa171_demo_node_applies_a_command_and_reports_it(
    proxy_http: httpx.AsyncClient, http: httpx.AsyncClient,
) -> None:
    node_id = (await proxy_http.post("/axor/governed/spawn")).json()["node_id"]
    for _ in range(40):
        if any(n["node_id"] == node_id for n in await _nodes(http)):
            break
        await asyncio.sleep(0.5)
    r = await http.post(f"/v1/plane/{node_id}/command",
                        json={"version": 1, "state": {"paused": True}})
    assert r.status_code == 202, r.text
    for _ in range(60):
        row = next(n for n in await _nodes(http) if n["node_id"] == node_id)
        if (row["reported"] or {}).get("applied_version") == 1:
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"node never applied v1: {row}")


async def test_a_cascade_stop_on_the_demo_trees_root_stops_its_children(
    proxy_http: httpx.AsyncClient, http: httpx.AsyncClient,
) -> None:
    """Cascade stop on the demo tree's orchestrator stopped only the
    orchestrator: its researcher and scraper kept running. They stop with it,
    as a real tree's nodes do, and say so in their heartbeat."""
    ids = (await proxy_http.post("/axor/governed/spawn-tree")).json()["nodes"]
    for _ in range(40):
        live = {n["node_id"] for n in await _nodes(http) if n["reported"]}
        if set(ids.values()) <= live:
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"demo tree {ids} never became live on the plane")

    r = await http.post(f"/v1/plane/{ids['orch']}/cascade-stop")
    assert r.status_code == 202, r.text
    for _ in range(60):
        level = {n["node_id"]: (n["reported"] or {}).get("level") for n in await _nodes(http)}
        if all(level.get(ids[role]) == "RESTRICTED" for role in ("orch", "research", "scraper")):
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"the cascade did not reach the demo tree's children: {level}")


async def test_the_demo_tree_is_listed_among_the_trees_as_the_demo(
    proxy_http: httpx.AsyncClient, http: httpx.AsyncClient,
) -> None:
    """The demo tree only uploaded its trace: #/trees said "no tree runs yet"
    beside it. It posts its snapshot like a tree run, named the demo, and the
    snapshot follows a stop."""
    spawn = (await proxy_http.post("/axor/governed/spawn-tree")).json()
    ids, tree_run = spawn["nodes"], spawn["tree_run"]

    async def listed() -> dict | None:
        trees = (await http.get("/v1/trees")).json()["trees"]
        return next((t for t in trees if t["tree_run"] == tree_run), None)

    for _ in range(40):
        if (row := await listed()) is not None:
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"demo tree {tree_run} never listed among the trees")
    assert row["demo"] is True and row["status"] == "running"
    assert sorted(row["members"]) == sorted(ids.values())

    for _ in range(40):
        if any(n["node_id"] == ids["orch"] and n["reported"] for n in await _nodes(http)):
            break
        await asyncio.sleep(0.5)
    r = await http.post(f"/v1/plane/{ids['orch']}/command",
                        json={"version": 1, "state": {"stopped": True}})
    assert r.status_code == 202, r.text
    for _ in range(40):
        if (await listed() or {}).get("status") == "stopped":
            break
        await asyncio.sleep(0.5)
    else:
        pytest.fail(f"the demo tree's snapshot did not follow the stop: {await listed()}")
