"""What waits for the person, in one request — the phone's first screen.

``GET /v1/inbox`` (contract: docs/remote-sessions-protocol-v0.1.md, "Inbox").
Each part is what an existing surface already shows, read the same way and
narrowed to the caller: calls a rule refused that wait for an "allow once",
held agent messages and pair requests for THEIR
sessions, the incidents that need a look (one per group, not per call), what
observe mode would have refused (one quiet line per session and day, not
counted), the agent trees waiting for
their owner — after the plan, or on a step's question — what went quiet or
runs out (`service`: the caller's own machine, a production agent, MCP tools
waiting for approval, the license), as it is now, the caller's repositories
that switch their agents' hooks off (`hooks_off`, not counted), the caller's own
tools guarded less than a repository's factory there asks (`tools_low`,
"Orca on KOMPUTER is not guarded") — and, for an owner or
admin, the operator keys nobody has vouched for yet. Sessions running on a laptop are not
here: they are end-to-end encrypted, and the phone adds them itself.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Request

from axor_backend import incidents
from axor_backend.examples import is_real_node, without_examples
from axor_backend.routers.pair_api import PAIR_TTL, _mine, _person
from axor_backend.routers.runs import SEARCH_SCAN
from axor_backend.tenancy import current_org_id

router = APIRouter(tags=["inbox"])

MAX_ITEMS = 50
MAX_TEXT = 500
# an ask older than this waits for nobody: its call waited seconds on the
# laptop, and an hour on the agent has gone on without it
ASK_KEEP = timedelta(hours=1)
# a machine or an agent silent longer than this is off, not news
QUIET_KEEP = timedelta(days=3)
# the license is said this many days before it ends (the push starts at 30)
LICENSE_DAYS = 7


def _title(profiles: dict[str, dict], node_id: str | None) -> str:
    p = profiles.get(node_id or "") or {}
    return str(p.get("title") or p.get("repo_label") or node_id or "")


def _where(profiles: dict[str, dict], node_id: str) -> str:
    """Where it happened, in the person's words: the session's folder (its
    repository), else its title, else the node id."""
    p = profiles.get(node_id) or {}
    return str(p.get("repo_label") or p.get("title") or node_id)


def _observed(items: list[dict[str, Any]], profiles: dict[str, dict]) -> list[dict[str, Any]]:
    """What observe mode would have refused, as one quiet line per session and
    day: a record the operator chose to keep, not a decision waiting."""
    lines: dict[tuple[str, str], dict[str, Any]] = {}
    for i in items:   # newest first
        node, day = str(i["node_id"]), str(i["ts"] or "")[:10]
        line = lines.get((node, day))
        if line is None:
            lines[(node, day)] = {"node_id": node, "where": _where(profiles, node), "day": day,
                                  "count": i["count"], "ts": i["ts"],
                                  "first_ts": i.get("first_ts") or i["ts"], "ids": [i["id"]]}
        else:
            line["count"] += i["count"]
            line["first_ts"] = min(str(line["first_ts"] or ""), str(i.get("first_ts") or i["ts"]))
            line["ids"].append(i["id"])
    return list(lines.values())[:MAX_ITEMS]


def _may_vouch(principal: Any) -> bool:  # noqa: ANN401
    if principal is None or getattr(principal, "kind", None) == "master":
        return True
    if getattr(principal, "kind", None) == "user":
        return getattr(principal, "role", None) in ("owner", "admin")
    return principal.may("admin")


async def _trees(request: Request) -> list[dict]:
    """The trees queued from the console that wait for the caller: after
    their plan, or on a step's question (routers/machines_api) — the jobs the
    caller may see, as the job list shows them."""
    from axor_backend.routers.machines_api import MAX_PLAN, _may_steer, _visible

    store = request.app.state.store
    jobs = await store.list_machine_jobs(state="running", limit=MAX_ITEMS,
                                         **(await _visible(request) or {}))
    out = []
    for j in jobs:
        p = j.get("progress") or {}
        if j.get("kind") != "tree_run" or not p.get("waiting") or j.get("cancel_requested") \
                or not await _may_steer(request, j):
            continue
        out.append({"job_id": j["job_id"], "tree_run": str(p.get("tree_run") or ""),
                    "task": str((j.get("spec") or {}).get("task") or "")[:MAX_TEXT],
                    "node": p["waiting"], "wait": str(p.get("wait") or ""),
                    "waits": "question" if p.get("question") else "plan",
                    **({"question": str(p["question"])[:MAX_PLAN]} if p.get("question")
                       else {"plan": str(p.get("plan") or "")[:MAX_PLAN]}),
                    "ts": j["updated_ts"]})
    return out


async def _handoffs(store: Any, principal: Any) -> list[dict]:  # noqa: ANN401
    from axor_backend import permissions

    if principal is not None and getattr(principal, "kind", None) == "key" \
            or not await permissions.may(store, principal, "production"):
        return []
    out = []
    for h in await store.list_handoffs(limit=MAX_ITEMS * 2):
        held = [n for n in await store.handoff_notes(h["id"])
                if n["held"] and not n["dismissed_ts"]] \
            if h["status"] in ("fixing", "fix_proposed", "merged", "deployed", "reopened") else []
        waits = ("fixer" if h["status"] in ("open", "reopened") else "message" if held
                 else "fix" if h["status"] == "fix_proposed" else None)
        if waits:
            out.append({"id": h["id"], "node_id": h["from_node"], "title": h["title"],
                        "status": h["status"], "waits": waits, "held": len(held),
                        "ts": h["updated_ts"]})
    return out[:MAX_ITEMS]


async def _service(request: Request, profiles: dict[str, dict],
                   off_call: set[str]) -> list[dict]:
    """What went quiet or runs out, read from how things are now: a card goes
    by itself once the machine or the agent is back, the tools are decided,
    the license is renewed."""
    from axor_backend import push_text
    from axor_backend.licensing import days_until, stored_license
    from axor_backend.routers.machines_api import _owner
    from axor_backend.routers.mcp_api import GATE, _status

    store = request.app.state.store
    since = (datetime.now(UTC) - QUIET_KEEP).isoformat()
    out: list[dict[str, Any]] = []
    # "Mark as seen" (PUT /v1/incidents/status, id "<kind>:<id>") covers this
    # silence: back and quiet again, it is news again
    decided = await store.incident_statuses()

    def news(kind: str, id_: str, quiet_ts: str | None) -> bool:
        status, seen = decided.get(f"{kind}:{id_}") or ("new", "")
        return bool(quiet_ts) and quiet_ts > since and (
            status == "new" or incidents.later(quiet_ts, seen))

    owner = await _owner(request)
    mine = [m for m in await store.list_machines() if m["owner"] == owner]
    for m in mine:
        if news("machine_quiet", m["machine_id"], m["quiet_ts"]):
            out.append({"kind": "machine_quiet", "id": m["machine_id"],
                        "name": m["host"] or m["machine_id"], "count": m["running"] or 0,
                        "ts": m["last_seen"]})
    for r in await store.list_reported():
        node = r["node_id"]
        if news("node_stale", node, r["stale_notified"]) and is_real_node(node) \
                and node not in off_call and push_text.pushes("node_stale", node, profiles):
            out.append({"kind": "node_stale", "id": node, "name": _title(profiles, node),
                        "ts": r["updated_ts"]})
    # one card for all of them: they are decided on one page. A laptop's gate
    # is its owner's
    gates = {f"{GATE}{m['machine_id']}" for m in mine}
    changed = [r for r in await store.list_mcp_servers()
               if r["approved_hash"]
               and (not r["node_id"].startswith(GATE) or r["node_id"] in gates)
               and r["node_id"] not in off_call and await _status(store, r) == "pending"]
    if changed:
        out.append({"kind": "mcp_drift", "id": "mcp",
                    "name": ", ".join(sorted({r["server"] for r in changed}))[:MAX_TEXT],
                    "count": len({r["server"] for r in changed}),
                    "ts": max(r["updated_ts"] for r in changed)})
    if _may_vouch(getattr(request.state, "principal", None)):
        lic = stored_license(request.app.state, current_org_id())
        left = days_until(lic.expires_at) if lic is not None else None
        if left is not None and -30 <= left <= LICENSE_DAYS:
            out.append({"kind": "license_expiring", "id": "license", "name": lic.expires_at[:10],
                        "count": left, "ts": None})
    return out[:MAX_ITEMS]


async def _hooks_off(request: Request) -> list[dict]:
    """The caller's repositories whose own files switch their agents' hooks
    off, as their machines last said: a session Axor does not start there (an
    IDE's, a desktop app's) runs with no rules and no record. Gone once the
    setting is."""
    from axor_backend.routers.machines_api import _owner

    owner = await _owner(request)
    since = (datetime.now(UTC) - QUIET_KEEP).isoformat()
    return [{"machine_id": m["machine_id"], "host": m["host"] or m["machine_id"],
             "path": r["path"], "name": r["label"] or r["path"], "files": r["hooks_off"]}
            for m in await request.app.state.store.list_machines()
            if m["owner"] == owner and m["last_seen"] > since
            for r in m["repos"] or [] if r.get("hooks_off")][:MAX_ITEMS]


async def _tools_low(request: Request) -> list[dict]:
    """The caller's tools whose level is below what a repository's factory
    settings on that computer ask (routers/tools_api): its work there is
    refused until it is checked again or connected. Gone once it holds."""
    from axor_backend.routers.machines_api import _owner
    from axor_backend.routers.tools_api import low_tools

    owner = await _owner(request)
    since = (datetime.now(UTC) - QUIET_KEEP).isoformat()
    return [t for m in await request.app.state.store.list_machines()
            if m["owner"] == owner and m["last_seen"] > since
            for t in low_tools(m)][:MAX_ITEMS]


@router.get("/v1/inbox")
async def inbox(request: Request) -> dict:
    store = request.app.state.store
    principal = getattr(request.state, "principal", None)
    profiles = await store.node_kinds()
    # a team runner's job's sessions: only to whoever is on call for that
    # runner (routers/runners_api) — its asks, incidents, held messages and
    # pair requests, and so the counts too
    from axor_backend.routers.runners_api import note_person, off_call_of, runner_links

    await note_person(store, principal)
    links = await runner_links(store, request.app.state, profiles)
    off_call = off_call_of(principal, links)

    # someone else's sessions left out in the query, before its limit
    held = await store.held_notes(not_to=sorted({node for node, p in profiles.items()
                                                 if not _mine(principal, p)} | off_call))
    held_out = [{"id": n["id"], "node_id": n["node_id"], "title": _title(profiles, n["node_id"]),
                 "from_node": n["from_node"], "from_title": _title(profiles, n["from_node"]),
                 "text": n["text"][:MAX_TEXT], "ts": n["ts"], "taint": n["taint"]}
                for n in held[:MAX_ITEMS]]

    since = (datetime.now(UTC) - PAIR_TTL).isoformat()
    if _person(principal):
        requests = await store.pair_requests_of(developer=str(principal.email), since=since)
    else:
        requests = await store.pair_requests_of(since=since)
    pair_out = [{"id": r["id"], "node_id": r["node_id"], "title": _title(profiles, r["node_id"]),
                 "by": r["by"], "ts": r["ts"]}
                for r in requests if r["status"] == "pending"
                and r["node_id"] not in off_call][:MAX_ITEMS]

    # calls a rule refused that a sidecar asked to allow once (routers/asks_api);
    # a team runner's job's, only to its on-call (routers/runners_api)
    others = {node for node, p in profiles.items() if not _mine(principal, p)} | off_call
    asks = await store.open_asks((datetime.now(UTC) - ASK_KEEP).isoformat(),
                                 not_to=sorted(others))
    asks_out = []
    for a in asks[:MAX_ITEMS]:
        # the list card says the rule and, a runner's, the runner and for whom
        runner = links.get(a["node_id"])
        asks_out.append({
            "id": a["id"], "node_id": a["node_id"], "title": _title(profiles, a["node_id"]),
            "agent": str((profiles.get(a["node_id"]) or {}).get("agent") or ""),
            "detail": a["detail"][:MAX_TEXT], "rule": a["rule"], "rule_what": a["rule_what"],
            "sources": a["sources"], "ts": a["ts"],
            **({"runner": runner["host"], "asked_for": runner["asked_for"]} if runner else {})})

    items = await without_examples(store, await incidents.incidents(store, SEARCH_SCAN))
    # what the workspace's own agents did: an example's or the demo node's
    # incident is the product showing itself, not a decision waiting for anyone
    # (and a runner's, only to its on-call)
    own = [i for i in items if i["status"] == "new" and is_real_node(str(i.get("node_id") or ""))
           and str(i.get("node_id") or "") not in off_call]
    # one card per group (incidents.py groups a session's same calls of a day),
    # said where: the session's folder, not its node id
    fresh = [{**i, "where": _where(profiles, str(i["node_id"]))}
             for i in own if i["kind"] in incidents.NEEDS_A_LOOK]
    caught = [i for i in fresh if i["kind"] in incidents.CAUGHT]
    observed = _observed([i for i in own if i["kind"] == "would_refuse"], profiles)

    keys = []
    # a key nobody vouched for holds nothing back from a machine connected after
    # it was made (connect pins every key listed then); only one connected
    # earlier waits for a vouch, and only another person's key can give it. So
    # asked only when something checks signatures (a machine, an agent of the
    # workspace's own) and someone else holds a key: alone, nobody could answer
    checked = (await store.list_machines()
               or any(is_real_node(n) for n in await store.all_reported()))
    live = [k for k in await store.operator_keys_list() if not k["revoked_ts"]]
    if checked and _may_vouch(principal):
        keys = [{"operator_id": k["operator_id"], "label": k["label"], "email": k["email"],
                 "created_ts": k["created_ts"]}
                for k in live if not k["endorsement"]
                and any(o["email"] != k["email"] for o in live)][:MAX_ITEMS]

    from axor_backend.routers.coding_api import _card, suggestions_for

    suggested = [_card(x) for x in await suggestions_for(request, store)][:MAX_ITEMS]

    # a production agent's handoffs waiting on a person: who fixes it, a held
    # message of its thread, a fix to look at — to whoever steers production
    # agents (handoffs.py)
    handoffs_out = await _handoffs(store, principal)
    # agent trees waiting for their owner's word (routers/machines_api)
    trees_out = await _trees(request)
    service_out = await _service(request, profiles, off_call)
    # a colleague asks for the caller's computer, or answered (routers/neighbours_api)
    from axor_backend.routers.neighbours_api import waiting_for

    neighbours_out = (await waiting_for(request))[:MAX_ITEMS]
    tools_low = await _tools_low(request)

    # what waits, by the agent it is about: Agents marks those "needs you" and
    # counts them as `waiting` counts them — one definition, made here. An
    # incident is not in it: the agent went on, nobody waits on a person.
    nodes: dict[str, int] = {}
    for item in [*asks_out, *held_out, *pair_out]:
        node = str(item.get("node_id") or "")
        if node:
            nodes[node] = nodes.get(node, 0) + 1
    # a tree waiting for its owner: on the tree's own row
    for t in trees_out:
        if t["tree_run"]:
            nodes[t["tree_run"]] = nodes.get(t["tree_run"], 0) + 1
    return {"asks": asks_out, "held_messages": held_out, "pair_requests": pair_out,
            "incidents": {"new": len(fresh), "items": fresh[:5],
                          # a coding menu's Inbox: only what puts the work in doubt
                          "caught": {"new": len(caught), "items": caught[:5]}},
            "observed": observed,
            "operator_keys": keys,
            # what agents keep running into: an allowlist entry to offer, to
            # whoever may grant exceptions (suggestions.py)
            "suggestions": suggested,
            "handoffs": handoffs_out,
            "trees": trees_out,
            "service": service_out,
            "neighbours": neighbours_out,
            # not counted, and not in `service`: a console from before it breaks
            # on a kind it does not know
            "hooks_off": await _hooks_off(request),
            # ...as are the caller's tools guarded less than a factory asks
            "tools_low": tools_low,
            "nodes": nodes,
            # what blocks someone until a person answers: an agent stopped on an
            # ask, a held message, a pair request, a key to vouch for, a
            # handoff with no fixer, a tree at its pause. The badge counts this.
            "waiting": len(asks_out) + len(held_out) + len(pair_out) + len(keys)
            + len(handoffs_out) + len(trees_out) + len(neighbours_out),
            # what a person should see but nobody waits on: new incidents (the
            # work went on), rules to offer the team, what went quiet
            "to_look": len(fresh) + len(suggested) + len(service_out) + len(tools_low),
            # both, as before (older consoles read it); the observe-mode lines
            # are not counted: nothing waits on them
            "total": len(asks_out) + len(held_out) + len(pair_out) + len(fresh) + len(keys)
            + len(suggested) + len(handoffs_out) + len(trees_out) + len(service_out)
            + len(neighbours_out)}
