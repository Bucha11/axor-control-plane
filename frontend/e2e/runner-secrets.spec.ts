// A team runner's GitHub token in Settings → runners: set, replaced, removed —
// typed in the one input that takes typing, sealed in the browser to the
// runner's key, and never sent nor shown as typed. The runner's key pair is
// made here (Node's WebCrypto) so what the page sends is opened as the runner
// would open it (axor-wrap's axor_wrap.issued): the plane gets only that. On a
// phone and on a desktop; the runners are stubbed on the wire.
import { webcrypto } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const NOW = new Date().toISOString();
const TOKEN = "github_pat_11TESTONLY0000000000_thisisnotarealtokenjustfortheuitest42";
const VERSION = "axor-runner-secret-v1";
const subtle = webcrypto.subtle;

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

/** The runner's own key pair, as its host key is. */
async function runnerKey(): Promise<{ priv: webcrypto.CryptoKey; pub: string }> {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const raw = Buffer.from(await subtle.exportKey("raw", pair.publicKey));
  return { priv: pair.privateKey, pub: raw.toString("base64url") };
}

/** What the runner does with what the plane hands it. */
async function openOnRunner(priv: webcrypto.CryptoKey, machineId: string, sealed: string): Promise<string> {
  const raw = Buffer.from(sealed, "base64");
  const eph = await subtle.importKey("raw", raw.subarray(0, 65), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await subtle.deriveBits({ name: "ECDH", public: eph }, priv, 256);
  const info = new TextEncoder().encode(`${VERSION}|${machineId}|GH_TOKEN`);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode(VERSION), info },
    hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(65, 77), additionalData: info }, key,
    raw.subarray(77));
  return new TextDecoder().decode(plain);
}

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [name, viewport] of [["phone", { width: 390, height: 844 }],
                                ["desktop", { width: 1280, height: 860 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("a runner's GitHub token is set sealed, replaced and removed, and never shown", async ({ page }) => {
      const { priv, pub } = await runnerKey();
      let secret: { ts: string; by: string; stale: boolean } | null = null;
      const sent: string[] = [];
      const machine = () => ({ machine_id: "m-runner", host: "ci-box", platform: "linux", last_seen: NOW,
        online: true, responders: [] as string[], seal_key: pub, secrets: secret ? { GH_TOKEN: secret } : {} });
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
      await page.route("**/v1/runners", (r) => r.fulfill({ json: {
        runners: [{ key_id: "ak_run1", created_ts: NOW, machines: [machine()] }], admins: ["lead@acme.io"] } }));
      await page.route("**/v1/runners/machines/m-runner/secrets/GH_TOKEN", async (r) => {
        if (r.request().method() === "DELETE") {
          secret = null;
          await r.fulfill({ json: { machine_id: "m-runner", name: "GH_TOKEN", removed: true } });
          return;
        }
        sent.push(r.request().postData() ?? "");
        secret = { ts: "2026-12-01T10:00:00+00:00", by: "lead@acme.io", stale: false };
        await r.fulfill({ json: { machine_id: "m-runner", name: "GH_TOKEN", ...secret } });
      });
      await goHash(page, "settings?tab=runners");
      const state = page.getByTestId("runner-token-state");
      await expect(state).toHaveText("not set");

      await page.getByTestId("runner-token-set").click();
      // what it needs, and where to make one
      const form = page.getByTestId("runner-token-form");
      await expect(form).toContainText("Contents");
      await expect(form).toContainText("Pull requests");
      await expect(page.getByTestId("runner-token-github"))
        .toHaveAttribute("href", "https://github.com/settings/personal-access-tokens/new");
      const input = page.getByTestId("runner-token-input");
      await expect(input).toHaveAttribute("type", "password");
      await fits(page, viewport.width);
      await input.fill(TOKEN);
      // typed into the field alone: not in the page's markup
      expect(await page.content()).not.toContain(TOKEN);
      await page.getByTestId("runner-token-save").click();
      await expect(state).toHaveText(/^set · rotated /);
      await expect(page.getByTestId("runner-token-form")).toHaveCount(0);

      // the plane got only what it cannot read; the runner opens it
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toContain(TOKEN);
      const body = JSON.parse(sent[0]) as { sealed: string; sealed_to: string };
      expect(Object.keys(body).sort()).toEqual(["sealed", "sealed_to"]);
      expect(body.sealed_to).toBe(pub);
      expect(await openOnRunner(priv, "m-runner", body.sealed)).toBe(TOKEN);
      // and the page never shows it back, nor keeps it in an input
      expect(await page.content()).not.toContain(TOKEN);
      expect(await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value).join("|")))
        .not.toContain(TOKEN);

      // replace: typed again, an empty field
      await page.getByTestId("runner-token-set").click();
      await expect(page.getByTestId("runner-token-set")).toHaveCount(0);
      await expect(page.getByTestId("runner-token-input")).toHaveValue("");
      await page.getByTestId("runner-token-input").fill(TOKEN.replace("42", "43"));
      await page.getByTestId("runner-token-save").click();
      await expect.poll(() => sent.length).toBe(2);
      await expect(page.getByTestId("runner-token-form")).toHaveCount(0);
      expect(sent[1]).not.toContain("thisisnotarealtoken");
      expect(await page.content()).not.toContain("thisisnotarealtoken");
      await fits(page, viewport.width);

      await page.getByTestId("runner-token-remove").click();
      await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
      await expect(state).toHaveText("not set");
      await expect(page.getByTestId("runner-token-remove")).toHaveCount(0);
    });

    test("a runner with no key yet, or a token sealed to an old key, says what to do", async ({ page }) => {
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
      await page.route("**/v1/runners", (r) => r.fulfill({ json: { admins: [], runners: [
        { key_id: "ak_old", created_ts: NOW, machines: [{ machine_id: "m-old", host: "old-box", platform: "linux",
          last_seen: NOW, online: true, responders: [], seal_key: null, secrets: {} }] },
        { key_id: "ak_new", created_ts: NOW, machines: [{ machine_id: "m-new", host: "new-box", platform: "linux",
          last_seen: NOW, online: true, responders: [], seal_key: "BAAA",
          secrets: { GH_TOKEN: { ts: NOW, by: "lead@acme.io", stale: true } } }] }] } }));
      await goHash(page, "settings?tab=runners");
      const states = page.getByTestId("runner-token-state");
      await expect(states.nth(0)).toHaveText("update axor-wrap on this runner to give it one");
      await expect(states.nth(1)).toHaveText("sealed to a key this runner no longer has — set it again");
      await expect(page.getByTestId("runner-token-set")).toHaveText(["Replace"]);
      await fits(page, viewport.width);
    });

    test("an admin picks the Claude account a runner's jobs use", async ({ page }) => {
      await signedIn(page);
      await page.route("**/v1/runners", (r) => r.fulfill({ json: { admins: [], runners: [
        { key_id: "ak_run1", created_ts: NOW, machines: [{ machine_id: "m-runner", host: "ci-box", platform: "linux",
          last_seen: NOW, online: true, responders: [], seal_key: null, secrets: {} }] }] } }));
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{
        machine_id: "m-runner", host: "ci-box", repo_label: "acme/api", agents: ["claude-code"], last_seen: NOW,
        online: true, yours: false, team: true, usable: true, jobs: ["tree_run"], platform: "linux",
        capabilities: [], repos: [], account_settings: {},
        accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true },
                   { id: "claude-code:.claude-team", agent: "claude-code", name: "team", standard: false }] }] } }));
      await goHash(page, "settings?tab=runners");
      await expect(page.getByTestId("runner-accounts")).toBeVisible();
      await expect(page.getByTestId("machine-accounts-m-runner")).toBeVisible();
      await fits(page, viewport.width);
    });
  });
}
