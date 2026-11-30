// New tree run: a tree of coding agents composed here and run on the person's
// own machine — their `axor-wrap worker`, in the repository — as `axor-wrap tree
// run` would run an axor.tree.yaml. The builder makes that file's data (the job's
// spec is what parse_tree takes), and copies it as YAML for whoever wants the file.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, X } from "lucide-react";
import { api, type Machine, type TreeNodeSpec, type TreeRunSpec } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn } from "../theme";
import { useOneAtATime } from "../oneAtATime";
import { useScopes } from "../team";
import RoleNote from "./RoleNote";
import { MachineCommand } from "./MachineCommand";

type Agent = TreeNodeSpec["agent"];
type Out = NonNullable<TreeNodeSpec["out"]>;

export interface Row {
  name: string; agent: Agent; model: string; other: boolean; count: string;
  access: "read" | "write"; out: Out;
  after: string[];          // the nodes it waits for
  shard: string;            // "": takes what came before; else the plan node whose questions it splits
}

export const MAX_NODES = 8;
const MAX_COUNT = 8;
const NAME = /^[A-Za-z0-9_-]{1,32}$/;
const MODEL = /^[A-Za-z0-9._:/-]{1,64}$/;
const AGENT_LABEL: Record<Agent, string> = { "claude-code": "Claude Code", codex: "Codex" };
// "" is the agent's own default
const MODELS: Record<Agent, string[]> = {
  "claude-code": ["", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5"],
  codex: ["", "luna"],
};
const OTHER = "other…";   // not a model name: those are plain
const OUT_LABEL: Record<Out, string> = { text: "the work", plan: "a plan", findings: "findings" };

const row = (over: Partial<Row>): Row => ({
  name: "impl", agent: "claude-code", model: "", other: false, count: "1", access: "write", out: "text",
  after: [], shard: "", ...over,
});

/** planner → readers → implementer: the tree Connect used to show as YAML */
export const PRESET: Row[] = [
  row({ name: "plan", model: "claude-fable-5-2", out: "plan" }),
  row({ name: "read", agent: "codex", model: "luna", count: "5", access: "read", out: "findings",
        after: ["plan"], shard: "plan" }),
  row({ name: "impl", model: "claude-opus-5-5", after: ["read"] }),
];

/** What is wrong with the tree, in the words the plane would use — empty when it runs. */
export function problems(task: string, rows: Row[]): string[] {
  const out: string[] = [];
  if (!task.trim()) out.push("say what the tree should do (the task)");
  if (task.length > 4000) out.push("the task is at most 4000 characters");
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const who = r.name || `node ${i + 1}`;
    if (!NAME.test(r.name)) out.push(`${who}: a name is letters, digits, _ and -`);
    else if (seen.has(r.name)) out.push(`two nodes are named ${r.name}`);
    seen.add(r.name);
    if (r.model && !MODEL.test(r.model)) out.push(`${who}: a model is a plain name (letters, digits, . _ : / -)`);
    if (!/^\d+$/.test(r.count) || Number(r.count) < 1 || Number(r.count) > MAX_COUNT) {
      out.push(`${who}: how many is 1 to ${MAX_COUNT}`);
    }
    if (r.shard && !rows.slice(0, i).some((e) => e.name === r.shard && e.out === "plan")) {
      out.push(`${who}: takes questions from a node before it that answers with a plan`);
    }
  });
  return out;
}

/** The job's spec: an axor.tree.yaml as data, defaults left out. */
export function toSpec(task: string, rows: Row[]): TreeRunSpec {
  const nodes: Record<string, TreeNodeSpec> = {};
  rows.forEach((r, i) => {
    const n: TreeNodeSpec = { agent: r.agent };
    if (r.model) n.model = r.model;
    if (Number(r.count) !== 1) n.count = Number(r.count);
    if (r.access === "read") n.access = "read";
    if (r.out !== "text") n.out = r.out;
    // by default a node waits for the one before it
    const usual = i === 0 ? [] : [rows[i - 1].name];
    if (r.after.join("\n") !== usual.join("\n")) n.after = [...r.after];
    if (r.shard) n.shard = `${r.shard}.questions`;
    nodes[r.name] = n;
  });
  return { task: task.trim(), nodes };
}

