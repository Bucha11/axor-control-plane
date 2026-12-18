"""A program's doors (programs.py, plan PG10).

* The owner's client posts the program as its owner signed it (``operate``).
* The owner's program gateway reports legs and members (``ingest``).
* The console reads a program.
"""
from __future__ import annotations

import asyncio
import re
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import programs as pr
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/programs", tags=["programs"])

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
        why = fn(doc, time.time())
        if why:
            raise HTTPException(409, why)
        await store.put_program(program, doc, datetime.now(UTC).isoformat())


@router.get("")
async def list_programs(request: Request) -> dict:
    return {"programs": await request.app.state.store.list_programs()}


@router.get("/{program}")
async def get_program(program: str, request: Request) -> dict:
    doc = await request.app.state.store.get_program(_id(program))
    if doc is None:
        raise HTTPException(404, "no such program")
    return pr.view(doc, time.time())


@router.post("/{program}", status_code=204)
async def post_program(program: str, body: dict, request: Request) -> None:
    await _change(request, _id(program),
                  lambda doc, _now: pr.take_program(doc, program, body), create=True)


@router.post("/{program}/report", status_code=204)
async def post_report(program: str, body: dict, request: Request) -> None:
    await _change(request, _id(program), lambda doc, now: pr.take_report(doc, body, now))


@router.post("/{program}/stop", status_code=204)
async def stop_program(program: str, request: Request) -> None:
    await _change(request, _id(program), pr.stop)
