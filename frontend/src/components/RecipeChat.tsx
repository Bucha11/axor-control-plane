// A recipe run read as a chat, like a session: your task, then each step's
// agent saying what it did, in order; its questions and your answers; what
// you wrote to it as it worked; at the end what it changed. The box at the
// bottom writes to it: an answer when it waits for you, else a message the
// step at work goes again with (every step after is told it too).
import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api, type JobMessage, type MachineJob, type PairStep, type TreeRun } from "../api";
import { C, SANS, btnPrimary, btnSecondary } from "../theme";
import { errorWords } from "../refusal";
import { AgentAvatar } from "./Look";
import ChatMarkdown from "./ChatMarkdown";
import TreeChanges from "./TreeChanges";

const FAMILY: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "qwen-code": "Qwen Code" };
const LIVE_MS = 3000;

type Entry =
  | { kind: "run"; key: string; ts: number; name: string; agent: string; model: string; of: string;
      status: string; reason?: string; fallback?: string; steps: PairStep[]; loading: boolean }
  | { kind: "asked"; key: string; ts: number; name: string; agent: string; text: string }
  | { kind: "you"; key: string; ts: number; text: string; heard?: boolean };

/** The run's agents, said as one: what each run of each step said, in order. */
export default function RecipeChat({ tree, job, live }: { tree: TreeRun; job: MachineJob; live: boolean }) {
  const qc = useQueryClient();
  const full = useQuery({ queryKey: ["machine-job", job.job_id], queryFn: () => api.machineJob(job.job_id),
    refetchInterval: live ? LIVE_MS : false });
  const j = full.data ?? job;
  const runs = tree.stages.flatMap((stage) => stage.flatMap((name) => {
    const node = tree.nodes[name];
    return (node?.runs ?? []).map((r) => ({ name, node, r }));
  }));
  const steps = useQueries({ queries: runs.map(({ r }) => ({
    queryKey: ["tree-run-steps", tree.tree_run, r.node_id ?? ""],
    queryFn: () => api.treeRunSteps(tree.tree_run, r.node_id!),
    enabled: !!r.node_id,
    refetchInterval: live && r.status === "running" ? LIVE_MS : false,
  })) });

  // a step not started yet sorts after everything said so far
  const later = Date.now() + 1e9;
  const entries: Entry[] = [];
  runs.forEach(({ name, node, r }, k) => {
    const all = steps[k].data?.steps ?? [];
    const first = all.length ? Date.parse(all[0].ts) : later + k;
    entries.push({ kind: "run", key: `${name}#${r.index}`, ts: first, name, agent: node.agent, model: node.model,
      of: node.count > 1 ? ` ${r.index + 1} of ${node.count}` : "", status: r.status, reason: r.reason, fallback: r.fallback,
      steps: all, loading: !!r.node_id && steps[k].isPending });
    (r.rounds ?? []).forEach((round, i) => {
      entries.push({ kind: "asked", key: `${name}#${r.index}/q${i}`, ts: first + 0.1 + i, name, agent: node.agent, text: round.question });
      entries.push({ kind: "you", key: `${name}#${r.index}/a${i}`, ts: first + 0.2 + i, text: round.answer || "go on — decide yourself" });
    });
  });
  const heard = new Set(j.progress.heard ?? []);
  (j.said ?? []).forEach((m: JobMessage) =>
    entries.push({ kind: "you", key: m.id, ts: Date.parse(m.ts), text: m.text, heard: heard.has(m.id) }));
  entries.sort((a, b) => a.ts - b.ts);

  const waiting = j.state === "running" && !!j.progress.waiting && !j.cancel_requested;
  const ended = !["queued", "running"].includes(j.state);
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const stop = useMutation({ mutationFn: () => api.cancelMachineJob(j.job_id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["machine-job", j.job_id] }); },
    onError: (e: Error) => setSaid(errorWords(e.message)) });
  const send = useMutation({
    mutationFn: async (): Promise<unknown> => waiting ? api.continueMachineJob(j.job_id, text.trim())
      : api.messageMachineJob(j.job_id, text.trim()),
    onSuccess: () => { setText(""); setSaid(null); void qc.invalidateQueries({ queryKey: ["machine-job", j.job_id] });
      void qc.invalidateQueries({ queryKey: ["machine-jobs"] }); },
    onError: (e: Error) => setSaid(errorWords(e.message)),
  });

  return (
    <div data-testid="recipe-chat" style={{ display: "flex", flexDirection: "column", gap: 12, fontFamily: SANS }}>
      <You text={tree.task} testId="recipe-chat-task" />
      {entries.map((e) => e.kind === "run" ? <RunSaid key={e.key} e={e} />
        : e.kind === "asked" ? <Agent key={e.key} agent={e.agent} who={`${e.name} asks you`}><ChatMarkdown text={e.text} /></Agent>
        : <You key={e.key} text={e.text} heard={e.heard} testId="recipe-chat-you" />)}
      {waiting && (
        <Agent agent={tree.nodes[j.progress.waiting!]?.agent ?? "claude-code"} testId="recipe-chat-waits"
          who={j.progress.question ? `${j.progress.waiting} asks you — the run waits` : `${j.progress.waiting}'s plan — the run waits for your go`}>
          <ChatMarkdown text={j.progress.question || j.progress.plan || ""} />
        </Agent>
      )}
      {ended && <TreeChanges job={j} />}
      <div style={{ position: "sticky", bottom: 0, background: C.bg, paddingTop: 8, paddingBottom: 8 }}>
        {ended ? (
          <div data-testid="recipe-chat-ended" style={{ fontSize: 13, color: C.mut }}>
            This run has ended{j.state === "done" ? "" : ` (${j.state})`}: start a new one from New session to go on.</div>
        ) : (
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
            <textarea data-testid="recipe-chat-input" value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={4000}
              placeholder={waiting ? (j.progress.question ? "Your answer" : "Go on — or say what to change in the plan")
                : "Write to the agents: the step at work goes again with it"}
              style={{ flex: 1, resize: "vertical", borderRadius: 14, padding: "10px 12px", fontSize: 15, lineHeight: 1.45,
                border: `1px solid ${C.line}`, background: C.panel, color: C.text, fontFamily: SANS }} />
            <button data-testid="recipe-chat-send" style={btnPrimary({ minHeight: 44 })}
              disabled={send.isPending || (!text.trim() && !(waiting && !j.progress.question))}
              onClick={() => send.mutate()}>
              {send.isPending ? <Loader2 size={16} className="animate-spin" /> : waiting && !text.trim() ? "Go on" : "Send"}
            </button>
            <button data-testid="recipe-chat-stop" style={btnSecondary({ minHeight: 44 })} disabled={stop.isPending || j.cancel_requested}
              onClick={() => stop.mutate()}>{j.cancel_requested ? "Stopping…" : "Stop"}</button>
          </div>
        )}
        {said && <div role="alert" style={{ fontSize: 13, color: C.red, marginTop: 6 }}>{said}</div>}
      </div>
    </div>
  );
}

