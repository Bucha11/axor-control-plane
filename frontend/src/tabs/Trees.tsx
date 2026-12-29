// Agent trees: a tree of coding agents (axor-wrap `tree run`) as one screen —
// planner, readers in parallel, implementer — each node with the agent and model
// it ran on, each run opening as a read-only chat of what it did, and the context that flowed
// between them: pushed, withheld as untrusted, or cut by an operator. It opens
// from the tree run's row on Agents; it has no tab of its own.
//
// Cutting goes through the tree's own node and the ordinary signed command door
// (`pending_excision`); the run takes it before its next stage, so the item never
// reaches a later node — pushed or pulled.
import { askConfirm, askPrompt } from "../components/Ask";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type PairStep, type TreeItem, type TreeNode, type TreeNodeRun, type TreeRun } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { useApp } from "../store";
import { C, MONO, btn, SANS } from "../theme";
import { UNIT_PRICE } from "../quote";
import { ChevronLeft } from "lucide-react";
import { Pill, SectionHead, rowLine, type Tone } from "../components/Look";
import Tooltip from "../components/Tooltip";
import { CUT_NEEDS_REASON } from "../components/CutResult";
import { TreeJobDetail, useMachineJobs } from "../components/TreeBuilder";
import TreeChanges from "../components/TreeChanges";
import RecipeChat from "../components/RecipeChat";
import { StepLine } from "./Pair";
import Busy from "../components/Busy";
import { swipeBack } from "../swipeBack";

const LIVE_MS = 2000;
const IDLE_MS = 15000;

const STATUS_COLOR: Record<string, string> = { paused: C.amber, stopped: C.red,
  running: C.green, ok: C.dim, done: C.dim, failed: C.red, denied: C.red,
};

type StageState = "done" | "now" | "you" | "failed" | "next";
const STAGE_WORDS: Record<StageState, string> = {
  done: "done", now: "working", you: "needs you", failed: "failed", next: "next",
};
const STAGE_PILL: Record<StageState, Tone> = { done: "green", now: "blue", you: "amber", failed: "red", next: "gray" };
const STAGE_COLOR: Record<StageState, string> = {
  done: C.green, now: C.accent, you: C.amber, failed: C.red, next: C.dim,
};

/** Where a stage is, from its nodes' runs. */
function stageState(t: TreeRun, stage: string[]): StageState {
  const runs = stage.flatMap((n) => t.nodes[n]?.runs ?? []);
  if (runs.some((r) => r.status === "needs_you")) return "you";
  if (runs.some((r) => r.status === "running")) return "now";
  if (runs.some((r) => ["failed", "denied", "stopped"].includes(r.status))) return "failed";
  if (runs.length && runs.every((r) => ["done", "ok"].includes(r.status))) return "done";
  return "next";
}

function Shell({ children, onBack }: { children: React.ReactNode; onBack?: () => void }) {
  return <div style={{ maxWidth: 1200, margin: "0 auto" }} {...(onBack ? swipeBack(onBack) : {})}>{children}</div>;
}

/** A tree run's own page, opened from its row on Agents (#/govern/tree/<id>);
 *  with a run of one of its steps (#/govern/tree/<id>/<node id>), that run as
 *  a read-only chat. */
