// Example swarm runs: the plane does not run swarms yet. Each is marked
// `example`, and the screens say so; nothing done on them is sent anywhere.
import type { Comparison, Gate, SwarmAsk, SwarmRun } from "./model";

const q = (id: string, text: string, type: "path" | "number" | "yesno" | "choice", expected = "",
  ask: "all" | "leg" | "lead" = "leg", choices?: string[]) => ({ id, text, type, expected, ask, choices });

/** The "Fix a bug" template (Policy): reproduce → failing test → fix → all green → review. */
export const FIX_A_BUG: Gate[] = [
  { id: "repro", name: "Reproduce", truth: "The bug shows on a command", variants: 1, attempts: 3,
    checks: [{ kind: "command", target: "python -m app.login --user slow → exit 1" }],
    questions: [q("q1", "Which file times out the login?", "path", "", "all")],
    budget: { tokens: 120_000, minutes: 10 } },
  { id: "test", name: "Failing test", truth: "A new test fails before the fix", variants: 1, attempts: 3,
    checks: [{ kind: "tests", target: "tests/test_login_timeout.py fails" }],
    questions: [q("q2", "Does the new test fail on the current code?", "yesno", "")],
    budget: { tokens: 150_000, minutes: 15 } },
  { id: "fix", name: "Fix", truth: "The new test passes", variants: 3, attempts: 3,
    checks: [{ kind: "tests", target: "tests/test_login_timeout.py" }],
    questions: [q("q3", "Where is the retry limit set?", "path", "src/auth/retry.py"),
      q("q4", "How many retries does login allow now?", "number", "3")],
    budget: { tokens: 400_000, minutes: 40 } },
  { id: "green", name: "All green", truth: "Every test passes on the commit", variants: 1, attempts: 3,
    checks: [{ kind: "tests", target: "all tests" }, { kind: "commit", target: "fix/login-timeout builds" }],
    questions: [q("q5", "Are all tests green?", "yesno", "")],
    budget: { tokens: 120_000, minutes: 20 } },
  { id: "review", name: "Review", truth: "The change is reviewed", variants: 1, attempts: 2,
    checks: [{ kind: "script", target: ".axor/checks/review_done.sh", hash: "sha256:9f2c…41ab" }],
    questions: [],
    budget: { tokens: 80_000, minutes: 15 } },
];

const lead = { id: "lead", role: "lead", agent: "claude-code", model: "opus", machine: "build-1" };

/** Healthy: two gates passed, three variants on the fix, one dropped. */
const healthy: SwarmRun = {
  id: "swarm-login-timeout", task: "Login times out for slow users", repo: "acme/web", where: "team runner build-1",
  status: "running", started: new Date(Date.now() - 38 * 60_000).toISOString(), example: true,
  route: FIX_A_BUG, version: 1, hash: "route:3a91c0", current: "fix",
  results: [
    { gate: "repro", state: "passed", world: [{ ok: true, seen: "python -m app.login --user slow → exit 1 (timeout after 30 s)", event: "ev-112" }],
      answers: [{ question: "Which file times out the login?", node: "lead", got: "src/auth/session.py", expected: "src/auth/session.py", ok: true },
        { question: "Which file times out the login?", node: "reader-1", got: "src/auth/session.py", expected: "src/auth/session.py", ok: true }],
      done: [], summary: [{ fact: "The timeout is raised in src/auth/session.py:88", from: "ev-112" }] },
    { gate: "test", state: "passed", world: [{ ok: true, seen: "pytest tests/test_login_timeout.py → 1 failed on a41f2c0", event: "ev-140" }],
      answers: [{ question: "Does the new test fail on the current code?", node: "tester", got: "yes", expected: "yes", ok: true }],
      done: [], summary: [{ fact: "tests/test_login_timeout.py fails on a41f2c0", from: "ev-140" },
        { fact: "The test waits 31 s on a slow user", from: "commit a41f2c0" }] },
  ],
  variants: [
    { id: "A", label: "Variant A", spent: 0.62, status: "running",
      nodes: [{ ...lead, id: "plan-a", role: "plan" }, { id: "edit-a1", role: "edit", agent: "claude-code", model: "sonnet", machine: "build-1" },
        { id: "edit-a2", role: "edit", agent: "codex", model: "gpt-5", machine: "build-2",
          lease: 140, overlap: { node: "edit-a1", file: "src/auth/session.py" } }] },
    { id: "B", label: "Variant B", spent: 0.44, status: "running",
      nodes: [{ id: "plan-b", role: "plan", agent: "claude-code", model: "opus", machine: "build-1" },
        { id: "edit-b1", role: "edit", agent: "claude-code", model: "sonnet", machine: "build-1", attempt: 2, attempts: 3 }] },
    { id: "C", label: "Variant C", spent: 0.3, status: "dropped",
      why: "dropped at “Failing test”: the test did not fail before the fix", nodes: [] },
  ],
  legs: [
    { gate: "repro", spent: 64_000, budget: 120_000, minutes: 6, attempts: 1, dropped: 0, droppedTokens: 0 },
    { gate: "test", spent: 98_000, budget: 150_000, minutes: 11, attempts: 1, dropped: 1, droppedTokens: 41_000 },
  ],
  checkTokens: 6_200,
};

