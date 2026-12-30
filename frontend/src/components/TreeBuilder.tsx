// New tree run: a tree of coding agents run on the person's own laptop — their
// `axor-wrap daemon` — as `axor-wrap tree run` would run an axor.tree.yaml.
//
// The form is short: the task, a recipe (a tree by name: built in, the
// workspace's own, or "auto", which the plane picks for the task and says why)
// drawn as the steps it runs, where (one of the laptop's folders, or a new one
// it makes), tests to pick the best (for a tree with side-by-side attempts that
// change files: one whose tests fail is never kept), "ask me after the plan"
// (for a tree with a plan step), Run. The node editor is under "customize": it
// opens on the recipe's nodes, each node says which others it runs after, and
// a customized tree can be saved as a recipe for the workspace. The job's spec
// is what parse_tree takes — its nodes in an order the laptop can run — and
// "copy as axor.tree.yaml" copies it.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, X } from "lucide-react";
import {
  api, type Machine, type MachineJob, type RecipeDraft, type TreeNodeSpec, type TreeRecipe, type TreeRunSpec,
} from "../api";
import { accountsOf } from "../accounts";
import { currentRoute, navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { useOneAtATime } from "../oneAtATime";
import { useScopes } from "../team";
import RoleNote from "./RoleNote";
import LaunchRules from "./LaunchRules";
import { MachinePicker, useMachinePick } from "./MachinePicker";
import { AGENT_LABEL, MODEL, MODELS, OTHER_MODEL as OTHER } from "../agentModels";
import { folderNameProblem, newFolderWhere } from "../newFolder";
import TreeDiagram, { circle, runOrder } from "./TreeDiagram";
import Busy from "./Busy";
import { machineWords } from "../refusal";

type Agent = TreeNodeSpec["agent"];
type Out = NonNullable<TreeNodeSpec["out"]>;

export interface Row {
  name: string; agent: Agent; model: string; other: boolean; count: string;
  access: "read" | "write"; out: Out;
  after: string[];          // the nodes it waits for
  shard: string;            // "": takes what came before; else the plan node whose questions it splits
  fallback: Agent | "";     // the other agent, when this one cannot work at all
  fallbackModel: string;
  fallbackAccount: string;  // ...or Claude Code on a provider account of the machine (DeepSeek, Kimi, …)
  prompt: string;           // a recipe's words for the node, kept as they are
}

export const MAX_NODES = 8;
const MAX_COUNT = 8;
const NAME = /^[A-Za-z0-9_-]{1,32}$/;
const OUT_LABEL: Record<Out, string> = { text: "the work", plan: "a plan", findings: "findings" };
const AUTO = "auto";
const NEW = "\u0000new";

const row = (over: Partial<Row>): Row => ({
  name: "impl", agent: "claude-code", model: "", other: false, count: "1", access: "write", out: "text",
  after: [], shard: "", fallback: "", fallbackModel: "", fallbackAccount: "", prompt: "", ...over,
});

/** planner → readers → implementer: the tree Connect used to show as YAML */
export const PRESET: Row[] = [
  row({ name: "plan", model: "claude-fable-5-2", out: "plan" }),
  row({ name: "read", agent: "codex", model: "luna", count: "5", access: "read", out: "findings",
        after: ["plan"], shard: "plan" }),
  row({ name: "impl", model: "claude-opus-5-5", after: ["read"] }),
];

/** The nodes ``name`` waits for, directly or through others. */
function waitsFor(rows: Row[], name: string): Set<string> {
  const seen = new Set<string>();
  const stack = [...(rows.find((r) => r.name === name)?.after ?? [])];
  while (stack.length) {
    const a = stack.pop()!;
    if (seen.has(a)) continue;
    seen.add(a);
    stack.push(...(rows.find((r) => r.name === a)?.after ?? []));
  }
  return seen;
}

/** What is wrong with the tree, in the words the plane would use — empty when it runs. */
export function problems(task: string, rows: Row[]): string[] {
  const out: string[] = [];
  if (!task.trim()) out.push("say what the tree should do (the task)");
  if (task.length > 4000) out.push("the task is at most 4000 characters");
  if (!rows.length) out.push("a tree has at least one node — add one");
  const round = circle(rows);
  if (round.length) {
    const waits = round.slice(0, -1).map((n, k) => (k === 0 ? `${n} waits for ${round[1]}` : `${n} for ${round[k + 1]}`));
    out.push(`${waits.join(", ")} — a circle, so none of them could start: take one “runs after” off`);
  }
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
    if (r.shard && !(rows.some((e) => e.name === r.shard && e.out === "plan") && waitsFor(rows, r.name).has(r.shard))) {
      out.push(`${who}: takes questions from a node it runs after that answers with a plan`);
    }
  });
  return out;
}

/** The job's spec: an axor.tree.yaml as data, defaults left out — its nodes
 *  in an order the laptop runs (each after those it waits for). */
