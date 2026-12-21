"""Plan PG10: the plane shows a program as its gateway reports it."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app

TOKEN = "master-secret-xyz"
PROGRAM = {
    "kind": "program", "org": "acme", "doc_id": "program/auth", "seq": 1, "issued_at": 1,
    "not_after": 2**40, "namespace": "program/auth", "scope": {"program": "auth"},
    "program": {"id": "auth", "feature": "SSO", "repo": "acme/app"},
    "route": {"route_id": "auth", "version": 1, "gates": [
        {"id": "api", "world": [{"kind": "tests_pass", "args": {"path": "server"}}]},
        {"id": "ship", "after": ["api"],
         "world": [{"kind": "approved_by", "args": {"who": "ada"}}]}]},
    "ceiling": {},
    "workstreams": {"api": {"paths": ["server/**"], "gates": ["api"],
                            "members": ["ada", "bob"], "fallback_member": "bob"}},
    "members": {"ada": {"operator": "ada", "workstreams": ["api"]},
                "bob": {"operator": "bob", "workstreams": ["api"]}}}


def env(body: dict) -> dict:
    return {"doc": {"body": body, "sigs": []}, "chain": []}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test",
                                 headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        yield c


async def test_pg10_the_program_view_shows_gates_legs_members_and_reviews(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    r = await c.post("/v1/programs/auth/report", json={
        "seq": PROGRAM["seq"], "integration_head": "abc", "reached": {"api": "abc"},
        "gates": {"api": {"reached": True, "saw": "api: exit 0; no test lost",
                          "verdict": "context_lag",
        "misread": ["The limit? Answered: 9. Expected: 10"], "more": "never shown"}, "x": 1},
        "legs": [{"workstream": "api", "member": "bob", "attempt": 2, "status": "live"}],
        "members": {"ada": {"state": "asleep", "capacity": "ada: 2 sessions",
                            "secret": "never shown"},
                    "bob": {"state": "working", "breaker": None}},
        "reviews": [{"author": "bob", "reviewer": "ada"}] * 2})
    assert r.status_code == 204, r.text
    v = (await c.get("/v1/programs/auth")).json()
    assert v["program"]["branch"] == "program/auth"
    assert [(g["id"], g["reached"], g["open"]) for g in v["gates"]] == \
        [("api", "abc", False), ("ship", None, True)]
    assert [g["seen"] for g in v["gates"]] == [
        {"reached": True, "saw": "api: exit 0; no test lost", "verdict": "context_lag",
        "misread": ["The limit? Answered: 9. Expected: 10"]}, None]
    assert v["workstreams"][0]["legs"][0]["attempt"] == 2
    ada = next(m for m in v["members"] if m["id"] == "ada")
    assert ada["state"] == "asleep" and "secret" not in ada
    assert next(m for m in v["members"] if m["id"] == "bob")["spend"] is None
    assert v["reviews"] == [{"author": "bob", "reviewer": "ada", "count": 2}]
    assert (await c.get("/v1/programs")).json()["programs"] == ["auth"]
    assert "@p/auth" not in (await c.get("/v1/swarms")).json()["swarms"]


async def test_pg10_a_program_only_moves_forward_and_names_itself(
        client: httpx.AsyncClient) -> None:
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 409
    assert (await c.post("/v1/programs/other", json=env(PROGRAM))).status_code == 409
    assert (await c.post("/v1/programs/nope/report", json={})).status_code == 404


async def test_stop_is_kept_for_the_machine_that_runs_the_program(client: httpx.AsyncClient):
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] is None
    assert (await c.post("/v1/programs/auth/stop")).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] > 0
    # a new Start (a new version, signed) runs again
    nxt = {**PROGRAM, "seq": 2}
    assert (await c.post("/v1/programs/auth", json=env(nxt))).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["stopped_at"] is None


async def test_a_new_version_starts_with_no_result_of_the_one_before(client: httpx.AsyncClient):
    """...and a late report of the old process, or a malformed one, changes nothing."""
    c = client
    assert (await c.post("/v1/programs/auth", json=env(PROGRAM))).status_code == 204
    done = {"seq": PROGRAM["seq"], "reached": {"api": "abc"}, "integration_head": "abc",
            "legs": [{"workstream": "api", "history": 5}]}
    assert (await c.post("/v1/programs/auth/report", json=done)).status_code == 204
    assert (await c.get("/v1/programs/auth")).json()["gates"][0]["reached"] == "abc"
    nxt = {**PROGRAM, "seq": PROGRAM["seq"] + 1}
    assert (await c.post("/v1/programs/auth", json=env(nxt))).status_code == 204
    assert (await c.post("/v1/programs/auth/report", json=done)).status_code >= 400
    v = (await c.get("/v1/programs/auth")).json()
    assert v["gates"][0]["reached"] is None and v["reported_ago"] is None