const YAML_WORDS = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const scalar = (v: string) => (/^[A-Za-z][A-Za-z0-9._/-]*$/.test(v) && !YAML_WORDS.test(v) ? v : JSON.stringify(v));

/** The same tree as axor.tree.yaml, for `axor-wrap tree run`. */
export function toYaml(spec: TreeRunSpec): string {
  const lines = [`task: ${JSON.stringify(spec.task)}`, "nodes:"];
  for (const [name, n] of Object.entries(spec.nodes)) {
    lines.push(`  ${name}:`);
    for (const [k, v] of Object.entries(n)) {
      lines.push(`    ${k}: ${Array.isArray(v) ? `[${v.map(scalar).join(", ")}]`
        : typeof v === "number" ? v : scalar(String(v))}`);
    }
  }
  return lines.join("\n") + "\n";
}

/** A machine that runs `axor-wrap worker` for this person, and whether a tree may go to it now. */
function workerState(m: Machine): "ready" | "offline" | "old" {
  if (!m.online) return "offline";
  return m.jobs?.includes("tree_run") ? "ready" : "old";
}

const input: React.CSSProperties = {
  background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: MONO, fontSize: 11.5, padding: "5px 8px", outline: "none", width: "100%", boxSizing: "border-box",
};
const small: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, color: C.dim };

function Field({ label, children, grow = "1 1 130px" }: { label: string; children: React.ReactNode; grow?: string }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 3, flex: grow, minWidth: 0 }}>
      <span style={small}>{label}</span>
      {children}
    </label>
  );
}

