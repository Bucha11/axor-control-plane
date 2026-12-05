// Settings → runners: a GitHub repository connected to a team runner (runner
// plan B1). Picked from the repositories the runner reports — nothing typed;
// the plane makes the webhook's secret and the page shows it once with the
// payload URL and what to set on GitHub; a new secret is shown once again;
// the connection is removed. On a phone and on a desktop; the plane is
// stubbed on the wire.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const NOW = new Date().toISOString();
const SECRET = "5e".repeat(32);
const ROTATED = "a7".repeat(32);

async function signedIn(page: Page): Promise<void> {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "lead@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate"], accounts: true } }));
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "lead@acme.io" }, active_org: "org_1", role: "admin",
    memberships: [{ org_id: "org_1", role: "admin", name: "Acme", tier: "business" }] } }));
  await page.route("**/identity/v1/orgs/org_1/members", (r) => r.fulfill({ json: { members: [
    { user_id: "u1", email: "lead@acme.io", role: "admin", since: NOW }] } }));
}

// a closed <select>'s options are not "visible" on a phone: read their text instead
const options = (select: Locator) => select.locator("option").allTextContents();

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [name, viewport] of [["phone", { width: 390, height: 844 }],
                                ["desktop", { width: 1280, height: 860 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("a reported repository is connected, its secret shown once, rotated and removed", async ({ page }) => {
      type Hook = { hook_id: string; repo: string; path: string; url_path: string; url: string | null; by: string;
        created_ts: string; rotated_ts: string | null; last_ts: string | null; last_event: string | null };
      let hooks: Hook[] = [];
      const posted: string[] = [];
      const hook: Hook = { hook_id: "gh-0123456789abcdef0123456789abcdef", repo: "acme/api", path: "/srv/work/api",
        url_path: "/v1/hooks/github/gh-0123456789abcdef0123456789abcdef",
        url: "https://plane.acme.io/v1/hooks/github/gh-0123456789abcdef0123456789abcdef",
        by: "lead@acme.io", created_ts: NOW, rotated_ts: null, last_ts: null, last_event: null };
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
      await page.route("**/v1/runners", (r) => r.fulfill({ json: { admins: ["lead@acme.io"], runners: [
        { key_id: "ak_run1", created_ts: NOW, machines: [{ machine_id: "m-runner", host: "ci-box", platform: "linux",
          last_seen: NOW, online: true, responders: [], seal_key: null, secrets: {},
          repos: [{ path: "/srv/work/api", repo: "acme/api" }, { path: "/srv/work/web", repo: "acme/web" }],
          github: hooks }] }] } }));
      await page.route("**/v1/runners/machines/m-runner/github", async (r) => {
        posted.push(r.request().postData() ?? "");
        hooks = [hook];
        await r.fulfill({ status: 201, json: { ...hook, secret: SECRET } });
      });
      await page.route(`**/v1/runners/machines/m-runner/github/${hook.hook_id}/rotate`, async (r) => {
        hooks = [{ ...hook, rotated_ts: NOW }];
        await r.fulfill({ json: { ...hooks[0], secret: ROTATED } });
      });
      await page.route(`**/v1/runners/machines/m-runner/github/${hook.hook_id}`, async (r) => {
        hooks = [];
        await r.fulfill({ json: { hook_id: hook.hook_id, removed: true } });
      });
      await goHash(page, "settings?tab=runners");
      const box = page.getByTestId("runner-github");
      await expect(page.getByTestId("runner-github-none")).toHaveText("no repository connected");
      // picked from what the runner reports: no field to type a repository into
      await expect(box.locator("input")).toHaveCount(0);
      const pick = page.getByTestId("runner-github-connect");
      await expect.poll(() => options(pick)).toEqual(["+ Connect a repository…", "acme/api", "acme/web"]);
      await fits(page, viewport.width);

      await pick.selectOption("/srv/work/api");
      await expect.poll(() => posted).toEqual([JSON.stringify({ path: "/srv/work/api" })]);
      const steps = page.getByTestId("runner-github-setup");
      await expect(steps).toBeVisible();
      await expect(page.getByTestId("runner-github-url")).toHaveText(hook.url!);
      await expect(page.getByTestId("runner-github-secret")).toHaveText(SECRET);
      await expect(steps).toContainText("application/json");
      await expect(steps).toContainText("shown once");
      await expect(page.getByTestId("runner-github-events"))
        .toHaveText("Issues, Issue comments, Pull request review comments");
      await expect(page.getByTestId("runner-github-hooks"))
        .toHaveAttribute("href", "https://github.com/acme/api/settings/hooks/new");
      await expect(steps).toContainText("owner, members and collaborators");
      await fits(page, viewport.width);

      // Done: the secret is gone from the page, and the list never carries it
      await page.getByTestId("runner-github-done").click();
      await expect(steps).toHaveCount(0);
      await expect(page.getByTestId("runner-github-repo")).toContainText("acme/api");
      await expect(page.getByTestId("runner-github-last")).toHaveText("no delivery yet");
      expect(await page.content()).not.toContain(SECRET);
      // the one left to connect
      await expect.poll(() => options(pick)).toEqual(["+ Connect a repository…", "acme/web"]);
      await page.reload();
      await expect(page.getByTestId("runner-github-repo")).toContainText("acme/api");
      expect(await page.content()).not.toContain(SECRET);

      // a new secret: shown once again
      await page.getByTestId("runner-github-rotate").click();
      await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
      await expect(page.getByTestId("runner-github-secret")).toHaveText(ROTATED);
      await fits(page, viewport.width);
      await page.getByTestId("runner-github-done").click();
      expect(await page.content()).not.toContain(ROTATED);

      await page.getByTestId("runner-github-remove").click();
      await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
      await expect(page.getByTestId("runner-github-none")).toHaveText("no repository connected");
      await expect.poll(() => options(pick)).toEqual(["+ Connect a repository…", "acme/api", "acme/web"]);
    });

    test("a runner that reports no GitHub repository says so", async ({ page }) => {
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
      await page.route("**/v1/runners", (r) => r.fulfill({ json: { admins: [], runners: [
        { key_id: "ak_run1", created_ts: NOW, machines: [{ machine_id: "m-runner", host: "ci-box", platform: "linux",
          last_seen: NOW, online: true, responders: [], seal_key: null, secrets: {}, repos: [], github: [] }] }] } }));
      await goHash(page, "settings?tab=runners");
      await expect(page.getByTestId("runner-github-nothing"))
        .toHaveText("it reports no repository with a GitHub remote yet");
      await expect(page.getByTestId("runner-github-connect")).toHaveCount(0);
      await fits(page, viewport.width);
    });
  });
}
