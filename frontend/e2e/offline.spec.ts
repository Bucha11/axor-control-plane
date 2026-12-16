// The app opened with no internet: never a blank white page. The service
// worker answers a page load with the "no network" page, when the phone is
// offline and when the network takes the request and never answers (a signal
// with nothing behind it); a page whose code does not arrive says so too.
import { expect, test, type Page } from "@playwright/test";

async function withWorker(page: Page): Promise<void> {
  await page.goto("/?sw=1#/settings");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // the worker controls the page from its next load
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

test("offline, the app opens to the no-network page, and comes back by itself with the network", async ({ page, context }) => {
  await withWorker(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("no network")).toBeVisible();
  await expect(page.getByRole("button", { name: "try again" })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("no network")).toBeHidden({ timeout: 15_000 });
});

test("a network that takes the page load and never answers still ends at the no-network page", async ({ page, context }) => {
  test.setTimeout(60_000);
  await withWorker(page);
  await context.route((url) => url.pathname === "/", () => { /* never answered */ });
  await page.reload({ waitUntil: "commit" }).catch(() => undefined);
  await expect(page.getByText("no network")).toBeVisible({ timeout: 20_000 });
});

test("a page whose code never arrives says there is no network instead of staying blank", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/src/main.tsx", (r) => r.abort());
  await page.goto("/");
  // the theme's page (light by default), not a white one
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(245, 243, 239)");
  await expect(page.getByText("no network")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("the network does not answer")).toBeVisible();
});
