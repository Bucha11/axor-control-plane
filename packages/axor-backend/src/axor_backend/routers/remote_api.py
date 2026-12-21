"""Remote sessions: a laptop's terminal agents, watched and driven from a phone.

    laptop (ingest)   POST /v1/remote/hosts/{machine}/up
                      GET  /v1/remote/hosts/{machine}/inbox?after=&wait=
    phone  (read)     GET  /v1/remote/hosts
                      GET  /v1/remote/feed?after=&wait=
                      GET  /v1/remote/hosts/{machine}/sessions/{session}
                      POST /v1/remote/hosts/{machine}/seen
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

import json
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import push_text
from axor_backend.remote import BODY_BYTES, PAIRING_TTL, PairCodes, Pairings, RemoteHub
from axor_backend.routers.machines_api import _ACCOUNT, _owner, is_team, new_folder_name
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/remote", tags=["remote"])

MAX_FRAMES = 200
MAX_TEXT = 8000
MAX_EVENT_TEXT = 4000
MAX_SCREEN = 200_000
MAX_SESSIONS = 200
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_WHEN = re.compile(r"^\d{4}-\d\d-\d\dT[0-9:.+Z-]{5,29}$")
_TERMINAL = re.compile(r"^[a-z0-9_]{1,40}$")
_DEVICE = re.compile(r"^d-[0-9a-f]{16}$")
_B64 = re.compile(r"^[A-Za-z0-9_-]*$")
MAX_SEALED = 1_500_000           # base64 of a sealed frame: a screen, a long chat
MAX_DEVICES = 20
KEYS = frozenset({"esc", "enter", "shift_tab", "tab", "up", "down", "left", "right",
                  "ctrl_c", "backspace", "page_up", "page_down", "y", "n",
                  *(str(i) for i in range(1, 10))})
AGENTS = ("claude-code", "codex", "qwen-code")
# done: a turn ended, nothing asked; asks / permission: the agent asks its person
STATUSES = ("working", "done", "asks", "permission", "ended", "unknown")
# why a session cannot be typed into, as the laptop says it (axor-wrap 0.5.18)
UNREACHABLE = ("wsl_interop",)
WSL_INTEROP = "WSL can't reach Windows — run wsl --shutdown on the laptop, then Resume"
ROLES = ("user", "assistant", "tool", "tool_result")
# what a laptop reports doing for a paired device, in an `audit` frame
AUDITED_ACTS = ("commit", "pr", "git_identity", "branch", "pull")
# what a laptop reports doing to a session's agent for a paired device with
# control, in a `control` frame: the device's sealed command authorized it on
# the laptop, with no operator key — the plane only records the outcome
CONTROL_ACTS = ("allow_once", "pause", "resume", "stop", "cap", "uncap")
HELD_STATES = {"pause": "paused", "resume": "running", "stop": "stopped"}
_NODE = re.compile(r"^[A-Za-z0-9_.:@-]{1,200}$")
# the browser's allow is good this long (routers/asks_api); the laptop's too
DEVICE_ALLOW_MINUTES = 15


def _pairings(request: Request) -> Pairings:
    p = getattr(request.app.state, "remote_pairings", None)
    if p is None:
        p = request.app.state.remote_pairings = Pairings()
    return p


def _codes(request: Request) -> PairCodes:
    c = getattr(request.app.state, "remote_pair_codes", None)
    if c is None:
        c = request.app.state.remote_pair_codes = PairCodes()
    return c


def _sealed(raw: dict, side: str) -> dict[str, Any]:
    """A sealed frame's envelope, checked; its content the plane cannot read."""
    who = raw.get(side)
    n, nonce, ct = raw.get("n"), raw.get("nonce"), raw.get("ct")
    if not isinstance(who, str) or not _DEVICE.match(who):
        raise HTTPException(400, f"a sealed frame names its device in `{side}`")
    if not isinstance(n, int) or isinstance(n, bool) or n <= 0:
        raise HTTPException(400, "a sealed frame carries a positive counter `n`")
    if not isinstance(nonce, str) or len(nonce) != 16 or not _B64.match(nonce):
        raise HTTPException(400, "`nonce` is 12 bytes, base64url")
    if not isinstance(ct, str) or not ct or len(ct) > MAX_SEALED or not _B64.match(ct):
        raise HTTPException(400, f"`ct` is base64url, at most {MAX_SEALED} characters")
    return {"type": "sealed", side: who, "n": n, "nonce": nonce, "ct": ct}


