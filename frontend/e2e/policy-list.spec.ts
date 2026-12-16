// Governance → Policy lists the page's policies with how each stands, and a
// row takes you to that policy's own screen. One policy (coding): no list.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function journey(page: Page, j: string): Promise<void> {
  await page.addInitScript((j) => {
    const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(d.state, { journey: j, menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(d));
  }, j);
}

test("both kinds: the coding policy in Observe, MCP waiting on a look, and a row scrolls to its screen", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await journey(page, "both");
  await page.route("**/v1/coding/rules", (r) => r.fulfill({ json: {
    set: true, version: 3, mode: "observe", by: "lead@acme.io", ts: new Date().toISOString(),
    allow: [], exceptions: [], trusted_sources: [], own: [], repos: [], catalog: [] } }));
  await page.route("**/v1/mcp/servers", (r) => r.fulfill({ json: { servers: [
    { node_id: "n1", server: "github", endpoint: "x", seen_hash: "h", approved_endpoint: null, approved_hash: null,
      updated_ts: new Date().toISOString(), status: "pending", tools: 3, changes: 0, decided_by: "", decided_ts: null }] } }));
  await goHash(page, "policy");
  const list = page.getByTestId("policy-list");
  await expect(list.getByTestId("policy-list-coding-status")).toHaveText("Observe");
  await expect(list.getByTestId("policy-list-mcp-status")).toHaveText("1 to look at");
  await list.getByTestId("policy-list-production").click();
  await expect(page.locator("#policy-production")).toBeInViewport();
});

test("coding only: one policy, no list", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding");
  await goHash(page, "policy");
  await expect(page.getByTestId("coding-policy")).toBeVisible();
  await expect(page.getByTestId("policy-list")).toHaveCount(0);
});
