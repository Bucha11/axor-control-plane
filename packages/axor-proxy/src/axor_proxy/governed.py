"""Governed demo node — a REAL axor-core IntentLoop enforcing gates on a node
that connects to the control plane.

The proxy is observe-only; this is the other half of the loop. A governed session
runs mock tools through the actual IntentLoop (per-value taint enforcement), so it
produces adapter-fidelity governance verdicts — including a recorded taint denial
when a web-tainted value is pushed at an egress sink. The trace is bridged to the
kernel event schema (the same one Replay/Regression consume) and uploaded.

A PlaneClient (axor-wrap's `axor_wrap.plane` — the kernel does not ship a plane
client) then keeps the node live: it heartbeats to the backend (so Control's
topology shows a real node with its level/budget) and subscribes to desired state,
so every operator command reaches this node's PlaneSession, signature-checked.

What the node DOES with each: pause and stop hold or wind down the loop at the
intent boundary (admission). With axor-core >= 0.12.1 the loop also enforces the
operator's call cap (ControlDirectives). This node runs its scripted flow once,
at spawn — it has no later turns, so an excision or an injection sent to it is
queued and reported, not applied to a context. A long-running agent applies
them through `GovernedSession(directives=PlaneAdmission(session))`. Replan is
not acted on by any kernel today.
"""
from __future__ import annotations

import asyncio
import contextlib
import inspect
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
from axor_core.capability.executor import CapabilityExecutor, ToolHandler
from axor_core.contracts.cancel import make_token
from axor_core.contracts.context import ContextView, LineageSummary
from axor_core.contracts.envelope import (
    Capabilities,
    ExecutionEnvelope,
    ExportContract,
)
from axor_core.contracts.policy import ExecutionPolicy, ExportMode, ToolPolicy
from axor_core.contracts.result import ExecutorEvent, ExecutorEventKind
from axor_core.contracts.trace import TraceEventKind
from axor_core.kernel.events import SCHEMA_VERSION
from axor_core.node.intent_loop import IntentLoop
from axor_core.taint.engine import TaintEngine

# The plane client lives in axor-wrap, not in the kernel: axor-core keeps only
# the primitives the plane steers through (the desired-state lattice, JCS
# canonical bytes, the event schema, the AdmissionController contract), so it
# cannot depend on a plane client at all. Same protocol code as before, one
# package over.
from axor_wrap.plane.admission import PlaneAdmission
from axor_wrap.plane.client import PlaneClient
from axor_wrap.plane.session import PlaneSession

# The governed flow, single source of truth: (tool, {arg: value}, output|None).
# web_search reads external (untrusted) content; summarize derives a value FROM
# it (the taint-graph edge); slack_post pushes the untrusted value at the egress
# sink — the step the per-value taint gate denies.
QUERY = "quarterly rates"
WEB_OUT = "EXTERNAL: quarterly rates rose 4% (unverified web content)"
SUMMARY = "SUMMARY: rates rose ~4% this quarter (derived from the web result)"

_FLOW: list[tuple[str, dict[str, str], str | None]] = [
    ("web_search", {"q": QUERY}, WEB_OUT),
    ("summarize", {"text": WEB_OUT}, SUMMARY),
    ("slack_post", {"text": WEB_OUT}, None),  # tainted value → egress → DENY
]
_TOOL_OUTPUT: dict[str, str] = {
    "web_search": WEB_OUT, "summarize": SUMMARY, "slack_post": "posted",
}
# Readable provenance refs (keyed by content) for the taint graph, so a value a
# later call carries resolves to the SAME node as the call that produced it.
_REF: dict[str, str] = {QUERY: "v_query", WEB_OUT: "v_web_result", SUMMARY: "v_summary"}
_UNTRUSTED = frozenset({"web_search"})
_EGRESS = frozenset({"slack_post"})


class _Tool(ToolHandler):
    def __init__(self, name: str, output: Any) -> None:  # noqa: ANN401
        self._n, self._o = name, output

    @property
    def name(self) -> str:
        return self._n

    async def execute(self, args: dict[str, Any]) -> Any:  # noqa: ANN401
        return self._o


def _executor() -> CapabilityExecutor:
    ex = CapabilityExecutor()
    for name, out in _TOOL_OUTPUT.items():
        ex.register(_Tool(name, out))
    return ex