export function toSpec(task: string, rows: Row[]): TreeRunSpec {
  const nodes: Record<string, TreeNodeSpec> = {};
  rows = runOrder(rows) ?? rows;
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
    if (r.prompt) n.prompt = r.prompt;
    if (r.fallbackAccount) {
      n.fallback = "claude-code";
      n.fallback_account = r.fallbackAccount;
    } else if (r.fallback && r.fallback !== r.agent) {
      n.fallback = r.fallback;
      if (r.fallbackModel) n.fallback_model = r.fallbackModel;
    }
    nodes[r.name] = n;
  });
  return { task: task.trim(), nodes };
}

/** A recipe described in words: the laptop's agent drafts its nodes (a
 *  recipe_draft job), which open in the editor below to change or save. */
export function DescribeRecipe({ machine, onDraft }: { machine?: Machine; onDraft: (d: RecipeDraft) => void }) {
  const [text, setText] = useState("");
  const [jobId, setJobId] = useState<string | null>(null);
  // Claude Code drafts it where the laptop has it, else Codex
  const agent = !machine?.agents.length || machine.agents.includes("claude-code") ? "claude-code"
    : machine.agents.includes("codex") ? "codex" : machine.agents[0];
  const runs = !!machine?.jobs?.includes("recipe_draft");
  const queue = useMutation({
    mutationFn: () => api.queueRecipeDraft(machine!.machine_id, text.trim(), agent),
    onSuccess: (job) => setJobId(job.job_id),
  });
  const job = useQuery({
    queryKey: ["machine-job", jobId], queryFn: () => api.machineJob(jobId!), enabled: !!jobId,
    refetchInterval: (q) => (!q.state.data || ACTIVE.has(q.state.data.state) ? 2000 : false),
  });
  const state = job.data?.state;
  const draft = state === "done" ? job.data?.progress.result as unknown as RecipeDraft | undefined : undefined;
  useEffect(() => {
    if (draft?.nodes) onDraft(draft);
    // once per finished job
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, !!draft]);
  const busy = queue.isPending || (!!jobId && (!state || ACTIVE.has(state)));
  const said = queue.isError ? (queue.error as Error).message
    : state && !ACTIVE.has(state) && state !== "done" ? (job.data?.error ? machineWords(job.data.error) : `the draft ${state}`) : "";

  return (
    <div data-testid="tree-describe" style={{ marginBottom: 12 }}>
      <div style={{ ...small, marginBottom: 5 }}>describe it in words — the laptop's {AGENT_LABEL[agent as keyof typeof AGENT_LABEL] ?? agent} drafts the nodes</div>
      <textarea data-testid="tree-describe-text" value={text} rows={2} maxLength={4000}
        onChange={(e) => setText(e.target.value)} aria-label="describe the recipe"
        placeholder="Claude plans, Codex builds it three times and Claude keeps the best one"
        style={{ ...input, resize: "vertical" }} />
      <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 6 }}>
        <button data-testid="tree-describe-draft" disabled={!machine || !runs || !text.trim() || busy}
          onClick={() => queue.mutate()}
          style={btn({ fontSize: 13, padding: "5px 12px", opacity: !machine || !runs || !text.trim() ? 0.5 : 1 })}>
          {busy ? "drafting…" : "draft the nodes"}
        </button>
        {!machine ? <span style={small}>needs a laptop under where</span>
          : !runs ? <span data-testid="tree-describe-update" style={small}>{machine.host || "this machine"} does not draft recipes — update axor-wrap there</span>
          : busy ? <span style={small}>on {machine.host || "the laptop"}, about half a minute</span>
          : draft ? <span data-testid="tree-describe-done" style={{ ...small, color: C.green }}>drafted below{draft.about ? ` — ${draft.about}` : ""}: check it, then run or save it</span>
          : null}
        {said && <span data-testid="tree-describe-error" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{said}</span>}
      </div>
    </div>
  );
}

/** A recipe's nodes as the editor's rows. */
export function fromNodes(nodes: Record<string, TreeNodeSpec>): Row[] {
  const names = Object.keys(nodes);
  return names.map((name, i) => {
    const n = nodes[name];
    const model = n.model ?? "";
    return row({
      name, agent: n.agent, model, other: !MODELS[n.agent].includes(model),
      count: String(n.count ?? 1), access: n.access ?? "write", out: n.out ?? "text",
      after: n.after ? [...n.after] : i === 0 ? [] : [names[i - 1]],
      shard: n.shard ? n.shard.split(".")[0] : "", prompt: n.prompt ?? "",
      fallback: n.fallback ?? "", fallbackModel: n.fallback_model ?? "",
      fallbackAccount: n.fallback_account ?? "",
    });
  });
}

const same = (a: Record<string, TreeNodeSpec>, b: Record<string, TreeNodeSpec>) =>
  JSON.stringify(toSpec("t", fromNodes(a)).nodes) === JSON.stringify(toSpec("t", fromNodes(b)).nodes);

