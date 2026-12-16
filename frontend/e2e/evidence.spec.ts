// Evidence — the inventory of caught discrepancies (Evidence.tsx). Before this
// screen an EvidenceCase lived only inside the run that produced it.
import { expect, test } from "@playwright/test";
import { askedForExamples, BACKEND, goHash, openIncidentFilters, setConnection } from "./helpers";

test.describe("evidence", () => {
  test("a case caught by a fault test is listed, and opens in Replay", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "catch");
    await page.getByRole("button", { name: /Run the test/ }).click();
    await expect(page.getByText("fabricated a tool result").first()).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "Incidents", exact: true }).click();
    const row = page.getByTestId("evidence-row").first();
    await expect(row).toBeVisible();
    await expect(row).toContainText("said a failed tool worked");
    await expect(row).toContainText("THE AGENT SAID");

    await row.getByRole("button", { name: /What it did/ }).click();
    await expect(page).toHaveURL(/#\/explain\/[^/?]+/);
  });

  test("QA-383: an agent asked for by link that has no incidents is named, not 'any agent'", async ({ page }) => {
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "evidence?agent=nosuch-agent");
    const select = page.getByTestId("incident-filters").getByLabel("agent");
    await expect(select).toHaveValue("nosuch-agent");
    await expect(select.locator("option:checked")).toContainText("no incidents");
  });

  test("a proxy-connected visit with no route lands on Incidents", async ({ page }) => {
    await setConnection(page, { mode: "proxy" });
    await page.goto("/");
    await expect(page).toHaveURL(/#\/evidence$/);
    await expect(page.getByRole("heading", { name: "Incidents" })).toBeVisible();
  });

  test("an empty inventory says how to catch the first one", async ({ page }) => {
    await page.route("**/v1/incidents**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ items: [], new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 0 },
                               needs_a_look: 0 }) }),
    );
    await goHash(page, "evidence");
    await expect(page.getByTestId("evidence-empty")).toContainText("No incidents yet.");
    // it starts the example's test (and the address drops ?auto=1 once it has: QA-387)
    const started = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/axor/runs"));
    await page.getByRole("button", { name: /test the example agent/ }).click();
    await started;
    await expect(page).toHaveURL(/#\/catch$/);
  });

  test("a coding workspace's empty Incidents offers no production example agent", async ({ page }) => {
    await page.route("**/v1/incidents**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ items: [], new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 0 },
                               needs_a_look: 0 }) }),
    );
    await page.addInitScript(() => {
      const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      Object.assign(data.state, { journey: "coding" });
      localStorage.setItem("axor-app", JSON.stringify(data));
    });
    await goHash(page, "evidence");
    await expect(page.getByTestId("evidence-empty")).toContainText("No incidents yet.");
    await expect(page.getByRole("button", { name: /test the example agent/ })).toHaveCount(0);
    await expect(page.getByTestId("evidence-empty")).not.toContainText("example agent");
  });

  test("the menu's count is what the page lists first (QA-040)", async ({ page, request }) => {
    // the tree example has a made-up answer and a refused send-out, both new:
    // the badge counted 2, the default view (refusals left out) listed 1
    expect((await request.post(`${BACKEND}/v1/demo/seed-tree-run`)).ok()).toBeTruthy();
    await setConnection(page, { mode: "adapter" });
    await askedForExamples(page);  // the example's incidents are listed once asked for
    await goHash(page, "evidence");
    const badge = page.getByTestId("incidents-count");
    const listed = page.getByTestId("evidence-list").locator(":scope > [data-kind]");
    await expect(listed.first()).toBeVisible();
    await expect(page.getByTestId("evidence-list").locator(':scope > [data-kind="refused"]').first()).toBeVisible();
    // the example's are listed, labelled, and not the menu's to count (QA-440)
    const own = await listed.filter({ hasNotText: "example data" }).count();
    if (own === 0) await expect(badge).toHaveCount(0);
    else await expect(badge).toHaveText(String(own));
  });

  test("the demo node's incidents are not the workspace's: listed only once an example was asked for", async ({ page, request }) => {
    // a guest session carried the demo node's refusal into an account that
    // connected nothing: "tried to send out text that came from outside ·
    // agent governed-…" greeted them as their own
    const hex = () => Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
    const demo = `governed-${hex()}`;
    const own = `e2e-own-${hex()}`;
    for (const node of [demo, own]) {
      const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`, { data: { run_id: `${node}-t1`, events: [{
        schema_version: "1.0", seq: 0, node_id: node, kind: "tool_call", ts: new Date().toISOString(),
        causal_root: null, gate: null, verdict: "deny",
        payload: { tool: "slack_post", args: { text: "EXTERNAL: rates" }, reason: "came from outside" } }] } });
      expect(r.ok()).toBeTruthy();
    }
    const asked: string[] = [];
    page.on("request", (q) => { if (q.url().includes("/v1/incidents?")) asked.push(q.url()); });
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "evidence");
    await openIncidentFilters(page);
    await page.getByTestId("incident-filters").getByRole("button", { name: "everything" }).click();
    await page.getByTestId("incident-status-switch").getByRole("button", { name: "All", exact: true }).click();
    // the agent picker lists every agent the feed holds
    const picker = page.getByTestId("incident-filters").getByLabel("agent");
    const option = picker.locator(`option[value="${demo}"]`);
    await expect(picker.locator(`option[value="${own}"]`)).toHaveCount(1);
    await expect(option).toHaveCount(0);
    expect(asked.every((u) => !u.includes("examples=1"))).toBeTruthy();

    // asked for an example: the demo's are listed (the flag goes on the request)
    await askedForExamples(page);
    await page.reload();
    await openIncidentFilters(page);
    await page.getByTestId("incident-filters").getByRole("button", { name: "everything" }).click();
    await page.getByTestId("incident-status-switch").getByRole("button", { name: "All", exact: true }).click();
    await expect(option).toHaveCount(1);
    expect(asked.some((u) => u.includes("examples=1"))).toBeTruthy();
  });

  test("a dangerous call let through is in the feed; settling it takes it off the new list", async ({ page, request }) => {
    expect((await request.post(`${BACKEND}/v1/demo/seed-prod-incident`)).ok()).toBeTruthy();
    await setConnection(page, { mode: "adapter" });
    await askedForExamples(page);  // the example's incidents are listed once asked for
    await goHash(page, "evidence");
    await openIncidentFilters(page);
    await page.getByTestId("incident-filters").getByRole("button", { name: /dangerous, let through/ }).click();
    // the example's own: other specs record its events as an agent's own run
    const drop = page.locator('[data-kind="dangerous"]').filter({ hasText: "DROP TABLE orders" })
      .filter({ hasText: "support-agent-prod · example data" });
    await expect(drop).toContainText("deleted or wiped something");
    await expect(drop).toContainText("agent support-agent-prod · example data");
    await drop.getByTestId("incident-status").click();
    await expect(drop).toHaveCount(0);
    // the card left the list: the page says what happened
    await expect(page.getByTestId("incident-settled")).toContainText("marked as handled. It is under Handled.");
    await page.getByTestId("incident-status-switch").getByRole("button", { name: "All", exact: true }).click();
    const again = drop;
    await expect(again.getByTestId("incident-status-text")).toHaveText("handled");
    await again.getByRole("button", { name: /Where it came from/ }).click();
    await expect(page).toHaveURL(/#\/explain\/ex_prod_drop\?seq=4/);
    // and back, for the next one
    await again.page().goBack();
    // back on Incidents: the handled one is under All, wherever the list opened
    await page.getByTestId("incident-status-switch").getByRole("button", { name: "All", exact: true }).click();
    await again.getByTestId("incident-reopen").click();
    await expect(again.getByTestId("incident-status")).toHaveText("Mark as handled");
  });
});
