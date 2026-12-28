"""One swarm's computer asks another's through the plane, sealed."""
from __future__ import annotations

import asyncio
import pathlib
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.auth import required_scope
from axor_backend.routers import relay_api
from axor_core.federation import org as fo
from axor_core.federation.signing import Ed25519Signer

SK, BOX = fo.new_key()
SEALED = {"eph": "e", "n": 0, "nonce": "x", "ct": "sealed"}


def its_own(box: str = BOX, sk: str = SK, at: int | None = None,
            **more: Any) -> dict:  # noqa: ANN401
    at = int(time.time()) if at is None else at
    sig = Ed25519Signer(bytes.fromhex(sk)).sign(f"axor-relay-v1|{box}|{at}".encode()).hex()
    return {"at": at, "sig": sig, **more}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db", operator_keys={},
                     allow_unsigned=True, api_token="t")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers={"Authorization": "Bearer t"}) as c, \
            app.router.lifespan_context(app):
        yield c


async def test_a_question_waits_for_its_answer(client: httpx.AsyncClient) -> None:
    url = f"/v1/relay/{BOX}"
    assert (await client.post(f"{url}/ask", json=SEALED)).status_code == 404    # nobody is there
    assert (await client.post(f"{url}/take", json=its_own(wait=0))).json() == {"asks": []}
    took = asyncio.create_task(client.post(f"{url}/take", json=its_own(wait=5)))
    await asyncio.sleep(0.05)
    asked = asyncio.create_task(client.post(f"{url}/ask", json={**SEALED, "more": "dropped"}))
    [ask] = (await took).json()["asks"]
    assert {k: ask[k] for k in SEALED} == SEALED and "more" not in ask
    back = {"n": 1, "nonce": "y", "ct": "answered"}
    said = its_own(id=ask["id"], **back)
    assert (await client.post(f"{url}/answer", json=said)).status_code == 204
    got = await asked
    assert got.status_code == 200 and {k: got.json()[k] for k in back} == back
    # given once
    assert (await client.post(f"{url}/answer", json=said)).status_code == 404


async def test_only_the_swarm_itself_takes_and_answers(client: httpx.AsyncClient) -> None:
    other = fo.new_key()[0]
    for body in ({}, its_own(sk=other), {**its_own(), "at": 1}, its_own(at=int(time.time()) - 900),
                 {**its_own(), "sig": "zz"}):
        assert (await client.post(f"/v1/relay/{BOX}/take", json=body)).status_code == 403
        assert (await client.post(f"/v1/relay/{BOX}/answer", json=body)).status_code == 403
    assert (await client.post("/v1/relay/nope/ask", json=SEALED)).status_code == 400


async def test_what_is_not_sealed_or_too_much_is_refused(client: httpx.AsyncClient,
                                                         monkeypatch: pytest.MonkeyPatch) -> None:
    url = f"/v1/relay/{BOX}"
    await client.post(f"{url}/take", json=its_own(wait=0))
    for body in ({}, {**SEALED, "n": 7}, {**SEALED, "ct": 5}, []):
        assert (await client.post(f"{url}/ask", json=body)).status_code == 400
    monkeypatch.setattr(relay_api, "MOST", 1000)
    assert (await client.post(f"{url}/ask", json={**SEALED, "ct": "x" * 2000})).status_code == 413


async def test_a_box_is_of_one_workspace_and_gone_when_its_computer_is() -> None:
    now = [0.0]
    r = relay_api.Relay(clock=lambda: now[0])
    await r.take("a", BOX, 0)
    assert r.online("a", BOX) and not r.online("b", BOX)
    with pytest.raises(relay_api.HTTPException) as e:
        await r.ask("b", BOX, SEALED, 0.01)
    assert e.value.status_code == 404
    with pytest.raises(relay_api.HTTPException) as e:
        await r.ask("a", BOX, SEALED, 0.01)
    held = r.boxes["a", BOX]
    assert e.value.status_code == 504 and not held.waiting and not held.answers
    waits = [asyncio.create_task(r.ask("a", BOX, SEALED, 0.2)) for _ in range(relay_api.WAITING)]
    await asyncio.sleep(0)
    with pytest.raises(relay_api.HTTPException) as e:
        await r.ask("a", BOX, SEALED, 0.01)
    assert e.value.status_code == 429
    await asyncio.gather(*waits, return_exceptions=True)
    now[0] += relay_api.AWAY_S
    assert not r.online("a", BOX)
    now[0] += 10 * relay_api.AWAY_S
    await r.take("a", "0" * 64, 0)
    assert ("a", BOX) not in r.boxes


def test_a_computer_s_own_key_may_ask_and_take() -> None:
    for what in ("ask", "take", "answer"):
        assert required_scope("POST", f"/v1/relay/{BOX}/{what}") == "ingest"
