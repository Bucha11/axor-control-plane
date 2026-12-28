"""One computer's swarm asks another's, through the plane: neither opens a
port, and no VPN is needed (axor-wrap's relay.py).

    who asks       POST /v1/relay/{box}/ask      {eph, n, nonce, ct}  -> the same, answered
    who is asked   POST /v1/relay/{box}/take     {at, sig, wait}      -> {asks: [...]}
                   POST /v1/relay/{box}/answer   {at, sig, id, eph?, n, nonce, ct}

``box`` is the asked swarm's public key. The plane carries sealed messages: it
reads neither the question nor the answer, and what is inside is signed by the
swarms themselves. Two rules:

* **Only the swarm itself takes what is asked of it.** ``take`` and ``answer``
  are signed with the key the box is named by, over the time.
* **It stays in the workspace.** A box is reached with a key of the workspace
  whose computer keeps it open.

In memory, per process, like the remote sessions' relay (remote.py): nothing is
written down, and what waits is asked again by who waits for it.
"""
from __future__ import annotations

import asyncio
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/relay", tags=["relay"])

MOST = 2_000_000         # characters of one message
WAITING = 64             # questions at once, for one box
ANSWER_S = 25.0
TAKE_S = 25.0
AWAY_S = 45.0            # not asked for this long: that computer is not connected
CLOCK_S = 300
VERSION = "axor-relay-v1"
_BOX = re.compile(r"^[0-9a-f]{64}$")
_PARTS = ("eph", "nonce", "ct")


@dataclass
class _Box:
    seen: float = 0.0
    waiting: dict[str, dict[str, Any]] = field(default_factory=dict)      # not taken yet
    answers: dict[str, asyncio.Future] = field(default_factory=dict)
    wake: asyncio.Event = field(default_factory=asyncio.Event)


class Relay:
    def __init__(self, clock: Any = time.monotonic) -> None:  # noqa: ANN401
        self.boxes: dict[tuple[str, str], _Box] = {}
        self.clock = clock

    def online(self, org: str, box: str) -> bool:
        held = self.boxes.get((org, box))
        return held is not None and self.clock() - held.seen < AWAY_S

    async def ask(self, org: str, box: str, sealed: dict[str, Any],
                  wait: float = ANSWER_S) -> dict[str, Any]:
        if not self.online(org, box):
            raise HTTPException(404, "that computer is not connected now")
        held = self.boxes[org, box]
        if len(held.answers) >= WAITING:
            raise HTTPException(429, "too much is asked of that computer at once")
        name = secrets.token_hex(16)
        got = held.answers[name] = asyncio.get_running_loop().create_future()
        held.waiting[name] = sealed
        held.wake.set()
        try:
            return await asyncio.wait_for(got, wait)
        except TimeoutError:
            raise HTTPException(504, "that computer did not answer in time") from None
        finally:
            held.waiting.pop(name, None)
            held.answers.pop(name, None)

    async def take(self, org: str, box: str, wait: float) -> list[dict[str, Any]]:
        now = self.clock()
        for k in [k for k, b in self.boxes.items() if now - b.seen > 10 * AWAY_S and not b.answers]:
            del self.boxes[k]
        held = self.boxes.setdefault((org, box), _Box())
        held.seen = now
        if not held.waiting and wait > 0:
            held.wake.clear()
            try:
                await asyncio.wait_for(held.wake.wait(), wait)
            except TimeoutError:
                pass
            held.seen = self.clock()
        asks = [{"id": k, **v} for k, v in held.waiting.items()]
        held.waiting.clear()
        return asks

    def answer(self, org: str, box: str, name: str, sealed: dict[str, Any]) -> bool:
        """False: nobody waits for it any more."""
        held = self.boxes.get((org, box))
        got = held.answers.get(name) if held is not None else None
        if got is None or got.done():
            return False
        got.set_result(sealed)
        return True


def relay_of(request: Request) -> Relay:
    held = getattr(request.app.state, "relay", None)
    if held is None:
        held = request.app.state.relay = Relay()
    return held


async def _body(request: Request) -> dict[str, Any]:
    import json

    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MOST:
            raise HTTPException(413, f"a message is at most {MOST} bytes")
        chunks.append(chunk)
    try:
        body = json.loads(b"".join(chunks))
    except (ValueError, RecursionError) as exc:
        raise HTTPException(400, "the body is a JSON object") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "the body is a JSON object")
    return body


def _sealed(body: dict[str, Any]) -> dict[str, Any]:
    if not all(isinstance(body.get(k), str) for k in _PARTS) or body.get("n") not in (0, 1):
        raise HTTPException(400, "a message is sealed: eph, n, nonce, ct")
    return {k: body[k] for k in ("n", *_PARTS)}


def _name(box: str) -> str:
    if not _BOX.match(box):
        raise HTTPException(400, "a box is named by its public key")
    return box


def _its_own(box: str, body: dict[str, Any]) -> None:
    from axor_core.federation import org as fo

    at, sig = body.get("at"), body.get("sig")
    if not isinstance(at, int) or isinstance(at, bool) or not isinstance(sig, str) \
            or not fo.verify(_name(box), f"{VERSION}|{box}|{at}".encode(), sig):
        raise HTTPException(403, "only the swarm of this key takes what is asked of it")
    if abs(time.time() - at) > CLOCK_S:
        raise HTTPException(403, "this computer's clock is more than five minutes off: "
                                 "set it right")


@router.post("/{box}/ask")
async def ask(box: str, request: Request) -> dict:
    body = await _body(request)
    return await relay_of(request).ask(current_org_id(), _name(box), _sealed(body))


@router.post("/{box}/take")
async def take(box: str, request: Request) -> dict:
    body = await _body(request)
    _its_own(box, body)
    wait = body.get("wait")
    wait = min(max(float(wait), 0.0), TAKE_S) if isinstance(wait, int | float) else 0.0
    return {"asks": await relay_of(request).take(current_org_id(), box, wait)}


@router.post("/{box}/answer", status_code=204)
async def answer(box: str, request: Request) -> None:
    body = await _body(request)
    _its_own(box, body)
    sealed = _sealed({"eph": "", **body})
    if not relay_of(request).answer(current_org_id(), box, str(body.get("id")), sealed):
        raise HTTPException(404, "nobody waits for this answer any more")
