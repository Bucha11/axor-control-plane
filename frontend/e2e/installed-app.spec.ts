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
