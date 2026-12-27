// The console installed on a phone's home screen (a PWA): an app of its own,
// not a browser tab. Standalone display is not something Playwright emulates,
// so `navigator.standalone` is set the way iOS sets it.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const SESSION = {
  access_token: "acc-token",
  refresh_token: "ref-token",
  token_type: "Bearer",
  expires_in: 900,
  user: { user_id: "usr_1", email: "ada@acme.io" },
  org: { org_id: "org_1", role: "owner", tier: "community" },
};

async function standalone(page: Page): Promise<void> {
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { get: () => true }));
}

test("an installed app stays signed in when opened again; a browser tab still does not", async ({ page, context }) => {
  await context.route("**/identity/v1/login", (r) => r.fulfill({ json: SESSION }));
  const refreshed: string[] = [];
  await context.route("**/identity/v1/refresh", (r) => {
    refreshed.push(r.request().postDataJSON().refresh_token);
    return r.fulfill({ json: { ...SESSION, access_token: "acc-2", refresh_token: "ref-2" } });
  });
  await context.route("**/identity/v1/logout", (r) => r.fulfill({ json: {} }));
  await setConnection(page, { mode: "adapter" });
  await standalone(page);
  await goHash(page, "settings");
  await page.getByLabel("email", { exact: true }).fill("ada@acme.io");
  await page.getByLabel("password").fill("correct horse");
  await page.getByRole("button", { name: "log in", exact: true }).click();
  await expect(page.getByText("signed in as ada@acme.io")).toBeVisible();
  await page.close();

  // opened again: a new page, its session storage empty, as on every launch
  const app = await context.newPage();
  await standalone(app);
  await goHash(app, "settings");
  await expect(app.getByText("signed in as ada@acme.io")).toBeVisible();
  // signed back in through the refresh token, not just showing the email
  await expect.poll(() => refreshed).toEqual(["ref-token"]);
  await expect.poll(() => app.evaluate(() => sessionStorage.getItem("axor-app") ?? "")).toContain("acc-2");

  // a browser tab of the same site keeps signing in on its own
  const tab = await context.newPage();
  await goHash(tab, "settings");
  await expect(tab.getByRole("button", { name: "log in", exact: true })).toBeVisible();
  await expect(tab.getByText("signed in as ada@acme.io")).toHaveCount(0);
  await tab.close();

  // signing out leaves nothing to resume
  await app.getByRole("button", { name: "log out" }).click();
  await expect(app.getByRole("button", { name: "log in", exact: true })).toBeVisible();
  expect(await app.evaluate(() => localStorage.getItem("axor-app-resume"))).toBeNull();
  const again = await context.newPage();
  await standalone(again);
  await goHash(again, "settings");
  await expect(again.getByRole("button", { name: "log in", exact: true })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("signed out, a phone shows one sign-in screen, not the app saying so four times", async ({ page }) => {
    await page.route("**/v1/auth/status", (r) => r.fulfill({ json: r.request().headers()["authorization"]
      ? { auth_enabled: true, authenticated: true, guest_sessions: false, scopes: ["admin"] }
      : { auth_enabled: true, authenticated: false, guest_sessions: false, scopes: [] } }));
    await page.route("**/identity/v1/login", (r) => r.fulfill({ json: SESSION }));
    await page.route("**/identity/v1/signup-mode", (r) => r.fulfill({ json: { mode: "open", signup: true } }));
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "inbox");
    const screen = page.getByTestId("sign-in-screen");
    await expect(screen).toBeVisible();
    await expect(screen.getByTestId("brand-mark")).toBeVisible();
    await expect(screen.getByRole("button", { name: "new? create a workspace" })).toBeVisible();
    await expect(screen.getByTestId("sso-start")).toBeVisible();
    await expect(page.getByTestId("tab-signed-out")).toHaveCount(0);
    await expect(page.getByTestId("bottom-bar")).toHaveCount(0);
    await expect(page.getByText(/you are signed out/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "sign in", exact: true })).toHaveCount(0);

    await screen.getByLabel("email", { exact: true }).fill("ada@acme.io");
    await screen.getByLabel("password").fill("correct horse");
    await screen.getByRole("button", { name: "log in", exact: true }).click();
    await expect(page.getByTestId("bottom-bar")).toBeVisible();
    await expect(screen).toHaveCount(0);
  });
});

