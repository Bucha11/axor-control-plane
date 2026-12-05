// Agents on a phone: one thing that needs you first, the rest folded. The
// owner's screen was a banner, a row of zero-count chips with a sentence under
// them, two lines of 24h figures, a developer card of chips and figures and an
// activity feed with no end — "no idea what is for what". The plane is
// answered here: one developer with seven sessions, one of which needs a look.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const DEV = "dev-calm@acme.io";
const SESSIONS = Array.from({ length: 7 }, (_, i) => `claude-code-calm-${i}`);
const NEEDS = SESSIONS[2];
const PROD = "prod-calm";
const SUB = `${NEEDS}.Explore-ab12cd34`;
const now = () => new Date().toISOString();
const node = (id: string, profile: object | null) => ({
  node_id: id, desired: null, facts: [], reputation: null, probe: null, profile,
  reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: now() },
});

async function plane(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "coding" }, version: 0 })));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
    ...SESSIONS.map((id, i) => node(id, { kind: "coding", agent: "claude-code", developer: DEV,
                                           title: i === 2 ? "fix the login redirect" : `task ${i}` })),
    node(SUB, { kind: "coding", agent: "claude-code", developer: DEV, parent: NEEDS, title: "Explore: find the redirect" }),
    node(PROD, null)] }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: {
    nodes: SESSIONS.map((id, i) => ({ node_id: id, active_run: null, current_tool: null, last_ts: now(),
      runs: 7, calls: i === 0 ? 594 - 6 * 1 : 1, tainted: i === 0 ? 354 : 0, denied: i === 0 ? 12 : 0, lies: 0 })),
    totals: { runs: 49, calls: 594, tainted: 354, denied: 12, lies: 0, active: 0 }, since: now() } }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  await page.route("**/v1/incidents**", (r) => r.fulfill({ json: {
    items: Array.from({ length: 133 }, (_, k) => ({
      id: `refused:${NEEDS}:${k}`, kind: "refused", ts: now(), node_id: NEEDS, run_id: "r-calm", seq: k,
      what: "ran a command built from outside text", detail: "", count: 1, status: "new" })),
    new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 133 }, needs_a_look: 133 } }));
  await page.route("**/v1/plane/activity", (r) => r.fulfill({ json: { events: Array.from({ length: 60 }, (_, k) => ({
    run_id: `r-calm-${k}`, node_id: SESSIONS[k % 7], kind: "tool_call",
    ts: new Date(Date.now() - k * 1000).toISOString(), verdict: null,
    payload: { tool: "Bash", tool_call_id: `c${k}`, args: { command: `echo step-${k}` } } })) } }));
  await page.route("**/v1/coding/brake", (r) => r.fulfill({ json: { on: false } }));
  // the Inbox's count of the same: the 133 refusals are one group, one card
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    held_messages: [], pair_requests: [], incidents: { new: 1, items: [] }, observed: [], operator_keys: [],
    nodes: { [NEEDS]: 1 }, total: 1 } }));
}

