"""The factory's boards: a laptop posts where its issues are and hears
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


async def test_a_board_is_kept_and_asks_are_said_until_done(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/factory/acme-app-1234"
    assert (await c.get("/v1/factory")).json() == {"boards": []}
    assert (await c.post(f"{url}/report", json=BOARD)).json() == {"paused": False, "do": []}
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert (b["id"], b["repo"], b["today"], b["quiet"]) == ("acme-app-1234", "acme/app", 5, False)
    assert b["issues"][0]["pr"] == "" and len(b["issues"][0]["log"][0]["why"]) == 2000
    assert (await c.post(f"{url}/pause", json={"paused": True})).status_code == 204
    assert (await c.post(f"{url}/issues/7", json={"act": "stop"})).status_code == 204
    # what starts work is no ask of the page's: it is signed
    assert (await c.post(f"{url}/issues/7", json={"act": "again"})).status_code == 400
    [b] = (await c.get("/v1/factory")).json()["boards"]
    [asked] = b["asked"]
    assert b["paused"] and (asked["issue"], asked["act"]) == (7, "stop")
    # said again until the laptop did it, or the issue is gone from its board
    for more, do in (({}, [asked]), ({}, [asked]), ({"acted": [asked["id"]]}, []), ({}, [])):
        got = await c.post(f"{url}/report", json={**BOARD, **more})
        assert got.json() == {"paused": True, "do": do}
    await c.post(f"{url}/issues/7", json={"act": "stop"})
    got = await c.post(f"{url}/report", json={**BOARD, "issues": []})
    assert got.json() == {"paused": True, "do": []}
    assert (await c.get("/v1/swarms")).json()["swarms"] == []          # a board is no swarm


TREE = [{"id": "root", "parent": "", "state": "running"},
        {"id": "api", "parent": "root", "state": "running"},
        {"id": "api--db", "parent": "api", "state": "running"}]


async def test_one_agent_of_a_lead_s_tree_is_stopped_and_only_one_that_is_there(
        client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/factory/acme-app-1234"
    board = {**BOARD, "issues": [{**BOARD["issues"][0], "tree": TREE}]}
    await c.post(f"{url}/report", json=board)

    async def ask(act: str, node: str | None = None) -> int:
        return (await c.post(f"{url}/issues/7", json={"act": act, "node": node})).status_code

    for node, code in (("api--db", 204), ("api--db", 204), ("api", 204), ("root", 400),
                       ("../x", 400), (None, 400), ("web", 404)):
        assert await ask("prune", node) == code, node
    do = (await c.post(f"{url}/report", json=board)).json()["do"]      # each once, none lost
    assert [(d["act"], d["node"]) for d in do] == [("prune", "api--db"), ("prune", "api")]
    [b] = (await c.get("/v1/factory")).json()["boards"]
    assert b["issues"][0]["tree"] == TREE
    assert await ask("stop") == 204             # the whole issue: nothing else is left to ask
    assert await ask("prune", "api") == 204
    do = (await c.post(f"{url}/report", json=board)).json()["do"]
    assert [d["act"] for d in do] == ["stop"]


async def test_what_does_not_hold_is_refused(client: httpx.AsyncClient) -> None:
    c, url = client, "/v1/factory/acme-app-1234"
    assert (await c.post(f"{url}/report", json={**BOARD, "repo": None})).status_code == 400
    assert (await c.post("/v1/factory/A%20b/report", json=BOARD)).status_code == 400
    assert (await c.post(f"{url}/pause", json={"paused": True})).status_code == 404
    await c.post(f"{url}/report", json=BOARD)
    assert (await c.post(f"{url}/pause", json={"paused": "x"})).status_code == 400
    assert (await c.post(f"{url}/issues/7", json={"act": "merge"})).status_code == 400
    assert (await c.post(f"{url}/issues/8", json={"act": "stop"})).status_code == 404


def test_the_checks_a_laptop_found_are_offered() -> None:
    from axor_backend.routers.machines_api import _checks

    one = {"run": "pytest -q", "note": "its own Python"}
    assert _checks([one, {"run": ""}, {"note": "x"}, 5]) == [one]
    assert _checks("make") == []