def _hub(request: Request) -> RemoteHub:
    hub = getattr(request.app.state, "remote", None)
    if hub is None:
        hub = request.app.state.remote = RemoteHub()
    return hub


async def _who(request: Request) -> tuple[str, str]:
    owner = await _owner(request)
    p = getattr(request.state, "principal", None)
    if not owner and p is not None and p.kind != "master":
        # "" is the master token's owner, and every admin-minted key's too (an
        # agent's ingest key among them): such a key is nobody's laptop
        raise HTTPException(403, "this key belongs to no person — remote sessions take "
                                 "a personal key or a signed-in person")
    return (current_org_id(), owner)


async def _own(request: Request, machine_id: str) -> tuple[str, str]:
    """(org, owner) when this caller owns the machine; 404 otherwise — the
    same answer for "not yours" and "no such", so ids are not probed."""
    if not _ID.match(machine_id):
        raise HTTPException(400, "machine id must be a plain id")
    who = await _who(request)
    machine = await request.app.state.store.get_machine(machine_id)
    if machine is not None and is_team(machine["owner"]) and await _chats(request):
        return who
    p = getattr(request.state, "principal", None)
    if machine is None or machine["owner"] != who[1] or (
            # every runner's key is the team's: one never speaks for another
            is_team(who[1]) and p is not None and p.key_id != machine["key_id"]):
        # said on a phone that scans a laptop's code: most often the laptop
        # was connected with a key from another workspace
        raise HTTPException(404, "no such machine for this account in this workspace — "
                                 "if the laptop was connected with a key from another "
                                 "workspace, reconnect it here (Connect)")
    return who


