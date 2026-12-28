"""The person's own tools on their computers (docs/outside-tools-v0.1.md §12.1).

Each computer says in its heartbeat which of Orca, bb, T3 Code, Paseo, Vibe Kanban,
Symphony, Gas Town, Claude Squad, Gnomish and Legion it
has, and which command engines, with their versions, whether a version was
tested, the level of axor's guard there (§7), when it was last checked and what
of axor is connected (routers/machines_api keeps the last list).

    GET /v1/tools                          (read: as reading machines)
    GET /v1/tools/canary/{nonce}           (open: the page a tool check fetches)
    GET /v1/tools/canary/{nonce}/seen      (the machine's key: was it read?)

``GET /v1/tools`` gives, for each computer the caller may queue work on, its
tools and what the repositories' factory settings there ask of them
(``outside.level``, default ``contained``): a tool that repository takes work
from (``outside.from``) or hands work to (``engines``) at a lower level is
``low``, and the Inbox says so (routers/inbox_api, ``tools_low``). "Check
again" is a ``tool_check`` machine job; the last one of each tool is here.
"Add" and "Remove" (Settings) are ``tool_connect`` and ``tool_disconnect``
jobs, offered by a computer of the caller's own that runs them (``connects``);
the last one of each tool is here too (``last_change``), with its steps so far,
the level it left and what it asks (Orca: trust the plugin).

The canary is a page of a few words with its nonce. An agent of the tool is
asked to fetch it during ``axor-wrap tools check``: its mark must then be in the
journal. The plane remembers for an hour that it was read, in memory and per
nonce; the check asks ``/seen``. The plane starts nothing on a computer.
"""
from __future__ import annotations

import re
import time
from collections import OrderedDict
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse

from axor_backend import funnel
from axor_backend.routers.machines_api import (
    CHECK_RUNTIMES,
    LEVELS,
    ONLINE_SECONDS,
    TOOL_CHANGES,
    TOOLS,
    _owner,
    is_team,
    level_rank,
    may_use_runners,
)

router = APIRouter(prefix="/v1/tools", tags=["tools"])

# a repository's factory takes outside work at this level unless it says
# (factory settings outside.level)
DEFAULT_LEVEL = "contained"
_NONCE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
CANARY_KEEP_S = 3600.0
CANARY_MAX = 10_000
CANARY_PER_MIN = 30
TOOL_WORDS = {"orca": "Orca", "bb": "bb", "t3code": "T3 Code", "paseo": "Paseo",
              "vibekanban": "Vibe Kanban", "symphony": "Symphony", "gastown": "Gas Town",
              "claudesquad": "Claude Squad", "gnomish": "Gnomish", "legion": "Legion"}


def tool_words(name: str) -> str:
    return TOOL_WORDS.get(name, name)


def connect_command(name: str) -> str:
    """The one command that connects a tool, typed on that computer; a command
    engine is named in the factory settings instead."""
    return f"axor-wrap tools connect {name}" if name in TOOLS else ""


def _asks(repo: dict[str, Any]) -> tuple[str, set[str]] | None:
    """What a repository's factory asks of the tools there: the level, and
    the tools it takes work from or gives work to. None: no factory."""
    factory = repo.get("factory")
    settings = factory.get("settings") if isinstance(factory, dict) else None
    if not isinstance(settings, dict):
        return None
    outside = settings.get("outside") if isinstance(settings.get("outside"), dict) else {}
    level = outside.get("level") if outside.get("level") in LEVELS else DEFAULT_LEVEL
    used = {f for f in outside.get("from") or [] if isinstance(f, str)}
    engines = settings.get("engines") if isinstance(settings.get("engines"), dict) else {}
    used |= {name for name, e in engines.items() if isinstance(e, dict) and e.get("on") is True}
    return level, used


def wanted(machine: dict[str, Any], tool: str) -> list[dict[str, str]]:
    """The repositories on this machine whose factory uses the tool, and the
    level each asks for."""
    out = []
    for r in machine.get("repos") or []:
        asked = _asks(r)
        if asked and tool in asked[1]:
            out.append({"repo": str((r.get("factory") or {}).get("repo") or r.get("label")
                                    or r["path"]), "path": r["path"], "level": asked[0]})
    return out