test.describe("Agents on a 390px phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("fits, and what needs you is the first thing — it opens the session", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const needs = page.getByTestId("needs-you");
    await expect(needs).toContainText("1 needs you");
    await expect(needs).toContainText("fix the login redirect");
    // first: above the chips, the figures and the developer card
    const top = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
    for (const below of ["status-chips", "fleet-totals", `developer-row-${DEV}`]) {
      expect(await top("needs-you")).toBeLessThan(await top(below));
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await needs.click();
    await expect(page.getByTestId("agent-panel").getByTestId("agent-panel-name")).toHaveText("“fix the login redirect”");
  });

  test("state chips: only the states that count something", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const chips = page.getByTestId("status-chips");
    await expect(chips.getByRole("button", { name: /^all/ })).toBeVisible();
    await expect(chips.getByRole("button", { name: /needs you/ })).toBeVisible();
    await expect(chips.getByRole("button", { name: /^idle/ })).toBeVisible();
    for (const zero of [/^running/, /^paused/, /^stopped/]) await expect(chips.getByRole("button", { name: zero })).toHaveCount(0);
    await expect(page.getByText("an agent that needs you is counted in its state too")).toHaveCount(0);
  });

  test("24h figures: one line, the rest under details", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const totals = page.getByTestId("fleet-totals");
    await expect(totals).toContainText("last 24h: 49 runs · 594 calls · 12 refused");
    await expect(page.getByText(/answers from outside text/)).toHaveCount(0);
    await page.getByTestId("totals-details").click();
    await expect(page.getByTestId("totals-more")).toContainText("354 answers from outside text");
    await expect(page.getByTestId("totals-more")).toContainText("1 production agent not shown");
  });

  test("the developer and the activity are folded; a tap unfolds them, and the fold is remembered", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const dev = page.getByTestId(`developer-row-${DEV}`);
    await expect(dev).toContainText("133 incidents");
    await expect(dev).not.toContainText("7 sessions");
    await expect(page.getByTestId(`agent-row-${SESSIONS[0]}`)).toHaveCount(0);
    const toggle = page.getByTestId(`developer-toggle-${DEV}`);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(dev).toContainText("7 sessions");
    await expect(page.getByTestId(`agent-row-${SESSIONS[0]}`)).toBeVisible();

    const feed = page.getByTestId("fleet-activity");
    await expect(feed.getByTestId("feed-row")).toHaveCount(0);
    await expect(feed.getByLabel("filter activity")).toHaveCount(0);
    const open = feed.getByTestId("activity-toggle");
    await expect(open).toContainText("594 calls");
    // the keyboard opens it too
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(feed.getByTestId("feed-row")).toHaveCount(20);
    await feed.getByTestId("feed-more").click();
    await expect(feed.getByTestId("feed-row")).toHaveCount(40);
    await expect(feed.getByLabel("filter activity")).toBeVisible();

    await page.reload();
    await expect(page.getByTestId(`agent-row-${SESSIONS[0]}`)).toBeVisible();
    await expect(page.getByTestId("fleet-activity").getByTestId("feed-row")).toHaveCount(20);
  });

  test("the incidents chip says what it is and opens them", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const chip = page.getByTestId(`developer-look-${DEV}`);
    // what it is, in words — not the latest incident's text and a bare "+132"
    await expect(chip).toHaveText("133 incidents →");
    await chip.click();
    await expect(page).toHaveURL(new RegExp(`#/evidence\\?agent=${NEEDS}`));
  });

  test("hold every agent is a small button in the header, and asks first", async ({ page }) => {
    await plane(page);
    let held = false;
    await page.route("**/v1/coding/brake", (r) => {
      if (r.request().method() !== "GET") held = true;
      return r.fulfill({ json: { on: false } });
    });
    await page.route("**/v1/license/entitlements", async (r) => {
      const body = await (await r.fetch()).json();
      await r.fulfill({ json: { ...body, free: false } });
    });
    await goHash(page, "govern");
    const hold = page.getByTestId("brake-pull");
    expect((await hold.boundingBox())!.width).toBeLessThan(120);
    const header = (await page.getByTestId("agents-header").boundingBox())!;
    const box = (await hold.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(header.y);
    expect(box.y + box.height).toBeLessThanOrEqual(header.y + header.height);
    await hold.click();
    const ask = page.getByTestId("ask");
    await expect(ask).toContainText("Hold every coding agent of the team?");
    await ask.getByRole("button", { name: "cancel" }).click();
    await expect(ask).toHaveCount(0);
    expect(held).toBe(false);
  });

  test("the panel: the session in words, its commands in one row, the rest folded", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    await page.getByTestId("needs-you").click();
    const panel = page.getByTestId("agent-panel");
    await expect(panel.getByTestId("agent-panel-name")).toHaveText("“fix the login redirect”");
    await expect(panel.getByTestId("agent-panel-state")).toHaveText("idle");
    // the raw id is under details, not the header
    await expect(panel.getByTestId("agent-panel-id")).toHaveCount(0);
    const bar = panel.getByTestId("command-bar");
    for (const name of [/^Pause$/, /^Stop$/, /^Say to agent$/]) await expect(bar.getByRole("button", { name })).toBeVisible();
    for (const id of ["panel-budget", "panel-messages", "panel-details"]) {
      await expect(panel.getByTestId(id)).toHaveAttribute("aria-expanded", "false");
    }
    await expect(panel.getByLabel("budget")).toHaveCount(0);
    await expect(panel.getByTestId("say-to-agent")).toHaveCount(0);
    await expect(panel).not.toContainText("commanded (desired)");
    await panel.getByTestId("panel-details").click();
    await expect(panel.getByTestId("agent-panel-id")).toHaveText(NEEDS);
    await bar.getByRole("button", { name: /^Say to agent$/ }).click();
    await expect(panel.getByTestId("say-to-agent")).toBeVisible();
  });

  test("a session's subagents are folded under it, and the panel names the session in words", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    await page.getByTestId(`developer-toggle-${DEV}`).click();
    await expect(page.getByTestId(`subagent-row-${SUB}`)).toHaveCount(0);
    const fold = page.getByTestId(`subagents-toggle-${NEEDS}`);
    await expect(fold).toHaveText("▸ 1 subagent");
    await fold.click();
    await page.getByTestId(`subagent-row-${SUB}`).click();
    await expect(page.getByTestId("agent-panel-parent")).toHaveText("subagent of “fix the login redirect” →");
    await expect(page.getByTestId("agent-panel")).not.toContainText(`${SUB} `);
  });

  test("coding sessions are a list, not a map: no graph toggle", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    await expect(page.getByTestId(`developer-row-${DEV}`)).toBeVisible();
    await expect(page.getByRole("button", { name: "graph", exact: true })).toHaveCount(0);
  });
});
