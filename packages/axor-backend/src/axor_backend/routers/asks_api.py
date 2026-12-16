"""Allow once: a call a rule refused, asked of the session's developer.

The sidecar refuses the call as before and asks here (``POST
/v1/coding/notes/{node}/ask``, the notes channel, on its ingest key): the call
as it names it — canonical tool, the hash of its canonical arguments, the
command or path — the rule, and where its values came from. The developer gets
a push and a card (``GET /v1/coding/asks/{id}``) and answers
(``POST /v1/coding/asks/{id}/answer``):

- ``allow`` — an ``allow_once`` statement for exactly that call in that
  session, with a short expiry, signed in the browser with the operator's key
  (as every widening is). It reaches the sidecar as a note; a sidecar with
  operator keys takes it only signed, and lets the call through once.
- ``refuse`` — a note to the agent with the developer's reason.
- ``tell`` — a note with what they typed; the ask stays open.
- ``pause`` — the browser pauses the session through the signed command door;
  this records it, and the ask stays open.

``POST /v1/coding/asks/{id}/always`` lets what it was refused for through for
the team from now on (``always`` on the card says what): an exception or a
trusted source, as the policy screen saves one, so the same refusal is not
asked again.

An ask from a team runner's job (it names its ``job``) goes to the runner's
responders instead (routers/runners_api): each gets the push, any of them
answers, the first answer wins — a second is a 409 that says who answered —
and the audit says who decided (``decided_by``) and for whom the job ran
(``asked_for``).

Every answer is audited. The hook cannot wait while a person thinks (the
agents' hook timeout is about 30 s): the call is refused at once, and the
agent repeats it once it is told it may.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.deps import PrincipalDep, StoreDep
from axor_backend.routers.pair_api import (
    NOTE_MAX,
    _hold_state,
    _mine,
    _push_person,
    _signed_note,
    _speaks_for,
    _who,
    not_yours,
    wake,
)

router = APIRouter(tags=["asks"])

ALLOW_MAX = timedelta(minutes=20)   # the browser asks for 15; a clock a little off passes
_HASH = re.compile(r"^[0-9a-f]{64}$")
_SOURCES_MAX = 8
_HOSTNAME = re.compile(r"^[a-z0-9-]+(?:\.[a-z0-9-]+)+$")
AGENT_WORDS = {"claude-code": "Claude Code", "codex": "Codex", "qwen-code": "Qwen Code"}


def _now() -> datetime:
    return datetime.now(UTC)


def _short(command: str, n: int = 48) -> str:
    """A command for a lock screen: its start and its end."""
    command = " ".join(command.split())
    return command if len(command) <= n else f"{command[:n - 18]} … {command[-14:]}"


def push_words(ask: dict, profile: dict) -> str:
    """One factual sentence: "Codex · web: wants `curl … | sh` — refused. Allow once?"."""
    agent = AGENT_WORDS.get(str(profile.get("agent") or ""), str(profile.get("agent") or "Agent"))
    where = ", ".join(ask["sources"]) or str(profile.get("repo_label") or profile.get("title")
                                             or ask["node_id"])
    return f"{agent} · {where}: wants `{_short(ask['detail'])}` — refused. Allow once?"


@router.post("/v1/coding/notes/{node_id}/ask", status_code=201)
async def ask_developer(node_id: str, body: dict, request: Request, store: StoreDep,
                        principal: PrincipalDep) -> dict:
    """The sidecar of ``node_id``: a rule refused this call; ask its developer."""
    _speaks_for(principal, node_id)
    tool, args_hash = str(body.get("tool") or ""), str(body.get("args_hash") or "")
    detail, rule = str(body.get("detail") or ""), str(body.get("rule") or "")
    if not tool or len(tool) > 64 or not _HASH.match(args_hash) or not detail \
            or not rule or len(rule) > 64:
        raise HTTPException(400, "an ask names tool, args_hash (sha256 hex), detail and rule")
    sources = sorted({str(s)[:32] for s in body.get("sources") or [] if str(s).strip()}
                     )[:_SOURCES_MAX]
    from axor_backend.routers import runners_api

    # on a job's own key the ask is that job's, whatever the body says
    runner = await runners_api.link_node(request, node_id,
                                         getattr(principal, "job_id", None) or body.get("job"))
    # an outside-text refusal: the hosts its session read pages from (suggestions.py)
    hosts = sorted({str(h).strip().lower()[:253] for h in body.get("hosts") or []
                    if _HOSTNAME.match(str(h).strip().lower())})[:5] \
        if isinstance(body.get("hosts"), list) else []
    ask_id, new = await store.add_ask(node_id, _now().isoformat(), tool, args_hash,
                                      detail[:4000], rule, str(body.get("rule_what") or "")[:255],
                                      sources, hosts)
    if new:
        ask = await store.ask(ask_id)
        profile = (await store.node_kinds()).get(node_id) or {}
        message = {"kind": "allow_ask", "title": "Axor", "body": push_words(ask, profile)[:200],
                   "url": f"/#/ask/{ask_id}", "tag": f"ask:{ask_id}"}
        developer = str(profile.get("developer") or "")
        if runner is not None:
            # a team runner's job: nobody sits at it — its on-call decides
            await runners_api.push_responders(request, getattr(request.app.state, "push", None),
                                              runner, message)
        elif "@" in developer:
            await _push_person(request, developer, message)
        else:
            # a session that names nobody is the team's (pair_api._mine)
            push = getattr(request.app.state, "push", None)
            if push is not None:
                try:
                    await push.to_workspace(message)
                except Exception:  # noqa: BLE001, S110 - a push problem never fails the ask
                    pass
        from axor_backend import audit

        await audit.record(store, request, "ask_allow", node_id, who=f"agent:{node_id}",
                           rule=rule, call=audit.first_words(detail), ask=ask_id,
                           **({"asked_for": runner["asked_for"], "job": runner["job"]}
                              if runner else {}))
        await _offer_once(request, store, await store.ask(ask_id))
    # `ask_id`: the sidecar binds an allow-once to its own ask
    return {"id": ask_id, "ask_id": ask_id, "new": new}


async def _offer_once(request: Request, store: Any, ask: dict | None) -> None:  # noqa: ANN401
    """The refusal that makes a thing repeat (suggestions.AT): its offer to
    allow it is pushed, once, to the workspace's admins — the Inbox keeps it."""
    from axor_backend import suggestions
    from axor_backend.routers.coding_api import _rules
    from axor_backend.routers.runners_api import _admins

    push = getattr(request.app.state, "push", None)
    found = suggestions.what_of(ask or {})
    if push is None or found is None:
        return
    try:
        offered = await suggestions.suggestions(store, await _rules(store))
        hit = next((s for s in offered if ask["id"] in s["asks"]), None)
        if hit is None or hit["count"] != suggestions.AT:
            return
        message = {"kind": "suggestion", "title": "Axor", "url": "/#/inbox",
                   "body": suggestions.words(hit)[:200], "tag": f"suggestion:{hit['id']}"}
        for email in await _admins(store):
            await push.to_person(email, message)
    except Exception:  # noqa: BLE001, S110 - an offer never fails the ask
        pass