async def _body(request: Request) -> dict:
    """The JSON object posted, read no further than BODY_BYTES: a bigger body
    is refused before the relay holds it."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > BODY_BYTES:
        raise HTTPException(413, f"a request here is at most {BODY_BYTES} bytes")
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > BODY_BYTES:
            raise HTTPException(413, f"a request here is at most {BODY_BYTES} bytes")
        chunks.append(chunk)
    try:
        body = json.loads(b"".join(chunks))
    except ValueError as exc:
        raise HTTPException(400, "the body is a JSON object") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "the body is a JSON object")
    return body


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
        # its folder is the machine's home: New session does not offer it
        "home_folder": bool(raw.get("home_folder")),
        "profile": _str(raw.get("profile"), 80) or None,
        "profile_color": color if isinstance(color, str) and
        re.fullmatch(r"#[0-9a-fA-F]{3,8}", color) else None,
        # the machine's account it runs under (machines_api: accounts), or null
        "account": raw["account"] if isinstance(raw.get("account"), str)
        and _ACCOUNT.match(raw["account"]) else None,
        "status": raw.get("status") if raw.get("status") in STATUSES else "unknown",
        # what it really talks to: another provider's name (axor-wrap's
        # presets) and the model its transcript names
        "provider": _str(raw.get("provider"), 40),
        "model": _str(raw.get("model"), 128),
        # the provider's id and its region: the session's data-residency label
        "provider_id": raw["provider_id"] if isinstance(raw.get("provider_id"), str)
        and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,31}", raw["provider_id"]) else "",
        "region": raw.get("region") if raw.get("region") in ("cn", "global", "local") else "",
        "last_tool": _str(raw.get("last_tool"), 80),
        "terminal": _str(raw.get("terminal"), 40),
        "controllable": bool(raw.get("controllable")),
        # why it cannot be typed into, when the laptop knows: "wsl_interop" —
        # WSL cannot reach Windows (its interop is broken) to drive WezTerm
        "unreachable": raw["unreachable"] if raw.get("unreachable") in UNREACHABLE else "",
        # what tells it from another session in the same folder: its pane's
        # title or its first prompt (axor-wrap host), and when it started
        "topic": _str(raw.get("topic"), 120),
        "started": _str(raw.get("started"), 40),
        "updated": _str(raw.get("updated"), 40),
        # when it last finished a task (a turn of work that ended), "" never
        "finished": _str(raw.get("finished"), 40),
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
    if kind == "sealed":
        return _sealed(raw, "to")
    if kind == "devices":
        devices = raw.get("devices")
        if not isinstance(devices, list) or len(devices) > MAX_DEVICES:
            raise HTTPException(400, f"`devices` is a list of at most {MAX_DEVICES}")
        clean = []
        for d in devices:
            if not isinstance(d, dict) or not isinstance(d.get("id"), str) \
                    or not _DEVICE.match(d["id"]):
                raise HTTPException(400, "a device has an `id` like d-<16 hex>")
            clean.append({"id": d["id"], "label": _str(d.get("label"), 60),
                          "rights": d.get("rights") if d.get("rights") in ("view", "control")
                          else "view",
                          "allow_spawn": bool(d.get("allow_spawn")),
                          "kind": _str(d.get("kind"), 20) or "browser"})
        return {"type": "devices", "devices": clean, "sealed": bool(raw.get("sealed"))}
    if kind == "audit":
        # an act a paired device asked of the laptop (a commit, a pull request):
        # its name and outcome, for the audit log — the content stays sealed
        device = raw.get("device")
        if raw.get("act") not in AUDITED_ACTS or not isinstance(raw.get("ok"), bool) \
                or not isinstance(device, str) or not _DEVICE.match(device):
            raise HTTPException(400, f"an audit frame is {{act: {' | '.join(AUDITED_ACTS)}, "
                                     "ok: bool, device}")
        return {"type": "audit", "act": raw["act"], "ok": raw["ok"], "device": device}
    if kind == "control":
        device, node, ask, cap = raw.get("device"), raw.get("node"), raw.get("ask"), raw.get("cap")
        if raw.get("act") not in CONTROL_ACTS or not isinstance(device, str) \
                or not _DEVICE.match(device) or not isinstance(node, str) \
                or not _NODE.match(node) \
                or not (ask is None or (isinstance(ask, int) and not isinstance(ask, bool))) \
                or not (cap is None or (isinstance(cap, int) and not isinstance(cap, bool))):
            raise HTTPException(400, f"a control frame is {{act: {' | '.join(CONTROL_ACTS)}, "
                                     "node, device, label, ask?, cap?}")
        return {"type": "control", "act": raw["act"], "node": node, "device": device,
                "label": _str(raw.get("label"), 60) or device, "ask": ask, "cap": cap}
    if kind == "result":
        ref = raw.get("ref")
        if not isinstance(ref, int):
            raise HTTPException(400, "a result frame carries the command's `ref` seq")
        return {"type": "result", "ref": ref, "ok": bool(raw.get("ok")),
                "error": _str(raw.get("error"), 500) or None}
    raise HTTPException(400, "frame type is one of sessions, chat, screen, result, "
                             "sealed, devices, audit, control")


async def _own_laptop(request: Request, machine_id: str) -> tuple[str, str]:
    """A machine devices are paired with: a person's. A team runner's people
    are the workspace's permission, never a pairing that would outlive it."""
    who = await _own(request, machine_id)
    machine = await request.app.state.store.get_machine(machine_id)
    if machine is not None and is_team(machine["owner"]):
        raise HTTPException(404, "nothing is paired with a team runner — whoever may use the "
                                 "runners chats with it")
    return who


async def _chats(request: Request) -> bool:
    """Whether this caller chats with the team's runners: a signed-in person
    the workspace lets use them."""
    from axor_backend.routers.machines_api import may_use_runners

    p = getattr(request.state, "principal", None)
    return p is not None and p.kind == "user" and bool(p.user_id) and bool(p.email) \
        and await may_use_runners(request)


async def tell_runners(request: Request) -> None:
    """Someone's device was added: each runner asks again at once, not at its
    next heartbeat."""
    for m in await request.app.state.store.list_machines():
        if is_team(m["owner"]):
            _hub(request).send((current_org_id(), m["owner"]), m["machine_id"],
                               {"type": "people"})


async def _viewers(request: Request, machine: dict[str, Any] | None) -> list[tuple[str, str]]:
    """Who else sees what this machine reports: those who chat with a runner."""
    from axor_backend.routers.runners_api import chatters

    return [(current_org_id(), u) for u in await chatters(request.app.state.store, machine)]


