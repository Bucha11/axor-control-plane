"""What /v1/inbox asks of a person: decisions about the workspace's own agents —
not the product's examples or demo node, and no vouching while nothing checks
a signature."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.main import create_app

TOKEN = "inbox-master"
H = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
async def app(tmp_path: pathlib.Path):  # noqa: ANN201
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/i.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN)
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:  # noqa: ANN001
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers=H) as c:
        yield c


async def _report(c: httpx.AsyncClient, node: str) -> None:
    r = await c.post(f"/v1/plane/{node}/telemetry", json={
        "run_id": f"{node}-hb", "scenario": "live",
        "events": [{"seq": 0, "kind": "heartbeat",
                    "payload": {"applied_version": 0, "level": "NORMAL",
                                "budget_remaining": None}}]})
    assert r.status_code == 202, r.text


async def test_the_demo_nodes_incidents_wait_for_nobody(client, monkeypatch) -> None:  # noqa: ANN001
    from axor_backend.routers import inbox_api

    async def fake(store, limit):  # noqa: ANN001, ANN202 - what incidents() would find
        row = {"kind": "dangerous", "status": "new"}
        return [{**row, "id": "ev:a:0", "node_id": "governed-356493"},
                {**row, "id": "ev:b:0", "node_id": "orders-bot"}]

    monkeypatch.setattr(inbox_api.incidents, "incidents", fake)
    box = (await client.get("/v1/inbox")).json()
    assert [i["node_id"] for i in box["incidents"]["items"]] == ["orders-bot"]
    assert box["incidents"]["new"] == 1


async def test_keys_are_asked_to_be_vouched_for_only_once_something_checks_them(
        app, client) -> None:  # noqa: ANN001
    store = app.state.store
    from axor_backend.tenancy import PUBLIC_ORG, set_current_org

    set_current_org(PUBLIC_ORG)
    await store.add_operator_key("ada@acme.io#ab12", "ada@acme.io", "00" * 32, "iPhone",
                                 "2026-12-01T00:00:00Z")
    # nothing connected yet
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await _report(client, "governed-0a1b2c")   # the demo node checks nothing of ours
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await _report(client, "orders-bot")        # the workspace's own agent
    # alone in the workspace: nobody else could vouch, so nothing is asked
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await store.add_operator_key("bob@acme.io#cd34", "bob@acme.io", "11" * 32, "Mac · Chrome",
                                 "2026-12-02T00:00:00Z")
    keys = (await client.get("/v1/inbox")).json()["operator_keys"]
    assert sorted(k["label"] for k in keys) == ["Mac · Chrome", "iPhone"]
