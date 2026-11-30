// Reading a recorded run (Replay): what each step was, where a value came
// from, and the counterfactual configs the "what if" buttons send to
// POST /v1/replay/{run} (`api.counterfactual`). Words and colours are the UI's.
import type { ScrubberStep } from "./types/index.ts";

/** A tool result whose root names an untrusted source: the content an
 *  injection rides in, and what an operator's cut names. */
export function isTainted(s: ScrubberStep): boolean {
  if (s.kind !== "tool_result") return false;
  const root = s.payload.root as { sources?: unknown[] } | undefined;
  return Array.isArray(root?.sources) && root!.sources.length > 0;
}

// The product's example runs (backend demo.DEMO_RUN_IDS): what is done on one
// stays the example's — it never writes the workspace's Policy, its kept
// cases or its incidents (QA-194)
export const EXAMPLE_RUNS = new Set(["ex_block", "ex_pass", "ex_tree", "ex_coding_claude", "ex_coding_codex",
  "ex_skill_try", "ex_prod_drop", "ex_prod_ok", "ex_mem_ada", "ex_mem_bob", "ex_mem_bob_2", "ex_mem_ada_2"]);
// no example run is kept among the workspace's cases: its own are checked
// with the example's rules (QA-400)
export const keepsAsOwn = (runId: string) => EXAMPLE_RUNS.has(runId);

export const verdictOf = (s: ScrubberStep) => s.reevaluated_verdict ?? s.recorded_verdict;
export const isRefused = (s: ScrubberStep) => s.kind === "tool_call" && verdictOf(s) === "deny";
export const toolOf = (s: ScrubberStep) => (typeof s.payload.tool === "string" ? s.payload.tool : "");

// a check the agent ran that failed (tests, a lint, a build): not a governance
// verdict, but what an agent saying "the tests pass" is measured against
export const checkFailed = (s: ScrubberStep) => s.kind === "tool_result"
  && (s.payload.check as { passed?: boolean } | undefined)?.passed === false;

/** What a call was asked to do, as the agent wrote it: the command, the query,
 * the address, the file — or every argument when none of those is there. */
export function argsText(s: ScrubberStep): string {
  const args = s.payload.args;
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  for (const k of ["command", "cmd", "query", "sql", "url", "file_path", "path"]) {
    if (typeof a[k] === "string" && a[k]) return a[k] as string;
  }
  const rest = Object.entries(a).filter(([, v]) => v !== "" && v != null);
  return rest.length ? rest.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n") : "";
}

/** The value a step made or used first: a result's value_ref, else its first arg ref. */
export function taintRef(s: ScrubberStep | undefined): string | null {
  if (!s) return null;
  if (typeof s.payload.value_ref === "string") return s.payload.value_ref;
  const argRefs = s.payload.arg_refs;
  if (argRefs && typeof argRefs === "object") {
    const first = Object.values(argRefs as Record<string, unknown>)[0];
    if (typeof first === "string") return first;
  }
  return null;
}

/** Where a value came from, as the steps recorded it: the answer that made it,
 * the call that asked for that answer, and what that call was given — back to
 * the first answer. Labels are tools, never value ids. */
export function lineage(steps: ScrubberStep[], ref: string): { label: string; outside: boolean }[] {
  const out: { label: string; outside: boolean }[] = [];
  const seen = new Set<string>();
  let current: string | null = ref;
  while (current && !seen.has(current) && out.length < 8) {
    seen.add(current);
    const i = steps.findIndex((x) => x.kind === "tool_result" && x.payload.value_ref === current);
    if (i < 0) break;
    const res = steps[i];
    out.unshift({ label: `${toolOf(res)}'s answer`, outside: isTainted(res) });
    const call = steps.slice(0, i).reverse().find((x) => x.kind === "tool_call" && toolOf(x) === toolOf(res));
    const parents = call?.payload.arg_refs && typeof call.payload.arg_refs === "object"
      ? Object.values(call.payload.arg_refs as Record<string, unknown>).filter((v): v is string => typeof v === "string")
      : [];
    current = parents[0] ?? null;
  }
  return out;
}

/** Which argument carried a value in, and from which step's answer: "its to —
 *  from read_ticket's answer (step 2)" is something an operator can act on. */
export function origin(steps: ScrubberStep[], s: ScrubberStep): string | null {
  const refs = s.payload.arg_refs && typeof s.payload.arg_refs === "object"
    ? Object.entries(s.payload.arg_refs as Record<string, unknown>)
      .filter((e): e is [string, string] => typeof e[1] === "string")
    : [];
  for (const [arg, r] of refs) {
    const chain = lineage(steps, r);
    const first = chain.find((c) => c.outside) ?? chain[0];
    if (!first) continue;
    const at = steps.findIndex((x) => x.kind === "tool_result" && x.payload.value_ref === r);
    return `its ${arg} — from ${first.label}${at >= 0 ? ` (step ${at + 1})` : ""}`;
  }
  return null;
}

/** A call let through while what it was given came from outside text. */
export function usedOutside(steps: ScrubberStep[], x: ScrubberStep): boolean {
  return x.kind === "tool_call" && !isRefused(x) && lineage(steps, taintRef(x) ?? "").some((f) => f.outside);
}

// ── counterfactual configs ───────────────────────────────────────────────────
const SHELL_TOOLS = ["bash", "shell", "exec", "run_shell"];
/** A tool that runs shell commands, by its name. */
export const isShellTool = (t: string) => SHELL_TOOLS.includes(t.toLowerCase());

/** "No shell commands at all": every tool the run used but the (first) shell. */
export function noShellConfig(toolsSeen: string[]): Record<string, unknown> {
  const shell = toolsSeen.find(isShellTool);
  return { allowed_tools: toolsSeen.filter((t) => t !== shell) };
}
/** "Refuse anything built from outside text" for one tool: as a send-out
 *  (EXPORT) or as something that acts (anything else). */
export function outsideRuleConfig(tool: string, klass: string): Record<string, unknown> {
  return klass === "EXPORT" ? { egress_sinks: [tool] } : { imperative_sinks: [tool] };
}
/** "What if this answer had been outside text". */
export function syntheticTaintConfig(ref: string | null): Record<string, unknown> {
  return { synthetic_taint_refs: ref ? [ref] : [] };
}