const YAML_WORDS = /^(true|false|yes|no|on|off|y|n|null|~)$/i;
const scalar = (v: string) => (/^[A-Za-z][A-Za-z0-9._/-]*$/.test(v) && !YAML_WORDS.test(v) ? v : JSON.stringify(v));

/** The same tree as axor.tree.yaml, for `axor-wrap tree run`. */
export function toYaml(spec: TreeRunSpec): string {
  const lines = [`task: ${JSON.stringify(spec.task)}`,
    ...(spec.check ? [`check: ${JSON.stringify(spec.check)}`] : []), "nodes:"];
  for (const [name, n] of Object.entries(spec.nodes)) {
    lines.push(`  ${name}:`);
    for (const [k, v] of Object.entries(n)) {
      lines.push(`    ${k}: ${Array.isArray(v) ? `[${v.map(scalar).join(", ")}]`
        : typeof v === "number" ? v : scalar(String(v))}`);
    }
  }
  return lines.join("\n") + "\n";
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export const input: React.CSSProperties = {
  background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none", width: "100%", boxSizing: "border-box",
};
export const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim };
const label: React.CSSProperties = { ...small, margin: "14px 0 5px" };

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
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const [task, setTask] = useState("");
  const [recipeId, setRecipeId] = useState(AUTO);
  const [rows, setRows] = useState<Row[] | null>(null);    // null: the recipe's nodes, as they are
  const [customize, setCustomize] = useState(false);
  const [folder, setFolder] = useState("");                // "": none picked yet; NEW: a new one
  const [folderName, setFolderName] = useState("");
  const [askAfterPlan, setAskAfterPlan] = useState(false);
  const [check, setCheck] = useState("");
  const [saveName, setSaveName] = useState("");
  const [copied, setCopied] = useState(false);
  const pick = useMachinePick("tree_run");
  // Run on a runner (Agents) opens this with the runner picked — also when it is open already
  const wantRunner = currentRoute().query.runner ?? "";
  const pickMachine = pick.pick;
  useEffect(() => { if (wantRunner) pickMachine(wantRunner); }, [wantRunner, pickMachine]);
  const machine = pick.machine;
  const scopes = useScopes();
  const mayRun = !scopes || scopes.length === 0 || scopes.includes("operate");

  const recipes = useQuery({ queryKey: ["tree-recipes"], queryFn: api.treeRecipes, enabled: !guest });
  const list = recipes.data?.recipes ?? [];
  const asked = useDebounced(task.trim(), 400);
  const picked = useQuery({
    queryKey: ["tree-recipe-pick", asked], queryFn: () => api.pickTreeRecipe(asked),
    enabled: !guest && recipeId === AUTO && !!asked,
  });
  const fallbackDefault = list.find((r) => r.id === recipes.data?.default);
  const recipe: TreeRecipe | undefined = recipeId === AUTO
    ? (asked && picked.data) || fallbackDefault
    : list.find((r) => r.id === recipeId);
  const recipeRows = recipe ? fromNodes(recipe.nodes) : [];
  const effective = rows ?? recipeRows;
  const customized = !!rows && !!recipe && !same(toSpec("t", rows).nodes, recipe.nodes);

  const choose = (id: string) => {
    setRecipeId(id);
    if (rows) {
      const next = id === AUTO ? (asked && picked.data) || fallbackDefault : list.find((r) => r.id === id);
      setRows(next ? fromNodes(next.nodes) : null);
    }
  };
  const openCustomize = () => {
    if (!customize && !rows) setRows(recipeRows.map((r) => ({ ...r, after: [...r.after] })));
    setCustomize(!customize);
  };

  // where: one of the repositories the laptop reports, or a new folder it
  // makes — picked, never assumed (another laptop's folder picked before is
  // no pick here): a run never goes to a folder nobody chose
  const repos = machine?.repos ?? [];
  const where: string | null = folder === NEW ? NEW : repos.find((r) => r.path === folder)?.path ?? null;
  const planNode = effective.find((r) => r.out === "plan")?.name;

  const folderWrong = !machine ? null : where === null
    ? "pick where it runs: one of the laptop's folders, or a new folder"
    : where === NEW ? folderNameProblem(folderName) : null;
  const wrong = [...problems(task, effective), ...(folderWrong ? [folderWrong] : [])];
  // tests to pick the best: only a tree with side-by-side attempts that change files has them to pick from
  const attempts = effective.some((r) => r.access === "write" && Number(r.count) > 1);
  const spec: TreeRunSpec = { ...toSpec(task, effective), ...(attempts && check.trim() ? { check: check.trim() } : {}) };
  const families = new Set(effective.map((r) => r.agent));
  const queued = (): TreeRunSpec => ({
    ...spec, recipe: recipeId,
    ...(where === NEW ? { new_folder: folderName } : where ? { repo: where } : {}),
    ...(askAfterPlan && planNode ? { pause_after: planNode } : {}),
  });
  const queue = useMutation({
    mutationFn: () => api.queueTreeRun(machine!.machine_id, queued()),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  const queueOnce = useOneAtATime(queue);
  const save = useMutation({
    mutationFn: () => api.saveTreeRecipe(saveName.trim(), spec.nodes),
    onSuccess: (saved) => {
      setSaveName("");
      setRecipeId(saved.id);
      void qc.invalidateQueries({ queryKey: ["tree-recipes"] });
    },
  });
  const drop = useMutation({
    mutationFn: (id: string) => api.deleteTreeRecipe(id),
    onSuccess: () => { choose(AUTO); void qc.invalidateQueries({ queryKey: ["tree-recipes"] }); },
  });
  const yaml = toYaml(spec);

  return (
    <div data-testid="tree-builder" style={{ border: `1px solid ${C.line}`, borderRadius: 16, background: C.panel,
      padding: "16px 16px", marginBottom: 18 }}>
      <div className="flex items-center gap-2" style={{ marginBottom: 8 }}>
        <span style={{ fontFamily: SANS, fontSize: 18, fontWeight: 700, color: C.text }}>New tree run</span>
        <span style={{ flex: 1 }} />
        <button aria-label="close" data-testid="tree-builder-close" onClick={onClose}
          style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", padding: 2 }}>
          <X size={14} />
        </button>
      </div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.5, marginBottom: 10 }}>
        One task, a few agents working on it in turn, on your laptop.
      </div>

      <Field label="task" grow="1 1 100%">
        <textarea data-testid="tree-task" value={task} rows={2} onChange={(e) => setTask(e.target.value)}
          placeholder="Add rate limiting to the auth module" style={{ ...input, resize: "vertical" }} />
      </Field>

      <div style={label}>recipe</div>
      {/* each recipe a card: its name, what it does in a line, how many agents */}
      <div data-testid="tree-recipes" role="radiogroup" aria-label="recipe"
        style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8 }}>
        {[{ id: AUTO, name: "auto: pick for the task", about: "Axor picks a recipe that fits the task",
            nodes: null as TreeRecipe["nodes"] | null }, ...list].map((r) => {
          const on = r.id === recipeId;
          const n = r.nodes ? Object.values(r.nodes).reduce((k, x) => k + Math.max(1, x.count ?? 1), 0) : 0;
          return (
            <button key={r.id} role="radio" aria-checked={on} aria-label={r.name} data-testid={`tree-recipe-${r.id}`}
              onClick={() => choose(r.id)} style={{
                textAlign: "left", cursor: "pointer", borderRadius: 12, padding: "10px 12px", minWidth: 0,
                background: on ? "color-mix(in srgb, var(--axor-accent) 10%, transparent)" : C.bg, border: `1px solid ${on ? C.accent : C.line}`,
                display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontFamily: SANS, fontSize: 14, fontWeight: 600, color: C.text, overflowWrap: "anywhere" }}>
                {r.id === AUTO ? "Auto" : r.name}
              </span>
              {r.about && (
                <span style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.4, overflow: "hidden",
                  display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{r.about}</span>
              )}
              {n > 0 && <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>{n} agent{n === 1 ? "" : "s"}</span>}
            </button>
          );
        })}
      </div>
      {recipes.isPending && !guest && (
        <span data-testid="tree-recipes-loading" className="flex items-center gap-2" style={{ ...small, marginTop: 5 }}>
          <Busy on /> loading recipes…
        </span>
      )}
      <div data-testid="tree-recipe-why" style={{ ...small, marginTop: 5, lineHeight: 1.6, overflowWrap: "anywhere" }}>
        {recipeId === AUTO
          ? (!asked ? "picks a recipe once there is a task"
            : picked.data ? <>→ <span style={{ color: C.text }}>{picked.data.name}</span>: {picked.data.why}</>
              : "picking…")
          : recipe ? <>{recipe.about || `your team's recipe${recipe.by ? `, saved by ${recipe.by}` : ""}`}
            {!recipe.builtin && (
              <button data-testid="tree-recipe-delete" onClick={() => drop.mutate(recipe.id)} disabled={drop.isPending}
                style={{ background: "none", border: "none", padding: "0 0 0 8px", cursor: "pointer",
                         fontFamily: SANS, fontSize: 12, color: C.dim }}>{drop.isPending ? "deleting…" : "delete it"}</button>
            )}</> : ""}
        {customized && <span data-testid="tree-customized" style={{ color: C.amber }}> · customized</span>}
      </div>
      <TreeDiagram rows={effective} />
      {families.size > 1 && (
        <div data-testid="tree-mixed" style={{ ...small, marginTop: 4 }}>
          Claude Code and Codex in one tree is the paid plan; one agent family per tree is free.
        </div>
      )}

      <div style={label}>where</div>
      <MachinePicker pick={pick} testid="tree" />
      {machine && (
        <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 6 }}>
          {repos.length > 0 && (
            <select data-testid="tree-folder" aria-label="folder" value={where && where !== NEW ? where : ""}
              style={{ ...input, width: "auto", maxWidth: "100%" }} onChange={(e) => setFolder(e.target.value)}>
              <option value="" disabled>pick a folder…</option>
              {repos.map((r) => <option key={r.path} value={r.path}>{r.label || r.path}</option>)}
            </select>
          )}
          {repos.length === 0 && (
            <span data-testid="tree-no-folders" style={small}>{machine.host || "the laptop"} reports no repositories yet</span>
          )}
          {/* a new folder is its own choice, never what an unpicked form falls back to */}
          <button data-testid="tree-new-folder" aria-pressed={where === NEW} onClick={() => setFolder(NEW)}
            style={btn({ fontSize: 13, padding: "4px 10px", borderStyle: "dashed",
                         color: where === NEW ? C.text : C.mut, borderColor: where === NEW ? C.steel : C.line })}>
            {repos.length ? "or a new folder…" : "new folder…"}
          </button>
          {where === NEW && (
            <input data-testid="tree-folder-name" value={folderName} placeholder="my-app" aria-label="new folder's name"
              onChange={(e) => setFolderName(e.target.value)} style={{ ...input, width: 180 }} />
          )}
          {where === NEW && (
            <span data-testid="tree-folder-where" style={small}>
              {newFolderWhere(machine)}
            </span>
          )}
        </div>
      )}

      {attempts && (
        <>
          <div style={label}>tests to pick the best <span style={{ color: C.dim }}>(optional)</span></div>
          <input data-testid="tree-check" value={check} placeholder="pnpm test" maxLength={500}
            aria-label="tests to pick the best" onChange={(e) => setCheck(e.target.value)} style={input} />
          <div data-testid="tree-check-why" style={{ ...small, marginTop: 4 }}>
            run in each attempt's worktree: attempts whose tests fail are never kept
          </div>
        </>
      )}

      {/* only a tree with a plan step has a plan to wait after */}
      {planNode && (
        <label className="flex items-center gap-2" style={{ ...small, marginTop: 12, color: C.mut, cursor: "pointer" }}>
          <input type="checkbox" data-testid="tree-ask-after-plan" checked={askAfterPlan}
            onChange={(e) => setAskAfterPlan(e.target.checked)} />
          ask me after the plan ({planNode}) — the run waits until you continue or stop it, here or on your phone
        </label>
      )}

      {wrong.length > 0 && (
        <div data-testid="tree-problems" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 10,
          display: "flex", flexDirection: "column", gap: 2 }}>
          {wrong.map((w) => <span key={w}>· {w}</span>)}
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap" style={{ marginTop: 12 }}>
        {!mayRun ? (
          <RoleNote need="operate" what="run a tree on a machine" testid="tree-viewer" />
        ) : (
          <button data-testid="tree-run" disabled={!machine || wrong.length > 0 || !effective.length || queue.isPending}
            onClick={() => queueOnce()}
            style={btnPrimary({ minHeight: 40, padding: "8px 22px",
                                opacity: !machine || wrong.length > 0 || !effective.length ? 0.5 : 1 })}>
            {queue.isPending ? "queueing…" : "Run"}
          </button>
        )}
        <button data-testid="tree-customize-open" aria-expanded={customize} onClick={openCustomize}
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                   fontSize: 13, color: C.steel }}>
          {customize ? "▾" : "▸"} customize
        </button>
        {queue.isError && <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{(queue.error as Error).message}</span>}
      </div>
      <LaunchRules testId="tree-rules" tree={{ worktrees: !!machine?.capabilities?.includes("tree_worktrees") }} />

      {customize && rows && (
        <div data-testid="tree-customize" style={{ marginTop: 10, borderTop: `1px solid ${C.line}`, paddingTop: 10 }}>
          <DescribeRecipe machine={machine} onDraft={(d) => { setRows(fromNodes(d.nodes)); setSaveName(d.name); }} />
          <NodeEditor rows={rows} setRows={(f) => setRows((rs) => f(rs ?? []))}
            providers={accountsOf(machine, "claude-code", true).filter((a) => a.provider)} />
          <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 10 }}>
            <input data-testid="tree-save-name" value={saveName} placeholder="name it for your team" aria-label="recipe name"
              onChange={(e) => setSaveName(e.target.value)} style={{ ...input, width: 220 }} />
            <button data-testid="tree-save" disabled={!saveName.trim() || problems("t", rows).length > 0 || save.isPending}
              onClick={() => save.mutate()}
              style={btn({ fontSize: 13, padding: "5px 12px", opacity: !saveName.trim() ? 0.5 : 1 })}>
              <Busy on={save.isPending} /> save as a team recipe
            </button>
            {save.isError && <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{(save.error as Error).message}</span>}
            {save.isSuccess && !saveName && <span data-testid="tree-saved" style={{ ...small, color: C.green }}>saved — your team sees it in the list</span>}
          </div>
          <div className="flex items-center gap-3 flex-wrap" style={{ marginTop: 10 }}>
            <button data-testid="tree-copy-yaml" onClick={() => {
              void navigator.clipboard?.writeText(yaml); setCopied(true); setTimeout(() => setCopied(false), 1500);
            }} style={btn({ fontSize: 13, padding: "6px 12px" })}>
              {copied ? <Check size={11} /> : <Copy size={11} />} copy as axor.tree.yaml
            </button>
          </div>
          <details style={{ marginTop: 8 }}>
            <summary style={{ ...small, cursor: "pointer" }}>see the file</summary>
            <pre data-testid="tree-yaml" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 10,
              padding: "8px 10px", fontFamily: MONO, fontSize: 13, color: C.text, margin: "6px 0 0",
              whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{yaml}</pre>
            <div style={{ ...small, marginTop: 4 }}>in the repository: <span style={{ color: C.mut }}>axor-wrap tree run</span></div>
          </details>
        </div>
      )}
      <TreeJobs />
    </div>
  );
}

