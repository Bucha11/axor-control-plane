// The logo and the first screen for someone already set up. Signed in, with the
// workspace's agents connected, the logo leads to the app's home tab (Inbox —
// the installed app's start_url) and the marketing Home never asks them to
// "Connect your coding agents" again. Nothing connected yet: the onboarding
// stays. Signed out: the landing page is as it was.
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

  test("signed in, a machine connected: the logo opens Inbox, no pitch", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: false });
    await goHash(page, "govern");
    await expect(page.getByTestId("bottom-bar")).toBeVisible();
    await page.locator(".app-logo").click();
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(page.getByTestId("bar-inbox")).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(CTA)).toHaveCount(0);
    await expect(page.getByTestId("first-visit")).toHaveCount(0);
  });

  test("signed in, a machine connected: the old Home link hands over to Inbox", async ({ page }) => {
    await as(page, { mode: "adapter", signedIn: true, workStarted: false });
    await goHash(page, "home");
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(page.getByTestId("bar-inbox")).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(CTA)).toHaveCount(0);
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

  test("signed in, the workspace's agents reporting: the sidebar logo opens Inbox, no pitch", async ({ page }) => {
    // a new browser: nothing connected here, but the workspace's agents report
    await as(page, { mode: "none", signedIn: true, workStarted: true });
    await goHash(page, "govern");
    await page.getByTestId("sidebar").getByRole("button").first().click();
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(page.getByText(CTA)).toHaveCount(0);
    await goHash(page, "home");
    await expect(page).toHaveURL(/#\/inbox$/);
    await expect(page.getByText(CTA)).toHaveCount(0);
  });

  test("signed out: the landing page is unchanged", async ({ page }) => {
    await as(page, { mode: "none", signedIn: false, workStarted: false });
    await goHash(page, "home");
    await expect(page.getByTestId("first-visit")).toBeVisible();
    await expect(page.getByText("Govern Claude Code and Codex.")).toBeVisible();
    await expect(page.getByTestId("home-connect-coding")).toContainText(CTA);
  });
});
