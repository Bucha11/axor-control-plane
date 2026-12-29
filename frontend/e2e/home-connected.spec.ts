// The logo and the first screen for someone already set up. Signed in, with the
// workspace's agents connected, Home is their work (tabs/HomeConnected) and the
// marketing Home never asks them to "Connect your coding agents" again.
// Nothing connected yet: the onboarding stays. Signed out: the landing page is
// as it was.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection, type Mode } from "./helpers";

const CTA = "Connect your coding agents";

async function as(page: Page, opts: { mode: Mode; signedIn: boolean; workStarted: boolean }): Promise<void> {
  await setConnection(page, { mode: opts.mode });
  await page.route("**/v1/workspace", (r) =>
    r.fulfill({ json: { journey: "coding", work_started: opts.workStarted } }));
  if (!opts.signedIn) return;
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
    memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "coding" }] } }));
}

test.describe("home for someone already set up — phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("signed in, a machine connected: the logo opens Home, their work, no pitch", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: false });
    await goHash(page, "govern");
    await expect(page.getByTestId("bottom-bar")).toBeVisible();
    await page.locator(".app-logo").click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByTestId("bar-home")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("home-connected")).toBeVisible();
    await expect(page.getByText(CTA)).toHaveCount(0);
    await expect(page.getByTestId("first-visit")).toHaveCount(0);
  });

  test("signed in, a machine connected: no address opens on Home", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: false });
    await page.goto("/");
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByTestId("home-connected")).toBeVisible();
  });

  test("signed in, nothing connected: the onboarding still shows", async ({ page }) => {
    await as(page, { mode: "none", signedIn: true, workStarted: false });
    await goHash(page, "home");
    await expect(page.getByTestId("first-visit")).toBeVisible();
    await expect(page.getByTestId("home-connect-coding")).toContainText(CTA);
    await expect(page).toHaveURL(/#\/home$/);
  });

  test("signed out: the logo still opens the landing page, unchanged", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: false, workStarted: false });
    await goHash(page, "govern");
    await page.locator(".app-logo").click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByTestId("first-visit")).toBeVisible();
    await expect(page.getByTestId("home-back")).toContainText("Your agents are connected.");
    await expect(page.getByTestId("home-connect-coding")).toContainText(CTA);
  });
});

test.describe("home for someone already set up — desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("signed in, the workspace's agents reporting: the sidebar logo opens Home, no pitch", async ({ page }) => {
    // a new browser: nothing connected here, but the workspace's agents report
    await as(page, { mode: "none", signedIn: true, workStarted: true });
    await goHash(page, "govern");
    await page.getByTestId("sidebar").getByRole("button").first().click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByTestId("home-connected")).toBeVisible();
    await expect(page.getByText(CTA)).toHaveCount(0);
  });
});

