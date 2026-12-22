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
import logging
import re
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import push_text
from axor_backend import swarms as sw
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/swarms", tags=["swarms"])

log = logging.getLogger(__name__)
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


async def _read(request: Request, swarm: str) -> dict:
    doc = await request.app.state.store.get_swarm(_id(swarm, "swarm"))
    if doc is None:
        raise HTTPException(404, "no such swarm")
    return doc


def _refused(why: str | None) -> None:
    if why:
        raise HTTPException(409, why)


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
    """The swarms by name; ``waiting``: the Starts not signed yet, so not a program."""
    store = request.app.state.store
    names, waiting = await store.list_swarms(), []
    for name in sorted(set(names) - set(await store.list_programs()))[:100]:
        start = sw.start_waiting(await store.get_swarm(name) or {})
        if start is not None:
            waiting.append({"id": name, **start})
    return {"swarms": names, "waiting": waiting}


@router.get("/{swarm}")
async def get_swarm(swarm: str, request: Request) -> dict:
    doc = await _read(request, swarm)
    return {"swarm": swarm, **sw.view(doc, time.time())}


@router.post("/{swarm}/spec", status_code=204)
async def post_spec(swarm: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.take_spec(doc, swarm, body), create=True))


@router.post("/{swarm}/ceiling", status_code=204)
async def post_ceiling(swarm: str, body: dict, request: Request) -> None:
    """The org ceiling (O2), as the org's admin signed it in axor Keys."""
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.take_ceiling(doc, body), create=True))


@router.post("/{swarm}/commands", status_code=204)
async def post_command(swarm: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.take_command(doc, body)))


@router.post("/{swarm}/requests")
async def post_request(swarm: str, body: dict, request: Request) -> dict:
    """A spec or command the console composed, for axor Keys to sign."""
    def ask(doc: dict, now: float) -> tuple[bool, str]:
        return sw.start_waiting(doc) is None, sw.ask(doc, swarm, body, now)

    first, rid = await _change(request, _id(swarm, "swarm"), ask, create=True)
    push = getattr(request.app.state, "push", None)
    if push is not None and first and body.get("kind") == "launch" and body.get("issue"):
        from axor_backend.routers.machines_api import _owner

        try:                                 # the person whose computer found the issue
            owner = await _owner(request)
            if owner:
                await push.to_owner(owner, push_text.issue(
                    swarm, str(body["program"]["repo"]), body["issue"]))
        except Exception:  # noqa: BLE001 - a phone that is away holds no request
            log.warning("an issue's notice was not sent", exc_info=True)
    return {"id": rid}


@router.post("/{swarm}/requests/{rid}/close", status_code=204)
async def close_request(swarm: str, rid: str, body: dict, request: Request) -> None:
    _refused(await _change(request, _id(swarm, "swarm"),
                           lambda doc, _now: sw.close(doc, rid, body.get("status"))))


@router.post("/{swarm}/hosts/{host}/report", status_code=204)
async def post_report(swarm: str, host: str, body: dict, request: Request) -> None:
    _id(host, "host")
    await _change(request, _id(swarm, "swarm"),
                  lambda doc, now: sw.report(doc, host, body, now))


@router.get("/{swarm}/orders")
async def signer_orders(swarm: str, request: Request) -> dict:
    """What waits for the client's signer (a read: rounds run on writes)."""
    doc = await _read(request, swarm)
    return {"orders": sw.for_signer(doc)}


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
    doc = await _read(request, swarm)
    return {"orders": sw.for_host(doc, _id(host, "host"), after)}
