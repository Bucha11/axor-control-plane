"""Remote sessions: a laptop's terminal agents, watched and driven from a phone.

    laptop (ingest)   POST /v1/remote/hosts/{machine}/up
                      GET  /v1/remote/hosts/{machine}/inbox?after=&wait=
    phone  (read)     GET  /v1/remote/hosts
                      GET  /v1/remote/feed?after=&wait=
                      GET  /v1/remote/hosts/{machine}/sessions/{session}
    phone  (operate)  POST /v1/remote/hosts/{machine}/send

The contract is docs/remote-sessions-protocol-v0.1.md; the cache is
:mod:`axor_backend.remote`. Two rules every route keeps:

* **A machine is its owner's.** The laptop must have sent a heartbeat
  (/v1/machines/heartbeat), which binds the machine id to its key's minter, and
  only that person reads or drives it — the rule machines_api keeps for jobs.
* **Only a person types into a terminal.** Input becomes keystrokes in a shell
  on someone's laptop, so ``send`` takes a signed-in user (or the master token
  of an open dev deployment), never an API key — personal keys carry
  ``operate`` too, and a laptop's key must not drive another laptop.
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.remote import RemoteHub
from axor_backend.routers.machines_api import _owner
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/remote", tags=["remote"])

MAX_FRAMES = 200
MAX_TEXT = 8000
MAX_EVENT_TEXT = 4000
MAX_SCREEN = 200_000
MAX_SESSIONS = 200
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_TERMINAL = re.compile(r"^[a-z0-9_]{1,40}$")
KEYS = frozenset({"esc", "enter", "shift_tab", "tab", "up", "down", "left", "right",
                  "ctrl_c", "backspace", "y", "n", *(str(i) for i in range(1, 10))})
AGENTS = ("claude-code", "codex")
STATUSES = ("working", "waiting", "permission", "ended", "unknown")
ROLES = ("user", "assistant", "tool", "tool_result")


def _hub(request: Request) -> RemoteHub:
    hub = getattr(request.app.state, "remote", None)
    if hub is None:
        hub = request.app.state.remote = RemoteHub()
    return hub


async def _who(request: Request) -> tuple[str, str]:
    return (current_org_id(), await _owner(request))


async def _own(request: Request, machine_id: str) -> tuple[str, str]:
    """(org, owner) when this caller owns the machine; 404 otherwise — the
    same answer for "not yours" and "no such", so ids are not probed."""
    if not _ID.match(machine_id):
        raise HTTPException(400, "machine id must be a plain id")
    who = await _who(request)
    machine = await request.app.state.store.get_machine(machine_id)
    if machine is None or machine["owner"] != who[1]:
        raise HTTPException(404, "no such machine for this account — start "
                                 "`axor-wrap host` on it first")
    return who


def _wait(raw: Any) -> float:  # noqa: ANN401 - query value
    try:
        return max(0.0, min(float(raw), 25.0))
    except (TypeError, ValueError):
        return 0.0


def _after(raw: Any) -> int:  # noqa: ANN401 - query value
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return 0


# ── laptop ───────────────────────────────────────────────────────────────────
def _str(value: Any, limit: int) -> str:  # noqa: ANN401
    return value[:limit] if isinstance(value, str) else ""


def _session(raw: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) \
            or not _ID.match(raw["id"]):
        raise HTTPException(400, "a session needs a plain `id`")
    color = raw.get("profile_color")
    return {
        "id": raw["id"],
        "agent": raw.get("agent") if raw.get("agent") in AGENTS else "claude-code",
        "session_id": _str(raw.get("session_id"), 128),
        "cwd": _str(raw.get("cwd"), 1000),
        "title": _str(raw.get("title"), 200),
        "profile": _str(raw.get("profile"), 80) or None,
        "profile_color": color if isinstance(color, str) and
        re.fullmatch(r"#[0-9a-fA-F]{3,8}", color) else None,
        "status": raw.get("status") if raw.get("status") in STATUSES else "unknown",
        "last_tool": _str(raw.get("last_tool"), 80),
        "terminal": _str(raw.get("terminal"), 40),
        "controllable": bool(raw.get("controllable")),
        "updated": _str(raw.get("updated"), 40),
    }


def _event(raw: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(raw, dict):
        raise HTTPException(400, "a chat event is an object")
    return {
        "id": _str(raw.get("id"), 160),
        "role": raw.get("role") if raw.get("role") in ROLES else "assistant",
        "text": _str(raw.get("text"), MAX_EVENT_TEXT),
        "tool": _str(raw.get("tool"), 80),
        "is_error": bool(raw.get("is_error")),
        "ts": _str(raw.get("ts"), 40),
    }


def _frame(raw: Any) -> dict[str, Any]:  # noqa: ANN401
    """A laptop frame, checked and cut to size: what the plane relays to a
    phone is what it understood, never the raw body."""
    if not isinstance(raw, dict):
        raise HTTPException(400, "a frame is an object")
    kind = raw.get("type")
    if kind == "sessions":
        sessions = raw.get("sessions")
        if not isinstance(sessions, list) or len(sessions) > MAX_SESSIONS:
            raise HTTPException(400, f"`sessions` is a list of at most {MAX_SESSIONS}")
        terminals = raw.get("terminals") or []
        if not isinstance(terminals, list):
            raise HTTPException(400, "`terminals` is a list of terminal names")
        return {"type": "sessions", "sessions": [_session(s) for s in sessions],
                "terminals": [t for t in terminals[:20]
                              if isinstance(t, str) and _TERMINAL.match(t)]}
    if kind in ("chat", "screen"):
        session = raw.get("session")
        if not isinstance(session, str) or not _ID.match(session):
            raise HTTPException(400, f"a {kind} frame names its `session`")
        if kind == "screen":
            return {"type": "screen", "session": session,
                    "text": _str(raw.get("text"), MAX_SCREEN)}
        events = raw.get("events")
        if not isinstance(events, list) or len(events) > 1000:
            raise HTTPException(400, "`events` is a list of at most 1000")
        return {"type": "chat", "session": session, "events": [_event(e) for e in events],
                "reset": bool(raw.get("reset"))}
    if kind == "result":
        ref = raw.get("ref")
        if not isinstance(ref, int):
            raise HTTPException(400, "a result frame carries the command's `ref` seq")
        return {"type": "result", "ref": ref, "ok": bool(raw.get("ok")),
                "error": _str(raw.get("error"), 500) or None}
    raise HTTPException(400, "frame type is one of sessions, chat, screen, result")


@router.post("/hosts/{machine_id}/up")
async def up(machine_id: str, body: dict, request: Request) -> dict:
    who = await _own(request, machine_id)
    frames = body.get("frames")
    if not isinstance(frames, list) or len(frames) > MAX_FRAMES:
        raise HTTPException(400, f"`frames` is a list of at most {MAX_FRAMES}")
    checked = [_frame(f) for f in frames]
    machine = await request.app.state.store.get_machine(machine_id)
    return {"accepted": _hub(request).up(who, machine_id, checked,
                                         host=str((machine or {}).get("host") or ""))}


@router.get("/hosts/{machine_id}/inbox")
async def inbox(machine_id: str, request: Request) -> dict:
    who = await _own(request, machine_id)
    q = request.query_params
    return await _hub(request).inbox(who, machine_id, _after(q.get("after")),
                                     _wait(q.get("wait")))


# ── phone ────────────────────────────────────────────────────────────────────
@router.get("/hosts")
async def hosts(request: Request) -> dict:
    who = await _who(request)
    store = request.app.state.store
    hub = _hub(request)
    # A machine that heartbeats but has not started `host` yet is still shown
    # (offline, no sessions), so the phone can say what to run.
    for m in await store.list_machines():
        if m["owner"] == who[1]:
            hub.register(who, m["machine_id"], host=str(m.get("host") or ""))
    return {"hosts": hub.hosts(who)}


@router.get("/feed")
async def feed(request: Request) -> dict:
    who = await _who(request)
    q = request.query_params
    return await _hub(request).feed(who, _after(q.get("after")), _wait(q.get("wait")))


@router.get("/hosts/{machine_id}/sessions/{session_id}")
async def session(machine_id: str, session_id: str, request: Request) -> dict:
    who = await _own(request, machine_id)
    found = _hub(request).session(who, machine_id, session_id)
    if found is None:
        raise HTTPException(404, "no such session on this machine")
    return found


def _command(body: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(body, dict):
        raise HTTPException(400, "a command is an object")
    kind = body.get("type")
    if kind == "spawn":
        agent = body.get("agent")
        if agent not in AGENTS:
            raise HTTPException(400, f"agent is one of {', '.join(AGENTS)}")
        cwd = body.get("cwd")
        if not isinstance(cwd, str) or not cwd.strip() or len(cwd) > 1000:
            raise HTTPException(400, "cwd is the folder to start in")
        prompt = body.get("prompt") or ""
        if not isinstance(prompt, str) or len(prompt) > MAX_TEXT:
            raise HTTPException(400, f"prompt is at most {MAX_TEXT} characters")
        profile = body.get("profile")
        if profile is not None and (not isinstance(profile, str) or len(profile) > 80):
            raise HTTPException(400, "profile is a profile name or null")
        terminal = body.get("terminal")
        if terminal is not None and (not isinstance(terminal, str)
                                     or not _TERMINAL.match(terminal)):
            raise HTTPException(400, "terminal is a terminal name the host offered, or null")
        return {"type": "spawn", "agent": agent, "cwd": cwd, "prompt": prompt,
                "profile": profile or None, "terminal": terminal or None}
    session = body.get("session")
    if not isinstance(session, str) or not _ID.match(session):
        raise HTTPException(400, "the command names its `session`")
    if kind == "text":
        text = body.get("text")
        if not isinstance(text, str) or not text.strip():
            raise HTTPException(400, "text is the message to type")
        if len(text) > MAX_TEXT:
            raise HTTPException(400, f"text is at most {MAX_TEXT} characters")
        return {"type": "text", "session": session, "text": text,
                "submit": body.get("submit", True) is not False}
    if kind == "keys":
        keys = body.get("keys")
        if not isinstance(keys, list) or not keys or len(keys) > 20 \
                or not all(isinstance(k, str) and k in KEYS for k in keys):
            raise HTTPException(400, f"keys are up to 20 of: {', '.join(sorted(KEYS))}")
        return {"type": "keys", "session": session, "keys": keys}
    if kind == "screen":
        return {"type": "screen", "session": session, "watch": bool(body.get("watch"))}
    raise HTTPException(400, "command type is one of text, keys, screen, spawn")


@router.post("/hosts/{machine_id}/send", status_code=202)
async def send(machine_id: str, body: dict, request: Request) -> dict:
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "only a signed-in person types into a terminal — "
                                 "not an API key")
    who = await _own(request, machine_id)
    command = _command(body)
    hub = _hub(request)
    if command["type"] != "spawn":
        target = hub.session_of(who, machine_id, command["session"])
        if target is None:
            raise HTTPException(404, "no such session on this machine")
        if not target["controllable"]:
            raise HTTPException(409, "this session is read-only from here: it does not "
                                     "run in a terminal axor-wrap host can type into")
    seq = hub.send(who, machine_id, command)
    if command["type"] != "screen":
        from axor_backend import audit

        # the fact, never the text: what was typed stays between phone and laptop
        await audit.record(request.app.state.store, request, "remote_input", machine_id,
                           session=command.get("session", ""), kind=command["type"])
    return {"seq": seq}
