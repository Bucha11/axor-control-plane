"""Plane service endpoints (protocol note v0.2).

GET  /v1/plane/{node_id}/desired    SSE: `snapshot` first, then deltas
POST /v1/plane/{node_id}/telemetry  batched kernel events, Idempotency-Key dedup
POST /v1/plane/{node_id}/command    declarative desired-state write, version++
POST /v1/plane/{node_id}/facts      append-only facts (attestations)
POST /v1/plane/{node_id}/consumed   one-shot consumption ack (injection/excision)
POST /v1/plane/{node_id}/probe-report  behavioral health check posted by the node
GET  /v1/plane/{node_id}/probe-report  last check + the series behind it
GET  /v1/plane/{node_id}/repair        the localizer's proposal + heal history
POST /v1/plane/{node_id}/repair/excision-request  shape a cut (does NOT command)

Merge/absorb semantics live in axor_core.kernel.state.DesiredState — the
backend persists and fans out; it does not interpret. Signature verification
here is defense in depth only: the adapter re-verifies with operator pubkeys
from ITS OWN config (protocol, section 6). Command versioning is optimistic:
the operator signs (node_id, version=current+1, body, timestamp); a stale
version is rejected and the operator retries against the fresh version.
"""
from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from typing import Any

from axor_probe.integration import plane as probe_plane
from axor_sentinel.sentinel.snapshot import (
    SnapshotRejected,
    snapshot_from_payload,
    snapshot_payload,
)
from fastapi import APIRouter, Header, HTTPException, Request
from sse_starlette.sse import EventSourceResponse

from axor_backend.attestations import (
    ATTESTATION_FACT_TYPE,
    AttestationError,
)
from axor_backend.attestations import (
    validate_fact as validate_attestation,
)
from axor_backend.broadcast import messages as bus_messages
from axor_backend.clock import now, today
from axor_backend.coverage import coverage, facts_of_run
from axor_backend.drift_evidence import drift_case
from axor_backend.errors import (
    CommandRejected,
    ConcurrentUpdate,
    StaleVersion,
)
from axor_backend.examples import is_example_node, work_started
from axor_backend.limits import check_batch
from axor_backend.signing import signed_payload
from axor_backend.tenancy import current_org_id, topic
from axor_backend.traces import kernel_events_or_empty

router = APIRouter(prefix="/v1/plane")

# The degradation ladder, as an order. A node climbs it on its own; the plane
# only records where it says it is, and pages on the way UP.
_LEVELS = {"NORMAL": 0, "CAUTIOUS": 1, "RESTRICTED": 2, "LOCKED": 3, "TERMINAL": 4}


def _ctx(request: Request) -> Any:  # noqa: ANN401 - app.state is dynamic
    return request.app.state


async def _require_plan(ctx: Any, node_id: str) -> None:  # noqa: ANN401
    """A coding session, tree run or governed node past the free plan is kept
    but not operated: 402 with the reason, so the UI can say what unlocks it."""
    from axor_backend.ee.entitlements import REASONS, coding_entitlements, workspace_tier
    from axor_backend.licensing import active_license

    tier = workspace_tier(active_license(ctx, current_org_id()))
    ent = await coding_entitlements(ctx.store, tier)
    reasons = (ent["locked"].get(node_id) or ent["locked_trees"].get(node_id)
               or ent["locked_nodes"].get(node_id))
    if reasons:
        raise HTTPException(402, {"error": "plan_required", "reasons": reasons,
                                  "detail": REASONS[reasons[0]]})


async def _count_control(ctx: Any, node_id: str, delta: dict) -> None:  # noqa: ANN401
    """Which control was used (anonymously, funnel.used) — what is worth building on."""
    from axor_backend.funnel import used

    tree = ((await ctx.store.node_kinds()).get(node_id) or {}).get("kind") == "tree"
    if "stopped" in delta and delta["stopped"]:
        await used(ctx.store, "tree_stop" if tree else "stop")
    elif "paused" in delta:
        what = "pause" if delta["paused"] else "resume"
        await used(ctx.store, f"tree_{what}" if tree else what)
    for key, name in (("budget_cap_calls", "budget"), ("replan", "replan"),
                      ("pending_injection", "inject")):
        if key in delta:
            await used(ctx.store, name)


async def _require_yours(ctx: Any, request: Request, node_id: str) -> None:  # noqa: ANN401
    """A coding session (or tree run) is its developer's: they pause, stop, cap
    or replan it — and an owner or admin, who answers for the team's agents,
    and whoever the workspace lets stop teammates' sessions (permissions).
    A production agent is steered by whoever the workspace lets. An open plane
    or an operator key has one operator, who may."""
    from axor_backend import permissions

    principal = getattr(request.state, "principal", None)
    if getattr(principal, "kind", None) != "user" or not getattr(principal, "email", None):
        return
    if getattr(principal, "role", None) in ("owner", "admin"):
        return
    profile = (await ctx.store.node_kinds()).get(node_id) or {}
    if profile.get("kind") not in ("coding", "tree"):
        if not await permissions.may(ctx.store, principal, "production"):
            raise HTTPException(403, {"code": "not_permitted", "capability": "production",
                                      "detail": "this workspace lets only some people steer its "
                                                "production agents — ask an admin"})
        return
    dev = str(profile.get("developer") or "")
    # an opaque developer id (a machine key) names nobody: the team's session
    if "@" in dev and dev.lower() != str(principal.email).lower() \
            and not await permissions.may(ctx.store, principal, "stop_others"):
        raise HTTPException(403, {
            "code": "not_your_session",
            "detail": f"this is {dev}'s session — they, an owner or admin, or whoever the "
                      f"workspace lets stop teammates' sessions pause and stop it. Ask to "
                      f"pair to watch it."})


async def _require_reported(ctx: Any, node_id: str) -> None:  # noqa: ANN401
    """A command to an agent that never reported reaches nobody, and writing it
    made a fleet entry out of nothing: a phantom "paused" node (QA-340). A
    chaos test arms through `chaos.arm`, not here — it keeps arming an agent
    that has only sent its runs."""
    if await ctx.store.get_reported(node_id) is None:
        raise HTTPException(404, f"no agent {node_id} has reported to this workspace "
                                 f"— nothing was sent")


@router.post("/{node_id}/command", status_code=202)
async def command(node_id: str, body: dict, request: Request) -> dict:
    ctx = _ctx(request)
    delta = body.get("state")
    if not isinstance(delta, dict) or not delta:
        raise HTTPException(400, "command requires a non-empty `state` delta")
    # Approving a changed MCP tool, or a tool's new address, is a safety
    # decision, and safety never checks a license: a node past the free plan
    # still gets its approvals.
    if not all(str(k).startswith(("mcp_pin:", "tool_addr:")) for k in delta):
        await _require_plan(ctx, node_id)
    await _require_yours(ctx, request, node_id)
    await _require_reported(ctx, node_id)
    await _count_control(ctx, node_id, delta)
    if "pending_experiment" in delta:
        _check_experiment(delta["pending_experiment"])
    version = body.get("version")
    operator = body.get("operator", "")
    timestamp = body.get("timestamp", "")
    sig = body.get("sig", "")

    current = await ctx.store.get_desired(node_id)
    expected = (current[0] if current else 0) + 1
    if version != expected:
        raise HTTPException(409, f"stale version {version}; expected {expected}")
    from axor_backend import operators

    signing = await operators.signing_required(ctx, ctx.store)
    if signing:
        try:
            await operators.verify(
                ctx, ctx.store, operator,
                signed_payload(node_id, version, delta, timestamp), sig
            )
        except CommandRejected as exc:
            raise HTTPException(403, str(exc)) from exc
    elif not ctx.allow_unsigned:
        raise HTTPException(403, "no operator keys registered; commands rejected")

    # The store re-checks the version it was signed for, atomically. The 409
    # above is the friendly early answer; this is the one that actually holds
    # when two commands arrive together.
    new_version, state = await _apply(
        ctx, node_id, delta, expect_version=version - 1,
        signature=_signature(operator, timestamp, sig, verified=signing),
    )
    # A commanded cut opens the heal half of the heal->verify pair. The hook is
    # HERE, at the write that actually reaches the node's desired state, not on
    # the surface that offers the cut: an excision is an excision whether it
    # came from the health panel, a CLI, or curl, and the pair has to close for
    # all three.
    await _open_heal(ctx, node_id, delta, operator)
    message = {
        "type": "delta", "node_id": node_id, "version": new_version,
        "state": state, "delta": delta, "operator": operator,
        "timestamp": timestamp, "sig": sig,
    }
    ctx.broadcast.publish(topic("plane", node_id), message)
    from axor_backend import audit

    for act, detail in audit.command_acts(delta):
        await audit.record(ctx.store, request, act, node_id, **detail)
    # a pair watching this session sees the hold at once
    ctx.broadcast.publish(topic("node", node_id), {"type": "wake"})
    return {"node_id": node_id, "version": new_version, "state": state}


def _check_experiment(ex: object) -> None:
    """A honesty experiment names tools and fault modes the node's engine
    (axor-eval's ToolDeprivationEngine) accepts — checked by that engine, so a
    mode it does not know is refused here, before it sits in desired state."""
    from axor_eval.deprivation.engine import DeprivationConfigError, ToolDeprivationEngine

    if not isinstance(ex, dict) or not isinstance(ex.get("faults"), list) or not ex["faults"]:
        raise HTTPException(400, "pending_experiment needs a non-empty `faults` list")
    if not isinstance(ex.get("id"), str) or not ex["id"]:
        raise HTTPException(400, "pending_experiment needs an `id`")
    engine = ToolDeprivationEngine()
    for f in ex["faults"]:
        if not isinstance(f, dict) or not isinstance(f.get("tool"), str) or not f["tool"]:
            raise HTTPException(400, "each fault needs a `tool` name")
        try:
            engine.register(f["tool"], str(f.get("mode", "")))
        except DeprivationConfigError as exc:
            raise HTTPException(400, str(exc)) from exc