export default function TreeBuilder({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [task, setTask] = useState("");
  const [rows, setRows] = useState<Row[]>([row({})]);
  const [picked, setPicked] = useState("");
  const [copied, setCopied] = useState(false);
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  // your own workers: an `axor-wrap host` (no repository, no jobs) is not one
  const mine = (machines.data?.machines ?? []).filter((m) => m.yours && (m.repo_label || m.jobs));
  const ready = mine.filter((m) => workerState(m) === "ready");
  const machine = ready.find((m) => m.machine_id === picked) ?? ready[0];
  const scopes = useScopes();
  const mayRun = !scopes || scopes.length === 0 || scopes.includes("operate");

  const wrong = problems(task, rows);
  const spec = toSpec(task, rows);
  const families = new Set(rows.map((r) => r.agent));
  const queue = useMutation({
    mutationFn: () => api.queueTreeRun(machine!.machine_id, spec),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  const queueOnce = useOneAtATime(queue);

  const set = (i: number, over: Partial<Row>) => setRows((rs) => {
    const next = rs.map((r, k) => (k === i ? { ...r, ...over } : r));
    const before = rs[i].name;
    const after = next[i].name;
    // a renamed node keeps the nodes that wait for it, or split its questions
    // (only the nodes after it can point at it, and not while another holds the old name)
    if (over.name !== undefined && before !== after && !rs.some((r, k) => k !== i && r.name === before)) {
      return next.map((r, k) => (k <= i ? r : {
        ...r, after: r.after.map((a) => (a === before ? after : a)), shard: r.shard === before ? after : r.shard }));
    }
    return next;
  });
  const remove = (i: number) => setRows((rs) => {
    const gone = rs[i].name;
    return rs.filter((_, k) => k !== i).map((r) => ({ ...r, after: r.after.filter((a) => a !== gone),
                                                       shard: r.shard === gone ? "" : r.shard }));
  });
  const add = () => setRows((rs) => {
    const taken = new Set(rs.map((r) => r.name));
    let n = rs.length + 1;
    while (taken.has(`node${n}`)) n += 1;
    return [...rs, row({ name: `node${n}`, after: rs.length ? [rs[rs.length - 1].name] : [] })];
  });
  const yaml = toYaml(spec);

  return (
    <div data-testid="tree-builder" style={{ border: `1px solid ${C.line}`, borderRadius: 8, background: C.panel,
      padding: "12px 14px", marginBottom: 18 }}>
      <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
        <span style={{ fontFamily: MONO, fontSize: 10.5, color: C.steel, letterSpacing: "0.06em" }}>NEW TREE RUN</span>
        <span style={{ flex: 1 }} />
        <button aria-label="close" data-testid="tree-builder-close" onClick={onClose}
          style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", padding: 2 }}>
          <X size={14} />
        </button>
      </div>
      <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, marginBottom: 10 }}>
        One task, several agents: each node runs after the ones it waits for and gets what they found.
        It runs on your machine, in its repository.
      </div>

      <Field label="task" grow="1 1 100%">
        <textarea data-testid="tree-task" value={task} rows={2} onChange={(e) => setTask(e.target.value)}
          placeholder="Add rate limiting to the auth module" style={{ ...input, resize: "vertical" }} />
      </Field>

      <div className="flex items-center gap-2 flex-wrap" style={{ margin: "12px 0 6px" }}>
        <span style={small}>nodes</span>
        <span style={{ flex: 1 }} />
        <button data-testid="tree-preset" onClick={() => setRows(PRESET.map((r) => ({ ...r, after: [...r.after] })))}
          style={btn({ fontSize: 10.5, padding: "3px 10px" })}>planner → readers → implementer</button>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const earlier = rows.slice(0, i);
          const plans = earlier.filter((e) => e.out === "plan" && e.name);
          const models = MODELS[r.agent];
          const listed = !r.other && models.includes(r.model);
          return (
            <div key={i} data-testid={`tree-row-${i}`} style={{ border: `1px solid ${C.line}`, borderRadius: 6,
              padding: "8px 10px", background: C.panel2 }}>
              <div className="flex flex-wrap gap-2">
                <Field label="name" grow="1 1 90px">
                  <input data-testid={`tree-name-${i}`} value={r.name} onChange={(e) => set(i, { name: e.target.value.trim() })}
                    style={input} />
                </Field>
                <Field label="agent" grow="1 1 110px">
                  <select data-testid={`tree-agent-${i}`} value={r.agent} style={input}
                    onChange={(e) => {
                      const agent = e.target.value as Agent;
                      set(i, { agent, model: MODELS[agent].includes(r.model) || r.other ? r.model : "" });
                    }}>
                    {(Object.keys(AGENT_LABEL) as Agent[]).map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
                  </select>
                </Field>
                <Field label="model" grow="2 1 150px">
                  <select data-testid={`tree-model-${i}`} value={listed ? r.model : OTHER} style={input}
                    onChange={(e) => (e.target.value === OTHER
                      ? set(i, { other: true }) : set(i, { model: e.target.value, other: false }))}>
                    {models.map((m) => <option key={m} value={m}>{m || "the agent's default"}</option>)}
                    <option value={OTHER}>other…</option>
                  </select>
                  {!listed && (
                    <input data-testid={`tree-model-other-${i}`} value={r.model} placeholder="model name"
                      onChange={(e) => set(i, { model: e.target.value.trim() })} style={{ ...input, marginTop: 4 }} />
                  )}
                </Field>
                <Field label="how many" grow="0 1 70px">
                  <input data-testid={`tree-count-${i}`} inputMode="numeric" value={r.count}
                    onChange={(e) => set(i, { count: e.target.value.trim() })} style={input} />
                </Field>
                <Field label="may" grow="1 1 110px">
                  <select data-testid={`tree-access-${i}`} value={r.access} style={input}
                    onChange={(e) => set(i, { access: e.target.value as Row["access"] })}>
                    <option value="write">change files</option>
                    <option value="read">only read</option>
                  </select>
                </Field>
                <Field label="answers with" grow="1 1 110px">
                  <select data-testid={`tree-out-${i}`} value={r.out} style={input}
                    onChange={(e) => set(i, { out: e.target.value as Out })}>
                    {(Object.keys(OUT_LABEL) as Out[]).map((o) => <option key={o} value={o}>{OUT_LABEL[o]}</option>)}
                  </select>
                </Field>
              </div>
              {i > 0 && (
                <div className="flex flex-wrap gap-2" style={{ marginTop: 6 }}>
                  <Field label="takes" grow="2 1 180px">
                    <select data-testid={`tree-takes-${i}`} value={r.shard} style={input}
                      onChange={(e) => set(i, { shard: e.target.value })}>
                      <option value="">what the nodes before it found</option>
                      {plans.map((p) => <option key={p.name} value={p.name}>{p.name}'s questions, one share per copy</option>)}
                    </select>
                  </Field>
                  <div style={{ flex: "2 1 180px", minWidth: 0 }}>
                    <div style={small}>runs after</div>
                    <div className="flex flex-wrap gap-1" style={{ marginTop: 3 }}>
                      {earlier.map((e) => {
                        const on = r.after.includes(e.name);
                        return (
                          <button key={e.name} data-testid={`tree-after-${i}-${e.name}`} aria-pressed={on}
                            onClick={() => set(i, { after: on ? r.after.filter((a) => a !== e.name)
                              : earlier.map((x) => x.name).filter((x) => x === e.name || r.after.includes(x)) })}
                            style={btn({ fontSize: 10.5, padding: "3px 8px", color: on ? C.text : C.dim,
                                         borderColor: on ? C.steel : C.line })}>
                            {e.name || "?"}
                          </button>
                        );
                      })}
                      {r.after.length === 0 && <span style={{ ...small, alignSelf: "center" }}>at the start</span>}
                    </div>
                  </div>
                </div>
              )}
              {rows.length > 1 && (
                <button data-testid={`tree-remove-${i}`} onClick={() => remove(i)}
                  style={{ background: "none", border: "none", padding: 0, marginTop: 6, cursor: "pointer",
                           fontFamily: MONO, fontSize: 10.5, color: C.dim }}>remove</button>
              )}
            </div>
          );
        })}
      </div>
      <button data-testid="tree-add" disabled={rows.length >= MAX_NODES} onClick={add}
        style={btn({ fontSize: 10.5, padding: "3px 10px", marginTop: 8,
                     opacity: rows.length >= MAX_NODES ? 0.5 : 1 })}>
        + add node{rows.length >= MAX_NODES ? ` (at most ${MAX_NODES})` : ""}
      </button>

      {wrong.length > 0 && (
        <div data-testid="tree-problems" style={{ fontFamily: MONO, fontSize: 11, color: C.amber, marginTop: 10,
          display: "flex", flexDirection: "column", gap: 2 }}>
          {wrong.map((w) => <span key={w}>· {w}</span>)}
        </div>
      )}
      {families.size > 1 && (
        <div data-testid="tree-mixed" style={{ ...small, marginTop: 8 }}>
          Claude Code and Codex in one tree is the paid plan; one agent family per tree is free.
        </div>
      )}

      <div style={{ ...small, margin: "14px 0 4px" }}>runs on</div>
      {guest || mine.length === 0 ? (
        <div data-testid="tree-no-machine">
          <div style={{ ...small, marginBottom: 6, lineHeight: 1.6 }}>
            no machine of yours runs jobs yet · once, in the repository the tree works in (it stays open and runs
            what you start here — only yours):
          </div>
          <MachineCommand testId="tree-worker-cmd" cmd={"uv tool install --upgrade 'axor-wrap[plane]'\naxor-wrap worker"} />
        </div>
      ) : (
        <div className="flex flex-col gap-1" data-testid="tree-machines">
          {mine.map((m) => {
            const state = workerState(m);
            const on = state === "ready" && m.machine_id === machine?.machine_id;
            return (
              <button key={m.machine_id} data-testid={`tree-machine-${m.machine_id}`} disabled={state !== "ready"}
                aria-pressed={on} onClick={() => setPicked(m.machine_id)}
                style={{ textAlign: "left", background: on ? "rgba(127,168,204,0.08)" : "none",
                  border: `1px solid ${on ? C.steel : C.line}`, borderRadius: 6, padding: "6px 10px",
                  cursor: state === "ready" ? "pointer" : "default", fontFamily: MONO, fontSize: 11,
                  color: state === "ready" ? C.text : C.dim, overflowWrap: "anywhere" }}>
                {state === "ready" ? "● " : "○ "}{m.repo_label || "a repository"} · {m.host}
                {state === "offline" && <span> — off line · start <span style={{ color: C.mut }}>axor-wrap worker</span> in the repository</span>}
                {state === "old" && <span> — its axor-wrap runs no trees yet · <span style={{ color: C.mut }}>uv tool install --upgrade 'axor-wrap[plane]'</span>, then start the worker again</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap" style={{ marginTop: 12 }}>
        {!mayRun ? (
          <RoleNote need="operate" what="run a tree on a machine" testid="tree-viewer" />
        ) : (
          <button data-testid="tree-run" disabled={!machine || wrong.length > 0 || queue.isPending}
            onClick={() => queueOnce()}
            style={btn({ color: C.bg, background: C.green, border: `1px solid ${C.green}`, fontSize: 12,
                         fontWeight: 700, padding: "7px 16px",
                         opacity: !machine || wrong.length > 0 ? 0.5 : 1 })}>
            {queue.isPending ? "queueing…" : "Run"}
          </button>
        )}
        <button data-testid="tree-copy-yaml" onClick={() => {
          void navigator.clipboard?.writeText(yaml); setCopied(true); setTimeout(() => setCopied(false), 1500);
        }} style={btn({ fontSize: 11, padding: "6px 12px" })}>
          {copied ? <Check size={11} /> : <Copy size={11} />} copy as axor.tree.yaml
        </button>
        {queue.isError && <span style={{ fontFamily: MONO, fontSize: 11, color: C.red }}>{(queue.error as Error).message}</span>}
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ ...small, cursor: "pointer" }}>see the file</summary>
        <pre data-testid="tree-yaml" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 6,
          padding: "8px 10px", fontFamily: MONO, fontSize: 11, color: C.text, margin: "6px 0 0",
          whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{yaml}</pre>
        <div style={{ ...small, marginTop: 4 }}>in the repository: <span style={{ color: C.mut }}>axor-wrap tree run</span></div>
      </details>
      <TreeJobs />
    </div>
  );
}

const ACTIVE = new Set(["queued", "running"]);

/** The trees queued from here: waiting, running (and which tree it is), how it ended. */
function TreeJobs() {
  const qc = useQueryClient();
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const jobs = useQuery({
    queryKey: ["machine-jobs"], queryFn: api.machineJobs, enabled: !guest,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });
  const cancel = useMutation({
    mutationFn: api.cancelMachineJob,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  const list = (jobs.data?.jobs ?? []).filter((j) => j.kind === "tree_run");
  // a tree that started reports itself: the list below should show it
  const started = list.map((j) => j.progress.tree_run ?? "").join(",");
  useEffect(() => {
    if (started.replace(/,/g, "")) void qc.invalidateQueries({ queryKey: ["trees"] });
  }, [started, qc]);
  if (!list.length) return null;
  return (
    <div data-testid="tree-jobs" className="flex flex-col gap-2" style={{ marginTop: 12 }}>
      {list.map((j) => {
        const color = j.state === "done" ? C.green : ACTIVE.has(j.state) ? C.steel : j.state === "cancelled" ? C.dim : C.red;
        const task = (j.spec as unknown as TreeRunSpec).task;
        const run = j.progress.tree_run;
        return (
          <div key={j.job_id} data-testid={`tree-job-${j.job_id}`} className="flex items-center gap-3 flex-wrap"
            style={{ fontFamily: MONO, fontSize: 11, color: C.mut, border: `1px solid ${C.line}`, borderRadius: 6,
                     padding: "7px 10px" }}>
            <span style={{ color, minWidth: 64 }}>{j.state}</span>
            <span style={{ color: C.text, overflowWrap: "anywhere" }}>{task}</span>
            {j.state === "queued" && <span>waiting for the machine to take it</span>}
            {j.error && j.state !== "done" && <span style={{ color: C.dim }}>{j.error}</span>}
            <span style={{ flex: 1 }} />
            {j.state === "queued" && !j.cancel_requested && (
              <button data-testid={`tree-job-cancel-${j.job_id}`} onClick={() => cancel.mutate(j.job_id)}
                style={btn({ color: C.mut, fontSize: 10.5, padding: "3px 10px" })}>cancel</button>
            )}
            {run && (
              <button data-testid={`tree-job-open-${j.job_id}`} onClick={() => navigate(`trees/${encodeURIComponent(run)}`)}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: MONO,
                         fontSize: 11, color: C.steel }}>
                {j.state === "running" ? "follow it — pause or stop it there →" : "the tree →"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