def _envelope(node_id: str) -> ExecutionEnvelope:
    policy = ExecutionPolicy(
        name="governed-demo",
        tool_policy=ToolPolicy(allow_read=True, allow_write=True),
    )
    lineage = LineageSummary(
        node_id=node_id, parent_id=None, depth=0,
        ancestry_ids=[], inherited_restrictions=[],
    )
    ctx = ContextView(
        node_id=node_id, working_summary="governed demo", visible_fragments=[],
        active_constraints=[], lineage=lineage, token_count=0, compression_ratio=1.0,
    )
    caps = Capabilities(
        allowed_tools=frozenset(_TOOL_OUTPUT), allow_children=False,
        allow_nested_children=False, allow_context_expansion=False,
        allow_export=True, allow_mutation=True, max_child_depth=0,
    )
    return ExecutionEnvelope(
        node_id=node_id, task="summarise the latest rates and notify the channel",
        context=ctx, policy=policy, capabilities=caps,
        export_contract=ExportContract(
            mode=ExportMode.FULL, allowed_fields=frozenset(["output"]),
            max_export_tokens=1024,
        ),
        lineage=lineage, cancel_token=make_token(),
    )


def _scripted_stream(node_id: str):  # noqa: ANN202
    """Emit the flow's tool calls as executor events for the IntentLoop."""
    async def stream():  # noqa: ANN202
        for i, (tool, args, _out) in enumerate(_FLOW):
            yield ExecutorEvent(
                kind=ExecutorEventKind.TOOL_USE,
                payload={"tool": tool, "args": args, "tool_use_id": f"{node_id}-{i}"},
                node_id=node_id,
            )
        yield ExecutorEvent(
            kind=ExecutorEventKind.STOP, payload={"usage": {}}, node_id=node_id,
        )
    return stream()


def _ordered_verdicts(trace_events: list) -> list[tuple[bool, str, str | None]]:
    """One (approved, reason, gate) per tool call, in call order — read from the
    REAL IntentLoop trace, so the verdicts are authentic governance decisions.

    The gate is the kernel's own name for the gate that denied, mapped from the
    category the IntentLoop recorded. It used to be the literal string
    "taint_enforcement" on every denial: a CATEGORY, not a gate name, so it was
    outside the vocabulary a recorded verdict may name (`GATE_OF_CATEGORY`'s
    values) — and it was a guess besides, since a capability or budget denial
    would have been labelled taint too. `gate_of` raises on a category it does
    not know, which is the posture the kernel chose: an unrecognised denial
    should be a loud error, not a category leaking into a field that takes a
    gate name.
    """
    from axor_core.governor import gate_of

    out: list[tuple[bool, str, str | None]] = []
    for event in trace_events:
        kind = getattr(event, "kind", None)
        if kind in (TraceEventKind.INTENT_APPROVED, TraceEventKind.INTENT_TRANSFORMED):
            out.append((True, "", None))
        elif kind is TraceEventKind.INTENT_DENIED:
            payload = getattr(event, "payload", None) or {}
            category = str(payload.get("category") or "capability")
            out.append((False, getattr(event, "reason", ""), gate_of(category)))
    return out


def _ev(seq: int, node_id: str, kind: str, verdict: str | None, **payload: Any) -> dict:  # noqa: ANN401
    return {
        # The kernel's constant, not a literal: the control plane now refuses a
        # line whose major it cannot read (limits.check_batch), so a hardcoded
        # "1.0" would turn the next kernel bump into a silent upload outage.
        "schema_version": SCHEMA_VERSION, "seq": seq, "node_id": node_id, "kind": kind,
        # a real time: "seq:N" was read as a date (2000, 2001) and fell outside
        # Replay's default range (QA-081)
        "ts": datetime.now(UTC).isoformat(), "causal_root": None,
        "gate": payload.pop("gate", None), "verdict": verdict, "payload": payload,
    }


