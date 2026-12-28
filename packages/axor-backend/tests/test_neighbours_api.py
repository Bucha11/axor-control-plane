"""A colleague's computer asked for in the console: who may say what, when."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.auth import required_scope
from axor_backend.routers import neighbours_api

Two = Callable[[str], None]
CODE = {"code": "axor.abc"}
URL = "/v1/neighbours"


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db", operator_keys={},
                     allow_unsigned=True, api_token="t")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers={"Authorization": "Bearer t"}) as c, \
            app.router.lifespan_context(app):
        yield c


@pytest.fixture
async def two(client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> Two:
    """ada and bob, each with a computer; ``at`` says whose request is next."""
    who = {"now": "ada"}

    async def owner(_request: Any) -> str:  # noqa: ANN401
        return who["now"]

    async def named(_request: Any, owner: str) -> str:  # noqa: ANN401
        return f"{owner}@acme.dev"

    for at in ("machines_api", "neighbours_api"):
        monkeypatch.setattr(f"axor_backend.routers.{at}._owner", owner)
    monkeypatch.setattr(neighbours_api, "person_of", named)
    for name in ("ada", "bob", "eve"):
        who["now"] = name
        got = await client.post("/v1/machines/heartbeat", json={
            "machine_id": f"h-{name}", "host": f"{name}-mac", "agents": ["codex"],
            "capabilities": ["neighbours"] if name != "eve" else []})
        assert got.status_code == 200
    who["now"] = "ada"
    return lambda name: who.update(now=name)


ASK = {"machine_id": "h-bob", "asker_machine": "h-ada", "repo": "Acme/api"}


async def test_the_console_carries_the_codes_between_the_two(
        client: httpx.AsyncClient, two: Two) -> None:
    rid = (await client.post(URL, json=ASK)).json()["id"]
    assert (await client.post(URL, json=ASK)).json()["id"] == rid        # pressed again
    [mine] = (await client.get(URL)).json()["asks"]
    assert (mine["side"], mine["who"], mine["host"], mine["state"]) == \
        ("from", "bob@acme.dev", "bob-mac", "asked")
    assert (await client.get("/v1/inbox")).json()["neighbours"] == []
    assert (await client.post(f"{URL}/{rid}/offer", json=CODE)).status_code == 403   # bob's to say
    two("eve")
    assert (await client.get(URL)).json()["asks"] == []
    assert (await client.get(f"{URL}/{rid}")).status_code == 404
    assert (await client.post(f"{URL}/{rid}/close", json={})).status_code == 404
    two("bob")
    inbox = (await client.get("/v1/inbox")).json()
    [waits] = inbox["neighbours"]
    assert (waits["who"], waits["name"], waits["repo"], inbox["waiting"]) == \
        ("ada@acme.dev", "bob", "acme/api", 1)
    assert "offer" not in waits
    for step, body, code in (("joined", {}, 409), ("nope", {}, 404), ("offer", {"code": "x"}, 400),
                             ("offer", CODE, 204), ("offer", CODE, 409)):
        assert (await client.post(f"{URL}/{rid}/{step}", json=body)).status_code == code
    two("ada")
    assert (await client.get("/v1/inbox")).json()["neighbours"][0]["state"] == "offered"
    assert (await client.get(f"{URL}/{rid}")).json()["offer"] == CODE["code"]
    got = await client.post(f"{URL}/{rid}/answer", json={**CODE, "name": "bob"})
    assert got.status_code == 204
    two("bob")
    assert (await client.post(f"{URL}/{rid}/again", json={"why": "your keys"})).status_code == 204
    assert (await client.get("/v1/inbox")).json()["neighbours"][0]["why"] == "your keys"
    assert (await client.post(f"{URL}/{rid}/joined", json={})).status_code == 204
    got = (await client.get(f"{URL}/{rid}")).json()
    assert (got["state"], got["offer"], got["answer"]) == ("joined", "", "")


async def test_what_cannot_be_asked(
        client: httpx.AsyncClient, two: Two) -> None:
    for more, code in (({"machine_id": "h-none"}, 404), ({"machine_id": "h-ada"}, 400),
                       ({"asker_machine": "h-bob"}, 403), ({"repo": "x"}, 400),
                       ({"machine_id": "h-eve"}, 409), ({"machine_id": 5}, 404)):
        assert (await client.post(URL, json={**ASK, **more})).status_code == code, more
    rid = (await client.post(URL, json=ASK)).json()["id"]
    assert (await client.post(f"{URL}/{rid}/close", json={})).status_code == 204     # taken back
    assert (await client.get(URL)).json()["asks"] == []


async def test_each_ends_it_on_their_own_computer(
        client: httpx.AsyncClient, two: Two) -> None:
    for at, name, code in (("h-bob", "ada", 403), ("h-ada", "Bob !", 400), ("h-ada", "bob", 200)):
        said = await client.post(f"{URL}/end", json={"machine_id": at, "name": name})
        assert said.status_code == code
    rid = said.json()["id"]
    got = (await client.get(f"{URL}/{rid}")).json()
    assert (got["state"], got["machine_id"], got["name"]) == ("ending", "h-ada", "bob")


async def test_a_machine_says_whose_computers_it_may_ask_and_the_plane_which_are_there(
        client: httpx.AsyncClient, two: Two) -> None:
    bob = {"name": "bob", "operator": "bob", "agents": 4, "runs": ["codex", "x"], "box": "a" * 64}
    far = {"name": "far", "operator": "eve", "agents": 1, "runs": [], "box": ""}
    await client.post("/v1/machines/heartbeat", json={
        "machine_id": "h-ada", "host": "ada-mac", "agents": [], "capabilities": ["neighbours"],
        "repos": [{"path": "/api", "label": "acme/api", "pieces_for": ["cleo"],
                   "neighbours": [bob, far, {"name": 5}, "x"]}]})
    said = {m["machine_id"]: m for m in (await client.get("/v1/machines")).json()["machines"]}
    [repo] = said["h-ada"]["repos"]
    assert repo["neighbours"] == [
        {"name": "bob", "operator": "bob", "agents": 4, "runs": ["codex"], "online": False},
        {"name": "far", "operator": "eve", "agents": 1, "runs": [], "online": None}]
    assert repo["pieces_for"] == ["cleo"] and said["h-bob"]["repos"] == []


def test_the_two_computers_say_their_steps_with_their_own_keys() -> None:
    assert required_scope("POST", URL) == required_scope("POST", f"{URL}/end") == "operate"
    steps = (*neighbours_api.STEPS, "close")
    assert {required_scope("POST", f"{URL}/ab/{s}") for s in steps} == {"ingest"}


async def test_a_person_is_known_by_name_once_they_opened_the_console(
        client: httpx.AsyncClient) -> None:
    from types import SimpleNamespace as Of

    def by(**p: str) -> Any:  # noqa: ANN401
        return Of(app=client._transport.app, state=Of(principal=Of(**p)))  # type: ignore[attr-defined]  # noqa: SLF001

    assert await neighbours_api.people(by(kind="key", user_id="", email="")) == {}
    ada = by(kind="user", user_id="u1", email="Ada@acme.dev")
    assert await neighbours_api.person_of(ada, "u1") == "ada@acme.dev"
    assert await neighbours_api.person_of(by(kind="master"), "u1") == "ada@acme.dev"