const fallbackValue = (r: Row) => (r.fallbackAccount ? `account|${r.fallbackAccount}`
  : r.fallback && r.fallback !== r.agent ? `${r.fallback}|${r.fallbackModel}` : "");

/** The nodes, one row each: who, which model, how many, what it may do, what it answers with,
 *  what it takes, when it runs, and who takes over when its agent cannot work. */
export function NodeEditor({ rows, setRows, providers = [] }: {
  rows: Row[]; setRows: (f: (rs: Row[]) => Row[]) => void;
  /** the machine's provider accounts a node may fall back to ("Claude → Kimi") */
  providers?: { id: string; label: string }[];
}) {
  const set = (i: number, over: Partial<Row>) => setRows((rs) => {
    const next = rs.map((r, k) => (k === i ? { ...r, ...over } : r));
    const before = rs[i].name;
    const after = next[i].name;
    // a renamed node keeps the nodes that wait for it, or split its questions
    // (not while another holds the old name)
    if (over.name !== undefined && before !== after && !rs.some((r, k) => k !== i && r.name === before)) {
      return next.map((r, k) => (k === i ? r : {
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
  return (
    <>
      <div className="flex items-center gap-2 flex-wrap" style={{ margin: "0 0 6px" }}>
        <span style={small}>nodes</span>
        <span style={{ flex: 1 }} />
        <button data-testid="tree-preset" onClick={() => setRows(() => PRESET.map((r) => ({ ...r, after: [...r.after] })))}
          style={btn({ fontSize: 12, padding: "3px 10px" })}>planner → readers → implementer</button>
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const others = rows.filter((_, k) => k !== i && rows[k].name);
          const plans = others.filter((e) => e.out === "plan");
          const models = MODELS[r.agent];
          const listed = !r.other && models.includes(r.model);
          const otherAgents = (Object.keys(AGENT_LABEL) as Agent[]).filter((a) => a !== r.agent);
          return (
            <div key={i} data-testid={`tree-row-${i}`} style={{ border: `1px solid ${C.line}`, borderRadius: 10,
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
                      set(i, { agent, model: MODELS[agent].includes(r.model) || r.other ? r.model : "",
                               ...(r.fallback === agent ? { fallback: r.agent, fallbackModel: "" } : {}) });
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
                <Field label="if it cannot work (quota, login)" grow="2 1 170px">
                  <select data-testid={`tree-fallback-${i}`} value={fallbackValue(r)} style={input}
                    onChange={(e) => {
                      const [agent, model] = e.target.value.split("|");
                      if (agent === "account") {
                        set(i, { fallback: "claude-code", fallbackModel: "", fallbackAccount: model });
                        return;
                      }
                      set(i, { fallback: (agent || "") as Row["fallback"], fallbackModel: model ?? "", fallbackAccount: "" });
                    }}>
                    <option value="">it fails</option>
                    {providers.map((a) => (
                      <option key={a.id} value={`account|${a.id}`}>{a.label} takes over</option>
                    ))}
                    {otherAgents.flatMap((other) => MODELS[other].map((m) => (
                      <option key={`${other}|${m}`} value={`${other}|${m}`}>
                        {AGENT_LABEL[other]} takes over{m ? ` · ${m}` : ""}
                      </option>
                    )))}
                  </select>
                </Field>
              </div>
              {rows.length > 1 && (
                <div className="flex flex-wrap gap-2" style={{ marginTop: 6 }}>
                  <Field label="takes" grow="2 1 180px">
                    <select data-testid={`tree-takes-${i}`} value={r.shard} style={input}
                      onChange={(e) => {
                        // splitting a plan's questions waits for that plan
                        const shard = e.target.value;
                        set(i, { shard, after: !shard || r.after.includes(shard) ? r.after
                          : others.map((x) => x.name).filter((x) => x === shard || r.after.includes(x)) });
                      }}>
                      <option value="">what the nodes it runs after found</option>
                      {plans.map((p) => <option key={p.name} value={p.name}>{p.name}'s questions, one share per copy</option>)}
                    </select>
                  </Field>
                  <div style={{ flex: "2 1 180px", minWidth: 0 }}>
                    <div style={small}>runs after — and gets what they hand on</div>
                    <div className="flex flex-wrap gap-1" style={{ marginTop: 3 }}>
                      {others.map((e) => {
                        const on = r.after.includes(e.name);
                        return (
                          <button key={e.name} data-testid={`tree-after-${i}-${e.name}`} aria-pressed={on}
                            onClick={() => set(i, { after: on ? r.after.filter((a) => a !== e.name)
                              : others.map((x) => x.name).filter((x) => x === e.name || r.after.includes(x)) })}
                            style={btn({ fontSize: 12, padding: "3px 8px", color: on ? C.text : C.dim,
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
              {r.prompt && (
                <div style={{ ...small, marginTop: 6, lineHeight: 1.5, overflowWrap: "anywhere" }}>told: {r.prompt}</div>
              )}
              {rows.length > 1 && (
                <button data-testid={`tree-remove-${i}`} onClick={() => remove(i)}
                  style={{ background: "none", border: "none", padding: 0, marginTop: 6, cursor: "pointer",
                           fontFamily: SANS, fontSize: 12, color: C.dim }}>remove</button>
              )}
            </div>
          );
        })}
      </div>
      <button data-testid="tree-add" disabled={rows.length >= MAX_NODES} onClick={add}
        style={btn({ fontSize: 12, padding: "3px 10px", marginTop: 8,
                     opacity: rows.length >= MAX_NODES ? 0.5 : 1 })}>
        + add node{rows.length >= MAX_NODES ? ` (at most ${MAX_NODES})` : ""}
      </button>
    </>
  );
}

const ACTIVE = new Set(["queued", "running"]);

/** The machine jobs, polled while one is waiting or running. */
export function useMachineJobs() {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  return useQuery({
    queryKey: ["machine-jobs"], queryFn: api.machineJobs, enabled: !guest,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });
}

/** What a tree job says beyond its state: the recipe it ran (and why auto
 *  picked it), a node taken over by its fallback, and — when it waits for its
 *  owner — what it waits on, with continue and stop. */
export function TreeJobDetail({ job }: { job: MachineJob }) {
  const recipe = (job.spec as unknown as TreeRunSpec).recipe;
  const waiting = job.state === "running" && job.progress.waiting;
  return (
    <>
      {recipe && typeof recipe === "object" && (
        <div data-testid={`tree-job-recipe-${job.job_id}`} style={{ ...small, width: "100%", overflowWrap: "anywhere" }}>
          recipe: <span style={{ color: C.mut }}>{recipe.name}</span>{recipe.why ? ` — ${recipe.why}` : ""}
        </div>
      )}
      {(job.progress.notes ?? []).map((n) => (
        <div key={n} data-testid={`tree-job-note-${job.job_id}`} style={{ ...small, color: C.amber, width: "100%", overflowWrap: "anywhere" }}>
          {n}
        </div>
      ))}
      {waiting && (
        // a new wait (the next question) starts with an empty answer
        <TreeWait key={job.progress.wait ?? job.progress.waiting} jobId={job.job_id} node={job.progress.waiting!} question={job.progress.question}
          plan={job.progress.plan} stopping={job.cancel_requested} />
      )}
    </>
  );
}

/** A tree waiting for its owner, with the one thing to do: after its plan —
 *  the plan, what to change in it (optional) and Continue — or on a step's
 *  question — the question, the answer and Continue. Stop ends the tree.
 *  Here and in the Inbox. */
/** A tree that waits on its owner: Continue (with what to change, or the
 *  answer to its question) or Stop. `bare`: in a card that already says what
 *  waits (the Inbox) — no frame and no plan, the drawn two buttons. */
export function TreeWait({ jobId, node, question, plan, stopping, bare = false }: {
  jobId: string; node: string; question?: string; plan?: string; stopping: boolean; bare?: boolean;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [change, setChange] = useState(false);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["machine-jobs"] });
    void qc.invalidateQueries({ queryKey: ["inbox"] });
  };
  const go = useMutation({ mutationFn: () => api.continueMachineJob(jobId, text.trim()), onSuccess: done });
  const stop = useMutation({ mutationFn: () => api.cancelMachineJob(jobId), onSuccess: done });
  const asks = !!question;
  const typing = asks || !bare || change;
  return (
    <div data-testid={`tree-job-waiting-${jobId}`} style={bare ? { width: "100%" } : { width: "100%",
      border: `1px solid ${C.amber}`, borderRadius: 10, padding: "8px 10px", marginTop: 4 }}>
      {!bare && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 6 }}>
          {asks ? `${node} asks you — the run waits for your answer` : "the plan is ready — the run waits for you"}
        </div>
      )}
      {(asks ? question : bare ? "" : plan) && (
        <pre data-testid={asks ? `tree-job-question-${jobId}` : `tree-job-plan-${jobId}`}
          style={{ fontFamily: asks ? "inherit" : MONO, fontSize: asks ? 14 : 11, color: C.text,
            whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "0 0 10px", maxHeight: 220, overflowY: "auto" }}>
          {asks ? question : plan}
        </pre>
      )}
      {typing && (
        <textarea data-testid={`tree-job-text-${jobId}`} value={text} onChange={(e) => setText(e.target.value)}
          rows={asks ? 3 : 2} maxLength={4000} disabled={go.isSuccess} autoFocus={bare && change}
          placeholder={asks ? "Your answer" : "What to change (optional) — the build steps follow it"}
          style={{ width: "100%", boxSizing: "border-box", fontFamily: SANS, fontSize: bare ? 15 : 13.5, color: C.text,
            background: C.bg, border: `1px solid ${C.line}`, borderRadius: bare ? 12 : 5,
            padding: bare ? "10px 12px" : "6px 8px", marginBottom: bare ? 10 : 8, resize: "vertical" }} />
      )}
      <div className="flex items-center gap-2 flex-wrap">
        <button data-testid={`tree-job-continue-${jobId}`}
          disabled={go.isPending || go.isSuccess || stopping || (asks && !text.trim())}
          onClick={() => go.mutate()}
          style={bare ? btnPrimary({ flex: 1 })
            : btn({ color: C.bg, background: C.green, border: `1px solid ${C.green}`, fontSize: 13,
                    fontWeight: 700, padding: "5px 14px" })}>
          <Busy on={go.isPending} />{go.isSuccess ? "continuing…" : "Continue"}
        </button>
        {bare && !typing && (
          <button data-testid={`tree-job-change-${jobId}`} onClick={() => setChange(true)} style={btnSecondary({ flex: 1 })}>
            Change the plan
          </button>
        )}
        <button data-testid={`tree-job-stop-${jobId}`} disabled={stop.isPending || stopping}
          onClick={() => stop.mutate()}
          style={bare ? { background: "none", border: "none", cursor: "pointer", fontFamily: SANS, fontSize: 14,
            color: C.red, padding: "0 6px" }
            : btn({ color: C.red, borderColor: C.red, fontSize: 13, padding: "5px 14px" })}>
          <Busy on={stop.isPending} />{stopping || stop.isSuccess ? "stopping…" : "Stop"}
        </button>
        {(go.isError || stop.isError) && (
          <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
            {((go.error ?? stop.error) as Error).message}
          </span>
        )}
      </div>
    </div>
  );
}

// an exception's name ("ValueError: …") or a traceback: never the words a person reads
const RAW_ERROR = /^(Traceback \(most recent call last\)|[A-Z][A-Za-z0-9_.]*(Error|Exception)\b:?)/;

/** A job's failure in words: failure text that reads as an exception or a
 *  traceback is said plainly, with what the laptop printed under "details". */
function JobError({ id, error }: { id: string; error: string }) {
  const raw = RAW_ERROR.test(error.trim());
  return (
    <div data-testid={`tree-job-error-${id}`} style={{ color: C.dim, overflowWrap: "anywhere" }}>
      {raw ? "The laptop stopped this run with an error" : error}
      {raw && (
        <details>
          <summary style={{ cursor: "pointer" }}>details</summary>
          <span data-testid={`tree-job-error-detail-${id}`}>{error.trim().replace(RAW_ERROR, "").trim()}</span>
        </details>
      )}
    </div>
  );
}

/** The trees queued from here: waiting, running (and which tree it is), how it ended. */
function TreeJobs() {
  const qc = useQueryClient();
  const jobs = useMachineJobs();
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
            style={{ fontFamily: SANS, fontSize: 13, color: C.mut, border: `1px solid ${C.line}`, borderRadius: 10,
                     padding: "7px 10px" }}>
            <span style={{ color, minWidth: 64 }}>{j.state}</span>
            <span style={{ color: C.text, overflowWrap: "anywhere" }}>{task}</span>
            {j.state === "queued" && <span>waiting for the machine to take it</span>}
            {j.error && j.state !== "done" && <JobError id={j.job_id} error={j.error} />}
            <span style={{ flex: 1 }} />
            {j.state === "queued" && !j.cancel_requested && (
              <button data-testid={`tree-job-cancel-${j.job_id}`} onClick={() => cancel.mutate(j.job_id)}
                disabled={cancel.isPending && cancel.variables === j.job_id}
                style={btn({ color: C.mut, fontSize: 12, padding: "3px 10px" })}>
                <Busy on={cancel.isPending && cancel.variables === j.job_id} /> cancel</button>
            )}
            {run && (
              <button data-testid={`tree-job-open-${j.job_id}`} onClick={() => navigate(`govern/tree/${encodeURIComponent(run)}`)}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                         fontSize: 13, color: C.steel }}>
                {j.state === "running" ? "follow it — pause or stop it there →" : "the tree →"}
              </button>
            )}
            <TreeJobDetail job={j} />
          </div>
        );
      })}
    </div>
  );
}
