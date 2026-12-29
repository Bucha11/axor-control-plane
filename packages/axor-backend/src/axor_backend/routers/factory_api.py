"""The factory's boards: where each issue a laptop leads is (axor-wrap's
agents/factory), one board a repository.

* The laptop posts its board every minute; the answer is what the page asked
  since: a pause that holds, a stop of an issue or of one agent of its lead's
  tree with all below it (``prune``), repeated until the laptop says it ``acted``.
* The page reads the boards, pauses and asks.

Nothing here widens what the owner signed on the laptop: a pause, a stop and a
prune narrow it. To approve a plan, or let an issue that stopped go on, is a signing
request (swarms.ask, kind ``go``): the laptop shows and signs it.

Work from the person's own tools (docs/outside-tools-v0.1.md §3, §12.2) is on
the board beside the issues: an item with ``source: "work"``, its id
(``item``, ``w-…``) in place of an issue number, the tool it came ``from``,
the ``level`` of the guard it ran under, its ``asks`` (go, question, allow) and
how it is delivered. A lead's tree may hold engine leaves (``engine``, its
``level``, whether its tokens were ``counted``, ``paid`` by API). What does not
hold of these is left out; a report without them is as before. A stop or a
prune of an item is asked under its id; its go is a signing request too.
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

from axor_backend import programs
from axor_backend.routers.machines_api import LEVELS, tool_name
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/factory", tags=["factory"])

MAX_CHARS = 1_000_000
QUIET_S = 300.0                 # it posts every minute
ASKS_MAX = 50
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_NODE = re.compile(r"^[a-z][a-z0-9-]{0,79}$")
_KEEP = ("repo", "check", "settings", "off", "error", "held", "today", "days", "issues", "past",
         "sources")
# an item from the person's own tools (docs/outside-tools-v0.1.md §3.3)
ITEM = re.compile(r"^w-[a-z0-9]{4,32}$")
SOURCES = ("github", "work")
# who may submit (factory settings outside.from), or a name the settings give
FROM = ("orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad",
        "gnomish", "cli", "mcp", "acp")
ASK_KINDS = ("go", "question", "allow")
DELIVER = ("branch", "pr", "into")
PAID = ("api", "subscription")
_ASK_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,40}$")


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


def _key(item: dict[str, Any]) -> int | str | None:
    """How the page and the laptop name an item of the board: an issue by its
    number, work from outside by its id."""
    return item.get("item") if item.get("source") == "work" else item.get("issue")


def _node(n: Any) -> Any:  # noqa: ANN401 - a laptop's JSON
    """A node of a lead's tree; an engine leaf keeps what holds of its engine."""
    if not isinstance(n, dict):
        return n
    for k, ok in (("engine", tool_name(n.get("engine")) is not None),
                  ("level", n.get("level") in LEVELS),
                  ("counted", isinstance(n.get("counted"), bool)),
                  ("paid", n.get("paid") in PAID)):
        if k in n and not ok:
            del n[k]
    return n