test.describe("home: my work, shared work, what waits — and nobody else's", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("Production lists the agent heard from last first, not the ones left from before", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.route("**/v1/workspace", (r) => r.fulfill({ json: { journey: "both", work_started: true } }));
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      d.state.journey = "both";
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    const node = (id: string, ts: string) => ({ node_id: id, desired: null, facts: [], profile: { kind: "agent", agent: id, title: id },
      reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: ts } });
    await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
      node("old-one", "2026-12-01T10:00:00Z"), node("old-two", "2026-12-02T10:00:00Z"),
      node("old-three", "2026-12-03T10:00:00Z"), node("on-call", "2026-12-28T10:00:00Z")] }));
    await goHash(page, "home");
    const rows = page.getByTestId("home-my-agents").getByTestId("home-agent");
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText("on-call");
    await expect(rows.nth(1)).toContainText("old-three");
  });

  test("Production lists production agents: no coding session that never said what it is, no node of axor-core's own", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.route("**/v1/workspace", (r) => r.fulfill({ json: { journey: "both", work_started: true } }));
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      d.state.journey = "both";
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    const node = (id: string, profile?: Record<string, unknown>) => ({ node_id: id, desired: null, facts: [],
      reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: "2026-12-15T10:00:00Z" },
      ...(profile ? { profile } : {}) });
    await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
      node("refund-bot", { kind: "agent", agent: "refund-bot", title: "Refund bot" }),
      node("claude-code-KOMPUTER-041c3686"), node("node_b78ae2474908"), node("recipe-draft.claude-code.8cea4a1b")] }));
    await goHash(page, "home");
    const prod = page.getByTestId("home-my-agents");
    await expect(prod.getByTestId("home-agent")).toHaveCount(1);
    await expect(prod.getByTestId("home-agent")).toContainText("Refund bot");
    // a tap opens that agent's own page, not the whole fleet
    await prod.getByTestId("home-agent").click();
    await expect(page).toHaveURL(/#\/govern\/refund-bot$/);
    // on a phone that page is the agent's alone: no fleet list scrolled to under it
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("agent-panel")).toBeVisible();
    await expect(page.getByTestId("agents-header")).toBeHidden();
    await page.getByTestId("agent-panel-close").click();
    await expect(page.getByTestId("agents-header")).toBeVisible();
  });

  test("pair sessions and my runner jobs are shared work; a teammate's job is not on Home", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.route("**/v1/pair", (r) => r.fulfill({ json: { pairs: [{ token: "tok1", node_id: "claude-code-mac-1234abcd",
      created_by: "bob@acme.io", created_ts: "2026-12-15T10:00:00Z", expires_ts: "2026-12-15T18:00:00Z", outside: false,
      guests: [], invited: ["ada@acme.io"], title: "File upload service", agent: "claude-code", developer: "bob@acme.io" },
      // the product's example ("Show an example"): nobody's shared work
      { token: "tok-ex", node_id: "claude-code-example-3f9a21c0", created_by: "ada@acme.io", created_ts: "2026-12-15T10:00:00Z",
        expires_ts: "2026-12-15T18:00:00Z", outside: false, guests: [], invited: [], title: "", agent: "claude-code",
        developer: "dev-example-ada", example: true }] } }));
    const job = (id: string, by: string, current: string) => ({ job_id: id, machine_id: "runner-1", created_by: by,
      kind: "tree", spec: {}, state: "running", cancel_requested: false, lease_until: null,
      progress: { current }, eval_id: null, error: "", created_ts: "2026-12-15T10:00:00Z", updated_ts: "2026-12-15T10:05:00Z" });
    await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [
      job("j1", "ada@acme.io", "API documentation"), job("j2", "carol@acme.io", "Carol's private refactor")] } }));
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "runner-1", host: "ci-box",
      repo_label: "", agents: [], last_seen: "2026-12-15T10:00:00Z", online: true, yours: false, team: true, usable: true }] } }));
    await goHash(page, "home");
    const shared = page.getByTestId("home-shared-work");
    await expect(shared.getByTestId("home-shared-pair")).toHaveCount(1);
    await expect(shared.getByTestId("home-shared-pair")).toContainText("File upload service");
    await expect(shared.getByTestId("home-shared-pair").getByTestId("visibility-collaborative")).toBeVisible();
    await expect(shared.getByTestId("home-shared-job")).toHaveCount(1);
    await expect(shared.getByTestId("home-shared-job")).toContainText("API documentation");
    await expect(shared.getByTestId("home-shared-job")).toContainText("Team runner · ci-box");
    await expect(page.getByTestId("home-connected")).not.toContainText("Carol's private refactor");
  });

  test("a run on your own machine is your work, not shared — though its id looks like a runner's; a finished one is not on Home, but a tree run of the last day is, to open its result", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      d.state.journey = "coding";
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    const job = (id: string, state: string, current: string) => ({ job_id: id, machine_id: "h-f68bc0017e7fbb3a",
      created_by: "ada@acme.io", kind: "tree", spec: {}, state, cancel_requested: false, lease_until: null,
      progress: { current }, eval_id: null, error: "", created_ts: "2026-12-15T10:00:00Z", updated_ts: "2026-12-15T10:05:00Z" });
    await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [
      job("j1", "running", "full · document-config"), job("j2", "cancelled", "setup_health"),
      job("j3", "failed", "tree_run"), job("j4", "done", "full · setup-from-readme"),
      { ...job("j5", "done", "3 attempts, keep the best"), progress: { current: "3 attempts, keep the best", tree_run: "tree-j5" },
        updated_ts: new Date(Date.now() - 3600_000).toISOString() }] } }));
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "h-f68bc0017e7fbb3a",
      host: "komputer", repo_label: "", agents: [], last_seen: "2026-12-15T10:00:00Z", online: true, yours: true,
      team: false, usable: true }] } }));
    await goHash(page, "home");
    await expect(page.getByTestId("home-my-work").getByTestId("home-my-job")).toHaveCount(2);
    const done = page.getByTestId("home-my-work").getByTestId("home-my-job").filter({ hasText: "3 attempts" });
    await expect(done).toContainText("Completed");
    await expect(page.getByTestId("home-my-work").getByTestId("home-my-job").first()).toContainText("full · document-config");
    await expect(page.getByTestId("home-my-work").getByTestId("home-my-job").first()).toContainText("Your machine · komputer");
    await expect(page.getByTestId("home-my-job").first().getByTestId("visibility-private")).toBeVisible();
    await expect(page.getByTestId("home-shared-work").getByTestId("home-shared-job")).toHaveCount(0);
    await expect(page.getByTestId("home-team-runners")).toContainText("None set up yet");
    // the finished tree run opens its page, where its result is
    await done.click();
    await expect(page).toHaveURL(/#\/govern\/tree\/tree-j5$/);
  });

  test("team runners: any member sees the ones they may use, online of all; a teammate's own machine is not one", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    // a member, not an admin: the runners' admin list is not theirs to read
    await page.route("**/v1/runners", (r) => r.fulfill({ status: 403, json: { detail: "admins only" } }));
    const m = (id: string, o: { team: boolean; usable: boolean; online: boolean; yours?: boolean }) => ({
      machine_id: id, host: id, repo_label: "", agents: [], last_seen: "2026-12-15T10:00:00Z", yours: false, ...o });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
      m("r1", { team: true, usable: true, online: true }), m("r2", { team: true, usable: true, online: false }),
      m("r3", { team: true, usable: false, online: true }), m("bobs-laptop", { team: false, usable: false, online: true })] } }));
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      d.state.journey = "coding";
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    await goHash(page, "home");
    await expect(page.getByTestId("home-team-runners")).toContainText("1 of 2 available");
  });

  test("both: the ways to a runner and to a pair session, as on coding's; no Governance block, it is on the menu", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.route("**/v1/workspace", (r) => r.fulfill({ json: { journey: "both", work_started: true } }));
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      d.state.journey = "both";
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "r1", host: "r1",
      repo_label: "", agents: [], last_seen: "2026-12-15T10:00:00Z", yours: false, team: true, usable: true, online: true }] } }));
    await goHash(page, "home");
    await expect(page.getByRole("heading", { name: "Home · Both" })).toBeVisible();
    await expect(page.getByTestId("home-governance")).toHaveCount(0);
    await expect(page.getByTestId("home-team-runners")).toContainText("1 of 1 available");
    await page.getByTestId("home-pair-coding").click();
    await expect(page).toHaveURL(/#\/pair$/);
  });

  test("what waits: the first three and the way to the Inbox; nothing waiting, no block", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    const ask = (id: number) => ({ id, node_id: "n", title: `push ${id}`, agent: "claude-code", detail: "", rule: "sends_out",
      rule_what: "sends data out", sources: [], ts: "2026-12-15T10:00:00Z" });
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: { asks: [ask(1), ask(2), ask(3), ask(4)], held_messages: [],
      pair_requests: [], incidents: { new: 0, items: [] }, operator_keys: [], nodes: {}, waiting: 4, total: 4 } }));
    await goHash(page, "home");
    const needs = page.getByTestId("home-needs-input");
    await expect(needs.getByTestId("home-needs-row")).toHaveCount(3);
    await needs.getByTestId("home-open-inbox").click();
    await expect(page).toHaveURL(/#\/inbox$/);
  });

  test("nothing waiting: no Needs your input", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: true });
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: { asks: [], held_messages: [], pair_requests: [],
      incidents: { new: 0, items: [] }, operator_keys: [], nodes: {}, waiting: 0, total: 0 } }));
    await goHash(page, "home");
    await expect(page.getByTestId("home-my-work")).toBeVisible();
    await expect(page.getByTestId("home-needs-input")).toHaveCount(0);
  });
});
