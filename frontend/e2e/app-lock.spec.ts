// The phone's app lock (phase 1.4, src/lock/): turned on in Settings with a
// platform authenticator, it covers the app on load until Face ID / the
// fingerprint answers and the answer verifies in the page. Chrome's virtual
// authenticator stands in for the phone's (an "internal" transport with user
// verification is what a platform authenticator is).
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function authenticator(page: Page, verified = true) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
    isUserVerified: verified, automaticPresenceSimulation: true } });
  return { cdp, authenticatorId };
}

/** Records whether the cover was ever put on the page since it loaded: an
 *  unlock that answers at once takes it off before an assertion could look. */
async function watchLock(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __lockSeen: boolean };
    w.__lockSeen = false;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="app-lock"]')) w.__lockSeen = true;
    }).observe(document, { childList: true, subtree: true });
  });
}
const lockSeen = (page: Page) => page.evaluate(() => (window as unknown as { __lockSeen: boolean }).__lockSeen);

/** The page going to the background and coming back. */
const setVisible = (page: Page, visible: boolean) => page.evaluate((v) => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "visible" : "hidden") });
  document.dispatchEvent(new Event("visibilitychange"));
}, visible);

async function turnOn(page: Page) {
  const toggle = page.getByTestId("lock-toggle");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
}

const idbCount = (page: Page, db: string) => page.evaluate((name) => new Promise<number>((done) => {
  const req = indexedDB.open(name, 1);
  req.onupgradeneeded = () => req.result.createObjectStore("keys");
  req.onsuccess = () => {
    const c = req.result.transaction("keys").objectStore("keys").count();
    c.onsuccess = () => { req.result.close(); done(c.result); };
  };
}), db);