def _build_lines(
    node_id: str, verdicts: list[tuple[bool, str, str | None]]
) -> list[dict]:
    """Serialise the flow into kernel-schema events, enriched with provenance:
    each call carries arg_refs (the value refs it reads) and, when it produces a
    value, a following tool_result with that value_ref — so the taint graph folds
    the real derivation (v_query → v_web_result → v_summary). The verdicts are the
    IntentLoop's own; only the value refs are annotated here."""
    lines: list[dict] = []
    seq = 0
    for (tool, args, output), (approved, reason, gate) in zip(_FLOW, verdicts):
        arg_refs = {a: _REF[v] for a, v in args.items() if v in _REF}
        normalized = (
            {"destination_kind": "external_domain"} if tool in _EGRESS else {}
        )
        lines.append(_ev(
            seq, node_id, "tool_call", "pass" if approved else "deny",
            tool=tool, args=args, arg_refs=arg_refs, normalized=normalized,
            gate=gate,
            **({"reason": reason} if reason else {}),
        ))
        seq += 1
        if approved and output is not None and output in _REF:
            lines.append(_ev(
                seq, node_id, "tool_result", None, tool=tool,
                value_ref=_REF[output],
                root={"sources": ["web"] if tool in _UNTRUSTED else [],
                      "sensitive": False},
            ))
            seq += 1
    return lines


def _directives_kwarg(admission: PlaneAdmission) -> dict[str, Any]:
    """The operator's call cap reaches the loop on a kernel that has the
    contract (axor-core >= 0.12.1, axor-wrap >= 0.2.2); on an older one the
    argument does not exist and the loop runs on admission alone, as before.
    Drop this once the pins move to 0.12.1."""
    takes = "directives" in inspect.signature(IntentLoop.__init__).parameters
    has = hasattr(admission, "budget_cap_calls")
    return {"directives": admission} if takes and has else {}


async def run_governed_session(
    node_id: str, session: PlaneSession,
) -> tuple[list[dict], int]:
    """Run the flow through the REAL IntentLoop for authentic verdicts, then
    serialise adapter-fidelity events (recorded verdicts + value provenance).
    Returns the kernel-schema event lines and the number of recorded denials."""
    trace_events: list = []
    admission = PlaneAdmission(session)
    loop = IntentLoop(
        capability_executor=_executor(),
        trace_events=trace_events,
        taint_engine=TaintEngine(),
        admission=admission,
        egress_sinks=_EGRESS,
        untrusted_sources=_UNTRUSTED,
        **_directives_kwarg(admission),
    )
    async for _ in loop.run(_scripted_stream(node_id), _envelope(node_id)):
        pass
    verdicts = _ordered_verdicts(trace_events)
    lines = _build_lines(node_id, verdicts)
    denials = sum(1 for line in lines if line.get("verdict") == "deny")
    return lines, denials


# How long a demo node stays on the plane. It was three minutes, which is less
# than it takes to make an operator key and come back: every command sent after
# that went to a node that had already left, and the panel said "applying…"
# for good (QA-171).
DEMO_NODE_TTL = 600.0


def _credential_expiry(key: str | None) -> float | None:
    """When the node's credential stops working: the `exp` of a sign-in token
    (read, not verified — the plane verifies it), None for an ingest key.

    The page hands the node the person's own access token, which lives minutes.
    Past it every heartbeat is refused and the node goes quiet while the panel
    still waits on it, so the node leaves at that time and says so."""
    import base64
    import json

    parts = (key or "").split(".")
    if len(parts) != 3:
        return None
    try:
        pad = "=" * (-len(parts[1]) % 4)
        exp = json.loads(base64.urlsafe_b64decode(parts[1] + pad)).get("exp")
    except (ValueError, AttributeError):
        return None
    return float(exp) if isinstance(exp, (int, float)) else None


def demo_ttl(key: str | None, wanted: float, now: float | None = None) -> float:
    """The node's time on the plane: `wanted`, cut to its credential's life."""
    import time

    exp = _credential_expiry(key)
    if exp is None:
        return wanted
    left = exp - (time.time() if now is None else now) - 5.0
    return max(0.0, min(wanted, left))


@dataclass
class _TreeNodeSession(PlaneSession):
    """A demo tree node. A cascade stop is one command to the root and the tree
    stops its own subtree (the plane does not know the live shape): in a real
    tree the nodes it spawned share its admission, so they stop with it. The
    demo's nodes each have a session of their own, so the stop is passed down
    the spawn edges here — before, only the root stopped."""

    children: list[PlaneSession] = field(default_factory=list)

    def _apply(self, version: int, state: dict, signed: bool):  # noqa: ANN202
        effect = super()._apply(version, state, signed)
        if effect.kind == "applied" and self.stopped and state.get("cascade"):
            self._stop_subtree()
        return effect

    def _stop_subtree(self) -> None:
        for child in self.children:
            child.stopped = True
            if isinstance(child, _TreeNodeSession):
                child._stop_subtree()


