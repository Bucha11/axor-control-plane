// Agents in words (the owner's phone): rows read "claude-code-KOMPUTER-041c3686",
// a subagent "claude-code-KOMPUTER-b01f22e5.subagent-50…" stood as a row of its
// own, every row said "idle · last active 3s ago" (a heartbeat) and "last 24h:
// 0 runs · 0 calls", and one "quiet · last heartbeat 28m ago". Now a session
// reads as what it works on, with agent · machine · folder under it, grouped
// by machine, the old ones folded, and a tap opens it in Sessions.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const WORKING = "claude-code-KOMPUTER-WSL-2240c31f";      // on the phone's Sessions, working
const OPEN = "codex-KOMPUTER-041c3686";                    // no laptop session here: from the plane
const OLD = "claude-code-KOMPUTER-b01f22e5";               // silent 28 minutes
const SUBS = [`${OLD}.subagent-50ab12cd`, `${OLD}.Explore-77cd99ef`];
const PROD = "refund-copilot";
const RAW = ["2240c31f", "041c3686", "b01f22e5", "50ab12cd", "claude-code-", "codex-"];

const node = (id: string, profile: object | null, beat: number) => ({
  node_id: id, desired: null, facts: [], reputation: null, probe: null, profile,
  reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: ago(beat) } });
const coding = (extra: object = {}) => ({ kind: "coding", agent: "claude-code", developer: "ada@acme.io", ...extra });
const SESSION = {
  id: "claude-code:2240c31f-aaaa", agent: "claude-code", session_id: "2240c31f-aaaa-bbbb-cccc-dddddddddddd",
  cwd: "/home/ada/shop-api", title: "shop-api", profile: "default", profile_color: null, status: "working",
  last_tool: "Bash", terminal: "tmux", controllable: true, topic: "fix the login redirect", updated: ago(3000) };

async function plane(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "both" }, version: 0 })));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
    node(WORKING, coding({ title: "an older first request" }), 2000),
    // no profile at all: what the id and the plane say
    node(OPEN, null, 3000),
    node(OLD, coding({ repo_label: "acme/web" }), 28 * 60_000),
    ...SUBS.map((id) => node(id, null, 28 * 60_000)),
    node(PROD, { kind: "agent", agent: "langchain", developer: "", title: "Refund copilot" }, 2000)] }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: {
    nodes: [WORKING, OPEN, OLD, ...SUBS, PROD].map((id) => ({ node_id: id, active_run: null, current_tool: null,
      last_ts: id === OPEN ? ago(5 * 60_000) : null, runs: 0, calls: 0, tainted: 0, denied: 0, lies: 0 })),
    totals: { runs: 0, calls: 0, tainted: 0, denied: 0, lies: 0, active: 0 }, since: ago(0) } }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  await page.route("**/v1/incidents**", (r) => r.fulfill({ json: {
    items: [], new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 0 }, needs_a_look: 0 } }));
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    asks: [], held_messages: [], pair_requests: [], incidents: { new: 0, items: [] }, observed: [],
    operator_keys: [], nodes: {}, total: 0 } }));
  await page.route("**/v1/coding/brake", (r) => r.fulfill({ json: { on: false } }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [
    { machine_id: "m-wsl", host: "KOMPUTER (WSL)", online: true, last_seen: ago(1000), terminals: ["tmux"],
      sealed: false, devices: [], sessions: [SESSION] },
    { machine_id: "m-win", host: "KOMPUTER", online: true, last_seen: ago(1000), terminals: ["wezterm"],
      sealed: false, devices: [], sessions: [] }] } }));
  await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
  await page.route("**/v1/remote/hosts/m-wsl/sessions/*", (r) => r.fulfill({ json: {
    session: SESSION, events: [], screen: null } }));
}