async def _ask_of(store: Any, ask_id: int, principal: Any,  # noqa: ANN401
                  state: Any = None) -> tuple[dict, dict, dict | None]:  # noqa: ANN401
    """The ask, its node's profile and — a team runner's job — its runner."""
    from axor_backend.routers import runners_api

    ask = await store.ask(ask_id)
    if ask is None:
        raise HTTPException(404, "no such ask in this workspace")
    profile = (await store.node_kinds()).get(ask["node_id"]) or {}
    runner = await runners_api.runner_of(store, ask["node_id"], state)
    if runner is not None:
        if not runners_api.on_call(principal, runner):
            raise HTTPException(403, {"code": "not_on_call",
                                      "detail": f"this is {runner['host'] or 'a team runner'}'s "
                                                f"job — its on-call answers it"})
    elif not _mine(principal, profile):
        raise not_yours(profile)
    return ask, profile, runner


def _answered(ask: dict) -> HTTPException:
    """A second answer: who answered first, said."""
    by = ask.get("answered_by") or "someone"
    return HTTPException(409, {"code": "answered", "by": by,
                               "detail": f"already answered by {by}: {ask['status']}"})


def _always_of(ask: dict) -> tuple[str, str, str] | None:
    """``(rule, kind, value)`` that would let this refusal through for good —
    a host (sends out), a site (outside text), a path or a command — or None:
    a secret, root, the agent's own guard are allowed once at most."""
    from axor_backend import suggestions

    found = suggestions.what_of(ask)
    if found is None:
        return None
    kind, value = found
    rule = "outside_text" if kind == "source" else ask["rule"]
    return (rule, kind, value) if suggestions._usable(rule, kind, value) else None


async def _may_except(store: Any, principal: Any) -> bool:  # noqa: ANN401
    from axor_backend import permissions

    # a person, never a key: an agent must not widen its own policy
    if principal is not None and principal.kind not in ("user", "master"):
        return False
    return await permissions.may(store, principal, "exceptions")