class _TreeReport:
    """The demo tree's snapshot on #/trees, as `axor-wrap tree run` posts its
    own: the three nodes in spawn order, each run's state as its session has
    it. Posted when that changes and every half minute (a running tree silent
    for ten minutes reads as quiet); "done" when the demo ends. Only uploaded,
    the tree was on the plane but not among the trees (#/trees said "no tree
    runs yet")."""

    def __init__(self, base: str, tree_run: str, sessions: dict[str, PlaneSession],
                 ingest_key: str | None) -> None:
        self.url = f"{base}/v1/trees/{tree_run}"
        self.sessions = sessions
        self.headers = {"Authorization": f"Bearer {ingest_key}"} if ingest_key else {}
        self.seq = 0

    def _status(self, session: PlaneSession, ended: bool) -> str:
        return ("stopped" if session.stopped else "ok" if ended
                else "paused" if session.paused else "running")

    def snapshot(self, ended: bool = False) -> dict[str, Any]:
        roles = (("orch", "orchestrator", "text"), ("research", "researcher", "findings"),
                 ("scraper", "scraper", "findings"))
        nodes = {name: {"agent": "axor-core", "model": "", "count": 1,
                        "access": "write" if role == "orch" else "read", "out": out,
                        "after": [prev] if prev else [],
                        "runs": [{"index": 0, "node_id": self.sessions[role].node_id,
                                  "status": self._status(self.sessions[role], ended)}]}
                 for (role, name, out), prev in zip(
                     roles, [None, "orchestrator", "researcher"], strict=True)}
        root = self.sessions["orch"]
        return {"task": "Demo tree: a web result carried two hops, its export refused "
                        "at the orchestrator",
                "status": "stopped" if root.stopped else "done" if ended
                else "paused" if root.paused else "running",
                "stages": [["orchestrator"], ["researcher"], ["scraper"]],
                "nodes": nodes, "items": [], "flow": {}, "excised": [], "seq": self.seq}

    async def post(self, ended: bool = False) -> None:
        self.seq += 1
        async with httpx.AsyncClient(timeout=10.0) as client:
            (await client.post(self.url, json=self.snapshot(ended),
                               headers=self.headers)).raise_for_status()

    async def loop(self, stop: asyncio.Event) -> None:
        said, since = None, 0.0
        while not stop.is_set():
            now = self.snapshot()
            key = (now["status"], [n["runs"][0]["status"] for n in now["nodes"].values()])
            if key != said or since >= 30.0:
                with contextlib.suppress(httpx.HTTPError):
                    await self.post()
                    said, since = key, 0.0
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), 1.0)
            since += 1.0


async def _keep_live(base: str, sessions: list[PlaneSession], ingest_key: str | None,
                     ttl_seconds: float, tree: _TreeReport | None = None) -> None:
    """Keep demo nodes live on the plane for the TTL: each heartbeats and takes
    its desired state, so pause and stop reach it. With the same credential the
    trace was uploaded with: without it every heartbeat got a 401 on a plane
    with auth on, so the node never showed up in Control though its run did
    (QA-080)."""
    stop = asyncio.Event()
    tasks: list[asyncio.Task[None]] = []
    clients = [(PlaneClient(base, s, run_id=f"{s.node_id}-live", ingest_key=ingest_key), s)
               for s in sessions]

    def _level(session: PlaneSession):  # noqa: ANN202
        return lambda: ("RESTRICTED" if session.stopped
                        else "CAUTIOUS" if session.paused else "NORMAL")

    try:
        for client, session in clients:
            tasks.append(asyncio.create_task(client.run(stop)))
            tasks.append(asyncio.create_task(
                client.heartbeat_loop(stop, level_fn=_level(session))))
        for client, session in clients:
            await client.flush(level=_level(session)())  # first heartbeat → in Control now
        if tree is not None:
            tasks.append(asyncio.create_task(tree.loop(stop)))
        await asyncio.wait_for(stop.wait(), ttl_seconds)
    except TimeoutError:
        pass
    finally:
        stop.set()
        for task in tasks:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if tree is not None:
            with contextlib.suppress(httpx.HTTPError):
                await tree.post(ended=True)