def _item(i: Any) -> dict[str, Any] | None:  # noqa: ANN401 - a laptop's JSON, kept by _plain
    """An issue or an item from outside, as far as its new fields hold; None
    for an item from outside that names no id (nothing could address it)."""
    if not isinstance(i, dict):
        return None
    if "source" in i and i["source"] not in SOURCES:
        del i["source"]
    if i.get("source") == "work":
        if not isinstance(i.get("item"), str) or not ITEM.match(i["item"]):
            return None
        if not isinstance(i.get("issue"), int) or isinstance(i.get("issue"), bool):
            i["issue"] = 0
    elif "item" in i:
        del i["item"]
    for k, ok in (("from", isinstance(i.get("from"), str)
                   and (i["from"] in FROM or tool_name(i["from"]) is not None)),
                  ("level", i.get("level") in LEVELS),
                  ("outside", isinstance(i.get("outside"), bool)),
                  ("deliver", i.get("deliver") in DELIVER),
                  ("branch", isinstance(i.get("branch"), str))):
        if k in i and not ok:
            del i[k]
    if "asks" in i:
        asks = i["asks"] if isinstance(i["asks"], list) else []
        i["asks"] = [{"id": a["id"], "kind": a["kind"],
                      "text": a.get("text") if isinstance(a.get("text"), str) else "",
                      "by": a.get("by") if isinstance(a.get("by"), str) else ""}
                     for a in asks if isinstance(a, dict) and isinstance(a.get("id"), str)
                     and _ASK_ID.match(a["id"]) and a.get("kind") in ASK_KINDS][:20]
    if "route" in i:                             # a swarm's checkpoints (programs._route)
        i["route"] = programs.route_of(i["route"])
    if isinstance(i.get("tree"), list):
        i["tree"] = [_node(n) for n in i["tree"]]
    return i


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
    for k in ("issues", "past"):
        if isinstance(kept[k], list):
            kept[k] = [i for i in (_item(x) for x in kept[k]) if i is not None]
    for item in [*(kept["issues"] or []), *(kept["past"] or [])]:
        if isinstance(item, dict) and not str(item.get("pr") or "").startswith("https://"):
            item["pr"] = ""                      # it is a link on the page
    acted = body.get("acted") if isinstance(body.get("acted"), list) else []
    here = {_key(i) for i in kept["issues"] or [] if isinstance(i, dict)}
    async with _lock(request, board):
        doc = await request.app.state.store.get_swarm(_name(board)) or {}
        do = [d for d in doc.get("do") or [] if d["id"] not in acted and _key_of(d) in here]
        await _put(request, board, {**doc, "do": do, "board": kept, "at": time.time()})
    return {"paused": bool(doc.get("paused")), "do": do}


def _key_of(asked: dict[str, Any]) -> int | str | None:
    """What a stop or a prune is about: an item's id, else the issue's number."""
    return asked.get("item") or asked.get("issue")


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
async def ask(board: str, issue: str, body: dict, request: Request) -> None:
    """A stop of an issue (by its number) or of an item from outside (by its
    id), or a prune of one agent of its tree."""
    if issue.isdigit() and len(issue) <= 9:
        key: int | str = int(issue)
    elif ITEM.match(issue):
        key = issue
    else:
        raise HTTPException(400, "an issue is its number; work from your tools, its id (w-…)")
    act, node = body.get("act"), body.get("node")
    if act not in ("stop", "prune"):
        raise HTTPException(400, "act is stop or prune: a go is a request the computer signs")
    if act == "prune" and not (isinstance(node, str) and _NODE.match(node) and node != "root"):
        raise HTTPException(400, "prune names an agent of the issue's tree; stop ends it all")
    async with _lock(request, board):
        doc = await _held(request, board)
        here = next((i for i in doc["board"].get("issues") or []
                     if isinstance(i, dict) and _key(i) == key), None)
        if here is None:
            raise HTTPException(404, "that issue is not worked on")
        do = doc.get("do") or []
        if act == "prune":
            if node not in {n.get("id") for n in here.get("tree") or [] if isinstance(n, dict)}:
                raise HTTPException(404, "that agent is not in the issue's tree")
            if any(_key_of(d) == key and (d["act"] == "stop" or d.get("node") == node)
                   for d in do):
                return                           # asked already, or all of it ends anyway
            do = [*do, {**_named(key), "act": act, "node": node, "id": secrets.token_hex(8)}]
        else:
            do = [*(d for d in do if _key_of(d) != key),
                  {**_named(key), "act": act, "id": secrets.token_hex(8)}]
        await _put(request, board, {**doc, "do": do[-ASKS_MAX:]})


def _named(key: int | str) -> dict[str, Any]:
    """How an ask names what it is about, as the laptop reads it."""
    return {"item": key} if isinstance(key, str) else {"issue": key}
