import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const NODE = "billing-bot";
const now = () => new Date().toISOString();

async function plane(page: Page, lies = 0, journey = "production") {
  await page.addInitScript((menu) => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: menu }, version: 0 })), journey);
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [{ node_id: NODE, desired: null, facts: [],
    reputation: null, probe: null, reported: { applied_version: 0, updated_ts: now() }, profile: { kind: "agent" } },
    { node_id: "claude-code-box-1", desired: null, facts: [], reputation: null, probe: null, reported: null,
      profile: { kind: "coding", agent: "claude-code", developer: "dev" } }] }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: { since: now(),
    nodes: [{ node_id: NODE, active_run: null, current_tool: null, last_ts: now(), runs: 1, calls: 3,
      tainted: 0, denied: 0, lies, failed: 3 }],
    totals: { runs: 1, calls: 3, tainted: 0, denied: 0, lies, active: 0, failed: 3 } } }));
  await page.route("**/v1/runs", (r) => r.fulfill({ json: [{ run_id: "r1", node_id: NODE, scenario: "live",
    evidence: [], completed: true, intervened: false, created_ts: now() }] }));
  await page.route(`**/v1/plane/${NODE}/runs**`, (r) => r.fulfill({ json: { runs: [{ run_id: "r1", scenario: null,
    started_ts: now(), last_ts: now(), active: false, tool_calls: 3, tools: ["Bash"], tainted_refs: [], denied: 0,
    failed: 3, evidence: [], probe: null, intervened: false }] } }));
}

test("an agent whose calls all failed does not read as a healthy one", async ({ page }) => {
  await plane(page);
  await goHash(page, "govern");
  await expect(page.getByTestId(`row-failed-${NODE}`)).toContainText("3 failed");
  await expect(page.getByTestId("fleet-totals")).toContainText("0 refused · 3 failed");
  await page.getByText(NODE, { exact: true }).last().click();
  await expect(page.getByText("3 of 3 failed")).toBeVisible();
});

test("the Inbox lists a call that keeps failing, and says no zero of made-up claims", async ({ page }) => {
  await plane(page);
  const item = { id: `failing:${NODE}:1`, kind: "failing", ts: now(), first_ts: now(), node_id: NODE, run_id: "r1",
    seq: 0, anchor_node: NODE, what: "Bash", detail: "make deploy", reason: "Exit code 2: over budget", count: 20, status: "new", where: NODE };
  let items = [item];
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: { asks: [], held_messages: [], pair_requests: [],
    operator_keys: [], nodes: {}, total: 0, incidents: { new: items.length, items }, observed: [] } }));
  await goHash(page, "inbox");
  await expect(page.getByTestId("inbox-incident")).toContainText("keeps failing ×20");
  await expect(page.getByTestId("inbox-incident-call")).toHaveText("make deploy");
  await expect(page.getByTestId("inbox-incident-why")).toContainText("Exit code 2: over budget");
  items = [];
  await page.reload();
  await expect(page.getByTestId("inbox-today")).toContainText("failed calls");
  await expect(page.getByTestId("inbox-today")).not.toContainText("made-up");
});

test("an agent's health check opens that agent's, not the coding setup", async ({ page }) => {
  await plane(page, 0, "both");
  await goHash(page, "govern");
  await page.getByText(NODE, { exact: true }).last().click();
  await page.getByTestId("agent-health").getByText("→").first().click();
  const pick = page.getByLabel("health node");
  await expect(pick).toHaveValue(NODE);
  // the agents to pick are production ones: no coding session among them
  await expect(pick.locator("option")).toHaveText([NODE]);
  await expect(page.getByText("PRODUCTION AGENTS", { exact: true })).toHaveCount(0);
});

test("a failed step says what it failed with, a long one unfolds", async ({ page }) => {
  await plane(page);
  const line = (seq: number, kind: string, payload: object) => ({ schema_version: "1.0", seq, node_id: NODE, kind,
    ts: now(), causal_root: null, gate: null, verdict: null, payload });
  const long = Array.from({ length: 60 }, (_, i) => `line ${i} of the traceback`).join("\n");
  await page.route("**/v1/runs/r1/events**", (r) => r.fulfill({ json: [
    line(0, "tool_call", { tool: "Bash", args: { command: "make test" } }),
    line(1, "tool_result", { tool: "Bash", status: "error", value_ref: "r1", preview: `Exit code 2\n${long}` })] }));
  await goHash(page, "govern/run/r1");
  const said = page.getByTestId("tool-answer");
  await expect(said).toContainText("Exit code 2");
  await expect(said).not.toContainText("line 59");
  await said.getByTestId("tool-answer-toggle").click();
  await expect(said).toContainText("line 59 of the traceback");
});

test("a real agent's run offers no Inject that cannot be pressed, and says why", async ({ page }) => {
  await plane(page);
  await page.route("**/v1/runs/r1/events**", (r) => r.fulfill({ json: [] }));
  await goHash(page, "govern/run/r1");
  await expect(page.getByTestId("not-a-test-bench")).toContainText("AXOR_TEST_BENCH=1");
  for (const name of [/^Inject/, "test next run"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
});