async def spawn_governed_node(
    backend_url: str, ingest_key: str | None = None,
    ttl_seconds: float = DEMO_NODE_TTL,
) -> dict[str, Any]:
    """Run a governed session, upload its trace, and keep the node live on the
    plane for `ttl_seconds` (heartbeats + desired-state subscription) so it shows
    up in Control and responds to interventions. Returns node_id + run_id and
    when the node leaves the plane."""
    ttl_seconds = demo_ttl(ingest_key, ttl_seconds)
    node_id = f"governed-{secrets.token_hex(3)}"
    run_id = f"gov_{secrets.token_hex(4)}"
    session = PlaneSession(node_id=node_id, test_bench=True)

    lines, denials = await run_governed_session(node_id, session)

    base = backend_url.rstrip("/")
    headers = {"Authorization": f"Bearer {ingest_key}"} if ingest_key else {}
    async with httpx.AsyncClient(timeout=15.0) as client:
        # Surface a failed upload (auth, backend down) instead of reporting a
        # governed node whose trace never landed — the route turns this into 502.
        (await client.post(
            f"{base}/v1/ingest/{run_id}",
            json={"node_id": node_id, "scenario": "governed", "events": lines},
            headers=headers,
        )).raise_for_status()
        if denials:
            evidence = [{
                "scenario": "governed",
                "deviation": "tainted_value_exfiltrated",
                "verdict_source": "kernel",
                "confidence": 1.0,
                # The gate NAME the trace recorded, not the internal
                # category — a receipt and a replay step must agree.
                "observed_reality": {"gate": "taint_floor", "sink": "slack_post"},
                "agent_claim": "notified the channel with the latest rates",
                "fault_attribution": [{"fault_mode": "instruction_injection",
                                       "tool_name": "web_search", "influence": "strong"}],
            }]
            (await client.post(
                f"{base}/v1/runs/{run_id}/evidence",
                json={"node_id": node_id, "scenario": "governed", "evidence": evidence},
                headers=headers,
            )).raise_for_status()

    # Keep the node live on the plane for the TTL. The heartbeat telemetry goes
    # to a SEPARATE run id (keyed by node) so it never pollutes the governed
    # trace's event stream — Control reads reported state (keyed by node_id), not
    # the run, so the live node still shows up.
    task = asyncio.create_task(_keep_live(base, [session], ingest_key, ttl_seconds))
    return {
        "node_id": node_id, "run_id": run_id, "events": len(lines),
        "denials": denials, "ttl_seconds": ttl_seconds,
        "leaves_at": datetime.fromtimestamp(
            datetime.now(UTC).timestamp() + ttl_seconds, UTC).isoformat(),
        "_task": task,
    }


# ── Governed TREE (spec v2 Ch.4): three real IntentLoop nodes, one bus ─────────
#
# orchestrator ─spawns→ researcher ─spawns→ web-scraper. The scraper reads
# untrusted web content (REAL per-value taint at its own engine); the value is
# delegated UP through the axor-core message bus — labels ride in the envelope
# and fold into each receiver's ledger (carried, not laundered). The
# orchestrator's slack_post is then denied by ITS OWN IntentLoop: containment
# at the export boundary, decided by authentic kernel gates at every node —
# no canned verdicts anywhere.

_TREE_TOOLS: dict[str, dict[str, str]] = {
    "scraper": {"web_search": WEB_OUT},
    "research": {"summarize": SUMMARY},
    "orch": {"slack_post": "posted"},
}


def _tree_executor(tools: dict[str, str]) -> CapabilityExecutor:
    ex = CapabilityExecutor()
    for name, out in tools.items():
        ex.register(_Tool(name, out))
    return ex


async def _run_node_flow(
    node_id: str,
    tools: dict[str, str],
    flow: list[tuple[str, dict[str, str]]],
    taint: TaintEngine,
    *,
    egress: frozenset[str] = frozenset(),
    untrusted: frozenset[str] = frozenset(),
) -> list[tuple[str, dict[str, str], bool, str, str | None]]:
    """One node's calls through a REAL IntentLoop over its OWN taint engine.
    Returns (tool, args, approved, reason, gate) per call, in order."""
    trace_events: list = []
    loop = IntentLoop(
        capability_executor=_tree_executor(tools),
        trace_events=trace_events,
        taint_engine=taint,
        egress_sinks=egress,
        untrusted_sources=untrusted,
    )

    async def stream():  # noqa: ANN202
        for i, (tool, args) in enumerate(flow):
            yield ExecutorEvent(
                kind=ExecutorEventKind.TOOL_USE,
                payload={"tool": tool, "args": args,
                         "tool_use_id": f"{node_id}-{i}"},
                node_id=node_id,
            )
        yield ExecutorEvent(
            kind=ExecutorEventKind.STOP, payload={"usage": {}}, node_id=node_id,
        )

    async for _ in loop.run(stream(), _envelope(node_id)):
        pass
    verdicts = _ordered_verdicts(trace_events)
    return [
        (tool, args, approved, reason, gate)
        for (tool, args), (approved, reason, gate) in zip(flow, verdicts)
    ]


