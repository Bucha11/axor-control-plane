// The workspace's security area in Settings, as an owner reads it on a phone
// and on a computer: what the Business plan adds in one line, sign-ins as one
// fact and one button, operator keys folded away as advanced, and machines by
// name — no raw ids, nothing wider than the screen.
import { expect, test, type Page } from "@playwright/test";
import { answerAsk, goHash, setConnection } from "./helpers";

async function owner(page: Page, planOk: boolean): Promise<void> {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  const json = (body: unknown) => (r: import("@playwright/test").Route) => r.fulfill({ json: body });
  await page.route("**/identity/v1/me", json({
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
    memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: planOk ? "business" : "coding" }] }));
  await page.route("**/identity/v1/orgs/org_1/members", json({ members: [
    { user_id: "u1", email: "ada@acme.io", role: "owner", since: "2026-11-01T00:00:00Z" }] }));
  await page.route("**/identity/v1/orgs/org_1/invites", json({ invites: [] }));
  await page.route("**/identity/v1/orgs/org_1/sso", json({
    available: true, plan_ok: planOk, configured: false, provable_domains: [], callback_url: "https://cp.acme.io/cb" }));
  await page.route("**/identity/v1/orgs/org_1/scim", json({
    available: true, plan_ok: planOk, enabled: false, base_url: "https://cp.acme.io/identity/scim/v2" }));
  await page.route("**/identity/v1/orgs/org_1/sessions", json({
    hours: null, deployment_hours: 336, access_minutes: 15, plan_ok: planOk }));
  await page.route("**/identity/v1/orgs/org_1/sessions/end", json({ ended: 2, access_minutes: 15 }));
  await page.route("**/v1/operators", json({ operators: [
    { operator_id: "ada@acme.io#5bd6873a", org: "org_1", email: "ada@acme.io",
      pubkey: "5bd6873aade99a3c" + "ab".repeat(24), label: "Linux x86_64",
      created_ts: "2026-11-20T10:00:00Z", revoked_ts: null, endorsement: null },
    { operator_id: "sam@acme.io#77a9023b", org: "org_1", email: "sam@acme.io",
      pubkey: "77a9023b11223344" + "cd".repeat(24), label: "MacIntel",
      created_ts: "2026-11-25T10:00:00Z", revoked_ts: null,
      endorsement: { payload: {}, operator: "ada@acme.io#5bd6873a", sig: "00" } }] }));
  await page.route("**/v1/identities", json({
    identities: [{ developer_id: "dev-479b9a16cdf27175", email: "ada@acme.io", source: "personal_key",
                   ts: "2026-11-28T10:00:00Z", disputed_by: null }],
    machines: [{ machine_id: "h-f68bc0017e7fbb3a", host: "KOMPUTER", repo_label: "",
                 email: "ada@acme.io", online: true }] }));
}

test.describe("Settings · workspace security", () => {
  test("off the Business plan: one line says what it adds, with one link", async ({ page }) => {
    await owner(page, false);
    await goHash(page, "settings?tab=workspace");
    const adds = page.getByTestId("business-adds");
    await expect(adds).toHaveText(
      "the Business plan adds single sign-on, provisioning from your identity provider and a shorter sign-in limit — see the plan");
    await expect(adds.getByRole("link")).toHaveCount(1);
    // no greyed block per feature
    await expect(page.getByTestId("sso")).toHaveCount(0);
    await expect(page.getByTestId("scim")).toHaveCount(0);
    await expect(page.getByTestId("sessions")).not.toContainText("Business plan");
  });

  test("on the Business plan: the real controls, and no upsell line", async ({ page }) => {
    await owner(page, true);
    await goHash(page, "settings?tab=workspace");
    await expect(page.getByTestId("sso-setup")).toBeVisible();
    await expect(page.getByTestId("scim-make")).toBeVisible();
    await expect(page.getByTestId("session-hours")).toBeVisible();
    await expect(page.getByTestId("business-adds")).toHaveCount(0);
  });

  test("sign-ins: one fact and a confirmed button", async ({ page }) => {
    await owner(page, false);
    await goHash(page, "settings?tab=workspace");
    const box = page.getByTestId("sessions");
    await expect(box).toContainText(/everyone signs in again after\s*14 days/);
    const end = box.getByRole("button", { name: "sign everyone else out" });
    // a button with a border, not coloured text
    await expect(end).toHaveCSS("border-top-style", "solid");
    await end.click();
    await answerAsk(page);
    await expect(box.getByTestId("sessions-ended")).toContainText("2 people signed out");
  });

  test("operator keys are folded; each key by its person, and which machines trust it", async ({ page }) => {
    await owner(page, false);
    await goHash(page, "settings?tab=workspace");
    const keys = page.getByTestId("operator-keys");
    await expect(keys.getByTestId("op-keys-open")).toHaveText("advanced: operator keys · 2");
    await expect(keys.getByTestId("op-key").first()).toBeHidden();
    await keys.getByTestId("op-keys-open").click();
    const [ada, sam] = [keys.getByTestId("op-key").nth(0), keys.getByTestId("op-key").nth(1)];
    await expect(ada).toContainText("ada@acme.io");
    await expect(ada).toContainText("Linux · made 2026-11-20 · 5bd6 873a ade9 9a3c");
    await expect(ada.getByTestId("op-key-trust")).toHaveText(
      "machines connected after 2026-11-20 trust it; ones connected earlier do once a key they trust vouches for it");
    await expect(sam.getByTestId("op-key-trust")).toHaveText(
      "ada@acme.io vouched for it — every machine that trusts their key trusts this one");
    await expect(keys).not.toContainText("not vouched for");
    await expect(keys).not.toContainText("connect command");
    // the id is for support, in a tooltip
    await expect(keys).not.toContainText("#5bd6873a");
    await expect(ada).toHaveAttribute("title", "ada@acme.io#5bd6873a");
    await expect(keys.getByTestId("op-key-make")).toHaveText("make a key in this browser");
  });

  test("machines by name with a status dot and their person, no raw ids", async ({ page }) => {
    await owner(page, false);
    await goHash(page, "settings?tab=workspace");
    const box = page.getByTestId("machine-ids");
    await expect(box.getByTestId("machine-worker")).toContainText("●KOMPUTERada@acme.io");
    await expect(box.getByTestId("machine-id")).toContainText("ada@acme.ioa laptop, matched 2026-11-28");
    await expect(box.getByRole("button", { name: "unbind" })).toBeVisible();
    await expect(box).not.toContainText("h-f68bc0017e7fbb3a");
    await expect(box).not.toContainText("dev-479b9a16cdf27175");
  });

  test("on a phone: no key made here, and nothing wider than the screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await owner(page, false);
    await goHash(page, "settings?tab=workspace");
    const keys = page.getByTestId("operator-keys");
    await keys.getByTestId("op-keys-open").click();
    // on a phone, pairing with the laptop is the path, not a key
    await expect(keys.getByTestId("op-key-on-computer")).toContainText(
      "no key on a phone: pair it with your laptop");
    await expect(keys.getByTestId("op-key-make")).toHaveCount(0);
    await expect(page.getByTestId("machine-ids")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
