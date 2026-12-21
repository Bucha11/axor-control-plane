// Operating a live agent (the web's Agents page, the phone's node screen): the
// desired-state commands it sends and the checks on what an operator types.
// Every command goes through `api.command(nodeId, nextCommandVersion(node), state)`.
import type { NodeInfo } from "./types/index.ts";

/** The version a command carries: the node's current desired version plus one.
 *  A signed deployment refuses anything else with a 409 naming what it expected. */
export function nextCommandVersion(node: Pick<NodeInfo, "desired">): number {
  return (node.desired?.version ?? 0) + 1;
}

/** A coding agent (a Claude Code / Codex session, or a tree run's agent). A
 *  live node that never said what it is counts by its id: a session's node id
 *  starts with its agent (`claude-code-`, `codex-`, `qwen-code-`). */
export function isCodingNode(n: Pick<NodeInfo, "profile"> & { node_id?: string; example?: boolean }): boolean {
  const kind = n.profile?.kind;
  if (kind) return kind === "coding" || kind === "tree";
  // an example's steps say nothing of themselves and are told by their tree
  return !n.example && /^(claude-code|codex|qwen-code)-/.test(n.node_id ?? "");
}

/** A node axor-core named itself (`node_<12 hex>`: a subagent, a tree run's
 *  agent) that never said what it is. Without a traced spawn that ties it to
 *  an agent, no one connected it: it is neither a production nor a coding agent. */
export function isUnclaimedNode(n: Pick<NodeInfo, "profile"> & { node_id: string }): boolean {
  return !n.profile?.kind && /^node_[0-9a-f]{12}$/.test(n.node_id);
}

// ── desired-state commands ───────────────────────────────────────────────────
export const pauseState = (paused: boolean): Record<string, unknown> => ({ paused });
export const stopState = (): Record<string, unknown> => ({ stopped: true });
/** Back to running: neither stopped nor paused. */
export const resumeState = (): Record<string, unknown> => ({ stopped: false, paused: false });
/** A call cap; null removes it. */
export const budgetCapState = (calls: number | null): Record<string, unknown> => ({ budget_cap_calls: calls });
/** Ask the agent to drop its plan. `operator` is a placeholder: the signed
 *  command records whoever signs it (withOperator). */
export const replanState = (reason: string, now: number): Record<string, unknown> =>
  ({ replan: { id: `rp_${now}`, reason, operator: "op_ui" } });
/** Text into the agent's next turn (test benches only). */
export const injectionState = (text: string, reason: string, now: number): Record<string, unknown> =>
  ({ pending_injection: { id: `inj_${now}`, text, reason, operator: "op_ui" } });

// ── the call cap ─────────────────────────────────────────────────────────────
export const BUDGET_CAP_MAX = 1_000_000;
export const BUDGET_CAP_RULE =
  `cap must be a whole number of calls from 0 to ${BUDGET_CAP_MAX.toLocaleString("en-US")}, like 50`;
/** The cap typed, or null for anything but a whole number in range: 1.5, -5,
 *  1e309 and 23 digits each say so instead of turning into 1, nothing or 1e+23. */
export function budgetCapOf(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,7}$/.test(t)) return null;
  const n = Number(t);
  return n <= BUDGET_CAP_MAX ? n : null;
}
/** The cap a command sets for what was typed: a coding session's is "N more
 *  calls" from where it is now; anything else's is the number itself. */
export function budgetCapTarget(entered: number, coding: boolean, callsSoFar: number): number {
  return coding ? callsSoFar + entered : entered;
}
/** The cap the node's desired state holds now, or null for none. */
export function currentBudgetCap(desired: NodeInfo["desired"] | null | undefined): number | null {
  return typeof desired?.state.budget_cap_calls === "number" ? desired.state.budget_cap_calls : null;
}

// ── held from a paired device ────────────────────────────────────────────────
// A coding session on a laptop can also be paused, stopped or limited from a
// device paired with that laptop (no operator key: the laptop carries it out
// and reports it — `profile.held`). Shown with what an operator commanded.

/** Paused, as an operator commanded it or from a paired device. */
export function nodePaused(n: Pick<NodeInfo, "desired" | "profile"> | undefined): boolean {
  return n?.desired?.state.paused === true || n?.profile?.held?.state === "paused";
}
/** Stopped, as an operator commanded it or from a paired device. */
export function nodeStopped(n: Pick<NodeInfo, "desired" | "profile"> | undefined): boolean {
  return n?.desired?.state.stopped === true || n?.profile?.held?.state === "stopped";
}
/** The lower of the operator's cap and a paired device's, or null for none. */
export function nodeBudgetCap(n: Pick<NodeInfo, "desired" | "profile">): number | null {
  const caps = [currentBudgetCap(n.desired), n.profile?.held?.cap ?? null].filter((c): c is number => typeof c === "number");
  return caps.length ? Math.min(...caps) : null;
}
