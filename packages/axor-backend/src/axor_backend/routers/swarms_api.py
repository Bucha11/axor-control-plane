"""The hosted swarm controller's doors (swarms.py, plans M2, M3, M13).

* The operator's client posts the signed spec and narrowing commands
  (``operate``). The plane stores them as signed.
* A host reports on its own key (``ingest``) and reads the signed orders for
  it.
* The client's signer reads the pending orders and answers each one, signed
  or refused (``ingest``).
* The console reads a swarm (U5).

Every write runs one controller round, under one lock per swarm.
"""
from __future__ import annotations

import asyncio
import re
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import swarms as sw
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/swarms", tags=["swarms"])

GATE_MAX_BYTES = 64_000
_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


def _id(value: str, what: str) -> str:
    if not _ID.match(value):
        raise HTTPException(400, f"{what} must be a plain lowercase id")
    return value


def _lock(request: Request, swarm: str) -> asyncio.Lock:
    # one process serves the plane (deploy: one worker); per org and swarm
    locks = getattr(request.app.state, "swarm_locks", None)
    if locks is None:
        locks = request.app.state.swarm_locks = {}
    return locks.setdefault((current_org_id(), swarm), asyncio.Lock())


async def _change(request: Request, swarm: str, fn: Any, *, create: bool = False) -> Any:  # noqa: ANN401
    """Load, change, run a round, store — under the swarm's lock."""
    store = request.app.state.store
    async with _lock(request, swarm):
        doc = await store.get_swarm(swarm)
        if doc is None:
            if not create:
                raise HTTPException(404, "no such swarm")
            doc = sw.new_doc()
        now = time.time()
        try:
            out = fn(doc, now)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        sw.advance(doc, now)
        await store.put_swarm(swarm, doc, datetime.now(UTC).isoformat())
        return out


@router.get("")
async def list_swarms(request: Request) -> dict:
    return {"swarms": await request.app.state.store.list_swarms()}


@router.get("/{swarm}")
async def get_swarm(swarm: str, request: Request) -> dict:
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"))
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return {"swarm": swarm, **sw.view(doc, time.time())}


@router.post("/{swarm}/spec", status_code=204)
async def post_spec(swarm: str, body: dict, request: Request) -> None:
    why = await _change(request, _id(swarm, "swarm"),
                        lambda doc, _now: sw.take_spec(doc, swarm, body), create=True)
    if why:
        raise HTTPException(409, why)


@router.post("/{swarm}/ceiling", status_code=204)
async def post_ceiling(swarm: str, body: dict, request: Request) -> None:
    """The org ceiling (O2), as the org's admin signed it in axor Keys."""
    why = await _change(request, _id(swarm, "swarm"), lambda doc, _now: sw.take_ceiling(doc, body),
                        create=True)
    if why:
        raise HTTPException(409, why)


@router.post("/{swarm}/commands", status_code=204)
async def post_command(swarm: str, body: dict, request: Request) -> None:
    why = await _change(request, _id(swarm, "swarm"), lambda doc, _now: sw.take_command(doc, body))
    if why:
        raise HTTPException(409, why)


@router.post("/{swarm}/requests")
async def post_request(swarm: str, body: dict, request: Request) -> dict:
    """A spec or command the console composed, for axor Keys to sign."""
    rid = await _change(request, _id(swarm, "swarm"),
                        lambda doc, now: sw.ask(doc, swarm, body, now), create=True)
    return {"id": rid}


@router.post("/{swarm}/requests/{rid}/close", status_code=204)
async def close_request(swarm: str, rid: str, body: dict, request: Request) -> None:
    why = await _change(request, _id(swarm, "swarm"),
                        lambda doc, _now: sw.close(doc, rid, body.get("status")))
    if why:
        raise HTTPException(409, why)


@router.post("/{swarm}/hosts/{host}/report", status_code=204)
async def post_report(swarm: str, host: str, body: dict, request: Request) -> None:
    _id(host, "host")
    await _change(request, _id(swarm, "swarm"),
                  lambda doc, now: sw.report(doc, host, body, now))


@router.get("/{swarm}/orders")
async def signer_orders(swarm: str, request: Request) -> dict:
    """What waits for the client's signer (a read: rounds run on writes)."""
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"))
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return {"orders": sw.for_signer(doc)}


@router.get("/{swarm}/documents")
async def signed_documents(swarm: str, request: Request) -> dict:
    """The spec in force and its commands as signed, and the org's word with
    them: the client's signer takes them from here."""
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"))
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return sw.documents(doc)


@router.post("/{swarm}/orders/{n}/answer", status_code=204)
async def answer_order(swarm: str, n: int, body: dict, request: Request) -> None:
    why = await _change(request, _id(swarm, "swarm"),
                        lambda doc, now: sw.signed(doc, n, body, now))
    if why:
        raise HTTPException(409, why)


@router.post("/{swarm}/gates", status_code=204)
async def post_gate(swarm: str, body: dict, request: Request) -> None:
    """A gate runner's signed result, on its own key, for the console."""
    if int(request.headers.get("content-length") or 0) > GATE_MAX_BYTES:
        raise HTTPException(413, f"a gate result is at most {GATE_MAX_BYTES} bytes")
    why = await _change(request, _id(swarm, "swarm"), lambda doc, _now: sw.take_gate(doc, body))
    if why:
        raise HTTPException(409, why)


@router.get("/{swarm}/hosts/{host}/orders")
async def host_orders(swarm: str, host: str, request: Request, after: int = 0) -> dict:
    """The signed orders and fences for a host, after its cursor ``after``
    (each item's ``pub``)."""
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"))
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return {"orders": sw.for_host(doc, _id(host, "host"), after)}
