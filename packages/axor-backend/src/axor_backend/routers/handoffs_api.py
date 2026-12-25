"""Handoffs: a production agent's problem, fixed by the team's coding agents
(handoffs.py says why each step is the way it is).

The production agent, on its own key:
  POST /v1/handoffs                       hand a problem over
  GET  /v1/handoffs                       its handoffs
  GET  /v1/handoffs/{id}                  one, with the messages let through to it
  POST /v1/handoffs/{id}/messages         write to the coding agents fixing it
  POST /v1/handoffs/{id}/verify           after the deploy: fixed, or still there

The session a person gave it to, on its own key (or a person):
  POST /v1/handoffs/{id}/fixed            the fix is ready: what was done, its pull request

A person (who may steer production agents — permissions: production):
  POST /v1/handoffs                       {run_id}: hand over a stored run
  POST /v1/handoffs/{id}/take             who fixes it: the runner (default) or a session
  POST /v1/handoffs/{id}/decline
  POST /v1/handoffs/{id}/messages         a word into the thread, to both sides
  POST /v1/handoffs/{id}/messages/{note}  let a held message through, or dismiss it
  POST /v1/handoffs/{id}/status           merged / deployed (where GitHub does not say)
  GET  /v1/handoffs/{id}/evidence         the handoff's chain on the audit trail
  GET/PUT /v1/handoffs/settings/fields    the team's field names that never leave production
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import audit, handoffs
from axor_backend.deps import PrincipalDep, StoreDep

router = APIRouter(tags=["handoffs"])

NOTE_MAX = 2000


def _person(principal: Any) -> bool:  # noqa: ANN401
    return principal is None or principal.kind in ("user", "master")


async def _steerer(request: Request, store: Any, principal: Any, what: str) -> str:  # noqa: ANN401
    """A person who may steer production agents; their name for the trail."""
    if not _person(principal):
        raise HTTPException(403, {"code": "a_person_decides",
                                  "detail": f"{what} is a person's decision, not a key's"})
    from axor_backend import permissions

    if not await permissions.may(store, principal, "production"):
        raise HTTPException(403, {"code": "not_allowed",
                                  "detail": "you may not steer production agents — an admin "
                                            "lets you in Settings → workspace → who may"})
    return str(getattr(principal, "email", None) or "operator")


def _bound(principal: Any) -> str | None:  # noqa: ANN401
    """The node a key reports as, or None (a person, an unbound key)."""
    return getattr(principal, "node_id", None) if principal is not None \
        and principal.kind == "key" else None


async def _the(store: Any, handoff_id: str, principal: Any) -> dict:  # noqa: ANN401
    """A handoff the caller may see: a person any; a key only its node's."""
    h = await store.get_handoff(handoff_id)
    if h is None or (not _person(principal) and not principal.may_speak_for(h["from_node"])):
        raise HTTPException(404, "no such handoff")
    return h


async def _production_node(store: Any, node_id: str) -> None:  # noqa: ANN401
    profile = (await store.node_kinds()).get(node_id)
    if profile is None or profile.get("kind") != "agent":
        raise HTTPException(409, {"code": "not_a_production_agent",
                                  "detail": "a handoff comes from a production agent — this node "
                                            "has not said it is one (its profile)"})


async def _again(store: Any, h: dict, n: int, ts: str) -> dict:  # noqa: ANN401
    """The same failure again, counted on the handoff there is."""
    await store.seen_again(h["id"], n, ts)
    h = await store.get_handoff(h["id"])
    return {**_view(h, full=False), "again": True}


async def _recurred(request: Request, store: Any, h: dict, bundle: dict,  # noqa: ANN401
                    n: int, ts: str) -> dict:
    """The failure came back after the fix was deployed: the handoff reopens,
    whatever the production agent said of the fix."""
    was = h["status"]
    recurred = {"ts": ts, "was": was, "error": bundle["error"][:500]}
    if not await store.move_handoff(h["id"], from_status=(was,), status="reopened", ts=ts,
                                    result={**h["result"], "recurred": recurred}):
        return await _again(store, h, n, ts)
    await store.seen_again(h["id"], n, ts)
    await audit.record(store, request, "handoff_recurred", h["from_node"], case=h["id"],
                       was=was)
    h = await store.get_handoff(h["id"])
    await handoffs.push(request, "recurred", h)
    return {**_view(h, full=False), "again": True, "recurred": True}