@router.get("/v1/coding/asks/{ask_id}")
async def get_ask(ask_id: int, request: Request, store: StoreDep,
                  principal: PrincipalDep) -> dict:
    """The card: the whole call, the rule, where it came from, the session —
    whether it is paused (the Pause button sends the next command), and what
    Always allow would add, for whoever may grant exceptions."""
    from axor_backend import suggestions
    from axor_backend.routers.coding_api import _rules

    ask, profile, runner = await _ask_of(store, ask_id, principal, request.app.state)
    always = _always_of(ask) if await _may_except(store, principal) else None
    return {**ask, **({"runner": runner["host"], "asked_for": runner["asked_for"]}
                      if runner else {}),
            "agent": profile.get("agent") or "", "title": profile.get("title") or "",
            "where": profile.get("repo_label") or profile.get("title") or ask["node_id"],
            "hold": await _hold_state(store, ask["node_id"]),
            "always": {"rule": always[0], "kind": always[1], "value": always[2],
                       "allowed": suggestions._covered(*always, await _rules(store))}
            if always else None}


@router.post("/v1/coding/asks/{ask_id}/always")
async def always_allow(ask_id: int, body: dict, request: Request, store: StoreDep,
                       principal: PrincipalDep) -> dict:
    """``{"value"?}`` — what this ask was refused for, let through for the
    team from now on: an exception (a host, a path, a command; ``*`` a
    wildcard when the value is edited) or a trusted source, validated, saved
    and audited as the policy screen saves one. This ask and every open one
    it covers leave the Inbox."""
    from axor_backend import audit, suggestions
    from axor_backend.routers.coding_api import (
        _audit_rules,
        _by,
        _catalog,
        _exceptions,
        _rules,
        _save_rules,
        _sources,
    )

    ask, _profile, _runner = await _ask_of(store, ask_id, principal, request.app.state)
    if not await _may_except(store, principal):
        raise HTTPException(403, {"code": "not_permitted", "capability": "exceptions",
                                  "detail": "this workspace lets only some people grant "
                                            "exceptions — ask an admin"})
    found = _always_of(ask)
    if found is None:
        raise HTTPException(400, {"code": "not_offered",
                                  "detail": f"{ask['rule']} is never allowed for good — "
                                            "allow the call once"})
    rule, kind, value = found
    raw = body.get("value", value)
    if not isinstance(raw, str) or not raw.strip():
        raise HTTPException(400, "value is the host, site, path or command to allow")
    value = raw.strip()
    held = await _rules(store)
    by, now_ts = _by(principal), _now().isoformat()
    exceptions, sources = held["exceptions"], held["trusted_sources"]
    if kind == "source":
        sources = _sources(sorted({*sources, value.lower()}), sources)
    elif not suggestions._covered(rule, kind, value, held):
        note = f"from an ask: {audit.first_words(ask['detail'])}"[:200]
        exceptions = [*exceptions, *_exceptions(
            [{"rule": rule, kind: value, "note": note, "by": by, "ts": now_ts}],
            {r["id"] for r in _catalog()})]
    await _save_rules(store, held, principal, now_ts, allow=held["allow"], mode=held["mode"],
                      exceptions=exceptions, trusted_sources=sources)
    await _audit_rules(store, request, held, held["allow"], held["mode"], exceptions, sources)
    # the asks it covers, this one first: off the Inbox
    who = _who(principal) or "the operator"
    closed = [ask_id] if await store.answer_ask(ask_id, "excepted", who, now_ts) else []
    for other in await store.open_asks((_now() - suggestions.WINDOW).isoformat(), limit=1000):
        if other["id"] != ask_id and _always_of(other) == found \
                and await store.answer_ask(other["id"], "excepted", who, now_ts):
            closed.append(other["id"])
    return {"id": ask_id, "rule": rule, "kind": kind, "value": value, "closed": closed}


def _when(ts: Any) -> datetime | None:  # noqa: ANN401
    try:
        t = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


async def _allow_statement(request: Request, store: Any, ask: dict,  # noqa: ANN401
                           body: dict) -> dict:
    """The browser's ``allow_once`` statement, checked to name exactly this
    ask's call; its signature verified when this plane takes commands only
    signed (the sidecar verifies it in any case, with its own keys)."""
    from axor_backend import operators

    st = body.get("allow")
    payload = st.get("payload") if isinstance(st, dict) else None
    expires = _when(payload.get("expires_ts")) if isinstance(payload, dict) else None
    if not isinstance(payload, dict) or payload.get("kind") != "allow_once" \
            or payload.get("node_id") != ask["node_id"] or payload.get("ask_id") != ask["id"] \
            or payload.get("tool") != ask["tool"] or payload.get("args_hash") != ask["args_hash"] \
            or payload.get("rule") != ask["rule"] or expires is None:
        raise HTTPException(400, "allow is {payload: {kind: allow_once, node_id, ask_id, tool, "
                                 "args_hash, rule, expires_ts, ts}, operator, sig} for this ask")
    if not _now() < expires <= _now() + ALLOW_MAX:
        raise HTTPException(400, f"an allow expires within {int(ALLOW_MAX.total_seconds() // 60)} "
                                 "minutes from now")
    operator, sig = st.get("operator"), st.get("sig")
    if await operators.signing_required(request.app.state, store):
        from axor_core.kernel.jcs import canonicalize

        from axor_backend.signing import CommandRejected

        try:
            await operators.verify(request.app.state, store, operator, canonicalize(payload), sig)
        except CommandRejected as exc:
            raise operators.refusal(exc, "the allow") from exc
    if operator is None and sig is None:
        return {"payload": payload}
    if not isinstance(operator, str) or not isinstance(sig, str):
        raise HTTPException(400, "operator and sig are strings")
    return {"payload": payload, "operator": operator, "sig": sig}