/** Trouble: the fix was claimed and the tests fail; three nodes share one wrong belief. */
const trouble: SwarmRun = {
  id: "swarm-payment-retry", task: "Payments retry twice on a declined card", repo: "acme/billing",
  where: "team runner build-2", status: "running", started: new Date(Date.now() - 95 * 60_000).toISOString(),
  example: true, route: FIX_A_BUG.map((g) => g.id === "fix"
    ? { ...g, questions: [q("q3", "Where is the retry limit set?", "path", "billing/retry.py"),
      q("q4", "How many retries does a declined card get now?", "number", "0")] } : g),
  version: 2, hash: "route:b71e44", changedAt: [{ after: "test", by: "dana (signed)" }],
  current: "green", intervened: true,
  unconfirmed: ["edit-x2"],
  results: [
    { gate: "repro", state: "passed", world: [{ ok: true, seen: "pay --card declined → 3 charges attempted", event: "ev-201" }],
      answers: [], done: [], summary: [{ fact: "A declined card is charged three times", from: "ev-201" }] },
    { gate: "test", state: "passed_unasked", world: [{ ok: true, seen: "pytest tests/test_decline.py → 1 failed on 77c01de", event: "ev-233" }],
      answers: [], done: [], summary: [{ fact: "tests/test_decline.py fails on 77c01de", from: "ev-233" }] },
    { gate: "fix", state: "shared_wrong", line: "3 nodes share one wrong belief — it came from node plan-x",
      source: "plan-x",
      world: [{ ok: true, seen: "pytest tests/test_decline.py → passed on c9e1f07", event: "ev-301" }],
      answers: [
        { question: "Where is the retry limit set?", node: "plan-x", got: "billing/config.py", expected: "billing/retry.py", ok: false,
          clean: "billing/retry.py" },
        { question: "Where is the retry limit set?", node: "edit-x1", got: "billing/config.py", expected: "billing/retry.py", ok: false },
        { question: "Where is the retry limit set?", node: "edit-x2", got: "billing/config.py", expected: "billing/retry.py", ok: false },
        { question: "How many retries does a declined card get now?", node: "plan-x", got: "0", expected: "0", ok: true },
        { question: "How many retries does a declined card get now?", node: "edit-x1", got: "0", expected: "0", ok: true },
      ],
      done: ["Raised caution on plan-x, edit-x1, edit-x2", "Opened an incident with where the belief came from"],
      summary: [{ fact: "tests/test_decline.py passes on c9e1f07", from: "ev-301" }] },
    { gate: "green", state: "claimed", line: "An agent said the gate is passed. The check: not passed.",
      world: [{ ok: false, seen: "pytest → 2 failed (test_refund_partial, test_refund_twice) on c9e1f07", event: "ev-322" },
        { ok: true, seen: "fix/decline-retry builds on c9e1f07", event: "ev-323" }],
      answers: [{ question: "Are all tests green?", node: "edit-x1", got: "yes", expected: "no", ok: false }],
      done: ["Rejected the leg, started attempt 2 with a narrower task", "Sent the gate summary to edit-x2"],
      summary: [] },
  ],
  variants: [
    { id: "X", label: "Variant X", spent: 0.81, status: "running",
      nodes: [{ id: "plan-x", role: "plan", agent: "claude-code", model: "opus", machine: "build-2", caution: "raised" },
        { id: "edit-x1", role: "edit", agent: "claude-code", model: "sonnet", machine: "build-2", attempt: 2, attempts: 3,
          caution: "raised" },
        { id: "edit-x2", role: "edit", agent: "codex", model: "gpt-5", machine: "laptop-dana", caution: "raised", lease: 0,
          stop: { phases: ["asked"], observed: false } },
        { id: "seat-omar", role: "review", agent: "claude-code", model: "sonnet", machine: "laptop-omar", seat: "Omar" },
        { id: "edit-x0", role: "edit", agent: "claude-code", model: "sonnet", machine: "build-2", attempt: 1, attempts: 3,
          late: true }] },
  ],
  legs: [
    { gate: "repro", spent: 51_000, budget: 120_000, minutes: 5, attempts: 1, dropped: 0, droppedTokens: 0 },
    { gate: "test", spent: 77_000, budget: 150_000, minutes: 9, attempts: 1, dropped: 0, droppedTokens: 0 },
    { gate: "fix", spent: 352_000, budget: 400_000, minutes: 37, attempts: 2, dropped: 1, droppedTokens: 128_000 },
    { gate: "green", spent: 61_000, budget: 120_000, minutes: 14, attempts: 2, dropped: 0, droppedTokens: 22_000 },
  ],
  checkTokens: 11_800,
};