def forget_machines(request: Request, user_ids: list[str], machine_ids: list[str]) -> None:
    """These people chat with these runners no more."""
    for user in user_ids:
        for machine_id in machine_ids:
            _hub(request).forget((current_org_id(), user), machine_id)


@router.post("/hosts/{machine_id}/up")
async def up(machine_id: str, request: Request) -> dict:
    body = await _body(request)
    who = await _own(request, machine_id)
    frames = body.get("frames")
    if not isinstance(frames, list) or len(frames) > MAX_FRAMES:
        raise HTTPException(400, f"`frames` is a list of at most {MAX_FRAMES}")
    checked = [_frame(f) for f in frames]
    acts = [f for f in checked if f["type"] == "audit"]
    controls = [f for f in checked if f["type"] == "control"]
    checked = [f for f in checked if f["type"] not in ("audit", "control")]
    store = request.app.state.store
    machine = await store.get_machine(machine_id) or {}
    # Whether it encrypts is the machine's word, kept with its record: a
    # plaintext frame says "in the clear" until it has said "sealed"; from then
    # on nothing comes in the clear, so a key that is not the laptop's cannot
    # turn a sealed machine back.
    was = machine.get("sealed")
    says = {f["sealed"] for f in checked if f["type"] == "devices"}
    clear = any(f["type"] in ("sessions", "chat", "screen") for f in checked)
    if was and (False in says or clear):
        raise HTTPException(409, "this machine encrypts for its paired devices — it "
                                 "does not report in the clear again")
    now = True if True in says else (False if was is None and (says or clear) else was)
    if now != was:
        await store.set_machine_sealed(machine_id, now)
    hub = _hub(request)
    accepted = hub.up(who, machine_id, checked, host=str(machine.get("host") or ""))
    for viewer in await _viewers(request, machine or None):
        hub.up(viewer, machine_id, checked, host=str(machine.get("host") or ""))
    if acts:
        from axor_backend import audit

        for act in acts:
            # written by the laptop's key: who asked is the sealed send's own row
            await audit.record(store, request, f"remote_{act['act']}", machine_id,
                               device=act["device"], ok=act["ok"])
    # the laptop's person, by the email their personal key carries
    email = str(getattr(getattr(request.state, "principal", None), "email", None) or "")
    for control in controls:
        await _control(request, store, machine_id, email, control)
    return {"accepted": accepted + len(acts) + len(controls), "boot": hub.boot}


async def _control(request: Request, store: Any, machine_id: str, email: str,  # noqa: ANN401
                   c: dict[str, Any]) -> None:
    """What the laptop did for a paired device with control — an allow once,
    a pause, a stop, a calls limit — kept so the Inbox, Agents and the audit
    say it: the ask answered, the session held. Only a node of the machine's
    own person (or one that names nobody); the plane cannot make the laptop
    do any of it, so a false record changes what is shown, never the agent."""
    from datetime import UTC, datetime, timedelta

    from axor_backend import audit
    from axor_backend.routers.pair_api import wake

    profile = (await store.node_kinds()).get(c["node"])
    developer = str((profile or {}).get("developer") or "").lower()
    if profile is None or ("@" in developer and developer != email.lower()):
        return
    now = datetime.now(UTC)
    by = f"{c['label']} (paired device)"
    said = {"via": "paired_device", "device": c["device"], "device_label": c["label"],
            "machine": machine_id}
    ask = await store.ask(c["ask"]) if c["ask"] is not None else None
    if ask is not None and ask["node_id"] != c["node"]:
        ask = None
    if c["act"] == "allow_once":
        if ask is not None:
            expires = (now + timedelta(minutes=DEVICE_ALLOW_MINUTES)).isoformat()
            await store.answer_ask(ask["id"], "allowed", by, now.isoformat(), expires_ts=expires)
        await audit.record(store, request, "allow_once", c["node"], who=by,
                           **({"ask": ask["id"], "rule": ask["rule"],
                               "call": audit.first_words(ask["detail"])} if ask else {}),
                           signed=False, **said)
    else:
        held = dict(profile.get("held") or {})
        if c["act"] in HELD_STATES:
            held["state"] = HELD_STATES[c["act"]]
        else:
            held["cap"] = c["cap"] if c["act"] == "cap" else None
        held.update(by=c["label"], device=c["device"], ts=now.isoformat())
        await store.set_node_held(c["node"], held)
        act = {"cap": "budget", "uncap": "budget"}.get(c["act"], c["act"])
        await audit.record(store, request, act, c["node"], who=by,
                           **({"calls": c["cap"]} if act == "budget" else {}), **said)
        if c["act"] == "pause" and ask is not None:
            await audit.record(store, request, "ask_paused", c["node"], who=by, ask=ask["id"],
                               call=audit.first_words(ask["detail"]), **said)
    wake(request, c["node"])


