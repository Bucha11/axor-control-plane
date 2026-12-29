// A new version going out: for half a minute the proxy in front of the plane
// answers 502. The page stays as it was, one line says why, nobody is signed
// out, and it catches up by itself.
import { expect, test, type Page } from "@playwright/test";

const BAD = { status: 502, contentType: "text/html", body: "<html><h1>502 Bad Gateway</h1></html>" };

async function deploy(page: Page): Promise<() => void> {
  let away = true;
  await page.route((url) => url.pathname.startsWith("/v1/"), (r) => (away ? r.fulfill(BAD) : r.fallback()));
  return () => { away = false; };
}

test("while the plane restarts the page says so once, and loads by itself after", async ({ page }) => {
  const done = await deploy(page);
  await page.goto("/#/settings");
  const line = page.getByTestId("plane-away");
  await expect(line).toContainText("Axor is updating");
  await expect(page.getByText(/502|could not answer|Bad Gateway/)).toHaveCount(0);
  done();
  await expect(line).toBeHidden();
  await expect(page.getByText(/502|could not answer|Bad Gateway/)).toHaveCount(0);
});

test("one read the proxy cannot serve is no update of the whole plane", async ({ page }) => {
  let asked = 0;
  await page.route("**/v1/plane/nodes", (r) => { asked += 1; return r.fulfill(BAD); });
  await page.goto("/#/control");
  await expect.poll(() => asked).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("plane-away")).toHaveCount(0);
});

test("a login service that restarts signs nobody out", async ({ page }) => {
  let refreshes = 0;
  await page.route("**/identity/v1/refresh", (r) => {
    refreshes += 1;
    return refreshes < 3 ? r.fulfill(BAD) : r.fulfill({ json: { access_token: "a2", refresh_token: "r2",
      user: { id: "u1", email: "ada@acme.dev" } } });
  });
  await page.goto("/");
  const got = await page.evaluate(async () => {
    const { refresh } = await import("/src/identity.ts" as string);
    return refresh("r1");
  });
  expect(got.access_token).toBe("a2");
  expect(refreshes).toBe(3);
});

test("a page opened during the update says so, and opens the app after", async ({ page, context }) => {
  await page.goto("/?sw=1#/settings");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  let away = true;
  await context.route((url) => url.pathname === "/", (r) => (away ? r.fulfill(BAD) : r.fallback()));
  await page.reload();
  await expect(page.getByText("Axor is updating")).toBeVisible();
  away = false;
  await expect(page.getByText("Axor is updating")).toBeHidden({ timeout: 15_000 });
});