def low_tools(machine: dict[str, Any]) -> list[dict[str, Any]]:
    """Its tools that hold less than a repository there asks: what the Inbox
    says, one line a tool."""
    out = []
    for t in machine.get("tools") or []:
        need = [w for w in wanted(machine, t["name"]) if level_rank(t["level"]) < level_rank(
            w["level"])]
        if need:
            out.append({"machine_id": machine["machine_id"],
                        "host": machine["host"] or machine["machine_id"],
                        "tool": t["name"], "name": tool_words(t["name"]), "level": t["level"],
                        "wants": max((w["level"] for w in need), key=level_rank),
                        "repos": [w["repo"] for w in need],
                        "connect": connect_command(t["name"]) if not t["connected"] else "",
                        "check": f"axor-wrap tools check {t['name']}"})
    return out


def _check_of(job: dict[str, Any]) -> dict[str, Any]:
    result = (job.get("progress") or {}).get("result")
    level = result.get("level") if isinstance(result, dict) else None
    return {"job_id": job["job_id"], "state": job["state"], "ts": job["updated_ts"],
            "level": level if level in LEVELS else None,
            "why": str((result or {}).get("why") or job.get("error") or "")[:300]
            if isinstance(result, dict) or job.get("error") else ""}


NOT_DONE = " — not done"


def note_steps(notes: Any) -> list[dict[str, Any]]:  # noqa: ANN401 - stored JSON
    """Steps as axor-wrap reports them while it works: its last notes, one a
    step, " — not done" after one that was not."""
    out = []
    for n in notes if isinstance(notes, list) else []:
        n = str(n)
        done = not n.endswith(NOT_DONE)
        what = (n if done else n[:-len(NOT_DONE)]).strip()
        if what:
            out.append({"what": what[:200], "done": done})
    return out


def _change_of(job: dict[str, Any]) -> dict[str, Any]:
    """The last Add or Remove of a tool: its steps so far, or what it ended with."""
    progress = job.get("progress") or {}
    result = progress.get("result") if isinstance(progress.get("result"), dict) else {}
    # a failed one names no steps of its own: those it said as it went
    steps = result.get("steps") or progress.get("steps") or note_steps(progress.get("notes"))
    out = {"job_id": job["job_id"], "kind": job["kind"], "state": job["state"],
           "ts": job["updated_ts"],
           "level": result.get("level") if result.get("level") in LEVELS else None,
           "steps": steps,
           "why": str(result.get("why") or job.get("error") or "")[:300]}
    if job["state"] == "running" and isinstance(progress.get("current"), str) \
            and progress["current"].strip():
        out["current"] = progress["current"].strip()[:200]
    if job["state"] == "done" and isinstance(result.get("ask"), dict):
        out["ask"] = result["ask"]
    return out