test("signed out, Settings is not shown with a sign-in form: signing in is its own screen", async ({ page }) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: r.request().headers()["authorization"]
    ? { auth_enabled: true, authenticated: true, guest_sessions: false, scopes: ["admin"] }
    : { auth_enabled: true, authenticated: false, guest_sessions: false, scopes: [] } }));
  await page.route("**/identity/v1/login", (r) => r.fulfill({ json: SESSION }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "settings?tab=workspace");
  // at any width, the sign-in screen in its place, not Settings saying "not signed in"
  await expect(page.getByTestId("account-signed-out")).toHaveCount(0);
  const screen = page.getByTestId("sign-in-screen");
  await expect(screen.getByLabel("password")).toBeVisible();
  await expect(screen.getByText("use an access token instead")).toBeVisible();
  await screen.getByLabel("email", { exact: true }).fill("ada@acme.io");
  await screen.getByLabel("password").fill("correct horse");
  await screen.getByRole("button", { name: "log in", exact: true }).click();
  // back where the person was, signed in
  await expect(page).toHaveURL(/#\/settings\?tab=workspace$/);
  await expect(page.getByText("signed in as ada@acme.io")).toBeVisible();
});

test("on a phone, Settings is reached one way: the header has no gear, learn or bare dot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "inbox");
  await expect(page.getByTestId("bottom-bar")).toBeVisible();
  await expect(page.getByRole("button", { name: "settings", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "toggle learn mode" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^connection:/ })).toHaveCount(0);
  await page.getByTestId("menu-button").click();
  const sheet = page.getByTestId("more-sheet");
  await expect(sheet.getByRole("button", { name: "Settings" })).toBeVisible();
  // what the dot meant, in words
  await expect(sheet.getByRole("button", { name: /^connection:/ })).toContainText(/\w/);
});

test("a phone switches between coding and production agents, and the bottom bar follows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("journey-set")) return;
    sessionStorage.setItem("journey-set", "1");
    const s = JSON.parse(localStorage.getItem("axor-app")!);
    s.state.journey = "coding";
    localStorage.setItem("axor-app", JSON.stringify(s));
  });
  await goHash(page, "inbox");
  const bar = page.getByTestId("bottom-bar");
  await expect(bar.getByTestId("bar-sessions")).toBeVisible();
  // coding: what you decide and where you work, and its rules; a section's pages are its own tabs
  await expect(bar.getByTestId("bar-skills")).toHaveCount(0);
  await expect(bar.getByTestId("bar-govern")).toHaveCount(0);
  await expect(bar.getByTestId("bar-evidence")).toHaveCount(0);
  await bar.getByTestId("bar-policy").click();
  for (const key of ["evidence", "skill-evals", "memory"])
    await expect(page.getByTestId(`section-tab-${key}`)).toBeVisible();
  // the account menu is you and the workspace: no page of a section, no Agents
  await page.getByTestId("menu-button").click();
  const sheet = page.getByTestId("more-sheet");
  await expect(sheet.getByRole("button", { name: "Settings" })).toBeVisible();
  for (const name of ["Incidents", "Skills", "Team memory", "Agents", "Fleet"])
    await expect(sheet.getByRole("button", { name, exact: true })).toHaveCount(0);
  await sheet.getByRole("button", { name: "close" }).click();
  // no switch on every screen: which agents the app shows is a setting
  await expect(page.getByTestId("journey-switch")).toHaveCount(0);
  await goHash(page, "settings");
  await expect(page.getByTestId("journey-choice")).toHaveValue("coding");
  await page.getByTestId("journey-choice").selectOption("production");
  await expect(bar.getByTestId("bar-govern")).toBeVisible();
  await expect(bar.getByTestId("bar-policy")).toBeVisible();
  await expect(bar.getByTestId("bar-sessions")).toHaveCount(0);
  await expect(bar.getByTestId("bar-skills")).toHaveCount(0);
  // kept, as the journey always was
  await page.reload();
  await expect(page.getByTestId("bottom-bar").getByTestId("bar-govern")).toBeVisible();
});

test("a phone's account menu has no \"show everything\" and no section beyond its journey's, even if a desktop asked for everything", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const s = JSON.parse(localStorage.getItem("axor-app")!);
    s.state.journey = "coding";
    s.state.menuAll = true;
    localStorage.setItem("axor-app", JSON.stringify(s));
  });
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-chaos")).toHaveCount(0);
  await page.getByTestId("menu-button").click();
  const sheet = page.getByTestId("more-sheet");
  await expect(sheet.getByRole("button", { name: "Settings" })).toBeVisible();
  await expect(sheet.getByTestId("menu-scope")).toHaveCount(0);
  await expect(sheet.getByText("MORE SECTIONS")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: /^Fleet/ })).toHaveCount(0);
});

test("the sidebar has no Coding / Production switch; Settings' choice changes the menu", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const s = JSON.parse(localStorage.getItem("axor-app")!);
    s.state.journey = "coding";
    localStorage.setItem("axor-app", JSON.stringify(s));
  });
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-skill-evals")).toBeVisible();
  const scope = page.getByTestId("menu-scope");
  await expect(scope).toContainText("coding agents");
  await expect(page.getByTestId("journey-switch")).toHaveCount(0);
  await goHash(page, "settings");
  const choice = page.getByTestId("journey-choice");
  await expect(choice).toHaveValue("coding");
  await choice.selectOption("production");
  await expect(scope).toContainText("production agents");
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-chaos")).toBeVisible();
  await expect(page.getByTestId("section-tab-skill-evals")).toHaveCount(0);
  await goHash(page, "settings");
  await choice.selectOption("coding");
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-skill-evals")).toBeVisible();
});