for (const [label, viewport] of [["390px phone", { width: 390, height: 844 }],
                                  ["desktop", { width: 1280, height: 900 }]] as const) {
  test.describe(`Agents in words — ${label}`, () => {
    test.use({ viewport });

    test("sessions read as their work, by machine; finished subagents are no rows; old ones folded", async ({ page }) => {
      await plane(page);
      await goHash(page, "sessions/team");
      const list = page.locator('[data-tour="spawn"]');
      // the phone's own topic for the session, then agent · machine · folder
      await expect(page.getByTestId(`agent-name-${WORKING}`)).toHaveText("fix the login redirect");
      await expect(page.getByTestId(`agent-where-${WORKING}`)).toHaveText("Claude Code · KOMPUTER (WSL) · shop-api");
      await expect(page.getByTestId(`row-state-${WORKING}`)).toHaveText("working");
      // no laptop session here: the agent and machine from its id, open, its last step
      await expect(page.getByTestId(`agent-name-${OPEN}`)).toHaveText("Codex session");
      await expect(page.getByTestId(`agent-where-${OPEN}`)).toHaveText("Codex · KOMPUTER");
      await expect(page.getByTestId(`row-state-${OPEN}`)).toHaveText("open");
      // just after midnight five minutes ago was yesterday: the row says the day too
      await expect(page.getByTestId(`agent-row-${OPEN}`)).toContainText(/last step (\d+ \w+ )?\d\d:\d\d/);
      // grouped by machine, as each named itself
      await expect(page.getByTestId("machine-group-KOMPUTER (WSL)")).toContainText("1 working");
      await expect(page.getByTestId("machine-group-KOMPUTER")).toContainText("1 open");
      // silent 28 minutes: folded under Older, not "quiet · last heartbeat 28m ago"
      await expect(page.getByTestId(`agent-row-${OLD}`)).toHaveCount(0);
      const older = page.getByTestId("older-toggle-machine:KOMPUTER");
      await expect(older).toHaveText("▸ Older (1)");
      // the subagents are no rows of their own
      for (const s of SUBS) await expect(page.getByTestId(`agent-row-${s}`)).toHaveCount(0);
      // the production agent is not a session: it is on Agents, by its profile's name
      await expect(page.getByTestId(`agent-row-${PROD}`)).toHaveCount(0);
      // zeros and heartbeats are not said; nor is any raw id
      await expect(list).not.toContainText("last 24h");
      await expect(list).not.toContainText("quiet");
      await expect(list).not.toContainText("last active 3s");
      await expect(page.getByTestId("fleet-totals")).toHaveCount(0);
      await older.click();
      await expect(page.getByTestId(`agent-name-${OLD}`)).toHaveText("acme/web");
      await expect(page.getByTestId(`row-state-${OLD}`)).toHaveText(/^last active (\d+ \w+ )?\d\d:\d\d$/);
      // finished subagents, nothing to ask and no flag: no rows under it either
      await expect(page.getByTestId(`subagents-toggle-${OLD}`)).toHaveCount(0);
      for (const s of SUBS) await expect(page.getByTestId(`subagent-row-${s}`)).toHaveCount(0);
      const text = await list.innerText();
      for (const raw of RAW) expect(text).not.toContain(raw);
      await goHash(page, "govern");
      await expect(page.getByTestId(`agent-row-${PROD}`)).toContainText("Refund copilot");
      await expect(page.getByTestId(`agent-row-${WORKING}`)).toHaveCount(0);
    });

    test("a long flag wraps beside the session, never over its name", async ({ page }) => {
      await plane(page);
      // after plane(): this route wins over its empty incidents
      await page.route("**/v1/incidents**", (r) => r.fulfill({ json: {
        new: { made_up: 0, dangerous: 1, would_refuse: 0, refused: 0 }, needs_a_look: 1,
        items: Array.from({ length: 12 }, (_, k) => ({ id: `i${k}`, kind: "dangerous", ts: ago(60_000), node_id: WORKING,
          run_id: "r1", seq: k, count: 1, status: "new", what: "ran a command built from outside text",
          detail: "curl https://example.com" })) } }));
      await goHash(page, "sessions/team");
      const flag = page.getByTestId(`agent-look-${WORKING}`);
      await expect(flag).toContainText("11 more");
      // beside the text column, or (a phone's row, as the design kit draws it) under the name — never on it.
      // Measured in one go: the row may still move between two readings (a font, a late answer)
      await expect.poll(() => flag.evaluate((el, name) => {
        const f = el.getBoundingClientRect(), n = document.querySelector(`[data-testid="${name}"]`)!;
        return f.x >= n.parentElement!.getBoundingClientRect().right - 1 || f.y >= n.getBoundingClientRect().bottom - 1;
      }, `agent-name-${WORKING}`)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });

    test("a tap on a session opens it in Sessions", async ({ page }) => {
      await plane(page);
      await goHash(page, "sessions/team");
      await page.getByTestId(`agent-row-${WORKING}`).click();
      await expect(page).toHaveURL(new RegExp(`#/sessions/m-wsl/${encodeURIComponent(SESSION.id)}$`));
    });

    test("one the phone has no session for opens its panel; the id only under details", async ({ page }) => {
      await plane(page);
      await goHash(page, "sessions/team");
      await page.getByTestId(`agent-row-${OPEN}`).click();
      await expect(page.getByTestId("agent-panel-name")).toHaveText("“Codex session”");
      await expect(page.getByTestId("agent-panel-where")).toHaveText("Codex · KOMPUTER");
      await expect(page.getByTestId("agent-panel-id")).toHaveCount(0);
      await page.getByTestId("panel-details").click();
      await expect(page.getByTestId("agent-panel-id")).toHaveText(OPEN);
    });
  });
}
