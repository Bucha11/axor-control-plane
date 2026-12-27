"""A program's doors (programs.py, plan PG10).

* The owner's client posts the program as its owner signed it (``operate``);
  it is stored once it holds under its org's root. An owner or admin of the
  workspace may reset that.
* The owner's program gateway reports legs and members (``ingest``).
* The console reads a program.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import programs as pr
from axor_backend import push_text
from axor_backend.deps import PrincipalDep
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/programs", tags=["programs"])
log = logging.getLogger(__name__)
ROWS_MAX = 100                 # shown with what they do; the rest by name

_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,59}$")


def _id(value: str) -> str:
    if not _ID.match(value):
        raise HTTPException(400, "program must be a plain lowercase id")
    return value


async def _change(request: Request, program: str, fn: Any, *, create: bool = False) -> None:  # noqa: ANN401
    store = request.app.state.store
    locks = getattr(request.app.state, "program_locks", None)
    if locks is None:
        locks = request.app.state.program_locks = {}
    async with locks.setdefault((current_org_id(), program), asyncio.Lock()):
        doc = await store.get_program(program)
        if doc is None:
            if not create:
                raise HTTPException(404, "no such program")
            doc = pr.new_doc()
        was = pr.view(doc, time.time())
        why = fn(doc, time.time())
        if why:
            raise HTTPException(409, why)
        await store.put_program(program, doc, datetime.now(UTC).isoformat())
        now = pr.view(doc, time.time())
    said = pr.news(was, now)
    push = getattr(request.app.state, "push", None)
    if said and push is not None:
        from axor_backend.routers.machines_api import _owner

        try:                                 # the person whose computer reports
            owner = await _owner(request)
            if owner:
                await push.to_owner(owner, push_text.program(
                    said[0], program, str(now["program"]["feature"]), said[1]))
        except Exception:  # noqa: BLE001 - a phone that is away holds no report
            log.warning("a program's notice was not sent", exc_info=True)


@router.get("")
async def list_programs(request: Request) -> dict:
    store = request.app.state.store
    names = await store.list_programs()
    rows = []
    for name in names[:ROWS_MAX]:
        doc = await store.get_program(name)
        line = pr.row(pr.view(doc, time.time())) if doc is not None else None
        if line is not None:
            rows.append(line)
    return {"programs": names, "rows": rows}


@router.get("/{program}")
async def get_program(program: str, request: Request) -> dict:
    doc = await request.app.state.store.get_program(_id(program))
    if doc is None:
        raise HTTPException(404, "no such program")
    return pr.view(doc, time.time())


@router.post("/{program}", status_code=204)
async def post_program(program: str, body: dict, request: Request) -> None:
    verify = not getattr(request.app.state, "allow_unsigned", False)
    roots = await _roots(request, _id(program), body) if verify else []
    await _change(request, program,
                  lambda doc, now: pr.take_program(doc, program, body, now, verify=verify,
                                                   roots=roots), create=True)


async def _roots(request: Request, program: str, body: dict) -> list[dict]:
    """The org roots a new program may be under: its own swarm's, when it has
    one (a Start makes both); else none when it brings its own; else (an
    axor-wrap that does not send it) those of the workspace's swarms."""
    from axor_backend import signed_docs, swarms

    store, now = request.app.state.store, time.time()
    held = await store.get_swarm(program, ())
    own = swarms.trust_of(held, now) if held is not None else None
    if own is not None:
        return [own]
    if signed_docs.learn(None, body.get("org"), int(now)) is not None:
        return []
    roots: dict[str, dict] = {}
    for name in await store.list_swarms():
        doc = await store.get_swarm(name, ())
        got = swarms.trust_of(doc, now) if doc is not None else None
        if got is not None:
            roots.setdefault(got["pinned"], got)
    return list(roots.values())


@router.post("/{program}/reset", status_code=204)
async def reset_program(program: str, request: Request, principal: PrincipalDep) -> None:
    """Forget the program signed under this name, and the org it is under."""
    from axor_backend import audit, permissions

    permissions.require_admin(principal)
    await _change(request, _id(program), pr.reset)
    await audit.record(request.app.state.store, request, "program_reset", program)


@router.post("/{program}/report", status_code=204)
async def post_report(program: str, body: dict, request: Request) -> None:
    await _change(request, _id(program), lambda doc, now: pr.take_report(doc, body, now))


@router.post("/{program}/finish", status_code=204)
async def post_finish(program: str, body: dict, request: Request) -> None:
    """The owner's computer, on the way to main (axor-wrap program finish)."""
    await _change(request, _id(program), lambda doc, now: pr.take_finish(doc, body, now))


@router.post("/{program}/prune", status_code=204)
async def prune_program(program: str, body: dict, request: Request) -> None:
    """One agent its lead started ends, with all below it."""
    await _change(request, _id(program), lambda doc, _now: pr.prune(doc, body.get("node")))


@router.post("/{program}/stop", status_code=204)
async def stop_program(program: str, request: Request) -> None:
    await _change(request, _id(program), pr.stop)
