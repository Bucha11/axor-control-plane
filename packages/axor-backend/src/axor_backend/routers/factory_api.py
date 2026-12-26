"""The factory's boards: where each issue a laptop leads is (axor-wrap's
agents/factory), one board a repository.

* The laptop posts its board every minute; the answer is what the page asked
  since: a pause that holds, a stop of an issue or of one agent of its lead's
  tree with all below it (``prune``), repeated until the laptop says it ``acted``.
* The page reads the boards, pauses and asks.

Nothing here widens what the owner signed on the laptop: a pause, a stop and a
prune narrow it. To approve a plan, or let an issue that stopped go on, is a signing
request (swarms.ask, kind ``go``): the laptop shows and signs it.
"""
from __future__ import annotations

import asyncio
import json
import re
import secrets
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/factory", tags=["factory"])

MAX_CHARS = 1_000_000
QUIET_S = 300.0                 # it posts every minute
ASKS_MAX = 50
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_NODE = re.compile(r"^[a-z][a-z0-9-]{0,79}$")
_KEEP = ("repo", "check", "settings", "off", "error", "held", "today", "days", "issues", "past",
         "sources")


def _lock(request: Request, board: str) -> asyncio.Lock:
    locks = getattr(request.app.state, "factory_locks", None)
    if locks is None:
        locks = request.app.state.factory_locks = {}
    return locks.setdefault((current_org_id(), board), asyncio.Lock())


def _name(board: str) -> str:
    if not _ID.match(board):
        raise HTTPException(400, "a board is a plain lowercase id")
    return f"@f/{board}"


async def _put(request: Request, board: str, doc: dict[str, Any]) -> None:
    await request.app.state.store.put_swarm(_name(board), doc, datetime.now(UTC).isoformat())


def _plain(value: Any, depth: int = 0) -> Any:  # noqa: ANN401 - a laptop's JSON
    """As it came, cut to a size: strings, lists, nesting."""
    if isinstance(value, str):
        return value[:2000]
    if isinstance(value, bool) or value is None or isinstance(value, int | float):
        return value
    if depth > 7:
        return None
    if isinstance(value, list):
        return [_plain(v, depth + 1) for v in value[:200]]
    if isinstance(value, dict):
        return {str(k)[:200]: _plain(v, depth + 1) for k, v in list(value.items())[:200]}
    return None


@router.get("")
async def boards(request: Request) -> dict:
    now = time.time()
    return {"boards": [{"id": name, **doc["board"], "paused": bool(doc.get("paused")),
                        "asked": doc.get("do") or [], "ago": round(now - doc["at"]),
                        "quiet": now - doc["at"] > QUIET_S}
                       for name, doc in await request.app.state.store.list_factories()
                       if isinstance(doc.get("board"), dict)]}


@router.post("/{board}/report")
async def post_board(board: str, body: dict, request: Request) -> dict:
    size = len(json.dumps(body, ensure_ascii=False))
    if not isinstance(body.get("repo"), str) or size > MAX_CHARS:
        raise HTTPException(400, f"a board names its repository, in at most {MAX_CHARS} characters")
    kept = {k: _plain(body.get(k)) for k in _KEEP}
    for item in [*(kept["issues"] or []), *(kept["past"] or [])]:
        if isinstance(item, dict) and not str(item.get("pr") or "").startswith("https://"):
            item["pr"] = ""                      # it is a link on the page
    acted = body.get("acted") if isinstance(body.get("acted"), list) else []
    here = {i.get("issue") for i in kept["issues"] or [] if isinstance(i, dict)}
    async with _lock(request, board):
        doc = await request.app.state.store.get_swarm(_name(board)) or {}
        do = [d for d in doc.get("do") or [] if d["id"] not in acted and d["issue"] in here]
        await _put(request, board, {**doc, "do": do, "board": kept, "at": time.time()})
    return {"paused": bool(doc.get("paused")), "do": do}


async def _held(request: Request, board: str) -> dict[str, Any]:
    doc = await request.app.state.store.get_swarm(_name(board))
    if doc is None or "board" not in doc:
        raise HTTPException(404, "no such board")
    return doc


@router.post("/{board}/pause", status_code=204)
async def pause(board: str, body: dict, request: Request) -> None:
    """No new work and no new round begins; what runs goes on."""
    if not isinstance(body.get("paused"), bool):
        raise HTTPException(400, "paused is true or false")
    async with _lock(request, board):
        await _put(request, board, {**await _held(request, board), "paused": body["paused"]})


@router.post("/{board}/issues/{issue}", status_code=204)
async def ask(board: str, issue: int, body: dict, request: Request) -> None:
    act, node = body.get("act"), body.get("node")
    if act not in ("stop", "prune"):
        raise HTTPException(400, "act is stop or prune: a go is a request the computer signs")
    if act == "prune" and not (isinstance(node, str) and _NODE.match(node) and node != "root"):
        raise HTTPException(400, "prune names an agent of the issue's tree; stop ends it all")
    async with _lock(request, board):
        doc = await _held(request, board)
        here = next((i for i in doc["board"].get("issues") or [] if i.get("issue") == issue), None)
        if here is None:
            raise HTTPException(404, "that issue is not worked on")
        do = doc.get("do") or []
        if act == "prune":
            if node not in {n.get("id") for n in here.get("tree") or [] if isinstance(n, dict)}:
                raise HTTPException(404, "that agent is not in the issue's tree")
            if any(d["issue"] == issue and (d["act"] == "stop" or d.get("node") == node)
                   for d in do):
                return                           # asked already, or all of it ends anyway
            do = [*do, {"issue": issue, "act": act, "node": node,
                        "id": secrets.token_hex(8)}]
        else:
            do = [*(d for d in do if d["issue"] != issue),
                  {"issue": issue, "act": act, "id": secrets.token_hex(8)}]
        await _put(request, board, {**doc, "do": do[-ASKS_MAX:]})