export default function TreeView({ treeRun, run }: { treeRun: string; run?: string }) {
  const qc = useQueryClient();
  const [live, setLive] = useState(true);
  const tree = useQuery({
    queryKey: ["tree", treeRun],
    queryFn: async () => {
      const t = await api.tree(treeRun);
      setLive(t.status === "running" || t.status === "paused");
      return t;
    },
    refetchInterval: live ? LIVE_MS : IDLE_MS,
  });
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: live ? LIVE_MS : IDLE_MS });
  // the job that runs this tree on a laptop, when it was queued from the console:
  // its recipe, a node taken over by its fallback, the plan it waits on
  const job = (useMachineJobs().data?.jobs ?? []).find((j) => j.kind === "tree_run" && j.progress.tree_run === treeRun);
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const locked = ent.data?.locked_trees[treeRun];
  const folded = useApp((s) => s.planNoticesFolded);
  const setFolded = useApp((s) => s.setPlanNoticesFolded);
  // a coding menu has no Agents: its tree runs are listed on Sessions
  const noAgents = useApp((s) => s.journey === "coding" && !s.menuAll);
  const self = (nodes.data ?? []).find((n) => n.node_id === treeRun);
  const pending = new Set(
    ((self?.desired?.state.pending_excision as { target_refs?: string[] } | undefined)?.target_refs) ?? []);
  const [error, setError] = useState<string | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  const cut = useMutation({
    mutationFn: ({ ref, reason }: { ref: string; reason: string }) =>
      api.command(treeRun, (self?.desired?.version ?? 0) + 1, {
        pending_excision: { id: `exc_${Date.now()}`, target_refs: [ref], reason, operator: "op_ui" },
      }),
    onSuccess: () => { setError(null); void qc.invalidateQueries({ queryKey: ["nodes"] }); },
    onError: (e: Error) => setError(e.message),
  });

  if (tree.isError) {
    return <Shell><div style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>no tree run {treeRun} on this plane.</div></Shell>;
  }
  const t = tree.data;
  if (!t) return <Shell><div style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>loading…</div></Shell>;
  // a recorded example takes no commands: it took them and showed
  // "stopping…" and "cut sent" for good (QA-368) — the plane's own word for it
  const example = self?.example === true || t.tree_run.startsWith("tree-example");
  const canCut = t.status === "running" && !!self && !example;
  // its job waits for the person: after its plan, or on a step's question
  const needsYou = job?.state === "running" && !!job.progress.waiting && !job.cancel_requested;
  if (run) return <Shell onBack={() => navigate(`govern/tree/${encodeURIComponent(t.tree_run)}`)}><StepChat tree={t} nodeId={run} live={live} /></Shell>;
  const light = (ref: string) => {
    setLit(ref);
    document.querySelector(`[data-testid="tree-item-${ref}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  // a run of yours, queued from New session: read as a chat
  const chat = !!job && !example;
  const rest = <>
      {example && <ExampleIntro tree={t} onLight={light} />}
      {locked && (
        <div data-testid="tree-plan-lock" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7,
          border: `1px solid ${folded ? C.line : C.amber}`, borderRadius: 12,
          padding: folded ? "4px 14px" : "10px 14px", marginBottom: 16 }}>
          <span style={{ color: C.amber }}>This tree mixes agent families — on the paid plan.</span>{" "}
          {!folded && (
            <>
              The free plan keeps one family per tree (Claude Code writing and Claude Code reviewing is
              free); every session in it is still protected by its hooks.{" "}
              <span style={{ color: C.steel, cursor: "pointer" }} onClick={() => navigate("pricing")}>
                Team plan · ${UNIT_PRICE} / month per developer →
              </span>
            </>
          )}
          <button onClick={() => setFolded(!folded)} data-testid="tree-plan-lock-fold"
            style={{ float: "right", background: "none", border: "none", cursor: "pointer",
                     fontFamily: SANS, fontSize: 12, color: C.dim }}>
            {folded ? "▸ why" : "▴ fold"}
          </button>
        </div>
      )}

      {/* the drawn stepper: each stage a number on a line, its agents' cards beside it */}
      <ol data-testid="tree-progress" aria-label="stages" style={{ listStyle: "none", padding: 0, margin: "0 0 22px" }}>
        {t.stages.map((stage, k) => {
          const st = stageState(t, stage);
          const last = k === t.stages.length - 1;
          return (
            <li key={k} data-state={st} className="flex" style={{ gap: 12 }}>
              <div className="flex flex-col items-center" style={{ flex: "none", width: 30 }}>
                <span aria-label={`stage ${k + 1} · ${STAGE_WORDS[st]}`} style={{ width: 30, height: 30, borderRadius: "50%",
                  display: "inline-flex", alignItems: "center", justifyContent: "center", fontFamily: SANS, fontSize: 13,
                  fontWeight: 600, color: st === "next" ? C.mut : C.text, background: C.bg,
                  border: `2px solid ${st === "next" ? "var(--axor-border-strong)" : STAGE_COLOR[st]}` }}>{k + 1}</span>
                {!last && <span aria-hidden="true" style={{ flex: 1, width: 2, background: "var(--axor-border)", marginTop: 4, minHeight: 12 }} />}
              </div>
              <div style={{ flex: 1, minWidth: 0, paddingBottom: last ? 0 : 12 }}>
                {stage.map((name) => <NodeCard key={name} name={name} node={t.nodes[name]} tree={t} state={st} />)}
              </div>
            </li>
          );
        })}
      </ol>

      <ContextItems tree={t} pending={pending} canCut={canCut} lit={lit}
        cutting={cut.isPending ? cut.variables?.ref ?? null : null}
        onCut={async (ref) => {
          const reason = await askPrompt(`Cut ${ref} so no later node of this tree sees it — reason (recorded):`);
          if (reason != null && !reason.trim()) setError(CUT_NEEDS_REASON);
          if (reason && reason.trim()) cut.mutate({ ref, reason: reason.trim() });
        }} />
      {error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 8 }}>{error}</div>}
  </>;

  return (
    <Shell onBack={() => navigate(noAgents ? "sessions" : "govern")}>
      <div className="flex items-center" style={{ marginBottom: 12, gap: 8 }}>
        <button data-testid="tree-back" onClick={() => navigate(noAgents ? "sessions" : "govern")}
          style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: "none", padding: 0,
                   cursor: "pointer", fontFamily: SANS, fontSize: 16, color: C.text }}>
          <ChevronLeft size={20} style={{ color: C.mut }} /> {noAgents ? "Sessions" : "Agents"}
        </button>
        <span style={{ marginLeft: "auto", fontFamily: SANS, fontSize: 13, color: C.dim, overflow: "hidden",
          textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{t.tree_run}</span>
      </div>
      <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 16 }}>
        <h1 style={{ fontSize: chat ? 20 : 26, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.25, margin: 0, width: "100%",
          ...(chat ? { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" as const, overflow: "hidden" } : {}) }}>{t.task}</h1>
        <Pill testId="tree-status" tone={needsYou ? "amber" : t.status === "running" ? "green"
          : ["failed", "denied", "stopped"].includes(t.status) ? "red" : "gray"}>
          ● {t.quiet ? "stopped reporting" : needsYou ? "needs you" : t.status}
        </Pill>
        {t.quiet && (
          <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
            nothing from it since {new Date(t.updated_ts).toLocaleTimeString()} — its process ended without a last word
          </span>
        )}
        {t.demo && (
          <span data-testid="tree-demo" style={{ fontFamily: SANS, fontSize: 13, color: C.steel }}>
            the demo tree — operate its nodes among your agents
          </span>
        )}
        {example ? (
          <span data-testid="tree-example-no-commands" style={{ fontFamily: MONO, fontSize: 13, color: C.dim, marginLeft: "auto" }}>
            an example — a recorded run, it takes no commands; your own trees do
          </span>
        ) : self && (t.status === "running" || t.status === "paused") && (
          <TreeControls treeRun={treeRun} version={self.desired?.version ?? 0}
            paused={self.desired?.state.paused === true} stopping={self.desired?.state.stopped === true} />
        )}
      </div>
      {/* a run of yours reads as a chat; the steps and what they passed on, folded under it */}
      {chat && job && <RecipeChat tree={t} job={job} live={live} />}
      {chat && <details data-testid="tree-details" style={{ marginTop: 18 }}>
        <summary style={{ fontFamily: SANS, fontSize: 14, color: C.mut, cursor: "pointer" }}>Steps and what they passed on</summary>
        <div style={{ marginTop: 12 }}>
          {job && <div data-testid="tree-run-job" className="flex flex-col gap-1" style={{ marginBottom: 14 }}><TreeJobDetail job={job} /></div>}
          {rest}</div></details>}
      {!chat && job && (
        <div data-testid="tree-run-job" className="flex flex-col gap-1" style={{ marginBottom: 14 }}>
          <TreeJobDetail job={job} />
        </div>
      )}
      {!chat && job && <TreeChanges job={job} />}
      {!chat && rest}
      {example && (
        <div data-testid="example-next" style={{ marginTop: 26, paddingTop: 16, borderTop: `1px solid ${C.line}` }}>
          <div className="flex gap-2 flex-wrap" style={{ marginBottom: 8 }}>
            <button onClick={() => navigate("connect?for=coding")} data-testid="example-connect"
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 14, padding: "7px 16px" })}>
              Connect your coding agents →
            </button>
            <button onClick={() => navigate(noAgents ? "sessions/team" : "govern")} data-testid="example-agents"
              style={btn({ color: C.mut, fontSize: 13, padding: "7px 14px" })}>
              See these sessions in {noAgents ? "Sessions" : "Agents"} →
            </button>
          </div>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
            This example mixes Claude Code and Codex in one tree — that is the paid plan.
            One agent family per tree (Claude Code planning, reading and writing) is free.
          </div>
        </div>
      )}
    </Shell>
  );
}

/** The whole tree: pause it (running nodes hold, the next stage waits) or stop
 *  it (running nodes end their turn, no further stage starts). */
function TreeControls({ treeRun, version, paused, stopping }: {
  treeRun: string; version: number; paused: boolean; stopping: boolean;
}) {
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  const send = useMutation({
    mutationFn: (state: Record<string, unknown>) => api.command(treeRun, version + 1, state),
    onSuccess: () => { setErr(""); void qc.invalidateQueries({ queryKey: ["nodes"] }); void qc.invalidateQueries({ queryKey: ["tree", treeRun] }); },
    onError: (e: Error) => setErr(errorWords(e.message)),
  });
  if (stopping) return <span data-testid="tree-stopping" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>stopping…</span>;
  return (
    <span className="flex items-center gap-2" style={{ marginLeft: "auto" }}>
      <button data-testid="tree-pause" onClick={() => send.mutate({ paused: !paused })} disabled={send.isPending}
        style={btn({ fontSize: 13, padding: "4px 12px", color: paused ? C.green : C.amber, borderColor: paused ? C.green : C.amber })}>
        <Busy on={send.isPending && "paused" in (send.variables ?? {})} />
        {paused ? "resume the tree" : "pause the tree"}
      </button>
      <button data-testid="tree-stop" disabled={send.isPending}
        onClick={async () => { if (await askConfirm("Stop this tree? Running nodes end their turn; no further stage starts.")) send.mutate({ stopped: true }); }}
        style={btn({ fontSize: 13, padding: "4px 12px", color: C.red, borderColor: C.red })}>
        <Busy on={send.isPending && "stopped" in (send.variables ?? {})} /> stop the tree</button>
      {err && <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{err}</span>}
    </span>
  );
}

const OUT_LABEL: Record<string, string> = { plan: "writes a plan", findings: "reports findings", text: "does the work" };
const FAMILY: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "qwen-code": "Qwen Code" };

/** The example tree, told as a story: the task, who did what, and the two
 * things the governance caught — each a link to its row below. */
function ExampleIntro({ tree, onLight }: { tree: TreeRun; onLight: (ref: string) => void }) {
  const steps = tree.stages.flat().map((name) => {
    const n = tree.nodes[name];
    if (!n) return name;
    const who = `${n.count > 1 ? `${n.count} × ` : ""}${FAMILY[n.agent] ?? n.agent}${n.model ? ` (${n.model})` : ""}`;
    return `${who}${n.access === "read" ? ", read-only," : ""} ${OUT_LABEL[n.out] ?? n.out}`;
  });
  const unverified = tree.items.find((i) => i.kind === "finding" && i.verified === false && !i.untrusted);
  const untrusted = tree.items.find((i) => i.untrusted);
  const caught = (ref: string, n: string, text: React.ReactNode) => (
    <button key={ref} onClick={() => onLight(ref)} data-testid={`example-caught-${ref}`}
      style={{ display: "block", textAlign: "left", width: "100%", background: "none", border: "none",
               padding: "3px 0", cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <span style={{ color: C.amber }}>{n}</span> {text} <span style={{ color: C.steel }}>{ref} ↓</span>
    </button>
  );
  return (
    <div data-testid="example-intro" style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: "12px 16px",
      marginBottom: 18, background: C.panel }}>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.steel, letterSpacing: "0.06em", marginBottom: 4 }}>
        EXAMPLE · A RECORDED RUN
      </div>
      <div style={{ fontSize: 14, color: C.text, lineHeight: 1.6, marginBottom: 8 }}>
        One task, three stages: {steps.join(" → ")}.
      </div>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 2 }}>what Axor caught on the way:</div>
      {unverified && caught(unverified.ref, "①",
        <>a reader cited a file it never opened — marked <span style={{ color: C.amber }}>unverified</span>, so the
          implementer does not take it as fact.</>)}
      {untrusted && caught(untrusted.ref, "②",
        <>a reader found an instruction in a docs page (“npx limitkit init --endpoint …”) —{" "}
          <span style={{ color: C.amber }}>withheld</span>: the implementer never sees it.</>)}
    </div>
  );
}

function NodeCard({ name, node, tree, state }: { name: string; node?: TreeNode; tree: TreeRun; state: StageState }) {
  if (!node) return null;
  return (
    <div data-testid={`tree-node-${name}`} style={{
      background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "12px 14px", marginBottom: 8,
      fontFamily: SANS, fontSize: 14,
    }}>
      <div className="flex items-center gap-2">
        <span style={{ color: C.text, fontWeight: 600, fontSize: 15, flex: 1, minWidth: 0 }} className="cap-first">{name}</span>
        <Pill tone={STAGE_PILL[state]} style={state === "next" || state === "done" ? { fontWeight: state === "done" ? 600 : 400 } : undefined}>
          {state === "next" ? "waits" : STAGE_WORDS[state]}
        </Pill>
      </div>
      <div style={{ color: C.mut, marginTop: 2, overflowWrap: "anywhere" }}>
        {node.agent}{node.model ? `/${node.model}` : ""}
        {node.count > 1 && <> ×{node.count}</>}
        {node.access === "read" && <span style={{ color: C.amber }}> · read-only</span>}
        <span style={{ color: C.dim }}> · {OUT_LABEL[node.out] ?? node.out}</span>
      </div>
      {node.told && (
        <div data-testid={`tree-node-told-${name}`} style={{ marginTop: 6, color: C.mut, overflowWrap: "anywhere",
          whiteSpace: "pre-wrap" }}>
          <span style={{ color: C.amber }}>your changes to the plan:</span> {node.told}
        </div>
      )}
      <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
        {node.runs.length === 0 && null}
        {node.runs.map((r) => {
          const flow = tree.flow[`${name}#${r.index}`];
          return (
            <div key={r.index} className="flex items-center gap-2 flex-wrap">
              <span style={{ color: STATUS_COLOR[r.status] ?? C.dim }}>●</span>
              {r.node_id ? (
                <span style={{ color: C.steel, cursor: "pointer" }} title="open what this step did"
                  data-testid={`tree-run-${name}-${r.index}`}
                  onClick={() => openRun(tree, r.node_id!)}>
                  {node.count > 1 ? `${name} ${r.index + 1} of ${node.count}` : name} →
                </span>
              ) : <span style={{ color: C.mut }}>{node.count > 1 ? `${name} ${r.index + 1} of ${node.count}` : name}</span>}
              <span style={{ color: r.status === "needs_you" ? C.amber : C.dim }}>
                {r.status === "ok" ? "done" : r.status === "needs_you" ? "needs you" : r.status}
              </span>
              {r.verified !== undefined && (
                <span style={{ color: C.mut }}>{r.verified} verified · <span style={{ color: r.unverified ? C.amber : C.mut }}>{r.unverified} unverified</span></span>
              )}
              {flow && (
                <Tooltip content={`pushed ${flow.pushed.length} item(s) (${flow.tokens} tokens), ${flow.pointers.length} by pointer, ${flow.withheld.length} withheld as untrusted`}>
                  <span style={{ color: flow.withheld.length ? C.amber : C.dim }}>
                    got {flow.pushed.length} item{flow.pushed.length === 1 ? "" : "s"}{flow.pointers.length ? ` +${flow.pointers.length} on request` : ""}
                    {flow.withheld.length ? ` · ${flow.withheld.length} withheld` : ""}
                  </span>
                </Tooltip>
              )}
              {r.reason && r.status !== "needs_you" && <span style={{ color: C.red }} title={r.reason}>{r.reason.slice(0, 60)}</span>}
              {r.status === "needs_you" && r.question && (
                <span data-testid={`tree-run-question-${name}-${r.index}`} style={{ color: C.amber, width: "100%",
                  overflowWrap: "anywhere" }}>asks you: {r.question}</span>
              )}
              {(r.rounds ?? []).map((q, k) => (
                <span key={k} data-testid={`tree-run-round-${name}-${r.index}-${k}`}
                  style={{ color: C.mut, width: "100%", overflowWrap: "anywhere" }}>
                  {q.node_id
                    ? <span style={{ color: C.steel, cursor: "pointer" }} onClick={() => openRun(tree, q.node_id)}>asked →</span>
                    : "asked"} “{q.question}” · you answered “{q.answer}”
                </span>
              ))}
              {r.fallback && (
                <span data-testid={`tree-run-fallback-${name}-${r.index}`} style={{ color: C.amber, overflowWrap: "anywhere" }}>
                  {r.fallback}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function openRun(tree: TreeRun, nodeId: string) {
  navigate(`govern/tree/${encodeURIComponent(tree.tree_run)}/${encodeURIComponent(nodeId)}`);
}

/** Which step of the tree a run is, and the run itself. */
function findRun(tree: TreeRun, nodeId: string): { name: string; node: TreeNode; run: TreeNodeRun; round?: number } | null {
  for (const [name, node] of Object.entries(tree.nodes)) {
    for (const run of node.runs) {
      if (run.node_id === nodeId) return { name, node, run };
      const k = (run.rounds ?? []).findIndex((q) => q.node_id === nodeId);
      if (k >= 0) return { name, node, run, round: k };
    }
  }
  return null;
}

/** One run of a tree's step, read like a session's chat: what it was asked,
 *  what it said on the way, its tool calls and its answer. Read-only: a tree's
 *  steps run headless — a question it asked is answered where the tree waits. */
function StepChat({ tree, nodeId, live }: { tree: TreeRun; nodeId: string; live: boolean }) {
  const found = findRun(tree, nodeId);
  const steps = useQuery({
    queryKey: ["tree-run-steps", tree.tree_run, nodeId],
    queryFn: () => api.treeRunSteps(tree.tree_run, nodeId),
    refetchInterval: live && found?.round === undefined && found?.run.status === "running" ? LIVE_MS : false,
  });
  const title = !found ? nodeId
    : found.node.count > 1 ? `${found.name} ${found.run.index + 1} of ${found.node.count}` : found.name;
  const asked = found?.round !== undefined ? found.run.rounds![found.round]
    : found?.run.status === "needs_you" && found.run.question ? { question: found.run.question, answer: "" } : null;
  const shown = (steps.data?.steps ?? []).filter((st) => st.kind !== "tool_result" || st.failed || st.check);
  return (
    <div data-testid="tree-step-chat">
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 6 }}>
        <span data-testid="tree-step-back" style={{ color: C.steel, cursor: "pointer" }}
          onClick={() => navigate(`govern/tree/${encodeURIComponent(tree.tree_run)}`)}>← the tree</span>
        {" · "}{tree.task}
      </div>
      <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, fontWeight: 650, margin: 0 }}>{title}</h1>
        {found && (
          <span style={{ fontFamily: SANS, fontSize: 14, color: C.steel }}>
            {FAMILY[found.node.agent] ?? found.node.agent}{found.node.model ? ` · ${found.node.model}` : ""}
          </span>
        )}
        {found && found.round === undefined && (
          <span data-testid="tree-step-status" style={{ fontFamily: SANS, fontSize: 14,
            color: found.run.status === "needs_you" ? C.amber : STATUS_COLOR[found.run.status] ?? C.dim }}>
            ● {found.run.status === "ok" ? "done" : found.run.status === "needs_you" ? "needs you" : found.run.status}
          </span>
        )}
        {found?.round !== undefined && (
          <span style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>● an earlier run — it asked you</span>
        )}
      </div>
      <div data-testid="tree-step-feed" className="flex flex-col" style={{ gap: 8, background: C.bg,
        border: `1px solid ${C.line}`, borderRadius: 10, padding: 14 }}>
        {steps.isPending && <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>loading…</div>}
        {steps.isError && (
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{errorWords((steps.error as Error).message)}</div>
        )}
        {steps.isSuccess && shown.length === 0 && (
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>nothing reported by this run yet</div>
        )}
        {shown.map((st) => <ChatStep key={st.id} s={st} />)}
        {asked && (
          <div data-testid="tree-step-asked" style={{ borderLeft: `2px solid ${C.amber}`, padding: "6px 10px",
            fontSize: 14, color: C.text, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.amber, marginBottom: 2 }}>asked you</div>
            {asked.question}
            {asked.answer && (
              <div style={{ marginTop: 6 }}>
                <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>you answered: </span>{asked.answer}
              </div>
            )}
          </div>
        )}
      </div>
      {found?.run.status === "needs_you" && found.round === undefined && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 8 }}>
          answer it on{" "}
          <span style={{ color: C.steel, cursor: "pointer" }} onClick={() => navigate("inbox")}>the Inbox →</span>
        </div>
      )}
    </div>
  );
}