function You({ text, heard, testId }: { text: string; heard?: boolean; testId: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
      <div data-testid={testId} style={{ maxWidth: "85%", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5,
        fontSize: 15, background: "color-mix(in srgb, var(--axor-info) 16%, transparent)", color: C.text,
        border: "1px solid color-mix(in srgb, var(--axor-info) 35%, transparent)", borderRadius: "14px 14px 4px 14px",
        padding: "8px 12px" }}>{text}</div>
      {heard !== undefined && (
        <span data-testid="recipe-chat-heard" style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>
          {heard ? "the agents have it" : "sent — the agents take it at their next turn"}</span>
      )}
    </div>
  );
}

function Agent({ agent, who, children, testId }: { agent: string; who: string; children: React.ReactNode; testId?: string }) {
  return (
    <div data-testid={testId} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
      <AgentAvatar agent={agent} size={28} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, color: C.mut, marginBottom: 2 }}>{who}</div>
        <div style={{ fontSize: 15, color: C.text, lineHeight: 1.5, overflowWrap: "anywhere" }}>{children}</div>
      </div>
    </div>
  );
}

/** One run of a step: what its agent said on the way, its tool calls as a
 *  count, and how it ended. */
function RunSaid({ e }: { e: Extract<Entry, { kind: "run" }> }) {
  const said = e.steps.filter((s) => (s.kind === "said" && s.role !== "developer") || s.kind === "claim");
  const tools = e.steps.filter((s) => s.kind === "tool_call").length;
  const who = `${e.name}${e.of} · ${FAMILY[e.agent] ?? e.agent}${e.model ? ` · ${e.model}` : ""}`;
  return (
    <Agent agent={e.agent} who={who} testId="recipe-chat-run">
      {said.map((s) => <div key={s.id} style={{ marginBottom: 6 }}><ChatMarkdown text={s.text ?? ""} /></div>)}
      {e.fallback && <div data-testid="recipe-chat-fallback" style={{ fontSize: 13, color: C.amber, marginBottom: 4 }}>{e.fallback}</div>}
      <div style={{ fontSize: 13, color: e.status === "running" ? C.green
        : ["failed", "denied", "stopped"].includes(e.status) ? C.red : C.dim, display: "flex", alignItems: "center", gap: 6 }}>
        {e.status === "running" && <Loader2 size={12} className="animate-spin" />}
        {e.status === "running" ? "working…" : e.status === "ok" || e.status === "done" ? "done"
          : e.status === "needs_you" ? "asks you" : e.status === "pending" || !e.status ? "next" : e.status}
        {tools > 0 && <span style={{ color: C.dim }}> · {tools} tool {tools === 1 ? "call" : "calls"}</span>}
        {e.reason && e.status !== "ok" && <span style={{ color: C.dim }}> · {e.reason}</span>}
        {e.loading && <span style={{ color: C.dim }}> · loading…</span>}
      </div>
    </Agent>
  );
}