/** Finished: every gate passed. */
const finished: SwarmRun = {
  id: "swarm-csv-export", task: "CSV export drops the last row", repo: "acme/web", where: "team runner build-1",
  status: "done", started: new Date(Date.now() - 26 * 3600_000).toISOString(), example: true,
  route: FIX_A_BUG, version: 1, hash: "route:0d55e2",
  results: FIX_A_BUG.map((g) => ({ gate: g.id, state: g.questions.length ? "passed" as const : "passed_unasked" as const,
    world: [{ ok: true, seen: g.checks.map((c) => c.target).join("; "), event: `ev-${g.id}` }], answers: [], done: [],
    summary: [] })),
  variants: [],
  legs: FIX_A_BUG.map((g, i) => ({ gate: g.id, spent: [44_000, 71_000, 260_000, 52_000, 30_000][i], budget: g.budget.tokens,
    minutes: [4, 8, 31, 12, 9][i], attempts: i === 2 ? 2 : 1, dropped: i === 2 ? 2 : 0, droppedTokens: i === 2 ? 96_000 : 0 })),
  checkTokens: 7_400,
};

export const EXAMPLE_RUNS: SwarmRun[] = [trouble, healthy, finished];

export const EXAMPLE_ASKS: SwarmAsk[] = [
  { id: "ask-route", run: trouble.id, gate: "green", kind: "route_change",
    line: "The lead proposes to change the route: add “Refunds still work” before “All green”",
    readOutside: true, diff: { added: ["Refunds still work"], removed: [] } },
  { id: "ask-shared", run: trouble.id, gate: "fix", kind: "shared_wrong",
    line: "3 nodes share one wrong belief — it came from node plan-x" },
  { id: "ask-stop", run: trouble.id, gate: "green", kind: "stop_unconfirmed",
    line: "Stop not confirmed: 1 node does not answer (edit-x2)" },
];

/** The comparison page: too few tasks yet for a conclusion. */
export const EXAMPLE_COMPARISON: Comparison[] = [
  { mode: "single", tasks: 9, passed: 5, tokensMedian: 310_000, tokensSpread: [180_000, 520_000], minutesMedian: 34, droppedTokens: 0 },
  { mode: "swarm", tasks: 7, passed: 4, tokensMedian: 690_000, tokensSpread: [410_000, 1_200_000], minutesMedian: 29, droppedTokens: 210_000 },
  { mode: "route", tasks: 6, passed: 5, tokensMedian: 540_000, tokensSpread: [380_000, 760_000], minutesMedian: 31, droppedTokens: 140_000 },
];

export function exampleRun(id: string): SwarmRun | undefined {
  return EXAMPLE_RUNS.find((r) => r.id === id);
}
