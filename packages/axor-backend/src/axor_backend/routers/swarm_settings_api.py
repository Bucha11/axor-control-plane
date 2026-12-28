"""What a new swarm of a person's starts with: for every repository (""), or
for one of them. The console fills New swarm in with it.

    GET /v1/swarm-settings                       {settings: {repo: {spec, check}}}
    PUT /v1/swarm-settings  {repo, spec, check}
    PUT /v1/swarm-settings  {repo, spec: null}   that repository has none any more

Nothing here is authority: each start is shown on the computer that signs it.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import swarms as sw
from axor_backend.routers.machines_api import _owner

router = APIRouter(prefix="/v1/swarm-settings", tags=["swarms"])

MOST = 200
SIZE = 64_000


async def _key(request: Request) -> str:
    return f"swarm_settings:{await _owner(request)}"


@router.get("")
async def read(request: Request) -> dict:
    held = await request.app.state.store.get_setting(await _key(request))
    return {"settings": held if isinstance(held, dict) else {}}


@router.put("", status_code=204)
async def write(body: dict, request: Request) -> None:
    spec, check = body.get("spec"), body.get("check") or ""
    try:
        repo = sw._repo(body).lower() if body.get("repo") else ""
        kept = None if spec is None else {"spec": sw.lanes_of(spec), "check": check}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    if not isinstance(check, str) or len(check) > 1000 or (check and not repo):
        raise HTTPException(400, "a check is a command of at most 1000 characters, "
                                 "of one repository")
    if len(json.dumps(kept)) > SIZE:
        raise HTTPException(413, f"a swarm's settings are at most {SIZE} bytes")

    def change(held: Any) -> dict[str, Any]:  # noqa: ANN401
        was = {k: v for k, v in (held if isinstance(held, dict) else {}).items() if k != repo}
        if kept is None:
            return was
        if len(was) >= MOST:
            raise HTTPException(409, f"settings are kept for {MOST} repositories at most")
        return {**was, repo: {**kept, "at": datetime.now(UTC).isoformat()}}

    await request.app.state.store.mutate_setting(await _key(request), change)
