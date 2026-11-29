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
  });
});