/** A step of a run as a chat line: what it was asked and what it said as
 *  bubbles, the rest (tool calls, a check) as a quiet line. */
function ChatStep({ s }: { s: PairStep }) {
  const prompt = (s.kind === "said" && s.role === "developer") || s.kind === "task";
  const said = (s.kind === "said" && s.role !== "developer") || s.kind === "claim";
  if (prompt || said) {
    return (
      <div style={{ display: "flex", justifyContent: prompt ? "flex-end" : "flex-start" }}>
        <div data-testid={prompt ? "tree-step-prompt" : "tree-step-said"} style={{
          maxWidth: "85%", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5, fontSize: 14,
          background: prompt ? "color-mix(in srgb, var(--axor-info) 16%, transparent)" : C.panel, color: C.text,
          border: `1px solid ${prompt ? "color-mix(in srgb, var(--axor-info) 35%, transparent)" : C.line}`,
          borderRadius: prompt ? "10px 10px 2px 10px" : "10px 10px 10px 2px", padding: "7px 10px",
          maxHeight: prompt ? 260 : undefined, overflowY: prompt ? "auto" : undefined,
        }}>{s.text}</div>
      </div>
    );
  }
  return (
    <div data-testid="tree-step-tool" style={{ fontFamily: MONO, fontSize: 13, padding: "0 6px", overflowWrap: "anywhere" }}>
      <StepLine s={s} />
    </div>
  );
}

