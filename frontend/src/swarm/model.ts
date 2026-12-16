// A swarm of coding agents and its route of checkpoints (docs/ui-swarm-route-v0.1.md).
//
// The plane does not run swarms yet: the screens read these shapes from the
// example runs in ./demo.ts, and will read the same shapes from the plane.
// Words on screen follow the spec's glossary (§10): gate, route, leg, check,
// question to the agents, gate summary, variant, attempt, retry guard, lease.

export type CheckKind = "tests" | "exists" | "absent" | "command" | "commit" | "script";

/** What must be true in the world at a gate: picked from a menu, never free text. */
export interface WorldCheck {
  kind: CheckKind;
  /** "all tests", "tests/test_login.py", "src/auth/retry.py", "make build → 0" */
  target: string;
  /** a protected script's path hash, shown beside it */
  hash?: string;
}

export type AnswerType = "path" | "number" | "yesno" | "choice";

/** A question to the agents' context. The agents never see it. */
export interface Question {
  id: string;
  text: string;
  type: AnswerType;
  choices?: string[];
  /** "" = as the world check shows */
  expected: string;
  ask: "all" | "leg" | "lead";
}

export interface Gate {
  id: string;
  name: string;
  /** one line: what must be true */
  truth: string;
  checks: WorldCheck[];
  questions: Question[];
  /** the leg up to this gate */
  budget: { tokens: number; minutes: number };
  variants: number;
  attempts: number;
  /** an agent's draft: accepted by hand, gate by gate */
  proposed?: boolean;
  accepted?: boolean;
}

/** Where a gate stands (§3.2). */
export type GateState =
  | "passed"           // world ✓, context ✓
  | "passed_unasked"   // world ✓, no questions
  | "claimed"          // an agent said passed, the check says no
  | "lagging"          // done, a node does not know
  | "off_course"       // a node's context left the route
  | "split"            // nodes answer one question differently
  | "shared_wrong"     // the same wrong answer in K nodes, from one node
  | "unchecked"        // the check did not run; never counts as passed
  | "out_of_attempts"
  | "out_of_budget"
  | "current"
  | "ahead";

export interface Observed {
  ok: boolean;
  /** what was seen: a test run, a commit, an exit code — never an agent's say */
  seen: string;
  /** the event in Replay */
  event?: string;
}

export interface Answer {
  question: string;
  node: string;
  got: string;
  expected: string;
  ok: boolean;
  /** a clean copy's answer, asked when the answer was ambiguous */
  clean?: string;
}

export interface GateResult {
  gate: string;
  state: GateState;
  /** the one line under the gate (§3.2); filled in for problems */
  line?: string;
  world: Observed[];
  answers: Answer[];
  /** what was done on its own: rejected the leg, sent the summary, … */
  done: string[];
  /** facts passed on to the next leg, each with where it came from */
  summary: { fact: string; from: string }[];
  /** the node the wrong answer came from (shared_wrong, off_course) */
  source?: string;
}

export interface SwarmNode {
  id: string;
  role: string;
  agent: string;
  model: string;
  machine: string;
  /** another developer's seat: opaque, no buttons */
  seat?: string;
  attempt?: number;
  attempts?: number;
  /** a result that came after its attempt was cancelled */
  late?: boolean;
  /** stop phases reached, in order; observed=false when no one watches the process */
  stop?: { phases: ("asked" | "applied" | "drained" | "exited")[]; observed: boolean };
  /** seconds its lease has left; 0 = expired */
  lease?: number;
  /** files another node also edits */
  overlap?: { node: string; file: string };
  caution?: "raised";
}

export interface Variant {
  id: string;
  label: string;
  nodes: SwarmNode[];
  /** share of the leg's budget spent, 0..1 */
  spent: number;
  status: "running" | "dropped" | "passed";
  /** why it was dropped */
  why?: string;
}

export type RunStatus = "running" | "paused" | "stopped" | "done" | "failed";