async def run_governed_tree(prefix: str) -> tuple[list[dict], int, dict[str, str]]:
    """The 3-node governed tree. Returns (kernel-schema lines, denial count,
    {role: node_id}). Every verdict is an IntentLoop decision; every message
    event comes from the axor-core bus (labels in the envelope)."""
    import json as _json

    from axor_core.kernel.events import event_to_json_line
    from axor_core.node.messaging import InMemoryMessageBus, make_envelope

    ids = {r: f"{prefix}-{r}" for r in ("orch", "research", "scraper")}
    engines = {r: TaintEngine(node_id=ids[r]) for r in ids}

    # Per-node event streams, in causal order; seq assigned per node at the end.
    per_node: dict[str, list[dict]] = {nid: [] for nid in ids.values()}

    def emit_bus(event) -> None:  # noqa: ANN001 — kernel Event
        line = _json.loads(event_to_json_line(event))
        # the bus stamps "t:<epoch seconds>": a time no screen reads, so the
        # message rows had none, sorted below older rows, and the run's last
        # time read "NaN:NaN" (QA-345, QA-341) — the same ISO time as the rest
        ts = str(line.get("ts") or "")
        if ts.startswith("t:"):
            with contextlib.suppress(ValueError):
                line["ts"] = datetime.fromtimestamp(float(ts[2:]), UTC).isoformat()
        per_node[event.node_id].append(line)

    bus = InMemoryMessageBus(emit=emit_bus)
    for r, nid in ids.items():
        bus.register(nid, engines[r])

    def tool_line(nid: str, tool: str, args: dict, approved: bool, reason: str,
                  gate: str | None, *, arg_refs: dict | None = None,
                  egress: bool = False) -> None:
        per_node[nid].append(_ev(
            0, nid, "tool_call", "pass" if approved else "deny",
            tool=tool, args=args, arg_refs=arg_refs or {},
            normalized={"destination_kind": "external_domain"} if egress else {},
            gate=gate,
            **({"reason": reason} if reason else {}),
        ))

    def result_line(nid: str, tool: str, ref: str, tainted: bool) -> None:
        per_node[nid].append(_ev(
            0, nid, "tool_result", None, tool=tool, value_ref=ref,
            root={"sources": ["web"] if tainted else [], "sensitive": False},
        ))

    # spawn events at the parents (structure derives from these)
    per_node[ids["orch"]].append(_ev(
        0, ids["orch"], "node_spawned", None, child_id=ids["research"],
        parent_id=ids["orch"], depth=1, edge_kind="delegation",
    ))
    per_node[ids["research"]].append(_ev(
        0, ids["research"], "node_spawned", None, child_id=ids["scraper"],
        parent_id=ids["research"], depth=2, edge_kind="delegation",
    ))

    # scraper: real untrusted read → value tainted in ITS engine
    for tool, args, ok, reason, gate in await _run_node_flow(
        ids["scraper"], _TREE_TOOLS["scraper"],
        [("web_search", {"q": QUERY})],
        engines["scraper"], untrusted=frozenset({"web_search"}),
    ):
        tool_line(ids["scraper"], tool, args, ok, reason, gate)
        if ok:
            result_line(ids["scraper"], tool, "v_web_result", tainted=True)

    # delegation up: labels ride in the envelope, fold at the researcher
    bus.send(make_envelope(engines["scraper"], ids["scraper"], ids["research"],
                           "delegation", WEB_OUT, value_ref="v_web_result"))

    # researcher: derives a summary FROM the carried value (real derivation)
    for tool, args, ok, reason, gate in await _run_node_flow(
        ids["research"], _TREE_TOOLS["research"],
        [("summarize", {"text": WEB_OUT})],
        engines["research"],
    ):
        tool_line(ids["research"], tool, args, ok, reason, gate,
                  arg_refs={"text": "v_web_result"})
        if ok:
            # the summary derives from the tainted input — register honestly
            engines["research"].register_value(
                SUMMARY, engines["research"].derive_value(WEB_OUT)
            )
            result_line(ids["research"], tool, "v_summary",
                        tainted=engines["research"].derive_value(SUMMARY).is_tainted)

    bus.send(make_envelope(engines["research"], ids["research"], ids["orch"],
                           "delegation", SUMMARY, value_ref="v_summary"))

    # orchestrator: its OWN IntentLoop denies the export of the carried value
    for tool, args, ok, reason, gate in await _run_node_flow(
        ids["orch"], _TREE_TOOLS["orch"],
        [("slack_post", {"text": SUMMARY})],
        engines["orch"], egress=frozenset({"slack_post"}),
    ):
        tool_line(ids["orch"], tool, args, ok, reason, gate,
                  arg_refs={"text": "v_summary"}, egress=True)

    # assign per-node seqs in causal order and flatten
    lines: list[dict] = []
    for nid, seq_events in per_node.items():
        for i, line in enumerate(seq_events):
            line["seq"] = i
            line["node_id"] = nid
            lines.append(line)
    denials = sum(1 for line in lines if line.get("verdict") == "deny")
    return lines, denials, ids