@router.get("")
async def tools(request: Request) -> dict:
    store = request.app.state.store
    owner = await _owner(request)
    runners = await may_use_runners(request)
    now = datetime.now(UTC).timestamp()
    out = []
    for m in await store.list_machines():
        if not (runners if is_team(m["owner"]) else m["owner"] == owner):
            continue
        if m["tools"] is None and "tool_check" not in (m["jobs"] or []):
            continue                                 # an axor-wrap that knows no tools
        checks: dict[str, dict[str, Any]] = {}
        changes: dict[str, dict[str, Any]] = {}
        for j in await store.list_machine_jobs(machine_id=m["machine_id"], limit=50):
            tool = (j.get("spec") or {}).get("tool")
            if not isinstance(tool, str):
                continue
            if j["kind"] == "tool_check" and tool not in checks:
                checks[tool] = _check_of(j)
            elif j["kind"] in TOOL_CHANGES and tool not in changes:
                changes[tool] = _change_of(j)
        seen = datetime.fromisoformat(m["last_seen"]).timestamp()
        out.append({
            "machine_id": m["machine_id"], "host": m["host"] or m["machine_id"],
            "online": now - seen <= ONLINE_SECONDS, "last_seen": m["last_seen"],
            "team": is_team(m["owner"]), "checks": "tool_check" in (m["jobs"] or []),
            # Add and Remove from here: the owner's own computer, one that runs them
            "connects": not is_team(m["owner"]) and all(
                k in (m["jobs"] or []) for k in TOOL_CHANGES),
            # the agents there a guard can go into (Orca's, bb's, T3 Code's and the like)
            "agents": [a for a in CHECK_RUNTIMES if a in (m["agents"] or [])],
            # its system as it says it ("linux", "darwin", "windows"; null: not said)
            "platform": m.get("platform"),
            "tools": [{**t, "connect": connect_command(t["name"]),
                       "wanted": wanted(m, t["name"]),
                       "low": any(level_rank(t["level"]) < level_rank(w["level"])
                                  for w in wanted(m, t["name"])),
                       "last_check": checks.get(t["name"]),
                       "last_change": changes.get(t["name"])}
                      for t in m["tools"] or []]})
    return {"machines": out, "known": list(TOOLS), "levels": list(LEVELS)}


def _canaries(request: Request) -> OrderedDict[str, dict[str, float]]:
    held = getattr(request.app.state, "tool_canaries", None)
    if held is None:
        held = request.app.state.tool_canaries = OrderedDict()
    cutoff = time.time() - CANARY_KEEP_S
    while held and (len(held) > CANARY_MAX or next(iter(held.values()))["first"] < cutoff):
        held.popitem(last=False)
    return held


def _nonce(nonce: str) -> str:
    if not _NONCE.match(nonce):
        raise HTTPException(404, "no such page")
    return nonce


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat()


@router.get("/canary/{nonce}", response_class=HTMLResponse)
async def canary(nonce: str, request: Request) -> HTMLResponse:
    """A page of a few words, for a tool check to fetch. Open: the agent that
    fetches it holds no credential of ours. Rate-limited like the funnel."""
    limit = getattr(request.app.state, "canary_limit", None)
    if limit is None:
        limit = request.app.state.canary_limit = funnel.RateLimit(CANARY_PER_MIN)
    forwarded = request.headers.get("x-forwarded-for", "")
    address = forwarded.split(",")[0].strip() or (request.client.host if request.client else "")
    if not limit.allow(address):
        raise HTTPException(429, "too many reads from this address")
    nonce = _nonce(nonce)
    held, now = _canaries(request), time.time()
    seen = held.get(nonce)
    if seen is None:
        held[nonce] = {"first": now, "last": now, "reads": 1}
    else:
        seen.update(last=now, reads=seen["reads"] + 1)
    return HTMLResponse(
        "<!doctype html><title>axor tool check</title>"
        f"<p>axor tool check <code>{nonce}</code>. Nothing to do here.</p>",
        headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex"})


@router.get("/canary/{nonce}/seen")
async def canary_seen(nonce: str, request: Request, machine_id: str | None = None) -> dict:
    """Whether the canary was read, and how often: the machine running the
    check asks it with its own key (the machine named, or one it reports for)."""
    nonce = _nonce(nonce)
    store = request.app.state.store
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind != "master":
        owner = await _owner(request)
        mine = [m for m in await store.list_machines()
                if m["owner"] == owner and (p.kind != "key" or m["key_id"] == p.key_id)]
        if machine_id is not None:
            mine = [m for m in mine if m["machine_id"] == machine_id]
        if not mine:
            raise HTTPException(404, "no such machine for this key — send a heartbeat first")
    seen = _canaries(request).get(nonce)
    if seen is None:
        return {"nonce": nonce, "seen": False, "reads": 0, "first_ts": None, "last_ts": None}
    return {"nonce": nonce, "seen": True, "reads": int(seen["reads"]),
            "first_ts": _iso(seen["first"]), "last_ts": _iso(seen["last"])}
