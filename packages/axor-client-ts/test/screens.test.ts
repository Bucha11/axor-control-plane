// What the heavy screens compute, apart from drawing it: Control's commands
// and cap, the config builder's document, Replay's step reading.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  budgetCapOf, budgetCapState, budgetCapTarget, currentBudgetCap, injectionState, isCodingNode, nextCommandVersion,
  nodeBudgetCap, nodePaused, nodeStopped, pauseState, replanState, resumeState, stopState,
} from "../src/control.ts";
import { buildConfig, configToForm, fromPolicy, runCapOf, toPolicy, toSink } from "../src/config.ts";
import type { PeerDecl, Sink } from "../src/config.ts";
import {
  argsText, isRefused, isTainted, keepsAsOwn, lineage, noShellConfig, origin, outsideRuleConfig,
  syntheticTaintConfig, taintRef, usedOutside,
} from "../src/replay.ts";
import type { ScrubberStep, WrapTool } from "../src/types/index.ts";

test("control: the version a command carries, and the desired states", () => {
  assert.equal(nextCommandVersion({ desired: null }), 1);
  assert.equal(nextCommandVersion({ desired: { version: 7, state: {} } }), 8);
  assert.deepEqual(pauseState(true), { paused: true });
  assert.deepEqual(stopState(), { stopped: true });
  assert.deepEqual(resumeState(), { stopped: false, paused: false });
  assert.deepEqual(budgetCapState(null), { budget_cap_calls: null });
  assert.deepEqual(replanState("why", 5), { replan: { id: "rp_5", reason: "why", operator: "op_ui" } });
  assert.deepEqual(injectionState("t", "r", 6), { pending_injection: { id: "inj_6", text: "t", reason: "r", operator: "op_ui" } });
  assert.equal(isCodingNode({ profile: { kind: "tree", agent: "", developer: "" } }), true);
  assert.equal(isCodingNode({ profile: null }), false);
  assert.equal(isCodingNode({ profile: null, node_id: "codex-KOMPUTER-041c3686" }), true);
  assert.equal(isCodingNode({ profile: null, node_id: "support-bot" }), false);
});

test("control: the call cap typed, and what it sets", () => {
  for (const bad of ["1.5", "-5", "1e309", "1".repeat(23), "", "abc", "1000001"]) assert.equal(budgetCapOf(bad), null, bad);
  assert.equal(budgetCapOf(" 50 "), 50);
  assert.equal(budgetCapOf("0"), 0);
  assert.equal(budgetCapOf("1000000"), 1_000_000);
  assert.equal(runCapOf("0"), null);              // a run cap starts at 1
  assert.equal(runCapOf("12"), 12);
  assert.equal(budgetCapTarget(10, true, 32), 42);  // a coding session: N more
  assert.equal(budgetCapTarget(10, false, 32), 10);
  assert.equal(currentBudgetCap({ version: 1, state: { budget_cap_calls: 9 } }), 9);
  assert.equal(currentBudgetCap({ version: 1, state: {} }), null);
  assert.equal(currentBudgetCap(null), null);
});

test("control: held from a paired device as well as by an operator's command", () => {
  const profile = { kind: "coding" as const, agent: "codex", developer: "me@x.io" };
  const held = (state: "paused" | "stopped" | "running", cap: number | null = null) =>
    ({ desired: { version: 1, state: { budget_cap_calls: 50 } },
       profile: { ...profile, held: { state, cap, by: "iPhone", device: "d-1", ts: "t" } } });
  assert.equal(nodePaused(held("paused")), true);
  assert.equal(nodePaused(held("running")), false);
  assert.equal(nodePaused({ desired: { version: 2, state: { paused: true } }, profile }), true);
  assert.equal(nodeStopped(held("stopped")), true);
  assert.equal(nodeStopped(undefined), false);
  assert.equal(nodeBudgetCap(held("running", 20)), 20);     // the lower of the two
  assert.equal(nodeBudgetCap(held("running", 90)), 50);
  assert.equal(nodeBudgetCap({ desired: null, profile }), null);
});