test.describe("app lock", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("without a platform authenticator the setting is off, and says why", async ({ page }) => {
    await goHash(page, "settings");
    const setting = page.getByTestId("lock-setting");
    await expect(setting).toContainText("Блокировать по Face ID / отпечатку");
    await expect(page.getByTestId("lock-toggle")).toBeDisabled();
    await expect(page.getByTestId("lock-unavailable")).toBeVisible();
  });

  test("turned on, the app opens only through the authenticator; a failed check keeps it covered", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await watchLock(page);
    const { cdp, authenticatorId } = await authenticator(page);
    await goHash(page, "settings");
    const toggle = page.getByTestId("lock-toggle");
    await expect(toggle).toBeEnabled();
    // the toggle is controlled and turns on only once the platform credential
    // is made (async): click, then wait for it — check() asserts at once and
    // lost the race about one run in four
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeChecked();
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("axor-lock") ?? "null"));
    expect(kept.alg === -7 || kept.alg === -257).toBe(true);
    expect(typeof kept.spki).toBe("string");

    // a reload: covered, then opened by the authenticator (verified in the page)
    await page.reload();
    await expect(page.getByTestId("app-lock")).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("lock-setting")).toBeVisible();
    expect(await lockSeen(page)).toBe(true);

    // an authenticator that does not verify the person: the cover stays, and
    // nothing behind it can be reached
    await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
    await page.reload();
    const lock = page.getByTestId("app-lock");
    await expect(lock.getByRole("alert")).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => (document.getElementById("root") as HTMLElement).inert)).toBe(true);

    // verified again: the button opens it
    await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: true });
    await page.getByTestId("app-unlock").click();
    await expect(lock).toHaveCount(0);
    expect(await page.evaluate(() => (document.getElementById("root") as HTMLElement).inert)).toBe(false);

    // turned off: no cover on the next load
    await page.getByTestId("lock-toggle").click();
    await expect(page.getByTestId("lock-toggle")).not.toBeChecked();
    await page.reload();
    await expect(page.getByTestId("lock-setting")).toBeVisible();
    await expect(page.getByTestId("app-lock")).toHaveCount(0);
    expect(await lockSeen(page)).toBe(false);
  });

  test("more than 5 minutes in the background locks it again; less does not", async ({ page }) => {
    await page.clock.install();
    await setConnection(page, { mode: "demo" });
    const { cdp, authenticatorId } = await authenticator(page);
    await goHash(page, "settings");
    await turnOn(page);
    // from here the authenticator does not verify: a cover that comes stays
    await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });

    await setVisible(page, false);
    await page.clock.fastForward("04:59");
    await setVisible(page, true);
    await page.waitForTimeout(300);
    await expect(page.getByTestId("app-lock")).toHaveCount(0);

    await setVisible(page, false);
    await page.clock.fastForward("05:01");
    await setVisible(page, true);
    await expect(page.getByTestId("app-lock").getByRole("alert")).toBeVisible();
    expect(await page.evaluate(() => (document.getElementById("root") as HTMLElement).inert)).toBe(true);
  });

  test("can't unlock: the way out removes every credential on the device, then the lock", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    // signed in, with vault tokens: the credentials live in this tab's session storage
    await page.addInitScript(() => {
      if (sessionStorage.getItem("__e2e_seeded")) return;
      sessionStorage.setItem("__e2e_seeded", "1");
      sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
        apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
        vaultSigningToken: "vs-1", vaultCredsToken: "vc-1", guestTokens: [] } }));
    });
    await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
      user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
      memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "free" }] } }));
    await page.route("**/identity/v1/orgs/org_1/members", (r) => r.fulfill({ json: { members: [] } }));
    const loggedOut: string[] = [];
    await page.route("**/identity/v1/logout", (r) => { loggedOut.push(r.request().postData() ?? ""); return r.fulfill({ json: {} }); });
    const removed: string[] = [];
    await page.route("**/v1/notifications/push/devices/*", (r) => {
      if (r.request().method() === "DELETE") removed.push(new URL(r.request().url()).pathname);
      return r.fulfill({ status: 204, body: "" });
    });
    const { cdp, authenticatorId } = await authenticator(page);
    await goHash(page, "settings");
    await turnOn(page);

    // what the account left on this device: an operator key, a remote-session
    // device and pair key, a push registration
    await page.evaluate(async () => {
      const op = await import("/src/opKey.ts" as string);
      await op.create();
      const rc = await import("/src/remoteCrypto.ts" as string);
      const d = await rc.ensureDevice();
      await rc.derivePairKey(d.pub, "m-laptop");
      localStorage.setItem("axor-push", JSON.stringify({ id: "pd-lock", endpoint: "https://push.example.test/x",
        topics: ["sessions"], label: "phone" }));
    });
    expect(await idbCount(page, "axor-operator")).toBe(1);
    expect(await idbCount(page, "axor-remote")).toBe(2);

    await cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: false });
    await page.reload();
    const lock = page.getByTestId("app-lock");
    await expect(lock.getByRole("alert")).toBeVisible({ timeout: 15_000 });
    await lock.getByRole("button", { name: "не получается разблокировать?" }).click();
    await expect(lock).toContainText("ключ оператора, токены хранилища");
    await lock.getByRole("button", { name: "выйти" }).click();
    await expect(lock).toHaveCount(0);

    expect(await idbCount(page, "axor-operator")).toBe(0);
    expect(await idbCount(page, "axor-remote")).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("axor-push"))).toBeNull();
    expect(removed).toEqual(["/v1/notifications/push/devices/pd-lock"]);
    expect(loggedOut.length).toBe(1);
    const kept = await page.evaluate(() => JSON.parse(sessionStorage.getItem("axor-app") ?? "{}").state ?? {});
    expect(kept).toMatchObject({ apiToken: "", refreshToken: "", identityEmail: "", vaultSigningToken: "", vaultCredsToken: "" });
    expect(await page.evaluate(() => localStorage.getItem("axor-lock"))).toBeNull();
  });
});