@router.get("/hosts/{machine_id}/inbox")
async def inbox(machine_id: str, request: Request) -> dict:
    who = await _own(request, machine_id)
    q = request.query_params
    hub = _hub(request)
    viewers = await _viewers(request, await request.app.state.store.get_machine(machine_id))
    for viewer in viewers:
        hub.touch(viewer, machine_id)
    got = await hub.inbox(who, machine_id, _after(q.get("after")), _wait(q.get("wait")))
    for viewer in viewers:
        hub.touch(viewer, machine_id)
    return got


# ── phone ────────────────────────────────────────────────────────────────────
@router.get("/hosts")
async def hosts(request: Request) -> dict:
    who = await _who(request)
    store = request.app.state.store
    hub = _hub(request)
    # A machine that heartbeats but has not started `host` yet is still shown
    # (offline, no sessions), so the phone can say what to run.
    chats = await _chats(request)
    runners = set()
    for m in await store.list_machines():
        team = is_team(m["owner"]) and m["owner"] != who[1]
        if team and not chats:
            hub.forget(who, m["machine_id"])     # they may no longer use the runners
        elif team or m["owner"] == who[1]:
            hub.register(who, m["machine_id"], host=str(m.get("host") or ""),
                         sealed=m.get("sealed"))
            if team:
                runners.add(m["machine_id"])
                hub.copy_state((who[0], m["owner"]), who, m["machine_id"])
    seen = await store.seen_sessions(who[1])
    from axor_backend.routers.runners_api import SEAL_KEYS

    keys = (await store.get_setting(SEAL_KEYS) or {}) if runners else {}
    return {"hosts": [{**h, "seen": seen.get(h["machine_id"], {}),
                       # a team runner: nothing to pair, its key is the one an admin sees
                       **({"runner": True, "host_pub": keys.get(h["machine_id"])}
                          if h["machine_id"] in runners else {})} for h in hub.hosts(who)]}


@router.post("/hosts/{machine_id}/seen")
async def seen(machine_id: str, body: dict, request: Request) -> dict:
    """Its owner opened a session's chat: what it ``finished`` so far is seen,
    on every device of theirs — the others hear it on the feed."""
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "a person reads a session, not an API key")
    who = await _own(request, machine_id)
    session_id, finished = body.get("session"), body.get("finished")
    if not isinstance(session_id, str) or not _ID.match(session_id):
        raise HTTPException(400, "session is a session id")
    if not isinstance(finished, str) or not _WHEN.match(finished):
        raise HTTPException(400, "finished is the session's own ISO time")
    if await request.app.state.store.see_session(who[1], machine_id, session_id, finished):
        _hub(request).tell(who, machine_id,
                           {"type": "seen", "session": session_id, "finished": finished})
    return {"ok": True}


