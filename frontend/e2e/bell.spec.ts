// The header's bell: what the plane told this person, read back in the app —
// a count of what is new, the list, and opening it marks them seen.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function signedIn(page: Page): Promise<void> {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
    memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "coding" }] } }));
}

const NOTICES = [
  { id: 2, kind: "pair_request", title: "claude-code on mac", body: "sam asks to pair on fix-login",
    url: "/#/inbox", ts: "2026-12-16T10:05:00+00:00", everyone: false },
  { id: 1, kind: "alert", title: "Drift on payments", body: "a tool call left the allow-list",
    url: "/#/evidence?incident=7", ts: "2026-12-16T09:00:00+00:00", everyone: true },
];

test("the bell counts what is new, lists it, and opening it marks it seen", async ({ page }) => {
  await signedIn(page);
  let seen = "2026-12-16T09:30:00+00:00";
  const marked: string[] = [];
  await page.route("**/v1/notices", (r) => r.fulfill({ json: {
    notices: NOTICES, seen, unread: NOTICES.filter((n) => n.ts > seen).length } }));
  await page.route("**/v1/notices/seen", (r) => {
    marked.push(r.request().method());
    seen = "2026-12-16T11:00:00+00:00";
    return r.fulfill({ json: { seen } });
  });
  await goHash(page, "home");
  await expect(page.getByTestId("bell-count")).toHaveText("1");
  await page.getByTestId("bell").click();
  await expect(page.getByTestId("bell-item")).toHaveCount(2);
  await expect(page.getByTestId("bell-panel")).toContainText("to the whole workspace");
  await expect.poll(() => marked).toEqual(["POST"]);
  await expect(page.getByTestId("bell-count")).toHaveCount(0);
  await page.getByTestId("bell-item").first().click();
  await expect(page).toHaveURL(/#\/inbox/);
  await expect(page.getByTestId("bell-panel")).toHaveCount(0);
});

test("nothing yet says so; signed out there is no bell", async ({ page }) => {
  await signedIn(page);
  await page.route("**/v1/notices", (r) => r.fulfill({ json: { notices: [], seen: "", unread: 0 } }));
  await goHash(page, "home");
  await page.getByTestId("bell").click();
  await expect(page.getByTestId("bell-empty")).toBeVisible();
});

test("signed out: no bell", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "inbox");
  await expect(page.getByTestId("topbar")).toBeVisible();
  await expect(page.getByTestId("bell")).toHaveCount(0);
});
