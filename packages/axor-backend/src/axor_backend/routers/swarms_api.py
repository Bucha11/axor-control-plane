"""The hosted swarm controller's doors (swarms.py, plans M2, M3, M13).

* The operator's client posts the signed spec and narrowing commands
  (``operate``). The plane stores them as signed, once they hold under their
  org's root; an owner or admin of the workspace may reset that.
* A host reports on its own key (``ingest``) and reads the signed orders for
  it. Another key does not report as it.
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
from axor_backend.auth import MASTER
from axor_backend.deps import PrincipalDep
from axor_backend.swarm_state import READ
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


async def _read(request: Request, swarm: str, *parts: str) -> dict:
    """A swarm to look at: of what lies in rows, only the ``parts`` named."""
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"), parts)
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return doc


def _refused(why: str | None) -> None:
    if why:
        raise HTTPException(409, why)


def _verify(request: Request) -> bool:
    """Off only on a development plane, which takes unsigned commands."""
    return not getattr(request.app.state, "allow_unsigned", False)


async def _change(request: Request, swarm: str, fn: Any, *, create: bool = False,  # noqa: ANN401
                  document: bool = False) -> Any:  # noqa: ANN401
    """Load, change, run a round, store — under the swarm's lock. With
    ``document``, ``fn`` returns why it was refused: a refused one makes no
    swarm."""
    store = request.app.state.store
    async with _lock(request, swarm):
        doc = await store.get_swarm(swarm)
        new = doc is None
        if doc is None:
            if not create:
                raise HTTPException(404, "no such swarm")
            doc = sw.new_doc()
        now = time.time()
        try:
            out = fn(doc, now)
        except sw.Taken:
            raise
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        if document and new:
            _refused(out)
        sw.advance(doc, now)
        await store.put_swarm(swarm, doc, datetime.now(UTC).isoformat())
        return out


@router.get("")
async def list_swarms(request: Request) -> dict:
    return {"swarms": await request.app.state.store.list_swarms()}


@router.get("/{swarm}")
async def get_swarm(swarm: str, request: Request) -> dict:
    doc = await _read(request, swarm, *READ)
    return {"swarm": swarm, **sw.view(doc, time.time())}


@router.post("/{swarm}/spec", status_code=204)
async def post_spec(swarm: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, now: sw.take_spec(doc, swarm, body, now,
                                                         verify=_verify(request)),
                           create=True, document=True))


@router.post("/{swarm}/ceiling", status_code=204)
async def post_ceiling(swarm: str, body: dict, request: Request) -> None:
    """The org ceiling (O2), as the org's admin signed it in axor Keys."""
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, now: sw.take_ceiling(doc, body, now,
                                                            verify=_verify(request)),
                           create=True, document=True))


@router.post("/{swarm}/route", status_code=204)
async def post_route(swarm: str, body: dict, request: Request) -> None:
    """A version of the swarm's checkpoints, as its owner signed it in axor Keys."""
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, now: sw.take_route(doc, body, now, verify=_verify(request))))


@router.post("/{swarm}/commands", status_code=204)
async def post_command(swarm: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, now: sw.take_command(doc, body, now,
                                                            verify=_verify(request))))


@router.post("/{swarm}/reset", status_code=204)
async def reset_swarm(swarm: str, request: Request, principal: PrincipalDep) -> None:
    """Forget what was signed under this name, and the org it is under."""
    from axor_backend import audit, permissions

    permissions.require_admin(principal)
    await _change(request, _id(swarm, "swarm"), lambda doc, _now: sw.reset(doc))
    await audit.record(request.app.state.store, request, "swarm_reset", swarm)


@router.post("/{swarm}/requests")
async def post_request(swarm: str, body: dict, request: Request) -> dict:
    """A spec or command the console composed, for axor Keys to sign."""
    rid = await _change(request, _id(swarm, "swarm"),
                        lambda doc, now: sw.ask(doc, swarm, body, now), create=True)
    return {"id": rid}


@router.post("/{swarm}/requests/{rid}/close", status_code=204)
async def close_request(swarm: str, rid: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.close(doc, rid, body.get("status"))))


@router.post("/{swarm}/hosts/{host}/report", status_code=204)
async def post_report(swarm: str, host: str, body: dict, request: Request) -> None:
    _id(host, "host")
    _id(swarm, "swarm")
    key = getattr(getattr(request.state, "principal", None), "key_id", "") or ""

    async def said(gone: str | None = None) -> None:
        await _change(request, swarm,
                      lambda doc, now: sw.report(doc, host, body, now, key, gone=gone))

    try:
        await said()
    except sw.Taken as exc:
        # connected again, its old key revoked: the name goes to the new one now
        store = request.app.state.store
        was = ((await _read(request, swarm))["hosts"].get(host) or {}).get("key") or ""
        if was in ("", MASTER) or await store.get_api_key(was) is not None:
            raise HTTPException(409, str(exc)) from None
        try:
            await said(gone=was)
        except sw.Taken as again:             # a third one took it meanwhile
            raise HTTPException(409, str(again)) from None


@router.get("/{swarm}/orders")
async def signer_orders(swarm: str, request: Request) -> dict:
    """What waits for the client's signer (a read: rounds run on writes)."""
    doc = await _read(request, swarm, "orders")
    return {"orders": sw.for_signer(doc), "spent": sw.spent(doc, time.time())}


@router.get("/{swarm}/documents")
async def signed_documents(swarm: str, request: Request) -> dict:
    """The spec in force and its commands as signed, and the org's word with
    them: the client's signer takes them from here."""
    doc = await _read(request, swarm)
    return sw.documents(doc)


@router.post("/{swarm}/orders/{n}/answer", status_code=204)
async def answer_order(swarm: str, n: int, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, now: sw.signed(doc, n, body, now)))


@router.post("/{swarm}/gates", status_code=204)
async def post_gate(swarm: str, body: dict, request: Request) -> None:
    """A gate runner's signed result, on its own key, for the console."""
    if int(request.headers.get("content-length") or 0) > GATE_MAX_BYTES:
        raise HTTPException(413, f"a gate result is at most {GATE_MAX_BYTES} bytes")
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.take_gate(doc, body)))


@router.get("/{swarm}/hosts/{host}/orders")
async def host_orders(swarm: str, host: str, request: Request, after: int = 0) -> dict:
    """The signed orders and fences for a host, after its cursor ``after``
    (each item's ``pub``)."""
    doc = await _read(request, swarm, "orders")
    return {"orders": sw.for_host(doc, _id(host, "host"), after),
            "spent": sw.spent(doc, time.time())}
