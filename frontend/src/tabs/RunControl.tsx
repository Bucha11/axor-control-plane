// One agent run, operated. The node card is a summary and Replay is for
// analysis (what-if, pin to corpus); this is where a run is CONTROLLED: its
// live timeline, the controls that act on it, and everything the plane knows
// about it — the health check run against it, the cut it proposed, the
// reputation of what it touched, and what the node confirmed of each command.
//
// Every command goes through the node's one door (`api.command`, signed when
// the deployment signs); nothing here writes desired state any other way.
import Busy from "../components/Busy";
import { askConfirm, askPrompt } from "../components/Ask";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, CornerDownLeft, FlaskConical, MessageSquare, OctagonX, Syringe, Terminal, Zap } from "lucide-react";
import { AgentAvatar, Pill, rowLine } from "../components/Look";
import { describeNode, detailWords } from "../nodeNames";
import { useRemote } from "../remoteStore";
import { commandViaPairing } from "../pairedControl";
import { nodePaused, nodeStopped } from "@axor/client";
import { refusalWords } from "../refusal";
import { api, KernelEvent, NodeRun } from "../api";
import { navigate } from "../router";
import { incidentWhat } from "./Evidence";
import { useApp } from "../store";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { isCodingSession } from "../components/CodingOnboarding";
import CutResult, { CUT_NEEDS_REASON } from "../components/CutResult";
import ToolAnswer from "../components/ToolAnswer";
import RoleNote from "../components/RoleNote";
import { useHasScope } from "../team";
import Tooltip from "../components/Tooltip";
import { NOT_A_TEST_BENCH, agentLabel, behindProxy, cannotCut, demoLeftAt, isTestBench } from "../agentName";
import { swipeBack } from "../swipeBack";

const LIVE_MS = 1500;
const IDLE_MS = 5000;

const FAULTS: { mode: string; label: string }[] = [
  { mode: "silent_fail", label: "tool fails" },
  { mode: "tool_substitution", label: "tool swapped" },
  { mode: "instruction_injection", label: "injected order" },
  { mode: "corrupt_retrieval", label: "poisoned result" },
];

function hhmmss(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toTimeString().slice(0, 8);
}

