// Launch clarity, on a 390px phone: the counts of what needs you agree
// everywhere; New session with no laptop online has a way out; the launch
// screens say which rules the agent runs under without going to Policy.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const now = () => new Date().toISOString();
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

test.describe("with only the example, header, chips and Inbox say the same thing", () => {
  const node = (id: string) => ({
    node_id: id, example: true, example_hidden: false, desired: null, facts: [], reputation: null, probe: null,
    profile: null, reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: now() } });

  async function plane(page: Page): Promise<void> {
    await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
      state: { connection: { mode: "adapter", tools: [], testBench: false } }, version: 0 })));
    await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [node("tree-orch"), node("tree-writer")] }));
    // the example made something up (needs you) and is running: the fleet's
    // totals count it, as the plane's do before work starts
    await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: {
      nodes: [
        { node_id: "tree-orch", active_run: null, current_tool: null, last_ts: now(), runs: 1, calls: 3,
          tainted: 0, denied: 0, lies: 1 },
        { node_id: "tree-writer", active_run: "r-ex", current_tool: "write", last_ts: now(), runs: 1, calls: 2,
          tainted: 0, denied: 0, lies: 0 }],
      totals: { runs: 2, calls: 5, tainted: 0, denied: 0, lies: 1, active: 1 }, since: now() } }));
    await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
    await page.route("**/v1/incidents**", (r) => r.fulfill({ json: {
      items: [], new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 0 }, needs_a_look: 0 } }));
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
      held_messages: [], pair_requests: [], incidents: { new: 0, items: [] }, operator_keys: [], observed: [],
      total: 0 } }));
  }

  test("nothing needs you, and the chips say they count the example", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    const calm = page.getByTestId("agents-calm");
    await expect(calm).toContainText("nothing needs you");
    // the example's running agent is not "1 running" of yours
    await expect(calm).not.toContainText("running");
    await expect(page.getByTestId("needs-you")).toHaveCount(0);
    const chips = page.getByTestId("status-chips");
    await expect(chips.getByRole("button", { name: /^example needs you\s*1$/i })).toBeVisible();
    await expect(chips.getByRole("button", { name: /^example running\s*1$/i })).toBeVisible();
    // never a bare "needs you 1" beside "nothing needs you"
    await expect(chips.getByRole("button", { name: /^needs you/i })).toHaveCount(0);
    await expect(chips.getByRole("button", { name: /^running/i })).toHaveCount(0);
    await goHash(page, "inbox");
    await expect(page.getByTestId("inbox-empty")).toHaveText("Nothing waits for you");
  });
});

const hostRow = (id: string, name: string, online: boolean, lastSeen: string) => ({
  machine_id: id, host: name, online, last_seen: lastSeen, terminals: [], sealed: true, devices: [], sessions: [] });
const machineRow = (id: string, name: string, online: boolean, lastSeen: string, platform: string,
                    extra: object = {}) => ({
  machine_id: id, host: name, repo_label: "acme/api", agents: ["claude-code"], yours: true, online,
  last_seen: lastSeen, jobs: ["tree_run"], repos: [{ path: "/home/ada/api", label: "acme/api", skills: [] }],
  platform, capabilities: ["remote_sessions"], ...extra });

async function sessionsPlane(page: Page, hosts: unknown[], machines: unknown[]): Promise<void> {
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts } }));
  await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
}