test("on a phone nothing scrolls under the status bar, and the bottom bar clears the home indicator", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // an iPhone's insets (Chromium's own emulation of them)
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: { top: 47, bottom: 34 } } as never);
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "settings");
  await page.getByRole("heading", { name: "Settings" }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 120));
  // what is drawn under the clock is the cover, not the page scrolled up under it
  const top = await page.evaluate(() => document.elementFromPoint(195, 20)?.getAttribute("data-testid"));
  expect(top).toBe("status-bar-cover");
  const bar = (await page.getByTestId("bottom-bar").boundingBox())!;
  expect(Math.round(bar.height)).toBe(58 + 34);
});

test("on a phone the sign-in asks for no workspace id, and Settings' tabs stay one row", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: false, guest_sessions: false, scopes: [] } }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "signin");
  const screen = page.getByTestId("sign-in-screen");
  await expect(screen.getByLabel("password")).toBeVisible();
  // which workspace is asked after the password, by name (workspace-picker.spec.ts)
  await expect(screen.getByLabel("organization id")).toHaveCount(0);
  await expect(screen.getByRole("button", { name: "sign in to a specific workspace" })).toHaveCount(0);

  await page.unroute("**/v1/auth/status");
  await goHash(page, "settings");
  await page.reload();
  const tabs = page.getByTestId("settings-tabs").getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  const ys = new Set<number>();
  for (const t of await tabs.all()) ys.add(Math.round((await t.boundingBox())!.y));
  expect([...ys]).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a plane with accounts offers no access token at sign-in: people sign in with their accounts", async ({ page }) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json:
    { auth_enabled: true, authenticated: false, guest_sessions: false, scopes: [], accounts: true } }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "signin");
  const screen = page.getByTestId("sign-in-screen");
  await expect(screen.getByLabel("password")).toBeVisible();
  await expect(screen.getByText("use an access token instead")).toHaveCount(0);
});

test("a guest start Safari dropped on the network is asked once more", async ({ page }) => {
  // an iPhone showed "could not start" while the plane had answered 201: the
  // POST was lost on the way back ("Load failed"), and nothing asked again
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: (r.request().headers()["authorization"] ?? "").includes("gs_")
    ? { auth_enabled: true, authenticated: true, guest: true, guest_sessions: true, scopes: ["read"] }
    : { auth_enabled: true, authenticated: false, guest_sessions: true, scopes: [] } }));
  let tries = 0;
  await page.route("**/v1/auth/guest", (r) => {
    tries += 1;
    // the first (automatic) start is refused, so the sign-in screen shows; the
    // button's first ask is lost on the network, its second goes through
    if (tries === 1) return r.fulfill({ status: 503, json: { detail: "busy" } });
    if (tries === 2) return r.abort("failed");
    return r.fulfill({ status: 201, json: { token: "gs_e2e_again", org: "guest_e2e", ttl_seconds: 1800,
                                            expires_at: new Date(Date.now() + 29 * 60_000).toISOString() } });
  });
  await setConnection(page, { mode: "demo" });
  await goHash(page, "inbox");
  const screen = page.getByTestId("sign-in-screen");
  await screen.getByTestId("continue-as-guest").click();
  await expect(screen).toHaveCount(0);
  expect(tries).toBe(3);
});

test("a guest start that fails says why", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json:
    { auth_enabled: true, authenticated: false, guest_sessions: true, scopes: [] } }));
  await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 503, json: { detail: "busy" } }));
  await setConnection(page, { mode: "demo" });
  await goHash(page, "inbox");
  const screen = page.getByTestId("sign-in-screen");
  await screen.getByTestId("continue-as-guest").click();
  await expect(screen).toContainText("a guest session could not start (the plane answered 503)");
});

test("the page is kept from under an iPhone's clock also when it is laid there after the launch", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: "http://localhost:5173", viewport: { width: 393, height: 793 }, screen: { width: 393, height: 852 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" });
  const page = await context.newPage();
  await standalone(page);
  // resizing the page here would resize the screen with it
  await page.addInitScript(() => Object.defineProperty(window.screen, "height", { get: () => 852 }));
  await goHash(page, "settings");
  const cover = () => page.getByTestId("status-bar-cover").evaluate((e) => (e as HTMLElement).offsetHeight);
  await expect.poll(cover).toBe(0);                             // under the system's own bar
  await page.setViewportSize({ width: 393, height: 852 });
  await expect.poll(cover).toBe(59);
  await page.setViewportSize({ width: 393, height: 793 });
  await expect.poll(cover).toBe(0);
  await context.close();
});