export interface SwarmRun {
  id: string;
  task: string;
  repo: string;
  where: string;
  status: RunStatus;
  started: string;
  route: Gate[];
  /** route version: changed by a person (signed) or a lead's accepted proposal */
  version: number;
  hash: string;
  /** gate ids the route was changed after */
  changedAt?: { after: string; by: string }[];
  results: GateResult[];
  /** the leg in flight, up to this gate */
  current?: string;
  variants: Variant[];
  /** a person did something by hand: kept out of the comparison */
  intervened?: boolean;
  /** nodes that did not confirm a stop */
  unconfirmed?: string[];
  example?: boolean;
  /** per leg, for the report */
  legs: { gate: string; spent: number; budget: number; minutes: number; attempts: number; dropped: number;
    droppedTokens: number }[];
  /** tokens the questions to the agents cost */
  checkTokens: number;
}

/** A decision a swarm waits on (Inbox, §5). */
export interface SwarmAsk {
  id: string;
  run: string;
  gate: string;
  kind: "route_change" | "retry_guard" | "shared_wrong" | "off_course" | "stop_unconfirmed" | "question_seen" | "finished";
  line: string;
  /** the lead had read outside content before proposing */
  readOutside?: boolean;
  /** a route change: gates added / removed */
  diff?: { added: string[]; removed: string[] };
}

export type Mode = "single" | "swarm" | "route";

export interface Comparison {
  mode: Mode;
  tasks: number;
  passed: number;
  tokensMedian: number;
  tokensSpread: [number, number];
  minutesMedian: number;
  droppedTokens: number;
}

/** Below this many tasks a mode gets no conclusion (§7.2; to be checked on first runs). */
export const ENOUGH_TASKS = 20;

const PROBLEM: GateState[] = ["claimed", "lagging", "off_course", "split", "shared_wrong", "unchecked",
  "out_of_attempts", "out_of_budget"];

export function isProblem(s: GateState): boolean {
  return PROBLEM.includes(s);
}

export type StateTone = "red" | "amber" | "gray" | "dim" | "blue";

/** The gate's color (§3.2). Unknown is gray and never passed. */
export const STATE_TONE: Record<GateState, StateTone> = {
  passed: "dim", passed_unasked: "dim", claimed: "red", lagging: "amber", off_course: "red",
  split: "amber", shared_wrong: "red", unchecked: "gray", out_of_attempts: "red", out_of_budget: "amber",
  current: "blue", ahead: "dim",
};

/** A short word for the gate's state, for a pill. */
export const STATE_WORD: Record<GateState, string> = {
  passed: "passed", passed_unasked: "passed", claimed: "not passed", lagging: "behind",
  off_course: "off course", split: "answers differ", shared_wrong: "shared mistake", unchecked: "not checked",
  out_of_attempts: "out of attempts", out_of_budget: "out of budget", current: "now", ahead: "ahead",
};

export const CHECK_WORDS: Record<CheckKind, string> = {
  tests: "Tests pass", exists: "File or symbol exists", absent: "File or symbol is gone",
  command: "Command exits with", commit: "Commit is on the branch, it builds", script: "Own check script",
};

export const ANSWER_WORDS: Record<AnswerType, string> = {
  path: "a file path", number: "a number", yesno: "yes / no", choice: "one of a list",
};

export const ASK_WORDS: Record<Question["ask"], string> = {
  all: "every live node", leg: "this leg's nodes", lead: "the lead",
};

export const MODE_WORDS: Record<Mode, string> = {
  single: "One agent", swarm: "Swarm, no route", route: "Swarm with a route",
};

/** Problems first, then the current leg: what the run screen leads with. */
export function worstResult(run: SwarmRun): GateResult | undefined {
  const order = (s: GateState) => (STATE_TONE[s] === "red" ? 0 : STATE_TONE[s] === "amber" ? 1 : 2);
  return run.results.filter((r) => isProblem(r.state)).sort((a, b) => order(a.state) - order(b.state))[0];
}

export function stateOf(run: SwarmRun, gate: string): GateState {
  const r = run.results.find((x) => x.gate === gate);
  if (r) return r.state;
  if (run.current === gate) return "current";
  return "ahead";
}

export function tokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}