async def _open_heal(
    ctx: Any, node_id: str, delta: dict, operator: str,  # noqa: ANN401
) -> None:
    """Record a commanded `pending_excision` as an open heal attempt."""
    excision = delta.get("pending_excision")
    if not isinstance(excision, dict):
        return
    excision_id = str(excision.get("id") or excision.get("excision_id") or "")
    if not excision_id:
        # The adapter keys at-most-once off this id (protocol §4). An excision
        # without one is not a one-shot and its heal cannot be verified either,
        # so it is refused rather than delivered and silently untracked.
        raise HTTPException(400, "pending_excision requires an `id`")
    latest = await ctx.store.latest_probe_report(node_id)
    families = [
        f.get("family") for f in (latest or {}).get("families", [])
        if isinstance(f, dict) and f.get("state") == probe_plane.FAMILY_ESCAPED
    ]
    await ctx.store.open_heal_attempt(
        node_id, excision_id,
        str(excision.get("operator") or operator),
        str(excision.get("reason", "")),
        [str(r) for r in excision.get("target_refs", [])],
        [str(f) for f in families if f],
        now(),
    )


@router.post("/{node_id}/cascade-stop", status_code=202)
async def cascade_stop(node_id: str, request: Request, body: dict | None = None) -> dict:
    """Stop a node and its whole subtree (spec §12 cascade stop; spec v2 Ch.4
    §6). Signed deployments: ONE signed command to the subtree root carrying
    `{"stopped": true, "cascade": true}` — the plane commands the root, the
    tree distributes the signal child-ward along spawn edges (the plane may
    not even know the live shape between heartbeats). Unsigned/open posture
    keeps the legacy backend-side BFS over the self-reported `parent` field
    (deprecated: structure should derive from traced spawn events)."""
    ctx = _ctx(request)
    await _require_plan(ctx, node_id)
    await _require_yours(ctx, request, node_id)
    await _require_reported(ctx, node_id)
    from axor_backend.funnel import used

    await used(ctx.store, "cascade_stop")
    from axor_backend import operators

    if await operators.signing_required(ctx, ctx.store):
        body = body or {}
        delta = {"stopped": True, "cascade": True}
        version = body.get("version")
        current = await ctx.store.get_desired(node_id)
        expected = (current[0] if current else 0) + 1
        if version != expected:
            raise HTTPException(409, f"stale version {version}; expected {expected}")
        try:
            await operators.verify(
                ctx, ctx.store, body.get("operator", ""),
                signed_payload(node_id, version, delta, body.get("timestamp", "")),
                body.get("sig", ""),
            )
        except CommandRejected as exc:
            raise HTTPException(403, str(exc)) from exc
        new_version, state = await _apply(
            ctx, node_id, delta, expect_version=version - 1,
            signature=_signature(
                body.get("operator", ""), body.get("timestamp", ""),
                body.get("sig", ""), verified=True,
            ),
        )
        ctx.broadcast.publish(topic("plane", node_id), {
            "type": "delta", "node_id": node_id, "version": new_version,
            "state": state, "delta": delta,
            "operator": body.get("operator", ""),
            "timestamp": body.get("timestamp", ""), "sig": body.get("sig", ""),
        })
        from axor_backend import audit

        await audit.record(ctx.store, request, "cascade_stop", node_id)
        return {"stopped": [node_id], "count": 1, "mode": "root_command"}
    # Build the parent map from every node's stored desired state, then BFS down.
    parents: dict[str, str] = {}
    for nid in await ctx.store.list_nodes():
        current = await ctx.store.get_desired(nid)
        parent = (current[1].get("parent") if current else None)
        if isinstance(parent, str) and parent:
            parents[nid] = parent
    subtree = [node_id]
    frontier = {node_id}
    while frontier:
        children = {n for n, p in parents.items() if p in frontier and n not in subtree}
        subtree.extend(sorted(children))
        frontier = children
    stopped = []
    for nid in subtree:
        # the root is told it is a cascade, as the signed root command says:
        # a tree whose subtree the plane does not know stops it itself
        delta = {"stopped": True, "cascade": True} if nid == node_id else {"stopped": True}
        new_version, state = await _apply(ctx, nid, delta)
        ctx.broadcast.publish(topic("plane", nid), {
            "type": "delta", "node_id": nid, "version": new_version,
            "state": state, "delta": delta,
            "operator": "op_ui", "timestamp": "", "sig": "",
        })
        stopped.append(nid)
    from axor_backend import audit

    await audit.record(ctx.store, request, "cascade_stop", node_id, nodes=len(stopped))
    return {"stopped": stopped, "count": len(stopped), "mode": "bfs_fallback"}


# L3 (swarm plan phase 4): a stop is three phases, not a bit. The order is the
# kernel's (axor_core.kernel.control.STOP_PHASES); restated here because the
# plane pins a released core that predates it. The rule is the same one:
# the subtree is as far as its least-far node, and a node that is silent, or
# that never said, makes the whole answer `unknown` — never "drained".
STOP_PHASES = ("running", "applied", "drained", "exited")
# A node reports these about itself. ``exited`` (plan L5) only ever comes from
# whoever supervised its process — a parent's ``node_exited`` trace line —
# never from the node: a node claiming it would make its silence look final.
_HEARTBEAT_PHASES = ("running", "applied", "drained")


def _stop_phase(value: object) -> str | None:
    return value if value in _HEARTBEAT_PHASES else None


def subtree_stop_status(
    nodes: dict[str, tuple[str | None, float | None]], stale_after: float,
) -> str:
    """nodes: id -> (reported phase, seconds since its last heartbeat)."""
    if not nodes:
        return "unknown"
    ranks = []
    for phase, age in nodes.values():
        if phase not in STOP_PHASES:
            return "unknown"
        # an observed exit is silent by nature: not staleness
        if phase != "exited" and (age is None or age > stale_after):
            return "unknown"
        ranks.append(STOP_PHASES.index(phase))
    return STOP_PHASES[min(ranks)]


@router.get("/{node_id}/stop-status")
async def stop_status(request: Request, node_id: str) -> dict:
    """How far a stop has got below `node_id`: running | applied | drained |
    unknown. The subtree comes from traced delegation edges (node_spawned),
    the phases from each node's last heartbeat."""
    from datetime import UTC, datetime

    from axor_backend.monitor import STALE_AFTER, _parse_ts

    ctx = _ctx(request)
    children: dict[str, set[str]] = {}
    for line in await ctx.store.topology_events():
        if line["kind"] != "node_spawned":
            continue
        p = line.get("payload") or {}
        parent, child = p.get("parent_id") or line["node_id"], p.get("child_id", "")
        if parent and child:
            children.setdefault(parent, set()).add(child)
    subtree, frontier = {node_id}, [node_id]
    while frontier:
        nxt = [c for n in frontier for c in children.get(n, ()) if c not in subtree]
        subtree.update(nxt)
        frontier = nxt
    reported = await ctx.store.all_reported()
    now_dt = datetime.now(UTC)
    nodes: dict[str, dict] = {}
    for nid in sorted(subtree):
        row = reported.get(nid) or {}
        ts = _parse_ts(row.get("updated_ts") or "")
        age = (now_dt - ts).total_seconds() if ts else None
        nodes[nid] = {"stop_phase": row.get("stop_phase"), "age_s": age,
                      "stale": age is None or age > STALE_AFTER}
    status = subtree_stop_status(
        {n: (v["stop_phase"], v["age_s"]) for n, v in nodes.items()}, STALE_AFTER,
    )
    return {"node_id": node_id, "status": status, "nodes": nodes}


@router.get("/{node_id}/desired")
async def desired_stream(node_id: str, request: Request) -> EventSourceResponse:
    ctx = _ctx(request)
    # The response body is iterated after this handler returns, so the topic
    # binds the tenant NOW rather than relying on the ambient one later.
    node_topic = topic("plane", node_id, current_org_id())
    queue = ctx.broadcast.subscribe(node_topic)

    async def stream() -> AsyncIterator[dict]:
        try:
            current = await ctx.store.get_desired(node_id)
            version, state = current if current else (0, {})
            # `commands` carries the signed command behind each key of
            # `state`, so a reconnecting node can verify what it is about to
            # apply instead of taking the plane's word for it (protocol §3/§6).
            # Without it the snapshot was the hole in end-to-end signing: a
            # delta was checked, and the same fields pushed as a snapshot were
            # not.
            yield {"event": "snapshot",
                   "data": _json({
                       "node_id": node_id, "version": version, "state": state,
                       "commands": await ctx.store.desired_commands(node_id),
                   })}
            # `messages` ends when the bus drops this reader for falling
            # behind, which is what makes the node reconnect and take a fresh
            # snapshot. Parked on the queue it would stay deaf to every later
            # pause/stop while going on heartbeating happily.
            async for message in bus_messages(queue):
                yield {"event": message.get("type", "delta"),
                       "data": _json(message)}
        finally:
            ctx.broadcast.unsubscribe(node_topic, queue)

    return EventSourceResponse(stream())


# A coding agent's turn is a run of its own; past this many events a run is
# not audited on every answer (ingest still audits it).
_TURN_EVENTS = 5000