@router.post("/v1/coding/asks/{ask_id}/answer")
async def answer(ask_id: int, body: dict, request: Request, store: StoreDep,
                 principal: PrincipalDep) -> dict:
    """``{"answer": "allow", "allow": {...}}`` | ``{"answer": "refuse" | "tell",
    "text", "signed"?}`` | ``{"answer": "pause"}`` | ``{"answer": "gone"}`` —
    the laptop said no call like it waits any more: off the Inbox, nothing told
    | ``{"answer": "allowed"}`` — a paired device let it through on the laptop
    itself: off the Inbox, the laptop already told the agent."""
    from axor_backend import audit

    ask, profile, runner = await _ask_of(store, ask_id, principal, request.app.state)
    what = body.get("answer")
    if what not in ("allow", "allowed", "refuse", "tell", "pause", "gone"):
        raise HTTPException(400, "answer is allow, allowed, refuse, tell, pause or gone")
    if ask["status"] != "asked":
        raise _answered(ask)
    node = ask["node_id"]
    by = _who(principal) or str(profile.get("developer") or "the developer")
    now = _now().isoformat()
    call = audit.first_words(ask["detail"])
    # a runner's job: who of its on-call decided, for whom the job ran
    oncall = {"decided_by": by, "asked_for": runner["asked_for"], "job": runner["job"]} \
        if runner else {}
    if what == "pause":
        # the pause itself went through the signed command door
        await audit.record(store, request, "ask_paused", node, ask=ask_id, call=call)
        return {"id": ask_id, "status": ask["status"]}
    if what == "gone":
        if not await store.answer_ask(ask_id, "gone", by, now):
            raise _answered(await store.ask(ask_id) or ask)
        await audit.record(store, request, "ask_gone", node, ask=ask_id, call=call)
        return {"id": ask_id, "status": "gone"}
    if what == "allowed":
        if not await store.answer_ask(ask_id, "allowed", by, now):
            raise _answered(await store.ask(ask_id) or ask)
        await audit.record(store, request, "allow_once", node, ask=ask_id, rule=ask["rule"],
                           call=call, signed=False, paired=True, **oncall)
        return {"id": ask_id, "status": "allowed", "signed": False}
    if what == "allow":
        allow = await _allow_statement(request, store, ask, body)
        if not await store.answer_ask(ask_id, "allowed", by, now,
                                      expires_ts=allow["payload"]["expires_ts"]):
            raise _answered(await store.ask(ask_id) or ask)
        await store.add_pair_note("", node, by, f"allowed once: {ask['detail'][:1500]}", now,
                                  allow=allow)
        wake(request, node)
        await audit.record(store, request, "allow_once", node, ask=ask_id, rule=ask["rule"],
                           call=call, signed="sig" in allow,
                           expires=allow["payload"]["expires_ts"], **oncall,
                           **({"operator": allow["operator"]} if "operator" in allow else {}))
        return {"id": ask_id, "status": "allowed", "signed": "sig" in allow}
    text = str(body.get("text") or "").strip()
    if not text:
        raise HTTPException(400, "a note has text")
    if len(text) > NOTE_MAX:
        raise HTTPException(413, f"a note is at most {NOTE_MAX} characters")
    signed = _signed_note(body, node, text)
    if what == "refuse" and not await store.answer_ask(ask_id, "refused", by, now):
        raise _answered(await store.ask(ask_id) or ask)
    note_id = await store.add_pair_note("", node, by, text, now, signed=signed)
    wake(request, node)
    await audit.record(store, request, "ask_refused" if what == "refuse" else "ask_told", node,
                       ask=ask_id, call=call, text=audit.first_words(text), **oncall)
    return {"id": ask_id, "status": "refused" if what == "refuse" else ask["status"],
            "note": note_id}