@router.get("/feed")
async def feed(request: Request) -> dict:
    who = await _who(request)
    q = request.query_params
    device = q.get("device")
    if device is not None and not _DEVICE.match(device):
        raise HTTPException(400, "device is a device id like d-<16 hex>")
    return await _hub(request).feed(who, _after(q.get("after")), _wait(q.get("wait")), device)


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
        cwd, folder = body.get("cwd"), body.get("new_folder")
        if folder not in (None, ""):
            if cwd not in (None, ""):
                raise HTTPException(400, "a session starts in a folder or a new one, not both")
            where = {"new_folder": new_folder_name(folder)}
        elif not isinstance(cwd, str) or not cwd.strip() or len(cwd) > 1000:
            raise HTTPException(400, "cwd is the folder to start in")
        else:
            where = {"cwd": cwd}
        prompt = body.get("prompt") or ""
        if not isinstance(prompt, str) or len(prompt) > MAX_TEXT:
            raise HTTPException(400, f"prompt is at most {MAX_TEXT} characters")
        profile = body.get("profile")
        if profile is not None and (not isinstance(profile, str) or len(profile) > 80):
            raise HTTPException(400, "profile is a profile name or null")
        account = body.get("account")
        if account not in (None, "") and (not isinstance(account, str)
                                          or not _ACCOUNT.match(account)):
            raise HTTPException(400, "account is one of the machine's account ids, or null")
        terminal = body.get("terminal")
        if terminal is not None and (not isinstance(terminal, str)
                                     or not _TERMINAL.match(terminal)):
            raise HTTPException(400, "terminal is a terminal name the host offered, or null")
        return {"type": "spawn", "agent": agent, **where, "prompt": prompt,
                "profile": profile or None, "account": account or None,
                "terminal": terminal or None}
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
    if kind == "resume":
        return {"type": "resume", "session": session}
    raise HTTPException(400, "command type is one of text, keys, screen, spawn, resume")


def resume_refusal(session: dict[str, Any]) -> str | None:
    """Why a session is not resumed in a new pane, or None: never while its
    agent still runs (two agents would write one history). The laptop checks
    its pane again before it opens one."""
    if session.get("status") == "ended":
        return None
    if session.get("controllable"):
        return (f"it still runs in its {session.get('terminal') or 'terminal'} pane on the "
                "laptop — type into it here")
    if session.get("status") in ("working", "asks", "permission"):
        return ("it still runs in a terminal on the laptop that Axor cannot type into — "
                "close it there first, then resume")
    return None


@router.post("/hosts/{machine_id}/send", status_code=202)
async def send(machine_id: str, request: Request) -> dict:
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "only a signed-in person types into a terminal — "
                                 "not an API key")
    body = await _body(request)
    who = await _own(request, machine_id)
    hub = _hub(request)
    machine = await request.app.state.store.get_machine(machine_id) or {}
    # where it waits for its machine: a runner polls as the team
    to = (who[0], machine["owner"])
    if body.get("type") == "sealed":
        command = _sealed(body, "from")
        known = {d["id"] for d in hub.devices_of(who, machine_id)}
        if not known:
            # the plane just restarted (it keeps them in memory): the laptop
            # says its devices again in a moment — the phone asks again
            raise HTTPException(503, "the laptop has not said its devices since the plane "
                                     "restarted — try again in a moment")
        if command["from"] not in known:
            raise HTTPException(403, "this device is not paired with that machine "
                                     "(or the laptop revoked it)")
        seq = hub.send(to, machine_id, command)
        from axor_backend import audit

        await audit.record(request.app.state.store, request, "remote_input", machine_id,
                           kind="sealed", device=command["from"])
        return {"seq": seq}
    command = _command(body)
    sealed = machine.get("sealed")
    if sealed:
        raise HTTPException(409, "this machine takes only encrypted commands from "
                                 "paired devices")
    if sealed is None and command["type"] != "screen":
        # not known to be in the clear (the laptop has not reported yet):
        # nothing typed goes to it in the clear
        raise HTTPException(409, "the laptop has not reported yet — try again in a few "
                                 "seconds")
    if command["type"] == "spawn":
        from axor_backend.routers.provider_accounts_api import account_refusal

        # a provider the team's policy turned off: refused here, in words
        # (the laptop refuses it too — a sealed spawn is read only there)
        why = await account_refusal(request.app.state.store, machine_id, command["account"],
                                    command["agent"])
        if why:
            raise HTTPException(403, f"{why} — pick another account")
    if command["type"] == "resume":
        target = hub.session_of(who, machine_id, command["session"])
        if target is None:
            raise HTTPException(404, "no such session on this machine")
        why = resume_refusal(target)
        if why is None:
            from axor_backend.routers.coding_api import provider_refusal
            from axor_backend.routers.provider_accounts_api import account_refusal

            # the provider it talks to, as the laptop reported it; else its account's
            store = request.app.state.store
            why = await provider_refusal(store, target["provider_id"], target.get("region") or "",
                                         target.get("provider") or "") \
                if target.get("provider_id") else \
                await account_refusal(store, machine_id, target.get("account"), target["agent"])
            why = why and f"{why} — start a new session on another account"
        if why:
            raise HTTPException(409, why)
    elif command["type"] != "spawn":
        target = hub.session_of(who, machine_id, command["session"])
        if target is None:
            raise HTTPException(404, "no such session on this machine")
        if not target["controllable"]:
            if target.get("status") == "ended":
                raise HTTPException(409, "this session has ended — resume it to go on "
                                         "with the same chat")
            if target.get("unreachable") == "wsl_interop":
                raise HTTPException(409, WSL_INTEROP)
            raise HTTPException(409, "this session is read-only from here: it runs in a "
                                     "terminal Axor cannot type into — close it there, "
                                     "then resume it in a new one")
    seq = hub.send(to, machine_id, command)
    if command["type"] != "screen":
        from axor_backend import audit

        # the fact, never the text: what was typed stays between phone and laptop
        await audit.record(request.app.state.store, request, "remote_input", machine_id,
                           session=command.get("session", ""), kind=command["type"])
    return {"seq": seq}