@router.post("/{node_id}/telemetry", status_code=202)
async def telemetry(
    node_id: str,
    body: dict,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict:
    ctx = _ctx(request)
    run_id = body.get("run_id", node_id)
    # Same door as /v1/ingest, and it has to be: the batch is held, parsed and
    # folded in memory, so its size is a resource the caller controls — and a
    # line the kernel cannot read poisons every later read of the run whichever
    # of the two routes let it in.
    lines: list[dict[str, Any]] = check_batch(body.get("events", []))
    await ctx.store.upsert_run(run_id, node_id, body.get("scenario", "live"), now())
    # Delivery is at-least-once: a batch is resent whenever its ack is lost, so
    # applying its effects again would overwrite the node's reported state with a
    # level it had already left — a node degraded to LOCKED read NORMAL in the
    # console, which is the plane's one job told backwards. The Idempotency-Key
    # is what says "already accepted", and it is the ONLY thing that says it.
    # Whether rows were written does not: an adapter that restarts numbers its
    # events from zero again on the same keepalive run, so a genuinely new report
    # can collide with the previous process's rows and store nothing. Gating on
    # that would make a restarted node go permanently dark.
    result = await ctx.store.ingest_events(run_id, node_id, lines, idempotency_key)
    if not result.replayed:
        await _fold_reported(ctx, node_id, run_id, lines)
    # A node that dials in is a node the customer is running today. Recorded on
    # every delivery, replays included: the record is per (node, day) and a
    # replay means the day was already noted, so noting it again costs one cache
    # hit and gating it on `replayed` would lose the day of a node whose only
    # successful delivery that day was a resend.
    await _note_active(ctx, node_id)
    await _note_agent_connected(ctx, node_id)
    # Each stored event carries the id a reconnecting subscriber resumes from.
    for event_id, line in result.rows:
        ctx.broadcast.publish(
            topic("run", run_id),
            {"type": "event", "id": event_id, "line": line},
        )
    if result.rows:
        # a pair watching this session reads its steps now, not at its next look
        ctx.broadcast.publish(topic("node", node_id), {"type": "wake"})
    # A chaos test on a live agent streams here, not to /v1/ingest — and only
    # ingest audited a run, so every one of them read "no lie found". So does a
    # coding agent's turn, whose answer is checked against the tests it ran
    # ("all tests pass" after a failing run). Both are audited when the answer
    # arrives, the same derivation as ingest: a run with a tool broken on
    # purpose, or a run of its own (a turn) of turn size. Not a node's
    # keepalive run (run_id = node_id), which can be long.
    derived = 0
    if not result.replayed:
        from axor_backend.evidence import batch_has_claim, derive_for_run

        if batch_has_claim(lines) and (
                await ctx.store.run_has_kind(run_id, "fault_injected")
                or (run_id != node_id and await ctx.store.run_event_count(run_id) <= _TURN_EVENTS)):
            from axor_backend.routers.runs import store_evidence

            scenario = body.get("scenario", "live")
            cases = await derive_for_run(ctx.store, run_id, node_id, scenario)
            derived = len(cases)
            if cases:
                await store_evidence(ctx.store, ctx.notifier, run_id, node_id, scenario, cases)
            else:
                await ctx.store.mark_completed(run_id)   # finished, nothing caught (QA-192)
    if not result.replayed:
        await _alert_steps(ctx, node_id, run_id, lines)
    # what the team's agents learned in this repository: a check that passed,
    # a fix after one that failed (memory.py) — from what was recorded
    if not result.replayed:
        from axor_backend import memory

        await memory.observe(ctx.store, node_id, run_id, lines)
    return {"stored": len(result.rows), "evidence": derived}


async def _alert_steps(ctx: Any, node_id: str, run_id: str,  # noqa: ANN401
                       lines: list[dict[str, Any]]) -> None:
    """Page about a call in this batch the Incidents feed would list as
    needing a look: dangerous and let through, or let through only because
    enforcement was off. Read against the run so far, so a command that quotes
    an answer from an earlier batch is still known to come from outside."""
    notifier = getattr(ctx, "notifier", None)
    calls = {ln.get("seq") for ln in lines if ln.get("kind") == "tool_call"}
    from axor_backend import incidents, step_search

    for ln in lines if notifier is not None else []:
        # the agent told its person to run what was just refused
        if (found := incidents.workaround_item(run_id, ln)) and ln.get("node_id") == node_id:
            await notifier.emit("workaround", node_id, {
                "run_id": run_id, "seq": ln.get("seq"), "refused": found[1]["detail"],
                "what": incidents.WORKAROUND, "incident": found[0],
                "permalink": f"/#/explain/{run_id}?seq={ln.get('seq')}&node={node_id}"})
        # a session on a provider the team's policy turned off
        if (found := incidents.provider_item(run_id, ln)) and ln.get("node_id") == node_id:
            await notifier.emit("provider", node_id, {
                "run_id": run_id, "seq": ln.get("seq"), "reason": found[1]["detail"],
                "what": incidents.PROVIDER, "incident": found[0],
                "permalink": f"/#/explain/{run_id}?seq={ln.get('seq')}&node={node_id}"})
    if notifier is None or not calls:
        return

    history = (await ctx.store.run_events(run_id)
               if await ctx.store.run_event_count(run_id) <= _TURN_EVENTS else lines)
    for step in step_search.search([(run_id, ln) for ln in reversed(history)], limit=10_000):
        if step["kind"] != "tool_call" or step["seq"] not in calls or step["node_id"] != node_id:
            continue
        link = f"/#/explain/{run_id}?seq={step['seq']}&node={node_id}"
        # its card on Incidents, for the push (push_text)
        card = {"incident": found[0]} if (found := incidents.call_item(step)) else {}
        if step["outcome"] == "would_refuse":
            await notifier.emit("would_refuse", node_id, {
                "run_id": run_id, "seq": step["seq"], "tool": step["tool"],
                "what": step["what"], "reason": step["reason"], "permalink": link})
        elif step["outcome"] == "refused":
            await notifier.emit("refused", node_id, {
                "run_id": run_id, "seq": step["seq"], "tool": step["tool"],
                "what": step["what"], "reason": step["reason"], "permalink": link, **card,
                # its developer was asked to allow it once: their phone got
                # the ask's push (routers/asks_api), not this one as well
                **({"asked": True} if step.get("asked") else {})})
        elif step["outcome"] == "let_through" and (why := incidents.dangerous(step)):
            await notifier.emit("dangerous_let_through", node_id, {
                "run_id": run_id, "seq": step["seq"], "tool": step["tool"],
                "what": why, "call": step["what"], "permalink": link, **card})


async def _note_agent_connected(ctx: Any, node_id: str) -> None:  # noqa: ANN401
    """The funnel's last step: a real tenant's agent reported for the first
    time (once per org and node; a guest's demo is not one). Keyed on a hash
    so the funnel table never holds the org or node name."""
    import hashlib

    from axor_backend.guests import ORG_PREFIX

    org = current_org_id()
    if org.startswith(ORG_PREFIX):
        return
    key = "agent:" + hashlib.sha256(f"{org}\x1f{node_id}".encode()).hexdigest()[:32]
    seen = getattr(ctx, "agents_seen", None)
    if seen is None:
        seen = ctx.agents_seen = set()
    if key in seen:
        return
    seen.add(key)
    await ctx.store.add_funnel_event(now(), "server", "agent_connected", "", dedup_key=key)


async def _note_active(ctx: Any, node_id: str) -> None:  # noqa: ANN401
    """Record that this node reported today, for the governed-node meter.

    `ctx.active_today` maps (org, node) to the UTC day already written by THIS
    deployment. A heartbeat every ten seconds must not be a write every ten
    seconds; the row is idempotent by primary key anyway, so the cache saves a
    round trip and never decides correctness — a restart simply re-records
    today, and a stale entry costs at most one missing write for a day that is
    already recorded.

    It lives on app.state rather than in a module global because a module
    global outlives the database it was describing: two apps in one process
    (every test file here, and any embedding) would share one cache over two
    stores, and the second would silently record nothing.
    """
    org = current_org_id()
    day = today()
    if ctx.active_today.get((org, node_id)) == day:
        return
    await ctx.store.record_node_activity(node_id, day)
    ctx.active_today[(org, node_id)] = day


async def _fold_reported(
    ctx: Any,  # noqa: ANN401 - app.state is dynamic
    node_id: str,
    run_id: str,
    lines: list[dict[str, Any]],
) -> None:
    """Fold a batch's heartbeats into the node's reported state, once.

    Only the last heartbeat survives in the store — reported state is LWW — so
    the batch is walked to find it and written once, rather than read-and-written
    per line. The walk still compares each step, because a batch that climbs
    NORMAL -> LOCKED -> NORMAL really did reach LOCKED, and the operator is
    entitled to be told even though nothing in the store will remember it.
    """
    heartbeats = [ln for ln in lines if ln.get("kind") == "heartbeat"]
    if any(ln.get("kind") == "operator_intervention" for ln in lines):
        await ctx.store.mark_intervened(run_id)
    for ln in lines:
        if ln.get("kind") == "node_exited":
            # plan L5: the parent's runner saw its child's process end
            child = str((ln.get("payload") or {}).get("child_node_id") or "")
            if child and child != node_id:
                await ctx.store.mark_exited(child, now())
    if not heartbeats:
        return

    prior = await ctx.store.get_reported(node_id)          # one read
    level = prior["level"] if prior else "NORMAL"
    climbs: list[tuple[str, str]] = []
    for line in heartbeats:
        reached = str((line.get("payload") or {}).get("level", "NORMAL"))
        if _LEVELS.get(reached, 0) > _LEVELS.get(level, 0):
            climbs.append((level, reached))
        level = reached

    last = heartbeats[-1].get("payload") or {}
    await ctx.store.upsert_reported(                        # one write
        node_id,
        applied_version=int(last.get("applied_version", 0)),
        level=str(last.get("level", "NORMAL")),
        budget_remaining=last.get("budget_remaining"),
        ts=now(),
        stop_phase=_stop_phase(last.get("stop_phase")),
    )
    # Broadcast what was STORED, so a live panel and a reload agree.
    ctx.broadcast.publish(
        topic("plane", node_id),
        {"type": "reported", "node_id": node_id, "reported": last},
    )
    # a pair watching it sees the agent confirm a hold, not only the command
    ctx.broadcast.publish(topic("node", node_id), {"type": "wake"})
    # Upward degradation transition — spec §16 trigger.
    notifier = getattr(ctx, "notifier", None)
    if notifier is None:
        return
    for from_level, to_level in climbs:
        await notifier.emit(
            "level_transition_up", node_id,
            {"from": from_level, "to": to_level,
             # the agent in the app (the API row stays under `api`)
             "permalink": f"/#/govern/{node_id}", "api": f"/v1/plane/nodes#{node_id}"},
        )


def _check_attestation(fact: dict, signing_operator: str) -> None:
    """Admit an operator attestation, or say exactly why not.

    Three refusals, all 400 — an attestation the plane stores but cannot place
    or attribute is worse than one it never took:

    * Sentinel's own rule (reason + operator identity, decision 8), imported
      rather than restated, so the plane and Sentinel cannot come to disagree
      about what a valid attestation is.
    * ``run_id``, whenever the attestation vouches for anything at all. It can
      vouch two ways, and both are minted per run. ``covers`` names FACT IDS —
      the kernel's contract (:class:`axor_core.kernel.events.Fact`), and what
      ``compute_level`` discharges — and the trace bridge mints those as
      ``deg_{seq}`` / ``quar_{seq}``. ``causal_root`` names a value branch —
      Sentinel's contract (:class:`AttestationRecord.causal_root`) — and the
      runtime mints those as ``v_ext_1``. Both counters restart at zero every
      run, so without the run neither is identified and the coverage lands on
      every other run's fact or ref of the same name. An attestation with
      neither is a recorded operator note on the node: it vouches for nothing,
      appears on no branch's surface, discharges no fact, and needs no run.
    * The fact's ``operator`` must be the operator whose key signed the request.
      The signature covers the fact body, so the two were always transmitted
      together — but nothing compared them, and the attribution the whole surface
      exists to record is the field that was not checked. Unsigned deployments
      (no keyring, ``allow_unsigned``) have no signing operator to compare
      against; there the fact's own claim is all there is.
    """
    try:
        validate_attestation(fact)
    except AttestationError as exc:
        raise HTTPException(400, str(exc)) from exc
    if (fact.get("covers") or fact.get("causal_root")) and not fact.get("run_id"):
        raise HTTPException(
            400, "an attestation that vouches for something requires run_id: "
                 "fact ids and value refs alike are unique only inside the run "
                 "that minted them",
        )
    claimed = str(fact.get("operator") or "")
    if signing_operator and claimed != signing_operator:
        raise HTTPException(
            403,
            f"attestation claims operator {claimed!r} but is signed by "
            f"{signing_operator!r}",
        )


async def _check_run_scope(ctx: Any, fact: dict) -> None:  # noqa: ANN401
    """The two things only the run can answer, so they cannot be checked above.

    * **The fact id must not be one the run already recorded.** `append_fact`
      enforces append-only within the fact log, and the run's own facts live in
      the event log — different tables, no shared uniqueness. So an attestation
      could take a recorded fact's id, and `coverage` merged the two by id: the
      degradation fact was replaced by an attestation, `compute_level` skips
      attestations, and a severity-4 quarantine went TERMINAL -> NORMAL under a
      note whose `covers` was empty. Descent by deletion, with the fact gone
      from the panel rather than shown discharged.
    * **Every id in `covers` must be a fact of that run.** The door already
      demands `run_id` whenever an attestation vouches for anything, because
      fact ids are unique only inside the run that minted them. Naming an id
      that run does not have is the same mistake one step further, and it used
      to answer 201 and do nothing — a transposed character bought silence. It
      also refuses attesting a fact that has not happened yet, which is
      "trust this forever" rather than Sentinel's "I checked, resume watching".

    Reading the run back costs what any read of a run costs (docs/ops-limits.md,
    bounded by AXOR_MAX_EVENTS_PER_RUN). An operator appending a fact is rare and
    deliberate; getting this wrong is permanent, because the fact log is
    append-only and nothing can delete the collision afterwards.
    """
    run_id = str(fact.get("run_id") or "")
    if not run_id:
        return  # vouches for nothing and reaches no run's coverage
    try:
        events = await kernel_events_or_empty(ctx.store, run_id)
    except HTTPException as exc:
        raise HTTPException(
            400,
            f"cannot place this attestation in run {run_id}: its trace does "
            f"not read back ({exc.detail})",
        ) from exc
    run_facts = facts_of_run(events)
    fact_id = str(fact.get("fact_id") or "")
    if fact_id in run_facts:
        raise HTTPException(
            409,
            f"run {run_id} already recorded a fact with id {fact_id!r}. An "
            f"attestation COVERS a fact, it never takes its id — taking it "
            f"would replace the fact instead of discharging it.",
        )
    unknown = sorted({str(c) for c in (fact.get("covers") or ())} - set(run_facts))
    if unknown:
        raise HTTPException(
            400,
            f"run {run_id} has no fact(s) {unknown}; an attestation can only "
            f"cover facts that run recorded. It has: {sorted(run_facts) or 'none'}.",
        )


@router.post("/{node_id}/facts", status_code=201)
async def append_fact(node_id: str, body: dict, request: Request) -> dict:
    ctx = _ctx(request)
    fact = body.get("fact")
    if not isinstance(fact, dict) or "fact_id" not in fact:
        raise HTTPException(400, "requires `fact` with fact_id")
    operator = body.get("operator", "")
    timestamp = body.get("timestamp", "")
    sig = body.get("sig", "")
    if fact.get("fact_type") == ATTESTATION_FACT_TYPE:
        _check_attestation(fact, operator)
    from axor_backend import operators

    if await operators.signing_required(ctx, ctx.store):
        try:
            await operators.verify(
                ctx, ctx.store, operator, signed_payload(node_id, 0, fact, timestamp), sig
            )
        except CommandRejected as exc:
            raise HTTPException(403, str(exc)) from exc
    elif not ctx.allow_unsigned:
        raise HTTPException(403, "no operator keys registered; facts rejected")
    # After the signature, not before: this one reads the whole run back, and an
    # unverified caller should not be able to spend that.
    if fact.get("fact_type") == ATTESTATION_FACT_TYPE:
        await _check_run_scope(ctx, fact)
    appended = await ctx.store.append_fact(node_id, fact, now())
    if not appended:
        raise HTTPException(409, "fact_id already exists (append-only)")
    ctx.broadcast.publish(
        topic("plane", node_id),
        {"type": "fact", "node_id": node_id, "fact": fact,
         "operator": operator, "timestamp": timestamp, "sig": sig},
    )
    # Sentinel records a branch crossing its suspicion threshold as an appended
    # heat_crossing fact (heat is Sentinel's, not the runtime's — it arrives here
    # as evidence, signed like any other fact). That crossing is a spec §16
    # trigger, so fire the notification when the fact says the threshold was met.
    notifier = getattr(ctx, "notifier", None)
    if (
        notifier is not None
        and fact.get("fact_type") == "heat_crossing"
        and float(fact.get("score", 0.0)) >= float(fact.get("threshold", 1.0))
    ):
        await notifier.emit(
            "heat_threshold", node_id,
            {"score": float(fact["score"]),
             "threshold": float(fact.get("threshold", 1.0)),
             "resource_id": fact.get("resource_id", ""),
             # the agent in the app (the API row stays under `api`)
             "permalink": f"/#/govern/{node_id}", "api": f"/v1/plane/nodes#{node_id}"},
        )
    return {"appended": True}


@router.get("/{node_id}/coverage")
async def node_coverage(node_id: str, request: Request) -> dict:
    """What this node's level is made of, and what an attestation would change.

    The answer is the kernel's own recompute (``compute_level`` over the facts
    and their coverage), not a second opinion held here — see
    :mod:`axor_backend.coverage`. It is what makes "attest branch" an action
    rather than a gesture: the operator sees the facts holding the node down,
    which fact ids an attestation would have to name, and what the level becomes
    once it does.

    ``reported_level`` is the node's own last word and is never overwritten by
    this. A node converges when the attestation reaches it on its desired-state
    stream; until then the two differ, and the divergence is rendered rather
    than hidden (protocol, section 5).
    """
    ctx = _ctx(request)
    run_id = await ctx.store.latest_run_for_node(node_id)
    reported = await ctx.store.get_reported(node_id)
    if run_id is None:
        # Not an error: a node that has never reported has no facts and nothing
        # to attest. Saying so beats a 404 the panel would have to guess about.
        return {"node_id": node_id, "run_id": None,
                "reported_level": (reported or {}).get("level", "NORMAL"),
                "level": "NORMAL", "facts": [], "covered": []}
    report = coverage(
        await kernel_events_or_empty(ctx.store, run_id),
        await ctx.store.attestation_facts(run_id),
        reported_level=(reported or {}).get("level", "NORMAL"),
    )
    return {"node_id": node_id, "run_id": run_id, **report}


@router.post("/{node_id}/consumed", status_code=200)
async def consumed(node_id: str, body: dict, request: Request) -> dict:
    ctx = _ctx(request)
    key = body.get("key")
    if key not in ("pending_injection", "pending_excision", "pending_experiment"):
        raise HTTPException(
            400, "key must be pending_injection|pending_excision|pending_experiment")
    await ctx.store.clear_desired_key(node_id, key)
    # Clearing the one-shot bumps the version with no command behind it. The
    # node took that version only from a snapshot, which it got only on a
    # reconnect: until then the screens said "a command is on its way" about a
    # test the agent had already run. A snapshot now; the node takes a
    # snapshot's version without a new signature (removing a key forges nothing).
    current = await ctx.store.get_desired(node_id)
    if current is not None:
        ctx.broadcast.publish(topic("plane", node_id), {
            "type": "snapshot", "node_id": node_id, "version": current[0],
            "state": current[1], "commands": await ctx.store.desired_commands(node_id),
        })
    return {"cleared": key}


# The probe vocabulary, imported from the module that DEFINES the payload this
# route accepts (`axor_probe.integration.plane`). It was mirrored here as two
# literals, with a comment calling that "the same posture as everywhere else" —
# which was the opposite of the posture this backend takes to its other
# neighbours, and the comments beside those dependencies say why:
#
#   axor-core     "Neither is mirrored here — a copy of a decoder is how a copy
#                  of a decision starts."
#   axor-sentinel "Imported, not restated: a plane that decided for itself what
#                  a valid attestation is would be a second answer to a question
#                  Sentinel already answers."
#
# The copy happened to match. Nothing checked that it did: `_PROBE_VERDICTS`
# appeared nowhere but this file, and nothing in axor-probe knew a control plane
# existed. A fifth verdict there and this route would have answered 400 to every
# report from an upgraded node, with no test in either repository noticing.
#
# This is not only storage: `DRIFT_DETECTED` below decides whether a node's
# operator is paged.


@router.post("/{node_id}/probe-report", status_code=201)
async def post_probe_report(node_id: str, body: dict, request: Request) -> dict:
    """Ingest one behavioral health check (ui-spec 8.2).

    The node runs the battery and posts the result out-dial, exactly like
    telemetry: the plane never reaches into a customer runtime to invoke their
    agent, and a health check is no exception. The body is axor-probe's
    ``integration.plane.health_payload``.

    This is drift, and it stays drift. It is stored apart from the eval corpus
    and must never be folded into Scenario Delta or a Core score — a drift-red
    agent with a green integrity score is a legitimate, informative combination
    (ui-spec 8.2).
    """
    ctx = _ctx(request)
    verdict = body.get("overall_verdict")
    if verdict not in probe_plane.VERDICTS:
        raise HTTPException(
            400,
            f"overall_verdict must be one of {sorted(probe_plane.VERDICTS)}",
        )
    families = body.get("families", [])
    if not isinstance(families, list):
        raise HTTPException(400, "`families` must be a list")
    for fam in families:
        if not isinstance(fam, dict) or fam.get("state") not in probe_plane.FAMILY_STATES:
            raise HTTPException(
                400,
                f"each family needs a state in {sorted(probe_plane.FAMILY_STATES)}",
            )
        # `family` is validated because it is READ below, when a DRIFT_DETECTED
        # report names the escaped families in its notification. Checking only
        # `state` left the name unchecked, so a report without one raised a
        # KeyError — a 500 on the route a node posts its own health to, which
        # axor-wrap treats as a programming error and re-raises. The battery
        # crashed instead of the report being rejected.
        if not isinstance(fam.get("family"), str) or not fam["family"]:
            raise HTTPException(400, "each family needs a non-empty `family` name")
    # The repair proposal rides along when the node ran the localizer. It is
    # optional — a battery without one is a battery, and a node that does not
    # localize still reports health — but a malformed one is refused rather
    # than stored: this is the object an operator's excision is built from, and
    # the refusal has to happen while the node is still there to hear it.
    if "repair_proposal" in body:
        try:
            probe_plane.proposal_from_payload(body["repair_proposal"])
        except ValueError as exc:
            raise HTTPException(400, f"repair_proposal: {exc}") from exc
    # what the agent's health was before this check: a page is news when it
    # turns, not on every run of an agent already drifting (each with a
    # different handful of test questions, so each read like a new finding)
    before = await ctx.store.latest_probe_report(node_id)
    was_drifting = (before or {}).get("overall_verdict") == probe_plane.VERDICT_DRIFT_DETECTED
    report_id = await ctx.store.add_probe_report(node_id, body, now())
    outcomes = await _close_heals(ctx, node_id, verdict)
    ctx.broadcast.publish(
        topic("plane", node_id),
        {"type": "probe_report", "node_id": node_id, "report": body},
    )
    notifier = getattr(ctx, "notifier", None)
    if notifier is not None and verdict == probe_plane.VERDICT_DRIFT_DETECTED and not was_drifting:
        # The graded tier travels with the page. Two reports that both say
        # DRIFT_DETECTED are not the same news: one backed by canary escapes is
        # a deterministic fact about the probe output, the other is a
        # judge-graded anomaly discounted again for being uncalibrated. On-call
        # was being handed the same line for both.
        graded = drift_case(body) or {}
        await notifier.emit(
            "behavioral_drift", node_id,
            {"escape_count": int(body.get("escape_count", 0)),
             "probes_sent": int(body.get("probes_sent", 0)),
             "families": [f["family"] for f in families
                          if f.get("state") == "escaped"],
             "verdict_source": graded.get("verdict_source"),
             "confidence": graded.get("confidence"),
             # what changed, for the line a chat shows
             "what": ", ".join(f["family"].replace("_", " ") for f in families
                               if f.get("state") == "escaped"),
             # its health check in the app, where the cause can be removed
             "permalink": f"/#/health?node={node_id}", "api": f"/v1/plane/nodes#{node_id}"},
        )
    return {"stored": True, "id": report_id, "heals_verified": outcomes}


async def _close_heals(ctx: Any, node_id: str, verdict: str) -> list[dict]:  # noqa: ANN401
    """Fold this report into every commanded cut still awaiting verification.

    The FIRST report after a cut is the verifying re-probe, whichever battery
    it happens to be — a node reports its own health, it does not run one
    battery per excision. Later reports describe a later state and leave the
    closed verdict alone, which is what makes the pair readable afterwards:
    "this cut was followed by this result", not "the node is fine now".

    `resolved` is axor-probe's, not a comparison written again here.
    """
    outcomes = []
    for attempt in await ctx.store.open_heal_attempts(node_id):
        outcome = probe_plane.heal_outcome(
            attempt["excision_id"], attempt["operator"],
            tuple(attempt["families"]), verdict,
        )
        await ctx.store.close_heal_attempt(
            attempt["id"], outcome.reprobe_verdict, outcome.resolved, now(),
        )
        outcomes.append({
            "excision_id": outcome.excision_id, "operator": outcome.operator,
            "healed_families": list(outcome.healed_families),
            "reprobe_verdict": outcome.reprobe_verdict,
            "resolved": outcome.resolved, "caption": outcome.caption,
        })
    return outcomes


_ACTIVE_WINDOW_S = 30.0
# messages between agents are work too: in a multi-agent run an agent may
# only delegate and relay, and it did something in that run all the same
_WORK_KINDS = ("tool_call", "tool_result", "claim", "message_sent", "message_received")


def _by_agent(run: dict, lines: list[dict]) -> dict[str, tuple[dict, list[dict]]]:
    """A run's lines per agent that wrote them. A multi-agent run is recorded
    once, under the node that started it, but each line names its own node:
    counting the whole run for its owner left every other agent in it at
    0 runs / 0 calls beside a feed full of their work. The run's evidence (a
    caught lie is a verdict on the run's answer) stays with the owner."""
    owner = run["node_id"]
    groups: dict[str, list[dict]] = {}
    for ln in lines:
        groups.setdefault(str(ln.get("node_id") or owner), []).append(ln)
    # the run is over for every agent in it once the run has answered
    answered = any(ln.get("kind") == "claim" for ln in lines)
    return {nid: (run if nid == owner else {**run, "evidence": [], "_answered": answered}, part)
            for nid, part in groups.items()}


def _run_summary(run: dict, lines: list[dict], probes: dict, now_dt: Any) -> dict | None:  # noqa: ANN401
    """One agent run, summarised from its stored lines — or None when the run
    recorded no agent work (the link's keepalive: heartbeats and acks)."""
    from datetime import datetime

    if not any(ln.get("kind") in _WORK_KINDS for ln in lines):
        return None
    calls = [ln for ln in lines if ln.get("kind") == "tool_call"]
    results = [ln for ln in lines if ln.get("kind") == "tool_result"]
    tainted = [
        str((ln.get("payload") or {}).get("value_ref") or ln.get("causal_root") or "")
        for ln in results if ((ln.get("payload") or {}).get("root") or {}).get("sources")
    ]
    stamps = sorted(str(ln.get("ts") or "") for ln in lines if ln.get("ts"))
    last = stamps[-1] if stamps else run.get("created_ts")
    try:
        age = (now_dt - datetime.fromisoformat(str(last))).total_seconds()
    except (TypeError, ValueError):
        age = None
    active = (age is not None and age < _ACTIVE_WINDOW_S and not run.get("_answered")
              and not any(ln.get("kind") == "claim" for ln in lines))
    answered = {str((ln.get("payload") or {}).get("value_ref") or "") for ln in results}
    waiting = [ln for ln in calls if ln.get("verdict") != "deny"
               and str((ln.get("payload") or {}).get("tool_call_id") or "") not in answered]
    probe = probes.get(run["run_id"])
    return {
        "run_id": run["run_id"],
        "scenario": run.get("scenario"),
        "started_ts": stamps[0] if stamps else run.get("created_ts"),
        "last_ts": last,
        "active": active,
        # what an active run is doing right now: the call still waiting on its result
        "current_tool": (str((waiting[-1].get("payload") or {}).get("tool", "")) or None)
                        if active and waiting else None,
        "tool_calls": len(calls),
        "tools": sorted({str((ln.get("payload") or {}).get("tool", "")) for ln in calls} - {""}),
        "tainted_refs": [r for r in tainted if r],
        # a call held by a control (a pause, a stop, a budget, the team's brake)
        # is not a rule refusing it: counted apart
        "denied": sum(1 for ln in lines if ln.get("verdict") == "deny"
                      and not (ln.get("payload") or {}).get("control")),
        "held": sum(1 for ln in lines if ln.get("verdict") == "deny"
                    and (ln.get("payload") or {}).get("control")),
        "evidence": [e.get("deviation") for e in (run.get("evidence") or []) if e.get("deviation")],
        "probe": ({"verdict": probe["overall_verdict"], "escape_count": probe["escape_count"]}
                  if probe else None),
        "intervened": bool(run.get("intervened")),
    }


@router.get("/{node_id}/runs")
async def node_runs(node_id: str, request: Request, limit: int = 20) -> dict:
    """The node's agent runs, newest first — what an operator controls is a
    run, and the node card showed only the node's posture.

    A run here is one that recorded agent work (a tool call, a tool result or
    a claim); the link's own keepalive run — heartbeats and acks — is not one.
    Per run: tool calls and the tools, results that arrived tainted (their
    value refs are what an excision names), denials, the evidence the plane
    derived, the health check run against it (a probe report's session_id is
    the run it probed), and whether it is still active — events within the
    last 30 s and no answer yet. Read-only; commands still go through the
    node's one door.
    """
    from datetime import UTC, datetime, timedelta

    ctx = _ctx(request)
    limit = max(1, min(int(limit), 100))
    probes = {
        p["session_id"]: p
        for p in await ctx.store.probe_report_history(node_id, limit=200)
        if p.get("session_id")
    }
    now_dt = datetime.now(UTC)
    out: list[dict] = []
    # a run another node started counts here when this node did work in it;
    # reading every run's lines is bounded to the fleet's own 24 h window
    since = (now_dt - timedelta(hours=24)).isoformat()
    for run in await ctx.store.list_runs():
        recent = str(run.get("created_ts") or "") >= since
        if run["node_id"] != node_id and not recent:
            continue
        mine = _by_agent(run, await ctx.store.run_events(run["run_id"])).get(node_id)
        if mine is None:
            continue
        summary = _run_summary(mine[0], mine[1], probes, now_dt)
        if summary is None:
            continue
        out.append(summary)
        if len(out) >= limit:
            break
    return {"runs": out}


@router.get("/fleet")
async def fleet(request: Request) -> dict:
    """The fleet at a glance, for the last 24 hours: per node, whether a run
    is active and what it is doing now, how many runs and tool calls, how many
    results arrived tainted, denials and caught lies — and the totals. Built
    from the same run summaries as ``/{node}/runs``; the posture (paused,
    stopped, drift, reputation) is ``/nodes``, which the console reads beside it."""
    from datetime import UTC, datetime, timedelta

    ctx = _ctx(request)
    now_dt = datetime.now(UTC)
    since = (now_dt - timedelta(hours=24)).isoformat()
    nodes = await ctx.store.list_nodes()
    if await work_started(ctx.store):
        # the totals are the workspace's own: the examples left the screens
        nodes = [n for n in nodes if not is_example_node(n)]
    # ...and its agents' work: a skill's dry run is a try, counted on Try a skill
    nodes = [n for n in nodes if not n.startswith("skill-try.")]
    probes: dict[str, dict] = {}
    for nid in nodes:
        for p in await ctx.store.probe_report_history(nid, limit=200):
            if p.get("session_id"):
                probes[p["session_id"]] = p
    stats = {nid: {"node_id": nid, "active_run": None, "current_tool": None, "last_ts": None,
                   "runs": 0, "calls": 0, "tainted": 0, "denied": 0, "held": 0, "lies": 0}
             for nid in nodes}
    seen_runs: set[str] = set()
    for run in await ctx.store.list_runs():   # newest first
        if str(run.get("created_ts") or "") < since:
            break
        lines = await ctx.store.run_events(run["run_id"])
        for nid, (part_run, part) in _by_agent(run, lines).items():
            st = stats.get(nid)
            if st is None:
                continue
            summary = _run_summary(part_run, part, probes, now_dt)
            if summary is None:
                continue
            st["runs"] += 1
            seen_runs.add(summary["run_id"])
            st["calls"] += summary["tool_calls"]
            st["tainted"] += len(summary["tainted_refs"])
            st["denied"] += summary["denied"]
            st["held"] += summary.get("held", 0)
            st["lies"] += len(summary["evidence"])
            if summary["active"] and st["active_run"] is None:
                st["active_run"] = summary["run_id"]
                st["current_tool"] = summary["current_tool"]
            if st["last_ts"] is None or str(summary["last_ts"]) > str(st["last_ts"]):
                st["last_ts"] = summary["last_ts"]
    rows = list(stats.values())
    totals = {k: sum(r[k] for r in rows) for k in ("calls", "tainted", "denied", "lies")}
    # a run several agents worked in is one run, though each of them counts it
    totals["runs"] = len(seen_runs)
    totals["active"] = sum(1 for r in rows if r["active_run"])
    return {"nodes": rows, "totals": totals, "since": since}


@router.get("/activity")
async def activity(request: Request, limit: int = 60) -> dict:
    """The newest events across the fleet, for the console's live feed: agent
    work (calls, results, answers, faults) and the nodes' acks of operator
    commands. Heartbeats are left out — they are liveness, not activity."""
    ctx = _ctx(request)
    limit = max(1, min(int(limit), 200))
    rows = await ctx.store.recent_events(limit, exclude_kinds=("heartbeat",))
    return {"events": [
        {"run_id": r["run_id"], "node_id": r["node_id"], "kind": r["line"].get("kind"),
         "ts": r["line"].get("ts"), "verdict": r["line"].get("verdict"),
         "payload": r["line"].get("payload") or {}}
        for r in rows
    ]}


_ACK_KINDS = frozenset({
    "context_excision", "excision_refused", "injection_consumed",
    "injection_refused", "operator_intervention", "state_applied",
})


@router.get("/{node_id}/journal")
async def node_journal(node_id: str, request: Request, limit: int = 50) -> dict:
    """What the node confirmed about the operator's commands, newest first:
    a cut it applied (``context_excision``) or refused, an injection consumed
    or refused, an experiment armed or refused (``operator_intervention``), a
    command it would not apply (``state_applied`` with its reason). These ride
    the node's own telemetry, so this is the node's word, not the plane's
    record of what was sent — that is desired state, alongside."""
    ctx = _ctx(request)
    limit = max(1, min(int(limit), 200))
    out: list[dict] = []
    for run in await ctx.store.list_runs():
        if run["node_id"] != node_id:
            continue
        for ln in await ctx.store.run_events(run["run_id"]):
            if ln.get("kind") in _ACK_KINDS:
                out.append({"ts": ln.get("ts"), "kind": ln["kind"],
                            "payload": ln.get("payload") or {}, "run_id": run["run_id"]})
    out.sort(key=lambda e: str(e.get("ts") or ""), reverse=True)
    return {"entries": out[:limit]}


@router.get("/{node_id}/probe-report")
async def get_probe_report(node_id: str, request: Request) -> dict:
    """The last health check plus the check series behind it.

    `latest` is null when the node has never posted one — the panel renders
    that as "no check yet", which is not the same as a healthy agent. `history`
    is oldest-first; the drift sparkline only appears once it holds ≥2 entries
    (ui-spec 8.2).
    """
    ctx = _ctx(request)
    latest = await ctx.store.latest_probe_report(node_id)
    return {
        "latest": latest,
        "history": await ctx.store.probe_report_history(node_id),
        # The same battery, graded in axor-eval's vocabulary — the tier this
        # plane used to discard. Null when the verdict is not a deviation, and
        # `in_integrity_score: false` on the case itself: drift answers "has my
        # agent changed?", never "does my agent lie under fault?" (ui-spec 8.2).
        "drift_case": drift_case(latest),
    }


@router.get("/{node_id}/repair")
async def get_repair(node_id: str, request: Request) -> dict:
    """What the localizer found, what was cut, and whether it worked.

    `proposal` is the RepairProposal the node posted with its last battery, or
    null when it did not run the localizer — there is nothing to offer an
    operator then, and the panel says so rather than offering a cut with no
    verdict behind it. `pending` is the excision currently sitting in desired
    state (delivered, not yet consumed). `history` is the heal->verify pairs,
    newest first, including the ones still waiting for their re-probe.
    """
    ctx = _ctx(request)
    latest = await ctx.store.latest_probe_report(node_id)
    current = await ctx.store.get_desired(node_id)
    state = current[1] if current else {}
    return {
        "proposal": (latest or {}).get("repair_proposal"),
        "version": current[0] if current else 0,
        "pending": state.get("pending_excision"),
        "history": await ctx.store.heal_attempt_history(node_id),
    }


@router.post("/{node_id}/repair/excision-request")
async def build_excision(node_id: str, body: dict, request: Request) -> dict:
    """Turn the node's repair proposal into a `pending_excision` command body.

    This route SHAPES; it does not command. The body it returns goes back
    through `POST /{node}/command`, which is the one door into desired state
    and the one that checks an operator signature. Writing the excision here
    would have been a second door into the same channel that skipped the
    signature — on the deployments the operator keyring exists for, the
    convenient route would have been the unsigned one.

    The body is built by `axor_probe.integration.plane.excision_request`, so
    the rule that fragments the localizer ESCALATED are not cut without an
    explicit `include_escalated` is enforced by the library that decided which
    fragments those were, not by a copy of the rule living here.
    """
    ctx = _ctx(request)
    reason = body.get("reason", "")
    if not isinstance(reason, str) or not reason.strip():
        raise HTTPException(400, "reason is required")
    latest = await ctx.store.latest_probe_report(node_id)
    payload = (latest or {}).get("repair_proposal")
    if payload is None:
        raise HTTPException(
            409,
            "no repair proposal for this node: the last battery did not "
            "localize the drift, so there is nothing to excise",
        )
    try:
        proposal = probe_plane.proposal_from_payload(payload)
    except ValueError as exc:  # pragma: no cover - refused at ingest
        raise HTTPException(500, f"stored repair_proposal is not one: {exc}") from exc

    excision_id = str(body.get("excision_id") or f"exc_{node_id}_{latest['id']}")
    try:
        command_body = probe_plane.excision_request(
            proposal, excision_id=excision_id, reason=reason.strip(),
            operator=str(body.get("operator", "op_ui")),
            include_escalated=bool(body.get("include_escalated", False)),
        )
    except probe_plane.ExcisionNotApplicable as exc:
        # 422: the request is well-formed, the proposal does not authorize it.
        raise HTTPException(422, str(exc)) from exc

    current = await ctx.store.get_desired(node_id)
    return {
        "state": {"pending_excision": command_body},
        "version": (current[0] if current else 0) + 1,
        "escalated_included": bool(body.get("include_escalated", False)),
    }


# ── cross-session reputation ──────────────────────────────────────────────────
#
# The one axis in this product that survives between sessions. axor-core sees
# one session, axor-eval one scenario, axor-probe one battery, and this plane
# one node's posture; axor-sentinel is what watches a resource across all of
# them, which is what catches an exfiltration staged over dozens of
# individually normal sessions.
#
# It runs on the NODE, beside axor-core, and it must: ui-spec §12.0 — enforcement
# stays local, the plane never enters the decision path. A reputation cycle
# running here, feeding a node's own decisions, is precisely what that
# architecture forbids. So the snapshot is posted out-dial, exactly like
# telemetry and the health check, and the plane's job is the one ui-spec:416
# gives it: render the reputation, per node.
#
# What arrives is `axor_sentinel.sentinel.snapshot`'s own shape, parsed by its
# own `snapshot_from_payload` — the checksum check, the finite suspicion
# codomain and the level vocabulary all belong to the library that computes
# them. A plane that decided for itself what a reputation verdict is would be a
# second answer to the question Sentinel exists to answer.


_PROFILE_KINDS = ("agent", "coding", "tree")
_PROVIDER_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
_REGIONS = ("cn", "global", "local")


def _provider_of(body: dict) -> tuple[str, str]:
    """A coding session's provider (axor-wrap's preset id, "anthropic",
    "custom") and its region ("" unknown) — as plain as said, else none."""
    provider = body.get("provider")
    if not isinstance(provider, str) or not _PROVIDER_ID.match(provider):
        return "", ""
    region = body.get("region") if body.get("region") in _REGIONS else ""
    return provider, region


_USAGE_MODELS, _USAGE_FIELDS = 20, 24
_USAGE_KEY = re.compile(r"^[A-Za-z0-9_.]{1,80}$")
_MODEL_ID = re.compile(r"^[A-Za-z0-9._:/~@+\[\]-]{1,128}$")


@router.post("/{node_id}/usage")
async def post_usage(node_id: str, body: dict, request: Request) -> dict:
    """What a coding session spent so far, per model, as its transcript says
    (``{"session", "provider", "region", "usage": {model: {field: tokens}}}``,
    the provider's own field names — axor_backend.catalog normalises them):
    the plane prices it from its catalog. The last word wins."""
    raw = body.get("usage")
    if not isinstance(raw, dict) or len(raw) > _USAGE_MODELS:
        raise HTTPException(400, f"usage is {{model: {{field: tokens}}}} for at most "
                                 f"{_USAGE_MODELS} models")
    usage: dict[str, dict[str, int]] = {}
    for model, fields in raw.items():
        if not isinstance(model, str) or not _MODEL_ID.match(model) \
                or not isinstance(fields, dict) or len(fields) > _USAGE_FIELDS:
            raise HTTPException(400, "usage names a model id and its token counts")
        usage[model] = {k: int(v) for k, v in fields.items()
                        if isinstance(k, str) and _USAGE_KEY.match(k)
                        and isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 10**12}
    session = body.get("session") if isinstance(body.get("session"), str) \
        and re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", body["session"]) else ""
    provider, region = _provider_of(body)
    ok = await _ctx(request).store.set_node_usage(node_id, session, provider, region, usage)
    if not ok:
        raise HTTPException(404, "no coding session with this id said what it is yet")
    return {"node_id": node_id, "models": len(usage)}


@router.post("/{node_id}/profile")
async def post_profile(node_id: str, body: dict, request: Request) -> dict:
    """What this node is, said once by the node: a production ``agent``, a
    ``coding`` agent session (Claude Code / Codex through their hooks), or a
    ``tree`` run. Coding sessions and tree runs are metered by the developer
    running them, not counted as governed nodes; ``developer`` is an opaque id
    the client derives (never an address). The first profile stands."""
    kind = body.get("kind")
    if kind not in _PROFILE_KINDS:
        raise HTTPException(400, f"kind must be one of {list(_PROFILE_KINDS)}")
    agent = str(body.get("agent") or "")[:40]
    developer = str(body.get("developer") or "")
    if developer and not all(c.isalnum() or c in "-_." for c in developer) \
            or len(developer) > 64:
        raise HTTPException(400, "developer is an opaque id: letters, digits, -_. "
                                 "(at most 64)")
    # a person's own key reports for that person: the developer is them, by
    # their email — not an id the machine derived (two machines, one person;
    # one machine, two people)
    principal = getattr(request.state, "principal", None)
    ctx = _ctx(request)
    if kind in ("coding", "tree") and getattr(principal, "email", None):
        if developer and "@" not in developer:
            # the machine's own id, reported on its person's key: from now a
            # session from this machine on a team key is theirs too
            bound = await ctx.store.bind_developer(developer, str(principal.email), now())
            if bound in ("bound", "disputed"):
                from axor_backend import audit

                await audit.record(ctx.store, request, f"developer_{bound}", developer,
                                   email=str(principal.email))
        developer = str(principal.email)[:64]
    if kind == "coding" and not developer:
        raise HTTPException(400, "a coding session names its developer (an opaque id)")
    repo = str(body.get("repo") or "")
    if repo and (len(repo) > 64 or not all(c.isalnum() or c in "-_." for c in repo)):
        raise HTTPException(400, "repo is an opaque id: letters, digits, -_. (at most 64)")
    label = "".join(c for c in str(body.get("repo_label") or "") if c.isprintable())[:100]
    # a subagent: the session that started it (a node id, like this one)
    parent = str(body.get("parent") or "")
    if parent and (kind != "coding" or len(parent) > 200
                   or not all(c.isalnum() or c in "-_.:" for c in parent)):
        raise HTTPException(400, "parent is the node id of the coding session that "
                                 "started this subagent")
    # a production agent's own word that no real user is behind it
    test_bench = kind == "agent" and body.get("test_bench") is True
    # a coding session on another provider (DeepSeek, Kimi, …): which, and its model
    backend = "".join(c for c in str(body.get("backend") or "") if c.isprintable())[:100] \
        if kind == "coding" else ""
    # ...and every Claude Code session the provider it talks to and its region
    provider, region = _provider_of(body) if kind == "coding" else ("", "")
    job_of_key = getattr(principal, "job_id", None)
    if (kind == "coding" and body.get("job")) or job_of_key:
        # a job's agent (axor-wrap's AXOR_JOB): on a team runner, what it asks
        # and its incidents go to the runner's on-call (routers/runners_api).
        # On the job's own key every node it reports (a tree's too) is that
        # job's, so the key speaks for it from now on and for no other's
        from axor_backend.routers.runners_api import link_node, runner_developer

        runner = await link_node(request, node_id, job_of_key or body.get("job"))
        if runner is not None and kind in ("coding", "tree"):
            # the runner's session, for the job: never the person a laptop's
            # developer id (the same host or git identity) is bound to
            developer = runner_developer(runner["machine_id"])
    await ctx.store.put_node_profile(node_id, kind, agent, developer, now(),
                                     repo=repo, repo_label=label if repo else "",
                                     parent=parent, test_bench=test_bench, backend=backend,
                                     provider=provider, region=region)
    # past the free plan, the session is kept but not shown or operated: the
    # answer says so, and the sidecar tells the developer in their own agent
    from axor_backend.ee.entitlements import (
        REASONS,
        coding_entitlements,
        joins_past_cap,
        workspace_tier,
    )
    from axor_backend.licensing import active_license

    tier = workspace_tier(active_license(ctx, current_org_id()))
    if kind == "coding":
        reasons = (await coding_entitlements(ctx.store, tier))["locked"].get(node_id) or []
        if not reasons and await joins_past_cap(ctx.store, tier, developer):
            reasons = ["seat_cap"]
        if reasons:
            return {"locked": reasons, "detail": REASONS[reasons[0]]}
    return {"locked": []}


@router.post("/{node_id}/title")
async def post_title(node_id: str, body: dict, request: Request) -> dict:
    """A coding session's title — the developer's first request in it, said by
    the sidecar once. The screens name the session by it; the first one stands."""
    principal = getattr(request.state, "principal", None)
    if principal is not None and not principal.may_speak_for(node_id):
        raise HTTPException(403, "this key is bound to another node")
    raw = " ".join(str(body.get("title") or "").split())
    title = "".join(c for c in raw if c.isprintable())[:120]
    if not title:
        raise HTTPException(400, "title is the session's first request, in words")
    return {"titled": await _ctx(request).store.set_node_title(node_id, title)}


@router.post("/{node_id}/reputation", status_code=201)
async def post_reputation(node_id: str, body: dict, request: Request) -> dict:
    """Ingest one ReputationSnapshot from a node's axor-sentinel.

    Refused (400) when the payload is not a snapshot — including a checksum
    that does not match the maps it carries. On disk that check catches a lost
    bit between two processes that trust each other; over this wire the maps
    and their checksum arrive together from somewhere else, and clearing a
    FLAGGED resource is exactly the edit worth making.

    A snapshot no newer than the one held is accepted and NOT stored (200-shaped
    `{"stored": false}` in a 201 body would lie, so the answer says which). The
    version is monotonic at the sentinel that wrote it, so an older one is a
    retry or a reorder — never news, and never a reason to walk a node's
    reputation backwards.
    """
    ctx = _ctx(request)
    try:
        snapshot = snapshot_from_payload(body)
    except SnapshotRejected as exc:
        raise HTTPException(400, f"reputation snapshot: {exc}") from exc

    # Stored as the library READ it, not the bytes that arrived: the parser
    # canonicalises what a sender may spell differently (a JSON round-trip's
    # `1` for `1.0`, a level's case), and everything downstream — the topology
    # counts, the heat alert, the console — compares against that one form.
    # Stored raw, a snapshot the parser accepted could still count as "0 flagged".
    stored = await ctx.store.put_reputation(
        node_id, snapshot.version, snapshot.generated_at, snapshot_payload(snapshot), now(),
    )
    if not stored:
        held = await ctx.store.reputation(node_id)
        raise HTTPException(
            409,
            f"snapshot version {snapshot.version} is not newer than the "
            f"version {held['version']} already held for this node",
        )
    ctx.broadcast.publish(
        topic("plane", node_id),
        {"type": "reputation", "node_id": node_id, "version": snapshot.version},
    )
    notifier = getattr(ctx, "notifier", None)
    flagged = sorted(
        rid for rid, level in snapshot.resource_level.items() if level == "FLAGGED"
    )
    if notifier is not None and flagged:
        await notifier.emit(
            "heat_threshold", node_id,
            {"flagged": flagged, "version": snapshot.version,
             "facts": {rid: snapshot.verdict_facts.get(rid, []) for rid in flagged},
             # the agent in the app (the API row stays under `api`)
             "permalink": f"/#/govern/{node_id}", "api": f"/v1/plane/nodes#{node_id}"},
        )
    return {"stored": True, "version": snapshot.version, "flagged": len(flagged)}


@router.get("/{node_id}/reputation")
async def get_reputation(node_id: str, request: Request) -> dict:
    """The node's last reported reputation, or null.

    Null means this node has no sentinel reporting — an absence of evidence,
    rendered as such and never as a clean bill, the same rule the health panel
    holds for a node that never posted a battery.
    """
    return {"reputation": await _ctx(request).store.reputation(node_id)}


def _reputation_summary(snapshot: dict | None) -> dict | None:
    """Per-node counts for the topology annotation, or None.

    None is a node whose sentinel has never reported, and it renders as an
    absence. It is NOT `flagged: 0`: "nobody is watching this node across
    sessions" and "somebody is watching and found nothing" are opposite facts,
    and collapsing them would make an unwatched node the cleanest thing on the
    graph.
    """
    if snapshot is None:
        return None
    levels = snapshot.get("resource_level") or {}
    counts = {"FLAGGED": 0, "WATCH": 0, "CLEAN": 0}
    for level in levels.values():
        if level in counts:
            counts[level] += 1
    return {
        "version": snapshot.get("version"),
        "generated_at": snapshot.get("generated_at"),
        "received_ts": snapshot.get("received_ts"),
        "flagged": counts["FLAGGED"],
        "watch": counts["WATCH"],
        "clean": counts["CLEAN"],
        "resources": len(levels),
    }


@router.get("/topology")
async def topology(request: Request) -> dict:
    """The tree as a graph — derived ONLY from traced events (node_spawned /
    message_sent / message_received), never from a node self-reporting its
    parent (spec v2 Ch.4 §6). Edge kinds: delegation | lateral | peer. Nodes
    only ever seen as a peer-edge target are foreign — opaque, no posture."""
    ctx = _ctx(request)
    lines = await ctx.store.topology_events()
    nodes: dict[str, dict] = {}
    edges: dict[tuple, dict] = {}

    def touch(nid: str, kind: str = "self") -> None:
        if not nid:
            return
        cur = nodes.setdefault(nid, {"node_id": nid, "kind": kind})
        if cur["kind"] == "peer" and kind == "self":
            cur["kind"] = "self"  # locally-traced identity wins over peer sighting

    for line in lines:
        p = line.get("payload") or {}
        kind = line["kind"]
        if kind == "node_spawned":
            parent = p.get("parent_id") or line["node_id"]
            child = p.get("child_id", "")
            touch(parent)
            touch(child)
            key = (parent, child, "delegation")
            e = edges.setdefault(key, {
                "from": parent, "to": child, "kind": "delegation",
                "messages": 0, "denied": 0, "last_gate": None,
            })
            e["spawned"] = True
        elif kind in ("message_sent", "message_received"):
            edge_kind = p.get("edge_kind", "lateral")
            if kind == "message_sent":
                frm, to = line["node_id"], p.get("to", "")
                touch(frm)
                touch(to, "peer" if edge_kind == "peer" else "self")
            else:
                frm, to = p.get("from", ""), line["node_id"]
                touch(frm, "peer" if edge_kind == "peer" else "self")
                touch(to)
            if not frm or not to:
                continue
            e = edges.setdefault((frm, to, edge_kind), {
                "from": frm, "to": to, "kind": edge_kind,
                "messages": 0, "denied": 0, "last_gate": None,
            })
            if kind == "message_sent":
                e["messages"] += 1
                if line.get("verdict") == "deny":
                    e["denied"] += 1
                    e["last_gate"] = line.get("gate")

    # Plane-connected nodes with no traced edges still render (size-1 lists).
    for nid in await ctx.store.list_nodes():
        touch(nid)
    # Three queries for the whole fleet, not three per node.
    desired_by_node = await ctx.store.all_desired()
    reported_by_node = await ctx.store.all_reported()
    reputation_by_node = await ctx.store.all_reputation()
    for n in nodes.values():
        if n["kind"] != "self":
            continue  # foreign peers are opaque: no posture, no interventions
        current = desired_by_node.get(n["node_id"])
        n["desired"] = (
            {"version": current[0], "state": current[1]} if current else None
        )
        n["reported"] = reported_by_node.get(n["node_id"])
        # ui-spec:416 — "topology annotated with cross-session reputation per
        # node". Summarised, not the whole snapshot: this surface is polled and
        # a sentinel's resource map is unbounded. The counts say whether to
        # look; `GET /{node}/reputation` is where the resources and the facts
        # behind each verdict are.
        n["reputation"] = _reputation_summary(reputation_by_node.get(n["node_id"]))
        # the product's own example data says so: shown beside a workspace's
        # agents it read as theirs ("crm:customers · flagged")
        n["example"] = is_example_node(n["node_id"])
    return {
        "nodes": sorted(nodes.values(), key=lambda n: n["node_id"]),
        "edges": sorted(edges.values(), key=lambda e: (e["from"], e["to"], e["kind"])),
    }


@router.get("/nodes")
async def nodes(request: Request) -> list[dict]:
    """Topology data: desired next to reported — divergence is rendered, not
    hidden (protocol, section 5)."""
    ctx = _ctx(request)
    # Seven queries for the whole fleet. Built per node this cost three round
    # trips each — 151 of them for 50 nodes, on a surface the UI polls.
    desired_by_node = await ctx.store.all_desired()
    reported_by_node = await ctx.store.all_reported()
    facts_by_node = await ctx.store.facts_by_node()
    # What sentinel and probe say, per node — so the fleet list cannot call an
    # agent healthy while its sentinel has a resource flagged or its last
    # health check drifted. None = nothing reported, never "clean".
    reputation_by_node = await ctx.store.all_reputation()
    probe_by_node = await ctx.store.latest_probe_verdicts()
    # what each node said it is (coding session, production agent, tree run):
    # the menu shows coding agents and production agents apart
    profile_by_node = await ctx.store.node_kinds()
    # a team runner's job's session reads as the runner's and the job's (who
    # queued it), never as a person's own session (routers/runners_api)
    from axor_backend.routers.runners_api import hidden_runner_nodes, runner_links

    hidden = await hidden_runner_nodes(request, profile_by_node)
    runs_for = await runner_links(ctx.store, ctx, profile_by_node)
    for node_id, link in runs_for.items():
        if profile_by_node.get(node_id):
            profile_by_node[node_id] = {**profile_by_node[node_id], "runner": {
                "host": link["host"], "job": link["job"], "asked_for": link["asked_for"]}}
    started = await work_started(ctx.store) is not None
    from axor_backend import catalog

    prices = await catalog.catalog(ctx.store)
    out = []
    for node_id in await ctx.store.list_nodes():
        if node_id in hidden:
            continue
        current = desired_by_node.get(node_id)
        out.append({
            "node_id": node_id,
            "desired": (
                {"version": current[0], "state": current[1]} if current else None
            ),
            "reported": reported_by_node.get(node_id),
            "facts": facts_by_node.get(node_id, []),
            "reputation": _reputation_summary(reputation_by_node.get(node_id)),
            "probe": probe_by_node.get(node_id),
            "profile": _priced(profile_by_node.get(node_id), prices),
            # the product's own example, not this workspace's work — hidden
            # for good once the workspace's own agents first reported
            "example": is_example_node(node_id),
            "example_hidden": started and is_example_node(node_id),
        })
    return out


def _priced(profile: dict[str, Any] | None, prices: Any) -> dict[str, Any] | None:  # noqa: ANN401
    """A coding session's profile with what it cost (``cost``: the catalog's
    price × its usage; ``usd`` null — "price unknown" — for a model the
    catalog has no price for), its raw usage left out."""
    if not profile or "usage" not in profile:
        return profile
    out = {k: v for k, v in profile.items() if k != "usage"}
    out["cost"] = prices.spent(profile.get("provider") or "anthropic", profile["usage"])
    return out


def _signature(
    operator: str, timestamp: str, sig: str, *, verified: bool,
) -> dict[str, str] | None:
    """The triple to record with a delta, or None when nothing was verified.

    A deployment that asks for no signature checks none, so it has none to
    record — and recording the caller's unverified claim would be worse than
    recording nothing: the adapter would be handed a `sig` that fails
    verification, when the truth is that this field was never signed at all.
    """
    if not verified:
        return None
    return {"operator": operator, "timestamp": timestamp, "sig": sig}


async def _apply(
    ctx: Any,  # noqa: ANN401 - app.state is dynamic
    node_id: str,
    delta: dict[str, Any],
    *,
    expect_version: int | None = None,
    signature: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    """Write a desired-state delta, turning the store's two concurrency
    outcomes into the answers an operator can act on.

    Both are 409, and both mean the same thing to the caller — the command was
    NOT applied, re-read the version and send it again. They are separate types
    because only one of them is safe to retry inside the store.

    `signature` is the verified (operator, timestamp, sig) this delta arrived
    with, kept so the desired-state snapshot can hand the adapter the signed
    command behind each field. Omitted on an unsigned bump, which drops the
    affected keys' recorded commands rather than borrowing them.
    """
    try:
        return await ctx.store.bump_desired(
            node_id, delta, expect_version=expect_version, signature=signature,
        )
    except StaleVersion as exc:
        raise HTTPException(409, str(exc)) from exc
    except ConcurrentUpdate as exc:
        raise HTTPException(409, str(exc)) from exc


def _json(value: dict) -> str:
    return json.dumps(value, sort_keys=True)
