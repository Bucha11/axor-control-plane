// A coding session in a repository the team's Allowed repositories do not
// name (axor-wrap ≥ 0.5.62 sends it once): an incident on Incidents, under its
// own filter, with the sidecar's words.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, setConnection, uniqueNode } from "./helpers";

test("a session in a repository the team does not allow is an incident, with its own filter", async ({ page, request }) => {
  const node = uniqueNode("claude-code-repo");
  const reason = "acme/api is not among the repositories your team lets its coding agents work in";
  const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`, { data: {
    run_id: `${node}-t1`, events: [{ schema_version: "1.0", seq: 0, node_id: node, kind: "intent",
      ts: new Date().toISOString(), causal_root: null, gate: null, verdict: null,
      payload: { role: "repo", repo: "r-0123456789abcdef", label: "acme/api", reason } }] } });
  expect(r.status()).toBeLessThan(300);
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "evidence");
  await page.getByTestId("incident-filters-toggle").click();
  await page.getByTestId("incident-filters").getByRole("button", { name: /a repository not allowed/ }).click();
  const row = page.locator('[data-kind="repo"]').filter({ hasText: node });
  await expect(row).toBeVisible();
  await expect(row).toContainText("worked in a repository the team does not allow");
});
