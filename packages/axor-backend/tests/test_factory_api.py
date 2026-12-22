"""The factory's boards: a laptop posts where its issues are and hears, once,
what the page asked."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app

BOARD = {
    "repo": "acme/app", "check": "pytest -q", "settings": {"mode": "auto"}, "held": "", "today": 5,
    "issues": [{"issue": 7, "title": "Fix login", "stage": "working", "pr": "javascript:x",
                "log": [{"at": 1, "what": "ci", "why": "x" * 9000}]}], "past": [], "sources": []}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db", operator_keys={},
                     allow_unsigned=True, api_token="t")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers={"Authorization": "Bearer t"}) as c, \
            app.router.lifespan_context(app):
        yield c


async def test_a_board_is_kept_and_asks_are_heard_once(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/factory/acme-app-1234"
    assert (await c.get("/v1/factory")).json() == {"boards": []}
    assert (await c.post(f"{url}/report", json=BOARD)).json() == {"paused": False, "do": []}
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert (b["id"], b["repo"], b["today"], b["quiet"]) == ("acme-app-1234", "acme/app", 5, False)
    assert b["issues"][0]["pr"] == "" and len(b["issues"][0]["log"][0]["why"]) == 2000
    assert (await c.post(f"{url}/pause", json={"paused": True})).status_code == 204
    assert (await c.post(f"{url}/issues/7", json={"act": "stop"})).status_code == 204
    assert (await c.post(f"{url}/issues/7", json={"act": "again"})).status_code == 204
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert b["paused"] and b["asked"] == [{"issue": 7, "act": "again"}]
    for do in ([{"issue": 7, "act": "again"}], []):
        got = await c.post(f"{url}/report", json=BOARD)
        assert got.json() == {"paused": True, "do": do}
    assert (await c.get("/v1/swarms")).json()["swarms"] == []          # a board is no swarm


async def test_what_does_not_hold_is_refused(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/factory/acme-app-1234"
    assert (await c.post(f"{url}/report", json={**BOARD, "repo": None})).status_code == 400
    assert (await c.post("/v1/factory/A%20b/report", json=BOARD)).status_code == 400
    assert (await c.post(f"{url}/pause", json={"paused": True})).status_code == 404
    await c.post(f"{url}/report", json=BOARD)
    assert (await c.post(f"{url}/pause", json={"paused": "x"})).status_code == 400
    assert (await c.post(f"{url}/issues/7", json={"act": "merge"})).status_code == 400
    assert (await c.post(f"{url}/issues/8", json={"act": "stop"})).status_code == 404