test("config: rows from the scanner and the policy, the document, and back", () => {
  const wt = { id: "send_email", source: "a.py:3", guess: { default_class: "EXPORT", driving_args: ["to"],
    untrusted_fields: [], confidence: "high", reason: "name token 'send'" } } as unknown as WrapTool;
  assert.deepEqual(toSink(wt), { name: "send_email", src: "a.py:3", type: "EXPORT", critical: false,
    args: [{ arg: "to", set: [] }], outside: false, guess: { confidence: "high", reason: "name token 'send'" } });
  const row = fromPolicy("send_email", { klass: "EXPORT", outside: false, driving: ["to"], trusted: { to: ["a@x"] } });
  assert.deepEqual(toPolicy(row), { outsideFields: undefined, driving: ["to"], trusted: { to: ["a@x"] }, consequence: undefined });

  const sinks: Sink[] = [
    { ...row, critical: true, consequence: "CONSEQUENTIAL" },
    { name: "read_ticket", type: "READ", critical: false, args: [], outside: true },
    { name: "mystery", type: "?", critical: false, args: [], outside: false },
  ];
  const peers: PeerDecl[] = [{ peer_id: "p1", pubkey: "ab", level: "L2", classes: "a, b,", attested: true }];
  const cfg = buildConfig(sinks, 50, peers);
  assert.deepEqual(cfg, {
    version: "axor-config/1",
    sinks: {
      send_email: { consequence_class: "EXPORT", criticality: "critical", driving_args: ["to"],
                    trusted_sets: { to: ["a@x"] }, consequence: "CONSEQUENTIAL" },
      read_ticket: { consequence_class: "READ", outside_text: true },
    },
    default: "DENY",
    budget_cap_calls: 50,
    peers: { p1: { pubkey: "ab", level: "l2", message_classes: ["a", "b"], governance_attested: true } },
  });
  assert.deepEqual(Object.keys(buildConfig([], null, [])), ["version", "sinks", "default"]);

  const back = configToForm(JSON.parse(JSON.stringify(cfg)), sinks);
  assert.equal(back.budgetCapCalls, 50);
  assert.equal(back.capText, "50");
  assert.deepEqual(back.peers, [{ peer_id: "p1", pubkey: "ab", level: "L2", classes: "a, b", attested: true }]);
  assert.deepEqual(back.sinks.map((s) => [s.name, s.type, s.critical, s.outside]),
    [["send_email", "EXPORT", true, false], ["read_ticket", "READ", false, true]]);
  assert.equal(back.sinks[0].src, row.src);          // what the config does not say is kept
  assert.deepEqual(configToForm({}, []), { sinks: [], budgetCapCalls: null, capText: "", peers: [] });
});

const step = (seq: number, kind: string, payload: Record<string, unknown>, verdict: string | null = null): ScrubberStep => ({
  seq, kind, gate: null, recorded_verdict: verdict, reevaluated_verdict: null, deny_reason: null, deny_category: null,
  hypothetical: false, payload,
  state: { level: "NORMAL", tainted_refs: [], excised_refs: [], floor_active: false, budget_spent_calls: 0, facts: 0 },
});

test("replay: where a value came from, and what a call was asked", () => {
  const steps = [
    step(0, "tool_call", { tool: "read_ticket", args: { id: 7 } }, "pass"),
    step(1, "tool_result", { tool: "read_ticket", value_ref: "v1", root: { sources: ["web"] } }),
    step(2, "tool_call", { tool: "send_email", args: { to: "x@evil", body: "" }, arg_refs: { to: "v1" } }, "pass"),
    step(3, "tool_call", { tool: "bash", args: { command: "rm -rf /" } }, "deny"),
  ];
  assert.equal(isTainted(steps[1]), true);
  assert.equal(isRefused(steps[3]), true);
  assert.equal(taintRef(steps[2]), "v1");
  assert.deepEqual(lineage(steps, "v1"), [{ label: "read_ticket's answer", outside: true }]);
  assert.equal(origin(steps, steps[2]), "its to — from read_ticket's answer (step 2)");
  assert.equal(usedOutside(steps, steps[2]), true);
  assert.equal(usedOutside(steps, steps[3]), false);
  assert.equal(argsText(steps[3]), "rm -rf /");
  assert.equal(argsText(steps[0]), "id: 7");
  assert.equal(keepsAsOwn("ex_block"), true);
});

test("replay: the what-if configs", () => {
  assert.deepEqual(noShellConfig(["read", "Bash", "send"]), { allowed_tools: ["read", "send"] });
  assert.deepEqual(noShellConfig(["read"]), { allowed_tools: ["read"] });
  assert.deepEqual(outsideRuleConfig("send", "EXPORT"), { egress_sinks: ["send"] });
  assert.deepEqual(outsideRuleConfig("bash", "EXEC"), { imperative_sinks: ["bash"] });
  assert.deepEqual(syntheticTaintConfig(null), { synthetic_taint_refs: [] });
  assert.deepEqual(syntheticTaintConfig("v2"), { synthetic_taint_refs: ["v2"] });
});
