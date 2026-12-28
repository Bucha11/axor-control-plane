// The lanes the console composes: the numbers it shows are core's, and what it
// sends core's parse takes (tests/test_swarms.py reads the same shapes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { agent, capOf, depthOf, draftOf, hostsNow, lanesProblem, readTokens, renamed, runs, sameSpec, sayTokens, specOf, usual, viewOf, without } from "../src/lanes.ts";

const both = usual({ writers: [agent("claude-code"), agent("codex", "g")], lead: agent("claude-code", "big"), reviewer: agent("codex"), agents: 8, tokens: 4_000_000, near: ["bob"] });

test("the usual lanes hold, and say who, where and how many", () => {
  assert.equal(lanesProblem(both), null);
  assert.deepEqual(Object.fromEntries(Object.entries(both.lanes).map(([k, l]) => [k, [capOf(l, 8), l.tokens, l.hosts]])), {
    "claude-code": [8, 30, ["self", "bob"]], codex: [8, 30, ["self", "bob"]], parts: [2, 15, ["self", "bob"]], review: [2, 15, ["self"]] });
  assert.deepEqual(draftOf(specOf(both)), { ...both, rest: { pools: ["laptop"] } });
});

test("a share that comes to nobody is said, and min mends it", () => {
  const few = { ...both, lanes: { ...both.lanes, review: { ...both.lanes.review, share: 10, min: 0 } } };
  assert.match(lanesProblem(few) ?? "", /10% of 8 agents is none/);
  few.lanes.review.min = 1;
  assert.equal(capOf(few.lanes.review, 8), 1);
  assert.equal(lanesProblem(few), null);
});

test("a template that was signed keeps its meaning: another choice is its next version", () => {
  const signed = both.templates, next = runs(both, "codex", agent("codex", "h"), signed);
  assert.equal(next.lanes.codex.template, "codex@2");
  assert.deepEqual(Object.keys(specOf(next).templates).sort(), ["claude-code@1", "codex@2", "lead@1", "review@1"]);
  assert.equal(runs(next, "codex", agent("codex", "g"), signed).lanes.codex.template, "codex@1");
  const lead = runs(both, "", agent("codex"), {});                        // those that lead a part keep what they had
  assert.equal(lead.lead, "lead@2");
  assert.equal(lead.templates[lead.lanes.parts.template].model, "big");
});

test("a lane is renamed and taken out wherever it is named", () => {
  const d = { ...both, assign: [{ paths: ["api/**"], lane: "codex" }] };
  const got = renamed(d, "codex", "api");
  assert.deepEqual([got.assign[0].lane, got.lanes.parts.spawn_into], ["api", ["claude-code", "api"]]);
  const less = without(without(d, "codex"), "claude-code");
  assert.deepEqual([less.assign, less.lanes.parts.spawn_into, less.lanes.parts.max_depth], [[], [], 0]);
  assert.equal(depthOf(both, ["parts"]), 2);
  assert.equal(without(d, "review").review, "");
});

test("tokens as a person types them", () => {
  assert.deepEqual(["4M", "1.5m", "500k", "200000", "1 000 000", "2,000,000"].map(readTokens), [4e6, 1.5e6, 5e5, 2e5, 1e6, 2e6]);
  assert.ok(["", "many", "4x", "-1"].every((s) => Number.isNaN(readTokens(s))));
  assert.deepEqual([4e6, 1_250_000, 5e5, 12].map(sayTokens), ["4M", "1.25M", "500k", "12"]);
});

test("a colleague's computer comes into the lanes that work, and leaves them all", () => {
  const more = hostsNow(both, ["bob"], ["bob", "eve"]);
  assert.deepEqual([more.lanes.codex.hosts, more.lanes.review.hosts], [["self", "bob", "eve"], ["self"]]);
  assert.deepEqual(hostsNow(more, ["bob", "eve"], []).lanes.parts.hosts, ["self"]);
  const [first] = viewOf(both).lanes;
  assert.deepEqual([first.name, first.runs, first.cap, first.tokens, viewOf(both).spawns_total], ["claude-code", "claude-code", 8, 1_200_000, 48]);
});

test("a spec read back with its keys in another order is the same", () => {
  const turned = (v: unknown): unknown => Array.isArray(v) ? v.map(turned)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v;
  const spec = specOf(both);
  assert.notEqual(JSON.stringify(turned(spec)), JSON.stringify(spec));
  assert.ok(sameSpec(turned(spec) as typeof spec, spec));
  assert.ok(!sameSpec({ ...spec, agents: 7 }, spec));
});
