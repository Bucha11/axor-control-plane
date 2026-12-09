// Swarm runs and their route of gates (docs/ui-swarm-route-v0.1.md). The plane
// does not run swarms yet: the screens show example runs and say so.
import { expect, test, type Page } from "@playwright/test";
import { setConnection } from "./helpers";

async function prep(page: Page) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const d = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    d.state.journey = "both"; d.state.lookedAround = true;
    localStorage.setItem("axor-app", JSON.stringify(d));
  });
}

test.describe("swarm run", () => {
  test("a healthy route is a row of dots: no problem line, nothing needs you", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/swarm-login-timeout");
    await expect(page.getByTestId("swarm-example-note")).toBeVisible();
    await expect(page.getByTestId("gate-repro")).toHaveAttribute("data-state", "passed");
    await expect(page.getByTestId("gate-fix")).toHaveAttribute("data-state", "current");
    await expect(page.getByTestId("gate-review")).toHaveAttribute("data-state", "ahead");
    await expect(page.getByTestId("swarm-calm")).toHaveText("All is on course. Nothing needs you.");
    await expect(page.getByTestId("swarm-problem")).toHaveCount(0);
    // a dropped variant is one line with its reason
    await expect(page.getByTestId("variant-C")).toHaveAttribute("data-status", "dropped");
    await expect(page.getByTestId("variant-C")).toContainText("the test did not fail before the fix");
    // what a swarm adds to a node shows only where it differs from normal
    await page.getByTestId("variant-A").locator("button").first().click();
    await expect(page.getByTestId("variant-nodes-A")).toContainText("edits src/auth/session.py with edit-a1");
    await expect(page.getByTestId("variant-nodes-A")).toContainText("may act for 3 more min");
  });

  test("a claimed gate: the world says no, the line says so, what was done on its own is listed", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/swarm-payment-retry");
    await expect(page.getByTestId("gate-line-green")).toHaveText("An agent said the gate is passed. The check: not passed.");
    // a silent node is never shown stopped
    await expect(page.getByTestId("swarm-unconfirmed")).toContainText("edit-x2");
    await expect(page.getByTestId("swarm-unconfirmed")).toContainText("Not shown as stopped");
    await expect(page.getByTestId("swarm-intervened")).toBeVisible();
    // the worst problem first
    await page.getByTestId("swarm-problem").click();
    const card = page.getByTestId("gate-card");
    await expect(card.getByTestId("gate-state")).toHaveText("shared mistake");
    await page.getByTestId("gate-green").locator("button").click();
    await expect(card.getByTestId("gate-state")).toHaveText("not passed");
    await expect(card.getByTestId("gate-world")).toContainText("2 failed");
    await expect(card.getByTestId("gate-done")).toContainText("Rejected the leg, started attempt 2");
  });

  test("a shared mistake: answers by node, a clean copy beside, find the cause and cut", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/swarm-payment-retry?gate=fix");
    const card = page.getByTestId("gate-card");
    await expect(card.getByTestId("answer-plan-x").first()).toHaveAttribute("data-ok", "false");
    await expect(card.getByTestId("answer-clean")).toContainText("without this context: billing/retry.py");
    await card.getByTestId("find-cause").click();
    // the operator's own configuration cannot be cut
    await expect(card.getByTestId("piece-p3")).toBeDisabled();
    await card.getByTestId("piece-p1").check();
    await card.getByTestId("cut-pieces").click();
    await page.getByRole("textbox").last().fill("the plan named the wrong file");
    await page.keyboard.press("Enter");
    await expect(card.getByTestId("cause-cut")).toContainText("Cut 1 piece");
    await expect(page.getByTestId("swarm-done")).toContainText("because: the plan named the wrong file");
  });

  test("the report shows what dropped work and the checks cost; the comparison says too little data", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/swarm-csv-export/report");
    await expect(page.getByTestId("report-outcome")).toContainText("Reached the last gate");
    await expect(page.getByTestId("report-check-cost")).toContainText("7k");
    await page.getByTestId("report-compare").click();
    await expect(page.getByTestId("compare-too-few")).toContainText("Too little data for a conclusion");
    await expect(page.getByTestId("compare-verdict")).toHaveCount(0);
    await expect(page.getByTestId("compare-route")).toContainText("Swarm with a route");
  });
});

test.describe("route builder", () => {
  test("a template: a gate that holds before the start is flagged; a gate with no world check cannot be saved", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/new");
    await expect(page.getByTestId("start-swarm")).toBeDisabled();
    await page.getByTestId("check-route").click();
    await expect(page.getByTestId("builder-problem-green")).toHaveText("This gate measures nothing: it already holds before the start.");
    // a warning does not block; the summary shows the route's hash
    await page.getByTestId("start-swarm").click();
    await expect(page.getByTestId("start-summary")).toContainText("5 gates · 5 questions");
    await expect(page.getByTestId("start-summary")).toContainText("route:");
    // a gate without a world check is an error
    const repro = page.getByTestId("builder-gate-repro");
    await repro.getByLabel("remove check").click();
    await expect(page.getByTestId("builder-problem-repro")).toContainText("A gate must check something in the world");
    await expect(page.getByTestId("start-swarm")).toBeDisabled();
  });

  test("the lead's draft: each gate is accepted by hand, and it comes with no questions", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/new");
    await page.getByTestId("source-lead").click();
    await expect(page.getByTestId("lead-note")).toContainText("never sees the questions");
    await page.getByTestId("check-route").click();
    await expect(page.getByTestId("start-swarm")).toBeDisabled();
    for (const id of ["repro", "test", "fix", "green", "review"]) await page.getByTestId(`accept-${id}`).click();
    await expect(page.getByTestId("start-swarm")).toBeEnabled();
  });

  test("a question that the task shows is refused", async ({ page }) => {
    await prep(page);
    await page.goto("/#/govern/swarm/new");
    await page.getByTestId("builder-task").fill("Login times out. Which file times out the login?");
    await page.getByTestId("check-route").click();
    await expect(page.getByTestId("builder-problem-repro")).toContainText("the agents can see it");
  });

  test("a phone starts from a template and edits no gates", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prep(page);
    await page.goto("/#/govern/swarm/new");
    await expect(page.getByTestId("builder-phone")).toContainText("Gates are edited on a large screen");
    await expect(page.getByTestId("route-builder")).toHaveCount(0);
  });
});

test("the Inbox: a swarm's decisions show once an example was opened; the lead's proposal says it read outside content", async ({ page }) => {
  await prep(page);
  await page.goto("/#/inbox");
  await expect(page.getByTestId("inbox")).toBeVisible();
  await expect(page.getByTestId("inbox-swarms")).toHaveCount(0);
  await page.goto("/#/govern/swarm/swarm-payment-retry");
  await expect(page.getByTestId("swarm-route")).toBeVisible();
  await page.goto("/#/inbox");
  const route = page.getByTestId("swarm-ask-route_change");
  await expect(route.getByTestId("swarm-ask-outside")).toBeVisible();
  await route.getByRole("button", { name: "Decline" }).click();
  await expect(route).toHaveCount(0);
  await expect(page.getByTestId("swarm-ask-shared_wrong")).toBeVisible();
});

test("a phone: the route top to bottom, the problem under its gate", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await prep(page);
  await page.goto("/#/govern/swarm/swarm-payment-retry");
  await expect(page.getByTestId("gate-line-fix")).toContainText("it came from node plan-x");
  await expect(page.getByTestId("swarm-change-route")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
