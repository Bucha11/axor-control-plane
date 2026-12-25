import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const NODE = "billing-bot";
const now = () => new Date().toISOString();

async function plane(page: Page, lies = 0) {
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "production" }, version: 0 })));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [{ node_id: NODE, desired: null, facts: [],
    reputation: null, probe: null, reported: null, profile: { kind: "agent" } }] }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: { since: now(),
    nodes: [{ node_id: NODE, active_run: null, current_tool: null, last_ts: now(), runs: 1, calls: 3,
      tainted: 0, denied: 0, lies, failed: 3 }],
    totals: { runs: 1, calls: 3, tainted: 0, denied: 0, lies, active: 0, failed: 3 } } }));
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
    seq: 0, anchor_node: NODE, what: "Bash", detail: "make deploy", count: 20, status: "new", where: NODE };
  let items = [item];
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: { asks: [], held_messages: [], pair_requests: [],
    operator_keys: [], nodes: {}, total: 0, incidents: { new: items.length, items }, observed: [] } }));
  await goHash(page, "inbox");
  await expect(page.getByTestId("inbox-incident")).toContainText("keeps failing ×20");
  await expect(page.getByTestId("inbox-incident-call")).toHaveText("make deploy");
  items = [];
  await page.reload();
  await expect(page.getByTestId("inbox-today")).toContainText("failed calls");
  await expect(page.getByTestId("inbox-today")).not.toContainText("made-up");
});