# ── pairing (docs/remote-sessions-e2e-v0.1.md §3, §7) ────────────────────────
@router.post("/hosts/{machine_id}/pair", status_code=201)
async def pair(machine_id: str, body: dict, request: Request) -> dict:
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "a person pairs a device, not an API key")
    who = await _own_laptop(request, machine_id)
    device_id, device_pub = body.get("device_id"), body.get("device_pub")
    label, proof = body.get("label") or "", body.get("proof")
    if not isinstance(device_id, str) or not _DEVICE.match(device_id):
        raise HTTPException(400, "device_id is d-<16 hex>")
    if not isinstance(device_pub, str) or len(device_pub) != 87 or not _B64.match(device_pub):
        raise HTTPException(400, "device_pub is a P-256 public key: 65 bytes, base64url")
    if not isinstance(proof, str) or not re.fullmatch(r"[0-9a-f]{64}", proof):
        raise HTTPException(400, "proof is the HMAC of the pairing code, 64 hex")
    if not isinstance(label, str) or len(label) > 60:
        raise HTTPException(400, "label is at most 60 characters")
    try:
        pid = _pairings(request).create(who, machine_id, {
            "device_id": device_id, "device_pub": device_pub, "label": label, "proof": proof})
    except ValueError as exc:
        raise HTTPException(429, str(exc)) from exc
    return {"pairing_id": pid}


_LOOKUP = re.compile(r"^[0-9a-f]{32}$")
MAX_BOX = 1000


@router.post("/hosts/{machine_id}/pair-code", status_code=201)
async def put_pair_code(machine_id: str, body: dict, request: Request) -> dict:
    """The laptop's own page leaves a code's box (§3.2): `{lookup, box}`."""
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "a person shows a pairing code, not an API key")
    who = await _own_laptop(request, machine_id)
    lookup, box = body.get("lookup"), body.get("box")
    if not isinstance(lookup, str) or not _LOOKUP.match(lookup):
        raise HTTPException(400, "lookup is 32 hex")
    if not isinstance(box, str) or not 0 < len(box) <= MAX_BOX or not _B64.match(box):
        raise HTTPException(400, f"box is base64url, at most {MAX_BOX} characters")
    try:
        _codes(request).put(who, machine_id, lookup, box)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"expires_in": int(PAIRING_TTL)}


@router.get("/pair-codes/{lookup}")
async def get_pair_code(lookup: str, request: Request) -> dict:
    """The phone finds a typed code's box: only its owner's, and the same 404
    for "not yours", "expired" and "no such"."""
    if not _LOOKUP.match(lookup):
        raise HTTPException(404, "no such code")
    found = _codes(request).get(await _who(request), lookup)
    if found is None:
        raise HTTPException(404, "no such code — check it, or make a new one on the laptop")
    return found


@router.get("/pairings/{pairing_id}")
async def pairing(pairing_id: str, request: Request) -> dict:
    found = await _pairings(request).status(await _who(request), pairing_id,
                                            _wait(request.query_params.get("wait")))
    if found is None:
        raise HTTPException(404, "no such pairing")
    return found