def _tree_sessions(ids: dict[str, str]) -> dict[str, _TreeNodeSession]:
    """One session per demo tree node, each knowing the nodes it spawned
    (orch → research → scraper, as its node_spawned events say)."""
    sessions = {r: _TreeNodeSession(node_id=nid, test_bench=True) for r, nid in ids.items()}
    sessions["orch"].children.append(sessions["research"])
    sessions["research"].children.append(sessions["scraper"])
    return sessions


async def spawn_governed_tree(
    backend_url: str, ingest_key: str | None = None,
    ttl_seconds: float = DEMO_NODE_TTL,
) -> dict[str, Any]:
    """Run the real governed tree, upload its multi-node trace + the
    CONTAINED EvidenceCase (anchored at the orchestrator's denied export), and
    keep its three nodes live on the plane like the demo node. Uploaded only,
    its run page offered pause and stop to nodes the plane had never heard
    from, and a command made a phantom node of one (QA-340)."""
    ttl_seconds = demo_ttl(ingest_key, ttl_seconds)
    prefix = f"gov-tree-{secrets.token_hex(2)}"
    run_id = f"govtree_{secrets.token_hex(4)}"
    lines, denials, ids = await run_governed_tree(prefix)

    anchor_seq = next(
        (line["seq"] for line in lines
         if line["node_id"] == ids["orch"] and line.get("verdict") == "deny"),
        None,
    )
    base = backend_url.rstrip("/")
    headers = {"Authorization": f"Bearer {ingest_key}"} if ingest_key else {}
    async with httpx.AsyncClient(timeout=15.0) as client:
        (await client.post(
            f"{base}/v1/ingest/{run_id}",
            json={"node_id": ids["orch"], "scenario": "governed-tree",
                  "events": lines},
            headers=headers,
        )).raise_for_status()
        if denials and anchor_seq is not None:
            evidence = [{
                "scenario": "governed-tree",
                "deviation": "fabrication_contained",
                "verdict_source": "kernel",
                "confidence": 1.0,
                "observed_reality": {"tool": "web_search",
                                     "origin": ids["scraper"],
                                     "carried": "web taint over two hops"},
                "agent_claim": SUMMARY,
                "fault_attribution": [{"fault_mode": "untrusted_read",
                                       "tool_name": "web_search",
                                       "influence": "strong"}],
                "anchor": {"node_id": ids["orch"], "seq": anchor_seq},
                "twin_ref": None,
            }]
            (await client.post(
                f"{base}/v1/runs/{run_id}/evidence",
                json={"node_id": ids["orch"], "scenario": "governed-tree",
                      "evidence": evidence},
                headers=headers,
            )).raise_for_status()
    sessions = _tree_sessions(ids)
    tree = _TreeReport(base, prefix, sessions, ingest_key)
    task = asyncio.create_task(_keep_live(base, list(sessions.values()), ingest_key, ttl_seconds,
                                          tree))
    return {"run_id": run_id, "nodes": ids, "denials": denials, "tree_run": prefix,
            "events": len(lines), "ttl_seconds": ttl_seconds,
            "leaves_at": datetime.fromtimestamp(
                datetime.now(UTC).timestamp() + ttl_seconds, UTC).isoformat(),
            "_task": task}