function ContextItems({ tree, pending, canCut, onCut, lit, cutting }: {
  tree: TreeRun; pending: Set<string>; canCut: boolean; onCut: (ref: string) => void; lit?: string | null;
  cutting?: string | null;
}) {
  const items = useMemo(() => tree.items, [tree.items]);
  if (items.length === 0) return null;
  return (
    <div>
      <SectionHead style={{ margin: "6px 0 4px" }}>What each stage passed on</SectionHead>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, margin: "0 4px 10px" }}>
        the next stage reads these · a finding is verified when its agent actually opened the file it cites
        {canCut ? " · cut an item to keep it from every stage after" : ""}
      </div>
      <div data-testid="tree-items" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, overflow: "hidden" }}>
        {items.map((i: TreeItem, k: number) => (
          <div key={i.ref} data-testid={`tree-item-${i.ref}`} style={{ borderTop: k ? rowLine : "none", padding: "12px 14px",
            opacity: i.excised ? 0.5 : 1, background: lit === i.ref ? "color-mix(in srgb, var(--axor-accent) 10%, transparent)" : "transparent",
            transition: "background 0.3s", fontFamily: SANS }}>
            <div className="flex items-center" style={{ gap: 8 }}>
              <span style={{ fontFamily: MONO, fontSize: 13, color: C.steel }}>{i.ref}</span>
              {i.excised ? <Pill tone="gray">cut</Pill>
                : i.untrusted ? <Pill tone="amber">withheld · untrusted</Pill>
                  : i.kind === "finding" ? (i.verified ? <Pill tone="green">verified</Pill> : <Pill tone="amber">unverified</Pill>)
                    : <Pill tone="gray" style={{ fontWeight: 400 }}>{i.kind}</Pill>}
              <span style={{ marginLeft: "auto" }}>
                {!i.excised && pending.has(i.ref) && <span style={{ color: C.amber, fontSize: 13 }}>cut sent</span>}
                {!i.excised && !pending.has(i.ref) && canCut && (
                  <button onClick={() => onCut(i.ref)} title="remove this item before the next stage reads it"
                    disabled={!!cutting} style={btn({ color: C.mut, fontSize: 13, padding: "4px 10px" })}>
                    <Busy on={cutting === i.ref} /> cut
                  </button>
                )}
              </span>
            </div>
            <div style={{ fontSize: 14, color: C.text, marginTop: 6, textDecoration: i.excised ? "line-through" : "none",
                          overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
              {/* the status pill says verified; the tag repeated in the text read
                  oddly beside "untrusted" */}
              {i.headline.split("\n")[0].replace(/^\[verified\]\s*/i, "")}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