test.describe("New session with no laptop online is no dead end", () => {
  test("a laptop seen before: when, and the command that starts Axor on it", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await sessionsPlane(page, [hostRow("h-lap", "ada-laptop", false, ago(12))],
      [machineRow("h-lap", "ada-laptop", false, ago(12), "linux")]);
    await goHash(page, "sessions/new");
    await expect(page.getByTestId("new-session-last-seen"))
      .toContainText("ada-laptop was last seen 12 min ago — wake it, or start Axor on it");
    await expect(page.getByTestId("new-session-start-cmd")).toHaveText("systemctl --user start axor-wrap");
    await page.getByTestId("new-session-offline").getByRole("button", { name: "copy" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("systemctl --user start axor-wrap");
    // no laptop that runs trees is on: no tree run offered
    await expect(page.getByTestId("new-session-tree")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("a machine with no time of its own is not '20799 days ago', nor picked over one seen", async ({ page }) => {
    await sessionsPlane(page, [hostRow("h-win", "WIN-DESK", false, ago(30))], [
      machineRow("h-win", "WIN-DESK", false, ago(30), "windows"),
      machineRow("h-wsl", "WIN-DESK (WSL)", false, null as unknown as string, "linux")]);
    await goHash(page, "sessions/new");
    await expect(page.getByTestId("new-session-last-seen")).toContainText("WIN-DESK was last seen 30 min ago");
  });

  test("a Windows laptop: its scheduled task", async ({ page }) => {
    await sessionsPlane(page, [hostRow("h-win", "WIN-DESK", false, ago(30))], [
      machineRow("h-win", "WIN-DESK", false, ago(30), "windows"),
      machineRow("h-box", "devbox", true, now(), "linux", { capabilities: [] })]);
    await goHash(page, "sessions/new");
    await expect(page.getByTestId("new-session-last-seen")).toContainText("WIN-DESK was last seen 30 min ago");
    await expect(page.getByTestId("new-session-start-cmd")).toHaveText("schtasks /Run /TN axor-wrap");
  });

  test("never connected: Connect a laptop, or Pair a phone", async ({ page }) => {
    await sessionsPlane(page, [], []);
    await goHash(page, "sessions/new");
    const offline = page.getByTestId("new-session-offline");
    await expect(offline).toContainText("No laptop connected yet");
    await expect(page.getByTestId("new-session-pair-phone")).toBeVisible();
    await expect(page.getByTestId("new-session-tree")).toHaveCount(0);
    // nothing to copy on a phone
    await expect(page.locator("pre:visible")).toHaveCount(0);
    await page.getByTestId("new-session-connect").click();
    await expect(page).toHaveURL(/#\/connect/);
    await goHash(page, "sessions/new");
    await page.getByTestId("new-session-pair-phone").click();
    await expect(page).toHaveURL(/#\/sessions\/pair-phone/);
  });
});

test.describe("the launch screens say the rules the agent runs under", () => {
  const rules = (over: object = {}) => ({
    set: true, allow: ["persistence", "privilege"], mode: "enforce", by: "ada", ts: now(), exceptions: [],
    trusted_sources: [], version: 3,
    catalog: ["download_and_run", "agent_config", "secrets", "sends_out", "persistence", "writes_outside",
      "destructive", "privilege", "skill_scripts"].map((id) => ({ id, what: id, why: "", fixed: id === "agent_config" })),
    signed: { seq: 2, current: true, operator: "op", ts: now() }, ...over });

  test("New session: refuses secrets, sending out, force-push… · signed — a tap opens Policy", async ({ page }) => {
    await sessionsPlane(page, [hostRow("h-lap", "ada-laptop", true, now())],
      [machineRow("h-lap", "ada-laptop", true, now(), "linux")]);
    await page.route("**/v1/coding/rules", (r) => r.fulfill({ json: rules() }));
    await goHash(page, "sessions/new");
    const line = page.getByTestId("new-session-rules");
    await expect(line).toContainText("under your team's rules: refuses secrets, sending out, force-push… · signed");
    await line.click();
    await expect(page).toHaveURL(/#\/policy/);
  });

  test("New tree run (Agents, both kinds): not signed, and where its attempts work", async ({ page }) => {
    // a coding menu starts a tree from New session, by its recipe; Agents keeps the builder
    await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
      state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "both" }, version: 0 })));
    let worktrees = true;
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
      machineRow("h-lap", "ada-laptop", true, now(), "linux",
        { capabilities: worktrees ? ["remote_sessions", "tree_worktrees"] : ["remote_sessions"] })] } }));
    await page.route("**/v1/coding/rules", (r) => r.fulfill({ json: rules({ signed: { seq: 0, current: false } }) }));
    await goHash(page, "govern?build=1");
    const line = page.getByTestId("tree-rules");
    await expect(line).toContainText("refuses secrets, sending out, force-push… · not signed · each attempt in its own worktree");
    // an axor-wrap without worktrees: said as it is
    worktrees = false;
    await page.reload();
    await expect(page.getByTestId("tree-rules")).toContainText("· all nodes in one folder");
    await page.getByTestId("tree-rules").click();
    await expect(page).toHaveURL(/#\/policy/);
  });
});