@router.get("/hosts/{machine_id}/pairings")
async def pairings_waiting(machine_id: str, request: Request) -> dict:
    who = await _own(request, machine_id)
    return {"requests": await _pairings(request).pending(
        who, machine_id, _wait(request.query_params.get("wait")))}


@router.post("/hosts/{machine_id}/notes-waiting")
async def notes_waiting(machine_id: str, body: dict, request: Request) -> dict:
    """The newest note waiting for each session the laptop names — its id
    only, never its text. A session whose turn is over takes notes at its
    next step, and none comes: the laptop starts a turn with its own fixed
    words, and the agent's prompt hook takes the notes as at any step."""
    await _own(request, machine_id)
    nodes = body.get("nodes") if isinstance(body, dict) else None
    if not isinstance(nodes, list) or len(nodes) > 200 \
            or not all(isinstance(n, str) and 0 < len(n) <= 200 for n in nodes):
        raise HTTPException(400, "nodes is a list of session ids")
    from axor_backend.routers.pair_api import NOTE_KEEP, _now

    since = (_now() - NOTE_KEEP).isoformat()
    store = request.app.state.store
    waiting = {}
    for node in dict.fromkeys(nodes):
        notes = await store.pending_notes(node, since)
        if notes:
            waiting[node] = notes[-1]["id"]
    return {"waiting": waiting}


@router.post("/hosts/{machine_id}/pairings/{pairing_id}/decision")
async def pairing_decision(machine_id: str, pairing_id: str, body: dict,
                           request: Request) -> dict:
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind == "user":
        raise HTTPException(403, "the laptop decides a pairing, on its own key — "
                                 "not a person in a browser")
    who = await _own(request, machine_id)
    status = body.get("status")
    if status not in ("approved", "rejected"):
        raise HTTPException(400, "status is approved or rejected")
    if not _pairings(request).decide(who, machine_id, pairing_id, status):
        raise HTTPException(409, "that pairing is not waiting any more")
    from axor_backend import audit

    await audit.record(request.app.state.store, request, f"remote_pairing_{status}",
                       machine_id, pairing=pairing_id)
    return {"pairing_id": pairing_id, "status": status}


# ── push from the laptop (docs/push-v0.1.md) ─────────────────────────────────
NOTIFY_KINDS = push_text.SESSION_WORDS


@router.post("/hosts/{machine_id}/notify", status_code=202)
async def notify(machine_id: str, body: dict, request: Request) -> dict:
    """The laptop tells its owner's paired device that a session waits. What
    session, and of which repo, is sealed with the pair key: the plane wraps a
    contentless title around it and the device's service worker opens the rest."""
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind == "user":
        raise HTTPException(403, "the laptop asks for this on its own key, not a person")
    who = await _own(request, machine_id)
    device, kind, tag = body.get("device"), body.get("kind"), body.get("tag") or ""
    if not isinstance(device, str) or not _DEVICE.match(device):
        raise HTTPException(400, "device is the paired device id, d-<16 hex>")
    if kind not in NOTIFY_KINDS:
        raise HTTPException(400, f"kind is one of {', '.join(NOTIFY_KINDS)}")
    if not isinstance(tag, str) or len(tag) > 64:
        raise HTTPException(400, "tag is at most 64 characters")
    sealed = _sealed({**(body.get("sealed") or {}), "to": device}, "to")
    if len(sealed["ct"]) > 1500:
        raise HTTPException(413, "a sealed notification is at most 1500 characters")
    if device not in {d["id"] for d in _hub(request).devices_of(who, machine_id)}:
        raise HTTPException(403, "that device is not paired with this machine")
    machine = await request.app.state.store.get_machine(machine_id)
    push = request.app.state.push
    notice = {
        **push_text.session_notice(kind, str((machine or {}).get("host") or ""), machine_id, tag),
        "tag": tag or kind,
        "sealed": {"machine_id": machine_id, **{k: sealed[k] for k in ("to", "n", "nonce", "ct")}}}
    sent = 0
    for _, person in [who, *await _viewers(request, machine)]:
        sent += await push.to_remote_device(person, device, notice)
    return {"devices": sent}