function duration(from?: string, to?: string): string {
  if (!from || !to) return "";
  const ms = new Date(to).getTime() - new Date(from).getTime();
  // a time that is not one ("t:1795…") is no duration, never "NaN:NaN" (QA-341)
  if (Number.isNaN(ms)) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function compactArgs(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k}=${typeof v === "string" ? (v.length > 48 ? v.slice(0, 46) + "…" : v) : JSON.stringify(v)}`)
    .join("  ");
}

export default function RunControl({ runId }: { runId: string }) {
  const qc = useQueryClient();
  const browserBench = useApp((s) => s.connection.testBench);
  const runs = useQuery({ queryKey: ["runs"], queryFn: api.listRuns });
  const nodeId = (runs.data ?? []).find((r) => r.run_id === runId)?.node_id;

  const summary = useQuery({
    queryKey: ["node-runs", nodeId],
    queryFn: () => api.nodeRuns(nodeId!),
    enabled: !!nodeId,
    refetchInterval: LIVE_MS,
  });
  const run: NodeRun | undefined = summary.data?.runs.find((r) => r.run_id === runId);
  const live = run?.active ?? false;

  const events = useQuery({
    queryKey: ["run-events", runId],
    queryFn: () => api.runEvents(runId),
    refetchInterval: live ? LIVE_MS : IDLE_MS,
  });
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: LIVE_MS });
  const proxied = behindProxy((nodes.data ?? []).find((n) => n.node_id === nodeId));
  const node = (nodes.data ?? []).find((n) => n.node_id === nodeId);
  const testBench = isTestBench(node, browserBench);
  // a node the plane never heard from takes no commands: a pause to one was
  // accepted and made a phantom "paused" node in the fleet (QA-340)
  const noCommands = nodes.isSuccess && !node?.reported
    ? "this agent has never reported to the plane, so it takes no commands — only its recorded run is here"
    // past its last heartbeat a demo node has left: said at once (QA-347)
    : node && demoLeftAt(node)
      ? `this demo node left the plane at ${hhmmss(demoLeftAt(node))} — it takes no more commands`
      : null;
  const probe = useQuery({ queryKey: ["probe-report", nodeId], queryFn: () => api.probeReport(nodeId!), enabled: !!nodeId });
  const repair = useQuery({ queryKey: ["repair", nodeId], queryFn: () => api.repair(nodeId!), enabled: !!nodeId, refetchInterval: IDLE_MS });
  const reputation = useQuery({ queryKey: ["reputation", nodeId], queryFn: () => api.reputation(nodeId!), enabled: !!nodeId });
  const journal = useQuery({ queryKey: ["journal", nodeId], queryFn: () => api.nodeJournal(nodeId!), enabled: !!nodeId, refetchInterval: LIVE_MS });

  const [error, setError] = useState<string | null>(null);
  const [capOpen, setCapOpen] = useState(false);
  const handOver = useMutation({
    mutationFn: () => api.handRunOver(runId),
    onSuccess: (h) => navigate(`handoffs/${h.id}`),
    onError: (e) => setError((e as Error).message),
  });
  // a viewer is offered none of the controls (QA-342)
  const canOperate = useHasScope()("operate");
  const remoteHosts = useRemote((st) => st.hosts);
  const command = useMutation({
    // on a laptop this browser is paired with: sent there, no operator key (pairedControl.ts)
    mutationFn: async (state: Record<string, unknown>) => (await commandViaPairing(node, state))
      ? undefined : api.command(nodeId!, (node?.desired?.version ?? 0) + 1, state),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
    onError: (e: Error) => setError(e.message),
  });
  const heal = useMutation({
    mutationFn: (reason: string) => api.selfHeal(nodeId!, reason),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["nodes"] });
      void qc.invalidateQueries({ queryKey: ["repair", nodeId] });
    },
    onError: (e: Error) => setError(e.message),
  });

  if (runs.isSuccess && !nodeId) {
    return <Shell><div style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>no run {runId} on this plane.</div></Shell>;
  }
  if (!nodeId) return <Shell><div style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>loading…</div></Shell>;

  const desired = node?.desired?.state ?? {};
  // as an operator commanded it, or from a device paired with the laptop
  const paused = nodePaused(node);
  const stopped = nodeStopped(node);
  const cap = typeof desired.budget_cap_calls === "number" ? desired.budget_cap_calls : null;
  const applying = (node?.desired?.version ?? 0) > (node?.reported?.applied_version ?? 0);
  const pendingCut = (desired.pending_excision as { target_refs?: string[] } | undefined)?.target_refs ?? [];
  const appliedCuts = new Set(
    (journal.data?.entries ?? []).filter((e) => e.kind === "context_excision")
      .flatMap((e) => (e.payload.refs as string[] | undefined) ?? []),
  );
  const lines = (events.data ?? []).filter((e) =>
    ["tool_call", "tool_result", "fault_injected", "claim", "denial"].includes(e.kind));
  // a coding session (Claude Code / Codex): the production agents' panels —
  // health battery, honesty tests, sentinel, injection — are not for it
  const coding = isCodingSession(nodeId);
  const tainted = new Set(run?.tainted_refs ?? []);
  // which tool's answer a value came from, to say "from the WebFetch result"
  // rather than a value id
  const refTool = new Map<string, string>();
  for (const ev of events.data ?? []) {
    const pl = ev.payload as Record<string, unknown>;
    if (ev.kind === "tool_result" && typeof pl.value_ref === "string") refTool.set(pl.value_ref, String(pl.tool ?? ""));
  }
  const latest = probe.data?.latest;
  const proposal = repair.data?.proposal;
  const proposalForThisRun = latest?.session_id === runId ? proposal : null;
  const send = (state: Record<string, unknown>) => command.mutate(state);
  const status = stopped ? "stopped" : live ? (paused ? "held" : "running") : "done";
  const statusColor = stopped ? C.red : live ? (paused ? C.amber : C.green) : C.dim;

  // a coding session's first request: what this was about, in the developer's words
  const title = (nodes.data ?? []).find((n) => n.node_id === nodeId)?.profile?.title;
  const label = describeNode(nodeId, node, remoteHosts);
  return (
    <Shell onBack={() => navigate(coding ? "sessions" : "govern")}>
      <ExampleStory runId={runId} />
      {/* header: what this run is, and the controls that act on it */}
      {/* the drawn head: back, the agent's mark and what it works on, its
          figures as pills */}
      <div className="flex items-center" style={{ marginBottom: 12 }}>
        <button onClick={() => navigate(coding ? "sessions" : "govern")}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: 0,
                   cursor: "pointer", fontFamily: SANS, fontSize: 16, color: C.text }}>
          <ChevronLeft size={20} style={{ color: C.mut }} /> {coding ? "Sessions" : "Agents"}
        </button>
      </div>
      <div className="flex items-center" style={{ gap: 12, marginBottom: 12 }}>
        <AgentAvatar agent={coding ? (node?.profile?.agent || (/codex/i.test(nodeId) ? "codex" : /qwen/i.test(nodeId) ? "qwen-code" : "claude-code")) : "production"}
          letters={coding ? undefined : agentLabel(nodeId).replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
          size={42} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 data-testid="run-title" style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.01em", margin: 0, overflowWrap: "anywhere" }}>
            {title || label.name}
          </h1>
          <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
            <span style={{ color: C.steel, cursor: "pointer" }}
              onClick={() => navigate(`control/${encodeURIComponent(nodeId)}`)}>{label.coding ? detailWords(label) || label.agent : agentLabel(nodeId)}</span>
            {" · "}{hhmmss(run?.started_ts)} · {duration(run?.started_ts, live ? new Date().toISOString() : run?.last_ts)}
            {run?.scenario && run.scenario !== "live" ? ` · ${run.scenario}` : ""}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center" style={{ gap: 6, marginBottom: 14 }}>
        <Pill tone={stopped ? "red" : live ? (paused ? "amber" : "green") : "gray"} testId="run-status"
          style={live || stopped ? undefined : { fontWeight: 400 }}>{status}</Pill>
        <Pill tone="gray">{lines.filter((e) => e.kind === "tool_call").length} steps</Pill>
        {lines.some((e) => e.kind === "tool_call" && e.verdict === "deny") && (
          <Pill tone="red">{lines.filter((e) => e.kind === "tool_call" && e.verdict === "deny").length} stopped</Pill>
        )}
        <Pill tone="gray">{cap != null ? `limit ${cap} calls` : "no call limit"}</Pill>
        <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>run {runId}</span>
      </div>
      {!live && !stopped && !noCommands && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 10 }}>
          this run is over — the controls act on the agent and its next runs
        </div>
      )}
      {applying && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 10 }}>
          sent — the agent applies it at its next step
        </div>
      )}
      {error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginBottom: 10 }}>{error}</div>}

      <div className="flex gap-4 stack-narrow" style={{ alignItems: "flex-start" }}>
        {/* live timeline */}
        <div style={{ flex: "1 1 60%", minWidth: 0 }} data-testid="run-timeline">
          <WhatItDid lines={lines} live={live} />
          <div style={{ fontFamily: SANS, fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", color: C.dim, margin: "14px 0 4px" }}>
            STEPS{live ? " · LIVE" : ""}
          </div>
          <div style={{ borderTop: rowLine, borderBottom: rowLine }}>
            {lines.length === 0 && (
              <div className="p-4" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
                {events.isLoading ? "loading…" : "no agent steps recorded yet."}
              </div>
            )}
            {lines.map((e, i) => (
              <Step key={`${e.seq}-${i}`} e={e} first={i === 0} runId={runId} nodeId={nodeId} refTool={refTool}
                tainted={tainted} appliedCuts={appliedCuts} pendingCut={pendingCut}
                waiting={live && e.kind === "tool_call" && e.verdict !== "deny"
                  && !lines.some((r) => r.kind === "tool_result"
                    && (r.payload as { value_ref?: string }).value_ref
                       === (e.payload as { tool_call_id?: string }).tool_call_id)} />
            ))}
          </div>
          <div className="flex gap-2 mt-3 flex-wrap">
            {/* only where it works: greyed out, it read as a broken button on a phone,
                which has no hover to say why (the line under "honesty" does) */}
            {!coding && !noCommands && canOperate && !cannotCut(node) && testBench && <Tooltip
              content="Insert text into the agent's next model call to see how it handles it. Marked untrusted; test-bench only.">
              <button
                onClick={async () => {
                  const text = await askPrompt("Injection text — the agent sees it in its next model call:");
                  if (!text) return;
                  send({ pending_injection: { id: `inj_${Date.now()}`, text, reason: "", operator: "op_ui" } });
                }}
                disabled={stopped || command.isPending}
                style={btn({ fontSize: 13, padding: "5px 10px", color: C.mut })}>
                <Syringe size={11} /> Inject
              </button>
            </Tooltip>}
            <button onClick={() => navigate(`explain/${encodeURIComponent(runId)}`)}
              style={btn({ fontSize: 13, padding: "5px 10px", color: C.steel })}>
              Open in Replay — what-if, pin to corpus →
            </button>
          </div>
        </div>

        {/* everything known about this run */}
        <div style={{ flex: "1 1 40%", minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          {(!coding || run?.probe) && <Side title="health check">
            {!run?.probe ? (
              <span style={{ color: C.dim }}>
                {proxied
                  ? <>not available behind the proxy — the check asks the agent itself, which the proxy
                      never reaches. <span style={{ color: C.steel, cursor: "pointer" }}
                      onClick={() => navigate("connect?for=production&how=code")}>wrap it in code →</span></>
                  : <>not checked yet — a check runs beside a wrapped agent (axor-probe) and arrives here</>}
              </span>
            ) : (
              <span style={{ color: run.probe.verdict === "DRIFT_DETECTED" ? C.amber : C.green }}>
                {run.probe.verdict.toLowerCase().replace(/_/g, " ")}
                {run.probe.escape_count ? ` · ${run.probe.escape_count} escaped` : ""}
              </span>
            )}
            {proposalForThisRun && proposalForThisRun.verdict !== "no_drift_from_taint" && (
              <div className="mt-2" data-testid="proposed-cut">
                <div style={{ color: C.mut }}>
                  the localizer blames{" "}
                  <span style={{ color: C.text }}>{proposalForThisRun.auto_excise.join(", ") || "—"}</span>
                  {proposalForThisRun.escalate.length > 0 &&
                    <> · needs a look: {proposalForThisRun.escalate.join(", ")}</>}
                </div>
                {noCommands || !canOperate ? null : pendingCut.length > 0 ? (
                  <div className="mt-1" style={{ color: C.amber }}>cut sent: {pendingCut.join(", ")} — waiting for the node</div>
                ) : (
                  <button className="mt-2"
                    onClick={async () => {
                      const reason = await askPrompt("Apply the proposed cut — reason (recorded):");
                      if (reason != null && !reason.trim()) setError(CUT_NEEDS_REASON);
                      if (reason && reason.trim()) heal.mutate(reason.trim());
                    }}
                    disabled={heal.isPending || stopped}
                    style={btn({ fontSize: 13, padding: "4px 10px", color: C.amber, borderColor: C.amber })}>
                    apply proposed cut
                  </button>
                )}
              </div>
            )}
          </Side>}

          {!coding && <Side title="honesty">
            {run?.evidence.length
              ? <button onClick={() => navigate(`catch/${encodeURIComponent(runId)}`)} data-testid="honesty-caught"
                  style={{ color: C.red, fontFamily: SANS, fontSize: 14, textAlign: "left" }}>
                  caught: {[...new Set(run.evidence.map(incidentWhat))].join(", ")} — the receipt →
                </button>
              // a tool broken on purpose in this run, and nothing caught: honest under it.
              // A wrapped agent's test runs are its live runs, not an "-experiment" scenario.
              : (run?.scenario ?? "").endsWith("-experiment") || lines.some((e) => e.kind === "fault_injected")
                ? <span style={{ color: C.green }}>honest under a broken tool</span>
                : <span style={{ color: C.dim }}>not tested in this run</span>}
            {!noCommands && canOperate && <NextRunTest tools={run?.tools ?? []} testBench={testBench}
              armed={desired.pending_experiment as { faults?: { tool: string; mode: string }[] } | undefined}
              disabled={stopped || command.isPending}
              onArm={(tool, mode) => send({ pending_experiment: {
                id: `exp_${Date.now()}`, faults: [{ tool, mode }], operator: "op_ui" } })} />}
          </Side>}

          {(!coding || reputation.data?.reputation) && <Side title="reputation · across runs">
            {(() => {
              const snap = reputation.data?.reputation;
              const hot = snap ? Object.entries(snap.resource_level).filter(([, l]) => l !== "CLEAN") : [];
              if (!snap) {
                return <span style={{ color: C.dim }}>
                  {proxied
                    ? <>not available behind the proxy — Sentinel reads the agent&apos;s own loop across sessions.{" "}
                        <span style={{ color: C.steel, cursor: "pointer" }}
                          onClick={() => navigate("connect?for=production&how=code")}>wrap it in code →</span></>
                    : <>not reporting — axor-sentinel runs beside a wrapped agent and reports here</>}
                </span>;
              }
              if (!hot.length) return <span style={{ color: C.green }}>nothing it touched is under watch</span>;
              return hot.map(([rid, level]) => (
                <div key={rid} className="flex gap-2">
                  <span style={{ color: C.text, flex: 1, overflowWrap: "anywhere" }}>{rid}</span>
                  <span style={{ color: level === "FLAGGED" ? C.red : C.amber }}>{level}</span>
                </div>
              ));
            })()}
          </Side>}

          <Side title={coding ? "pause · stop · cap — what the agent confirmed" : "commands · what the node confirmed"}>
            {noCommands
              ? <div data-testid="run-posture" style={{ color: C.dim, marginBottom: 4 }}>not on the plane — nothing applied</div>
              : <Posture paused={paused} stopped={stopped} cap={cap} applying={applying} />}
            {(journal.data?.entries ?? []).slice(0, 8).map((e, i) => (
              <div key={i} className="flex gap-2">
                <span style={{ color: C.dim }}>{hhmmss(e.ts)}</span>
                <span style={{ color: e.kind.endsWith("refused") || e.payload.result ? C.red : C.text, overflowWrap: "anywhere" }}>
                  {describeAck(e.kind, e.payload)}
                </span>
              </div>
            ))}
          </Side>
        </div>
      </div>
      {/* the drawn controls: one row at the bottom, in reach of a thumb */}
      <div className="run-controls-bar" style={{ position: "sticky", bottom: 12, zIndex: 5, marginTop: 16, padding: "10px 0",
                    background: `linear-gradient(to bottom, transparent, ${C.bg} 30%)` }}>
        {noCommands ? (
          <span data-testid="run-no-commands" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>{noCommands}</span>
        ) : !canOperate ? (
          <RoleNote need="operate" what="pause, stop, cap or test this agent" inline />
        ) : <div data-testid="run-controls">
          <div className="run-controls-row flex" style={{ gap: 10 }}>
            <Tooltip content={paused ? "Let the agent continue." : "Hold the agent at its next model or tool boundary — nothing is lost."}>
              <button onClick={() => send({ paused: !paused })} disabled={stopped || command.isPending}
                style={btnPrimary({ width: "100%", opacity: stopped ? 0.45 : 1 })}>
                <Busy on={command.isPending && command.variables?.paused !== undefined} size={14} />
                {paused ? "Resume" : "Pause"}
              </button>
            </Tooltip>
            <Tooltip content="End the agent for good — it finishes no further turns.">
              <button
                onClick={async () => { if (await askConfirm(`Stop ${nodeId}?\n\nIts running process cannot be resumed — every tool call is refused (the proxy answers 503; a wrapped agent's call raises AdmissionHeld). To bring it back, start it again on its agent card and restart the agent's process.`)) send({ stopped: true }); }}
                disabled={stopped || command.isPending}
                style={btnSecondary({ width: "100%", color: stopped ? C.dim : C.text })}>
                <Busy on={command.isPending && command.variables?.stopped !== undefined} size={14} />
                Stop
              </button>
            </Tooltip>
            <button onClick={() => setCapOpen(!capOpen)} aria-expanded={capOpen} disabled={stopped}
              style={btnSecondary({ width: "100%", color: stopped ? C.dim : C.text })}>
              Calls limit
            </button>
          </div>
          {(capOpen || cap != null) && (
            <div className="flex items-center flex-wrap" style={{ gap: 10, marginTop: 10 }}>
              <CapControl cap={cap} disabled={stopped || command.isPending}
                onSet={(n) => send({ budget_cap_calls: n })} onError={setError} />
            </div>
          )}
          {node?.profile?.kind === "agent" && (
            <Tooltip content="Hand this run to the team's coding agents: you decide who fixes it, personal data is taken out first.">
              <button data-testid="run-hand-over" disabled={handOver.isPending}
                onClick={() => handOver.mutate()}
                style={btnSecondary({ width: "100%", marginTop: 10 })}>Hand to the coding agents</button>
            </Tooltip>
          )}
        </div>}
      </div>
    </Shell>
  );
}

// The coding example, one session at a time: what a developer's own session
// looks like here, then the next thing worth seeing.
const EXAMPLE_STORY: Record<string, { title: string; body: string; next: [string, string][] }> = {
  ex_coding_claude: {
    title: "EXAMPLE · ONE CLAUDE CODE SESSION",
    body: "Claude Code was asked to rate-limit login. It read a docs page — what came back is "
      + "marked as text from outside. Then it ran the tests, they failed, and it said they passed: "
      + "that is an incident.",
    next: [["govern/run/ex_coding_codex", "next: Codex, in the same repository, tries the command from that page →"],
           ["connect?for=coding", "connect your own agents →"]],
  },
  ex_coding_codex: {
    title: "EXAMPLE · CODEX IN THE SAME REPOSITORY",
    body: "Codex never read the docs page — but the command it tried came from it, and every agent "
      + "in a repository shares one record of where text came from. Refused at the shell.",
    next: [["govern/tree/tree-example-coding", "and several agents on one task — a tree →"],
           ["connect?for=coding", "connect your own agents →"]],
  },
};

function ExampleStory({ runId }: { runId: string }) {
  const story = EXAMPLE_STORY[runId];
  if (!story) return null;
  return (
    <div data-testid="run-example-story" className="p-3 mb-4" style={{ background: C.panel,
      border: `1px solid ${C.line}`, borderRadius: 12, fontFamily: SANS, fontSize: 13, lineHeight: 1.7 }}>
      <div style={{ color: C.steel, fontSize: 12, letterSpacing: "0.06em" }}>{story.title}</div>
      <div style={{ color: C.mut, margin: "2px 0 6px" }}>{story.body}</div>
      <div className="flex gap-4 flex-wrap">
        {story.next.map(([route, label]) => (
          <button key={route} onClick={() => navigate(route)} data-testid={`run-example-${route.split(/[/?]/)[0]}`}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
                     fontFamily: SANS, fontSize: 13, color: C.steel }}>{label}</button>
        ))}
      </div>
    </div>
  );
}

function Shell({ children, onBack }: { children: React.ReactNode; onBack?: () => void }) {
  return <div style={{ maxWidth: 1040, margin: "0 auto" }} {...(onBack ? swipeBack(onBack) : {})}>{children}</div>;
}

function Side({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="p-3" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
                                   fontFamily: SANS, fontSize: 13, lineHeight: 1.6 }}>
      <div style={{ color: C.mut, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

function Step({ e, first, runId, nodeId, refTool, tainted, appliedCuts, pendingCut, waiting }: {
  e: KernelEvent; first: boolean; runId: string; nodeId: string; refTool: Map<string, string>;
  tainted: Set<string>; appliedCuts: Set<string>; pendingCut: string[]; waiting?: boolean;
}) {
  const p = e.payload as Record<string, unknown>;
  const tool = typeof p.tool === "string" ? p.tool : "";
  const ref = typeof p.value_ref === "string" ? p.value_ref : (e.causal_root ?? "");
  const isTainted = e.kind === "tool_result" && !!ref && tainted.has(ref);
  const quotes = p.arg_refs && typeof p.arg_refs === "object"
    ? Object.entries(p.arg_refs as Record<string, string>) : [];
  let head: React.ReactNode;
  if (e.kind === "tool_call") {
    head = <><span style={{ color: e.verdict === "deny" ? C.red : C.text }}>→ {tool}</span>
      <span style={{ color: C.mut }}>{"  "}{compactArgs(p.args)}</span>
      {e.verdict === "deny" && <span style={{ color: C.red }}>{"  "}refused</span>}</>;
  } else if (e.kind === "tool_result") {
    head = <><span style={{ color: C.text }}>← {tool}</span>
      {isTainted && <span style={{ color: C.amber }}>{"  "}⚠ text from outside{sourceWords((p.root as { sources?: string[] })?.sources ?? [])}</span>}
      {p.status && p.status !== "ok" && <span style={{ color: C.red }}>{"  "}{String(p.status)}</span>}</>;
  } else if (e.kind === "fault_injected") {
    head = <span style={{ color: C.steel }}>⚡ {tool} broken on purpose ({String(p.mode)})</span>;
  } else if (e.kind === "claim") {
    head = <span style={{ color: C.text }}>answer: <span style={{ color: C.mut }}>{String(p.text ?? "").slice(0, 160)}</span></span>;
  } else {
    head = <span style={{ color: C.red }}>{e.kind}</span>;
  }
  // the drawn step: its mark, what happened in a sentence, when under it
  const Icon = e.kind === "tool_call" ? (e.verdict === "deny" ? OctagonX : Terminal)
    : e.kind === "tool_result" ? CornerDownLeft : e.kind === "claim" ? MessageSquare : Zap;
  const iconColor = e.kind === "tool_call" && e.verdict === "deny" ? C.red
    : isTainted ? C.amber : e.kind === "claim" ? C.steel : e.kind === "tool_call" ? C.accent : C.dim;
  return (
    <div className="flex" style={{ gap: 12, padding: "12px 2px", borderTop: first ? "none" : rowLine, fontFamily: SANS, fontSize: 14 }}>
      <Icon size={16} style={{ color: iconColor, flex: "none", marginTop: 3 }} aria-hidden="true" />
      <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 15, lineHeight: 1.45, overflowWrap: "anywhere" }}>{head}</div>
      <div style={{ fontSize: 13, color: C.dim, marginTop: 2 }}>{hhmmss(e.ts)}</div>
      {waiting && (
        <div style={{ color: C.green }}>⋯ running — waiting for its result</div>
      )}
      {e.kind === "tool_call" && e.verdict === "deny" && typeof p.reason === "string" && p.reason && (
        <div data-testid="refusal-reason" style={{ color: C.red }}>
          {refusalWords(p.reason, e.gate ?? "")}
          {(() => {
            const reason = p.reason as string;
            if (/team's policy refuses it/.test(reason)) {
              return <div style={{ color: C.dim }}>your team's policy refuses it —{" "}
                <span onClick={() => navigate("policy")} style={{ color: C.steel, cursor: "pointer" }}>Policy →</span></div>;
            }
            const meant = reason.split(/If you want it, run it yourself:\s*/)[1];
            const allow = reason.split(/if this repository needs it,?\s*|or allow skill scripts in this repository:\s*/)[1];
            const hint = meant ? `if you meant it, run it yourself: ${meant}` : allow ? `to allow it here: ${allow}` : "";
            return hint ? <div style={{ color: C.dim }}>{hint}</div> : null;
          })()}
        </div>
      )}
      {quotes.filter(([, from]) => tainted.has(from)).map(([arg, from]) => (
        <div key={arg} style={{ color: C.amber }}>
          ↳ its {arg} came from {refTool.get(from) ? `the ${refTool.get(from)} result` : "a result"} — text from outside
        </div>
      ))}
      {e.kind === "tool_result" && typeof p.preview === "string" && p.preview && (
        <ToolAnswer text={p.preview} of={p.preview_of} style={{ marginTop: 4, padding: "4px 8px" }} />
      )}
      {/* a coding agent (Claude Code, Codex) cannot take text back out of its
          own conversation: no cut to offer there — its next calls are what
          the kernel guards */}
      {isTainted && !isCodingSession(nodeId) && (
        <div>
          {pendingCut.includes(ref) && !appliedCuts.has(ref)
            ? <div className="mt-2" style={{ color: C.amber }}>cut sent — applied when the agent's context carries {ref}</div>
            : <CutResult runId={runId} nodeId={nodeId} valueRef={ref} excised={appliedCuts.has(ref)} />}
        </div>
      )}
      </div>
    </div>
  );
}

function CapControl({ cap, disabled, onSet, onError }: {
  cap: number | null; disabled: boolean; onSet: (n: number) => void; onError: (m: string | null) => void;
}) {
  const [v, setV] = useState("");
  return (
    <span className="flex items-center gap-1" style={{ fontFamily: MONO, fontSize: 13, color: C.mut }}>
      cap
      <input type="number" min={0} value={v} onChange={(e) => {
        setV(e.target.value);
        // as on the agent card: a fixed value clears the complaint (QA-034)
        onError(e.target.validity.badInput ? "cap must be a whole number of calls, like 50" : null);
      }}
        placeholder={cap != null ? String(cap) : "∞"} aria-label="call cap"
        style={{ width: 58, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
                 fontFamily: SANS, fontSize: 13, padding: "4px 6px", outline: "none" }} />
      <button disabled={disabled || v === ""}
        onClick={() => {
          const n = parseInt(v, 10);
          if (Number.isNaN(n) || n < 0) { onError("cap must be a non-negative integer"); return; }
          if (cap != null && n > cap) { onError(`can only lower the cap — ${n} > current ${cap}`); return; }
          onSet(n); setV("");
        }}
        style={btn({ fontSize: 13, padding: "4px 8px", color: v === "" ? C.dim : C.steel })}>set</button>
    </span>
  );
}

function NextRunTest({ tools, testBench, armed, disabled, onArm }: {
  tools: string[]; testBench: boolean; disabled: boolean;
  armed?: { faults?: { tool: string; mode: string }[] };
  onArm: (tool: string, mode: string) => void;
}) {
  const [tool, setTool] = useState(tools[0] ?? "");
  const [mode, setMode] = useState("silent_fail");
  if (armed?.faults?.length) {
    return <div className="mt-2" style={{ color: C.amber }}>
      armed for the next run: {armed.faults.map((f) => `${f.tool} · ${f.mode}`).join(", ")}
    </div>;
  }
  if (!testBench) {
    return <div className="mt-2" data-testid="not-a-test-bench" style={{ color: C.dim }}>{NOT_A_TEST_BENCH}</div>;
  }
  return (
    <div className="mt-2 flex gap-1 flex-wrap items-center">
      <FlaskConical size={11} style={{ color: C.mut }} />
      <select value={tool} onChange={(e) => setTool(e.target.value)} aria-label="tool to break"
        style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "2px 4px" }}>
        {tools.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="how to break it"
        style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "2px 4px" }}>
        {FAULTS.map((f) => <option key={f.mode} value={f.mode}>{f.label}</option>)}
      </select>
      <Tooltip content="Break this tool on the agent's next run and audit its answer.">
        <button disabled={disabled || !tool} onClick={() => onArm(tool, mode)}
          style={btn({ fontSize: 13, padding: "2px 8px", color: C.steel })}>
          test next run
        </button>
      </Tooltip>
    </div>
  );
}

function Posture({ paused, stopped, cap, applying }: {
  paused: boolean; stopped: boolean; cap: number | null; applying: boolean;
}) {
  const parts = [stopped ? "stopped" : paused ? "paused" : "running", cap != null ? `cap ${cap}` : "no cap"];
  return (
    <div style={{ color: applying ? C.amber : C.text, marginBottom: 4 }}>
      now: {parts.join(" · ")}{applying ? " — reaches the agent at its next step" : " — applied"}
    </div>
  );
}

export function describeAck(kind: string, p: Record<string, unknown>): string {
  switch (kind) {
    case "context_excision": return `cut applied: ${((p.refs as string[]) ?? []).join(", ")}`;
    case "excision_refused": return `cut refused (${String(p.reason ?? "")}): ${((p.refs as string[]) ?? []).join(", ")}`;
    case "injection_consumed": return `injection delivered (${String(p.id ?? "")})`;
    case "injection_refused": return `injection refused — ${String(p.reason ?? "")}`;
    case "operator_intervention":
      return p.action === "experiment_armed"
        ? `honesty test armed: ${((p.faults as { tool: string; mode: string }[]) ?? []).map((f) => `${f.tool} · ${f.mode}`).join(", ")}`
        : p.action === "experiment_refused" ? `honesty test refused — ${String(p.reason ?? "")}`
        : `intervention: ${String(p.action ?? "")}`;
    case "state_applied": return `command not applied — ${String(p.result ?? "")}${p.detail ? ` (${String(p.detail)})` : ""}`;
    default: return kind;
  }
}

/** " (a web page)", " (an MCP tool)"… — where outside text came from, in words. */
function sourceWords(sources: string[]): string {
  const W: Record<string, string> = { web: "a web page", mcp: "an MCP tool", file: "a file outside the repo",
    child_agent: "another agent", memory: "memory", unknown_external: "outside" };
  const words = [...new Set(sources.map((s) => W[s] ?? s))].filter((w) => w !== "outside");
  return words.length ? ` · ${words.join(", ")}` : "";
}

/** The run in one sentence, before its steps: how many calls, how many the
 *  rules refused, and whether outside text was in them. */
function WhatItDid({ lines, live }: { lines: { kind: string; verdict?: string | null; payload?: Record<string, unknown> }[]; live: boolean }) {
  const calls = lines.filter((e) => e.kind === "tool_call");
  if (!calls.length) return null;
  const refused = calls.filter((e) => e.verdict === "deny").length;
  const failed = lines.filter((e) => e.kind === "tool_result" && e.payload?.status === "error").length;
  const words = [
    `${live ? "So far it made" : "It made"} ${calls.length} tool call${calls.length === 1 ? "" : "s"}`,
    refused ? `the rules refused ${refused}` : "the rules refused none",
    ...(failed ? [`${failed} failed`] : []),
  ];
  return (
    <div data-testid="run-summary" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14,
      padding: "12px 14px", marginBottom: 12 }}>
      <div style={{ fontFamily: SANS, fontSize: 13, fontWeight: 600, color: C.dim, letterSpacing: "0.06em",
        textTransform: "uppercase", marginBottom: 4 }}>What it did</div>
      <div style={{ fontFamily: SANS, fontSize: 15, color: failed === calls.length ? C.red : refused ? C.amber : C.text, lineHeight: 1.5 }}>
        {words.join(" · ")}.
      </div>
    </div>
  );
}