def _view(h: dict, *, full: bool = True) -> dict:
    out = {k: h[k] for k in ("id", "from_node", "run_id", "title", "status", "fixer",
                             "created_by", "taken_by", "ts", "updated_ts", "seen",
                             "last_seen_ts")}
    out["redacted"] = h.get("redacted") or {}
    out["result"] = {k: v for k, v in (h.get("result") or {}).items()
                     if k in ("fix", "pr_url", "failed", "verify", "deployed", "recurred",
                              "fixed")}
    if full:
        out["bundle"] = h["bundle"]
    return out


def _note(n: dict) -> dict:
    return {k: n.get(k) for k in ("id", "node_id", "from_node", "by", "text", "ts", "held",
                                  "dismissed_ts", "delivered_ts", "taint")}


@router.post("/v1/handoffs", status_code=201)
async def create(body: dict, request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    fields = await handoffs.team_fields(store)
    if _person(principal) and body.get("run_id"):
        by = await _steerer(request, store, principal, "handing a run to the coding agents")
        found = await handoffs.from_run(store, str(body["run_id"])[:128])
        if found is None:
            raise HTTPException(404, "no such run")
        from_node, raw = found
        run_id = str(body["run_id"])[:128]
        found_run = True
    else:
        from_node = str(body.get("from_node") or _bound(principal) or "")
        if not from_node:
            raise HTTPException(400, "from_node: the production agent handing it over")
        if principal is not None and not principal.may_speak_for(from_node):
            raise HTTPException(403, "this key is bound to another node")
        raw = body.get("bundle") if isinstance(body.get("bundle"), dict) else {}
        run_id = str(body.get("run_id") or "")[:128]
        by = f"agent:{from_node}"
        found_run = False
    await _production_node(store, from_node)
    bundle, redacted = handoffs.clean(raw, fields)
    if not (bundle["summary"] or bundle["error"] or bundle["steps"]):
        raise HTTPException(400, "a handoff says what went wrong: a summary, an error or steps")
    # a run's summary is its scenario's name ("live"): what went wrong names it better
    first = ((bundle["error"] or bundle["summary"]) if found_run
             else (bundle["summary"] or bundle["error"]))
    title = " ".join(str(body.get("title") or first).split())
    from axor_backend import pii

    title = pii.redact_text(title[:handoffs.TITLE_MAX], fields=fields)
    # one failure, one handoff (handoffs.py): the same failure again counts on
    # the one there is, or reopens it when it came back after the fix
    fp = handoffs.fingerprint(bundle, title)
    ts = handoffs.now()
    n = max(1, bundle["count"])
    like = await store.handoffs_like(from_node, fp)
    for h in reversed(like):
        if handoffs.came_back(h, ts):
            return await _recurred(request, store, h, bundle, n, ts)
        # a person handing a run over again after closing the last one wants
        # a new one: the closed one took it, and nothing could be handed over
        if h["status"] in handoffs.COUNTS_ON and not (found_run and h["status"] == "declined"):
            return await _again(store, h, n, ts)
    from datetime import datetime, timedelta

    hour_ago = (datetime.fromisoformat(ts) - timedelta(hours=1)).isoformat()
    if await store.handoffs_since(from_node, hour_ago) >= handoffs.PER_HOUR:
        raise HTTPException(429, {"code": "too_many_handoffs",
                                  "detail": f"{from_node} opened {handoffs.PER_HOUR} handoffs "
                                            "in the last hour — a person looks first"},
                            headers={"Retry-After": "600"})
    handoff_id = handoffs.new_id()
    await store.add_handoff(handoff_id, from_node=from_node, run_id=run_id, title=title,
                            bundle=bundle, redacted=redacted, created_by=by, ts=ts,
                            fingerprint=fp, seen=n)
    # two reports of one failure at the same moment: the older handoff stands
    first = next((h for h in await store.handoffs_like(from_node, fp)
                  if h["status"] in handoffs.COUNTS_ON
                  and not (found_run and h["status"] == "declined")), None)
    if first is not None and first["id"] != handoff_id:
        await store.drop_handoff(handoff_id)
        return await _again(store, first, n, ts)
    await audit.record(store, request, "handoff_created", from_node, case=handoff_id,
                       title=audit.first_words(title),
                       **({"redacted": redacted} if redacted else {}),
                       **({"who": by} if by.startswith("agent:") else {}))
    h = await store.get_handoff(handoff_id)
    await handoffs.push(request, "new", h)
    return _view(h)


@router.get("/v1/handoffs")
async def list_(store: StoreDep, principal: PrincipalDep, status: str = "") -> dict:
    mine = None if _person(principal) else (_bound(principal) or "")
    rows = await store.list_handoffs(from_node=mine if mine else None)
    if mine == "":
        rows = [h for h in rows if principal.may_speak_for(h["from_node"])]
    if status:
        rows = [h for h in rows if h["status"] == status]
    return {"handoffs": [_view(h, full=False) for h in rows]}


@router.get("/v1/handoffs/settings/fields")
async def get_fields(store: StoreDep) -> dict:
    from axor_backend import pii

    return {"fields": list(await handoffs.team_fields(store)),
            "defaults": list(pii.DEFAULT_FIELDS)}


@router.put("/v1/handoffs/settings/fields")
async def put_fields(body: dict, request: Request, store: StoreDep,
                     principal: PrincipalDep) -> dict:
    await _steerer(request, store, principal, "what never leaves production")
    raw = body.get("fields")
    if not isinstance(raw, list) or len(raw) > 100:
        raise HTTPException(400, "fields: a list of at most 100 field names")
    fields = sorted({str(f).strip()[:64] for f in raw if str(f).strip()})
    await store.set_setting(handoffs.FIELDS_SETTING, fields)
    await audit.record(store, request, "handoff_fields", "handoffs", fields=fields[:20])
    return {"fields": fields}


@router.get("/v1/handoffs/{handoff_id}")
async def one(handoff_id: str, request: Request, store: StoreDep,
              principal: PrincipalDep) -> dict:
    h = await _the(store, handoff_id, principal)
    notes = await store.handoff_notes(h["id"])
    if not _person(principal):
        # the production agent: what was let through to it — given now
        given = [n for n in notes if n["node_id"] == h["from_node"]
                 and not n["held"] and not n["dismissed_ts"]]
        new = [n["id"] for n in given if not n["delivered_ts"]]
        if new:
            await store.mark_notes_delivered(h["from_node"], new, handoffs.now(), "handoff")
        return {**_view(h), "messages": [
            {**_note(n), "untrusted": bool(n["from_node"])} for n in given]}
    return {**_view(h), "messages": [_note(n) for n in notes],
            "fixers": await handoffs.fixers(store, h)}


def _runner(machines: list[dict], machine_id: str | None) -> dict:
    from axor_backend.routers.machines_api import is_team

    team = [m for m in machines if is_team(m["owner"]) and "tree_run" in (m.get("jobs") or [])]
    if machine_id:
        team = [m for m in team if m["machine_id"] == machine_id]
    if not team:
        raise HTTPException(409, {"code": "no_runner",
                                  "detail": "no team runner can run a fix — connect one "
                                            "(Runners), or give it to a developer's session"})
    return team[0]


@router.post("/v1/handoffs/{handoff_id}/take")
async def take(handoff_id: str, body: dict, request: Request, store: StoreDep,
               principal: PrincipalDep) -> dict:
    """Who fixes it. ``{"fixer": "runner", "machine_id"?, "repo"?}`` — a job on
    the team's runner (the default) — or ``{"fixer": "session", "node_id"}``."""
    by = await _steerer(request, store, principal, "who fixes a production problem")
    h = await _the(store, handoff_id, principal)
    if h["status"] not in ("open", "reopened"):
        raise HTTPException(409, f"this handoff is {h['status']}, not waiting for a fixer")
    kind = body.get("fixer", "runner")
    if kind == "session":
        node = str(body.get("node_id") or "")
        profile = (await store.node_kinds()).get(node) or {}
        if profile.get("kind") != "coding" or profile.get("parent"):
            raise HTTPException(400, "node_id: a coding session (not a subagent)")
        fixer: dict[str, Any] = {"kind": "session", "node_id": node}
    elif kind == "runner":
        from axor_backend.routers.machines_api import (
            _tree_run_spec,
            may_use_runners,
        )
        from axor_backend.routers.recipes_api import mixed_ok, pick, team_recipes

        if not await may_use_runners(request):
            raise HTTPException(403, "you may not queue work on the team's runners — an admin "
                                     "lets you in Settings → workspace → who may")
        machine = _runner(await store.list_machines(), body.get("machine_id"))
        task = handoffs.task_text(h)
        recipe, why = pick(task, await team_recipes(store), mixed_ok=mixed_ok(request))
        raw: dict[str, Any] = {"task": task, "nodes": recipe["nodes"]}
        if body.get("repo"):
            raw["repo"] = body["repo"]
        spec = _tree_run_spec(raw, machine)
        if spec.get("repo"):
            from axor_backend.routers.machines_api import _repo

            _repo(spec, machine)
        spec["recipe"] = {"id": recipe["id"], "name": recipe["name"], "why": why}
        spec["handoff"] = h["id"]
        job_id = f"job-{uuid.uuid4().hex[:12]}"
        fixer = {"kind": "runner", "job": job_id, "machine_id": machine["machine_id"],
                 "host": machine.get("host") or ""}
    else:
        raise HTTPException(400, "fixer is runner or session")
    if not await store.move_handoff(h["id"], from_status=("open", "reopened"), status="fixing",
                                    ts=handoffs.now(), fixer=fixer, taken_by=by):
        raise HTTPException(409, "someone decided a moment ago")
    if kind == "runner":
        await store.create_machine_job(job_id, machine_id=machine["machine_id"],
                                       owner=machine["owner"], created_by=by, kind="tree_run",
                                       spec=spec, ts=handoffs.now())
    h = await store.get_handoff(h["id"])
    if kind == "session":
        await handoffs.give_bundle(store, h, fixer["node_id"])
        from axor_backend.routers.pair_api import wake

        wake(request, fixer["node_id"])
    await audit.record(store, request, "handoff_taken", h["from_node"], case=h["id"],
                       fixer=kind, **({"job": fixer["job"]} if kind == "runner"
                                      else {"node": fixer["node_id"]}))
    return _view(h)


@router.post("/v1/handoffs/{handoff_id}/decline")
async def decline(handoff_id: str, body: dict, request: Request, store: StoreDep,
                  principal: PrincipalDep) -> dict:
    by = await _steerer(request, store, principal, "declining a handoff")
    h = await _the(store, handoff_id, principal)
    why = " ".join(str(body.get("reason") or "").split())[:300]
    # closed at any step before the end: one given to a session that never
    # fixed it stayed "being fixed" for good, with nothing to close it
    closable = ("open", "reopened", "fixing", "fix_proposed", "merged", "deployed")
    if not await store.move_handoff(h["id"], from_status=closable, status="declined",
                                    ts=handoffs.now(), taken_by=by,
                                    result={**h["result"], "declined": why}):
        raise HTTPException(409, f"this handoff is {h['status']}")
    await audit.record(store, request, "handoff_declined", h["from_node"], case=h["id"],
                       **({"reason": why} if why else {}))
    return _view(await store.get_handoff(h["id"]))


@router.post("/v1/handoffs/{handoff_id}/messages", status_code=201)
async def message(handoff_id: str, body: dict, request: Request, store: StoreDep,
                  principal: PrincipalDep) -> dict:
    """The production agent writes to the coding agents fixing it — held for a
    person, production-tainted — or a person writes into the thread: their own
    words, to the fixers and to the production agent."""
    h = await _the(store, handoff_id, principal)
    text = str(body.get("text", "")).strip()
    if not text:
        raise HTTPException(400, "a message has text")
    if len(text) > NOTE_MAX:
        raise HTTPException(413, f"a message is at most {NOTE_MAX} characters")
    fixers = await handoffs.fixers(store, h)
    from axor_backend import pii
    from axor_backend.routers.pair_api import wake

    ids = []
    if _person(principal):
        by = await _steerer(request, store, principal, "writing into a handoff")
        for node in [*fixers, h["from_node"]]:
            ids.append(await store.add_pair_note("", node, by, text, handoffs.now(),
                                                 handoff_id=h["id"]))
            wake(request, node)
        await audit.record(store, request, "handoff_note", h["from_node"], case=h["id"],
                           text=audit.first_words(text))
        return {"ids": ids, "status": "queued"}
    if h["status"] not in handoffs.ACTIVE:
        raise HTTPException(409, f"this handoff is {h['status']}: nobody is fixing it now")
    if not fixers:
        raise HTTPException(409, "the fix has not started yet: nobody to write to")
    text = pii.redact_text(text, fields=await handoffs.team_fields(store))
    for node in fixers:
        ids.append(await store.add_pair_note(
            "", node, f"production:{h['from_node']}", text, handoffs.now(),
            from_node=h["from_node"], taint=list(handoffs.TAINT), held=True, handoff_id=h["id"]))
    await audit.record(store, request, "handoff_message", h["from_node"], case=h["id"],
                       who=f"agent:{h['from_node']}", text=audit.first_words(text), held=True)
    await handoffs.push(request, "held", h)
    return {"ids": ids, "status": "held"}


@router.post("/v1/handoffs/{handoff_id}/messages/{note_id}")
async def decide(handoff_id: str, note_id: int, body: dict, request: Request, store: StoreDep,
                 principal: PrincipalDep) -> dict:
    """A person lets a held message of the thread through, or dismisses it."""
    await _steerer(request, store, principal, "letting a message through")
    h = await _the(store, handoff_id, principal)
    note = await store.pair_note(note_id)
    if note is None or note.get("handoff_id") != h["id"]:
        raise HTTPException(404, "no such message in this handoff")
    send = bool(body.get("send"))
    if not await store.decide_held_note(note_id, send, handoffs.now()):
        raise HTTPException(409, "this message is not waiting any more")
    from axor_backend.routers.pair_api import wake

    wake(request, note["node_id"])
    await audit.record(store, request, "handoff_message_sent" if send
                       else "handoff_message_dismissed", note["node_id"], case=h["id"],
                       from_node=note["from_node"])
    return {"id": note_id, "status": "queued" if send else "dismissed"}


@router.post("/v1/handoffs/{handoff_id}/fixed")
async def fixed(handoff_id: str, body: dict, request: Request, store: StoreDep,
                principal: PrincipalDep) -> dict:
    """The fix is ready to look at: said by the session it was given to
    (``node_id``), or by a person. Said again, it replaces what was said."""
    h = await store.get_handoff(handoff_id)
    if _person(principal):
        by = await _steerer(request, store, principal, "saying a problem is fixed")
        who = {}
    else:
        node = str(body.get("node_id") or _bound(principal) or "")
        if h is None or not node or not principal.may_speak_for(node) \
                or node not in await handoffs.fixers(store, h):
            raise HTTPException(404, "no such handoff is this session's to fix")
        by = node
        who = {"who": f"agent:{node}"}
    if h is None:
        raise HTTPException(404, "no such handoff")
    pr = str(body.get("pr_url") or "").strip()
    if pr and (len(pr) > 300 or not pr.startswith("https://")):
        raise HTTPException(400, "pr_url: the pull request's https link")
    from axor_backend import pii

    note = pii.redact_text(str(body.get("summary") or "").strip()[:NOTE_MAX],
                           fields=await handoffs.team_fields(store))
    # what was said of an earlier fix is not about this one
    kept = {k: v for k, v in h["result"].items()
            if k not in ("verify", "recurred", "deployed", "failed", "pr_url")}
    result = {**kept, "fixed": {"by": by, "summary": note, "ts": handoffs.now()},
              **({"pr_url": pr} if pr else {})}
    if not await store.move_handoff(h["id"], from_status=("fixing", "reopened", "fix_proposed"),
                                    status="fix_proposed", ts=handoffs.now(), result=result):
        raise HTTPException(409, f"this handoff is {h['status']}: nobody is fixing it now")
    await audit.record(store, request, "handoff_fix_proposed", h["from_node"], case=h["id"],
                       **({"text": audit.first_words(note)} if note else {}),
                       **({"pr": pr} if pr else {}), **who)
    if who:
        await handoffs.push(request, "fix", h)
    return _view(await store.get_handoff(h["id"]), full=False)


@router.post("/v1/handoffs/{handoff_id}/status")
async def status(handoff_id: str, body: dict, request: Request, store: StoreDep,
                 principal: PrincipalDep) -> dict:
    """A person says the fix was merged (no GitHub hook told the plane) or
    deployed — and the production agent is asked to check."""
    await _steerer(request, store, principal, "saying a fix is merged or deployed")
    h = await _the(store, handoff_id, principal)
    to = body.get("status")
    allowed = {"merged": ("fix_proposed",), "deployed": ("fix_proposed", "merged")}
    if to not in allowed:
        raise HTTPException(400, "status is merged or deployed")
    pr = str(body.get("pr_url") or "")[:300]
    result = {**h["result"], **({"pr_url": pr} if pr else {}),
              **({"deployed": handoffs.now()} if to == "deployed" else {})}
    if not await store.move_handoff(h["id"], from_status=allowed[to], status=to,
                                    ts=handoffs.now(), result=result):
        raise HTTPException(409, f"this handoff is {h['status']}")
    await audit.record(store, request, f"handoff_{to}", h["from_node"], case=h["id"],
                       **({"pr": pr} if pr else {}))
    if to == "deployed":
        await store.add_pair_note(
            "", h["from_node"], "axor",
            f"The fix for handoff {h['id']} is deployed. Check that the problem is gone and "
            "say so (verify).", handoffs.now(), handoff_id=h["id"])
    return _view(await store.get_handoff(h["id"]))


@router.post("/v1/handoffs/{handoff_id}/verify")
async def verify(handoff_id: str, body: dict, request: Request, store: StoreDep,
                 principal: PrincipalDep) -> dict:
    """After the deploy, the production agent (or a person) says whether the
    problem is gone: verified, or reopened for another fix."""
    h = await _the(store, handoff_id, principal)
    if _person(principal):
        await _steerer(request, store, principal, "verifying a fix")
    ok = body.get("ok")
    if not isinstance(ok, bool):
        raise HTTPException(400, "ok: true (the problem is gone) or false (still there)")
    evidence = " ".join(str(body.get("evidence") or "").split())[:500]
    from axor_backend import pii

    evidence = pii.redact_text(evidence, fields=await handoffs.team_fields(store))
    to = "verified" if ok else "reopened"
    result = {**h["result"], "verify": {"ok": ok, "evidence": evidence, "ts": handoffs.now()}}
    if not await store.move_handoff(h["id"], from_status=("deployed", "merged"), status=to,
                                    ts=handoffs.now(), result=result):
        raise HTTPException(409, f"this handoff is {h['status']}: nothing deployed to check")
    await audit.record(store, request, f"handoff_{to}", h["from_node"], case=h["id"],
                       **({"evidence": audit.first_words(evidence)} if evidence else {}),
                       **({} if _person(principal) else {"who": f"agent:{h['from_node']}"}))
    await handoffs.push(request, to, h)
    return _view(await store.get_handoff(h["id"]))


@router.get("/v1/handoffs/{handoff_id}/evidence")
async def evidence(handoff_id: str, request: Request, store: StoreDep,
                   principal: PrincipalDep) -> dict:
    """Every act of this handoff on the audit trail, in order, each with its
    place in the trail's hash chain (audit_chain.verify checks the trail)."""
    if not _person(principal):
        raise HTTPException(403, "a person reads the evidence")
    h = await _the(store, handoff_id, principal)
    from axor_backend import audit_chain
    from axor_backend.tenancy import current_org_id

    rows = await store.vault_audit_chain(audit.KIND)
    ok = audit_chain.verify(rows, current_org_id(), audit.KIND)["ok"]
    acts = []
    for r in rows:
        entry = r["entry"]
        if isinstance(entry, str):
            import json

            entry = json.loads(entry)
        entry = entry if isinstance(entry, dict) else {}
        if (entry.get("detail") or {}).get("case") == h["id"]:
            acts.append({**entry, "row_hash": r["row_hash"], "prev_hash": r["prev_hash"]})
    return {"handoff": _view(h, full=False), "acts": acts, "chain_ok": ok}
