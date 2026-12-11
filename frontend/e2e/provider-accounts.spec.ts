// Settings → machines: a provider account (Claude Code on DeepSeek, Kimi, …) added
// from the console, on a phone and on a desktop, without touching the laptop.
// The provider is picked from the list the machine's axor-wrap reported; the key
// — the only thing typed — is sealed in the browser to the machine's key and
// never sent nor shown as typed; the machine's model list comes back and the
// models are picked from it. The machine's key pair is made here (Node's
// WebCrypto), so what the page sends is opened as the laptop opens it
// (axor-wrap's axor_wrap.issued). The plane is stubbed on the wire.
import { webcrypto } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const NOW = new Date().toISOString();
const KEY = "sk-fake-provider-key-for-the-ui-test-0000000000";
const VERSION = "axor-runner-secret-v1";
const M = "h-laptop";
const subtle = webcrypto.subtle;

const PRESETS = [
  { id: "deepseek", name: "DeepSeek", region: "global", auth: "ANTHROPIC_AUTH_TOKEN",
    endpoints: [{ id: "default", label: "", base_url: "https://api.deepseek.com/anthropic" }],
    models: { model: "deepseek-flash[1m]", opus: "deepseek-flash[1m]", sonnet: "deepseek-flash[1m]",
              haiku: "deepseek-flash", fast: "deepseek-flash" },
    known: ["deepseek-flash", "deepseek-flash[1m]"],
    docs: "https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/", key: true,
    unverified: false, lists_models: true },
  { id: "qwen", name: "Qwen", region: "global", auth: "ANTHROPIC_AUTH_TOKEN",
    endpoints: [{ id: "default", label: "Pay-as-you-go", base_url: "https://dashscope-intl.aliyuncs.com/apps/anthropic" },
                { id: "coding", label: "Coding Plan", base_url: "https://coding-intl.dashscope.aliyuncs.com/apps/anthropic" }],
    models: { model: "qwen3.7-max" }, known: ["qwen3.7-max"], docs: "https://www.alibabacloud.com/help/en/model-studio/claude-code",
    key: true, unverified: false, lists_models: false },
  { id: "mimo", name: "Xiaomi MiMo", region: "global", auth: "ANTHROPIC_AUTH_TOKEN",
    endpoints: [{ id: "default", label: "Pay-as-you-go", base_url: "https://api.xiaomimimo.com/anthropic" }],
    models: { model: "mimo-v2.6-pro" }, known: ["mimo-v2.6-pro"], docs: "https://mimo.mi.com/docs/", key: true,
    unverified: true, lists_models: false },
];

async function signedIn(page: Page): Promise<void> {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate"], accounts: true } }));
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "member",
    memberships: [{ org_id: "org_1", role: "member", name: "Acme", tier: "business" }] } }));
}

async function machineKey(): Promise<{ priv: webcrypto.CryptoKey; pub: string }> {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { priv: pair.privateKey, pub: Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("base64url") };
}

/** What the laptop does with what the plane hands it (axor_wrap.issued.open_sealed). */
async function openOnMachine(priv: webcrypto.CryptoKey, name: string, sealed: string): Promise<string> {
  const raw = Buffer.from(sealed, "base64");
  const eph = await subtle.importKey("raw", raw.subarray(0, 65), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await subtle.deriveBits({ name: "ECDH", public: eph }, priv, 256);
  const info = new TextEncoder().encode(`${VERSION}|${M}|${name}`);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode(VERSION), info },
    hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(65, 77), additionalData: info },
    key, raw.subarray(77)));
}

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [name, viewport] of [["phone", { width: 390, height: 844 }],
                                ["desktop", { width: 1280, height: 860 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("a provider account is added with its key sealed to the machine, and its models picked from a list", async ({ page }) => {
      const { priv, pub } = await machineKey();
      type Account = Record<string, unknown> & { id: string };
      let accounts: Account[] = [];
      const posted: string[] = [];
      const chosen: unknown[] = [];
      const machine = () => ({ machine_id: M, host: "KOMPUTER", repo_label: "", agents: ["claude-code"], last_seen: NOW,
        online: true, yours: true, usable: true, jobs: ["tree_run"], platform: "linux", capabilities: ["remote_sessions"],
        repos: [], account_settings: {}, providers: PRESETS, seal_key: pub,
        accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true }, ...accounts] });
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [machine()] } }));
      // the plane's model catalog: each model's price beside it, "price unknown" when it has none
      await page.route("**/v1/models/catalog", (r) => r.fulfill({ json: { checked: "2026-12-06", unit: "USD per 1M tokens",
        openrouter_checked: null, providers: [{ id: "deepseek", name: "DeepSeek", region: "cn", models: [
          { id: "deepseek-flash", price: { input: 0.27, output: 1.1 } }, { id: "deepseek-pro", price: null }] }] } }));
      await page.route(`**/v1/machine-accounts/${M}/providers`, async (r) => {
        const body = r.request().postData() ?? "";
        posted.push(body);
        const { id } = JSON.parse(body) as { id: string };
        accounts = [{ id, agent: "claude-code", name: "DeepSeek", standard: false, state: "listing",
          provider: { id: "deepseek", name: "DeepSeek", region: "global", endpoint: "", base_url: "" },
          models: {}, available: [], source: "", error: "" }];
        await r.fulfill({ status: 201, json: accounts[0] });
      });
      await page.route(`**/v1/machine-accounts/${M}/providers/*`, async (r) => {
        if (r.request().method() === "DELETE") {
          accounts = [];
          await r.fulfill({ json: { id: "x", removed: true } });
          return;
        }
        const { models } = JSON.parse(r.request().postData() ?? "{}") as { models: Record<string, string> };
        chosen.push(models);
        accounts = [{ ...accounts[0], state: "ready", models, name: `DeepSeek · ${models.model}` }];
        await r.fulfill({ json: accounts[0] });
      });
      await goHash(page, "settings?tab=machines");

      await page.getByTestId("provider-add").click();
      const choices = page.getByTestId("provider-choice");
      await expect(choices).toHaveText(["DeepSeek", "Qwen", "Xiaomi MiMo"]);
      // a provider of several plans offers them as a choice; one unchecked on its vendor's page says so
      await choices.nth(1).click();
      await expect(page.getByTestId("provider-endpoint").locator("option")).toHaveText(["Pay-as-you-go", "Coding Plan"]);
      await choices.nth(2).click();
      await expect(page.getByTestId("provider-unverified")).toBeVisible();
      await choices.nth(0).click();
      await expect(page.getByTestId("provider-endpoint")).toHaveCount(0);
      await expect(page.getByTestId("provider-docs")).toHaveAttribute("href", PRESETS[0].docs);
      const key = page.getByTestId("provider-key");
      await expect(key).toHaveAttribute("type", "password");
      await expect(page.getByTestId("provider-save")).toBeDisabled();
      await key.fill(KEY);
      expect(await page.content()).not.toContain(KEY);
      await fits(page, viewport.width);
      await page.getByTestId("provider-save").click();

      // the plane got only what it cannot read; the machine opens it
      await expect.poll(() => posted.length).toBe(1);
      expect(posted[0]).not.toContain(KEY);
      const body = JSON.parse(posted[0]) as { id: string; provider: string; endpoint: string; sealed: string; sealed_to: string };
      expect(Object.keys(body).sort()).toEqual(["endpoint", "id", "provider", "sealed", "sealed_to"]);
      expect(body.id).toMatch(/^claude-code:provider-deepseek-[0-9a-f]{6}$/);
      expect(body).toMatchObject({ provider: "deepseek", endpoint: "default", sealed_to: pub });
      expect(await openOnMachine(priv, body.id, body.sealed)).toBe(KEY);

      // waiting for the machine to ask the provider; then the list it fetched
      await expect(page.getByTestId("provider-account-listing")).toBeVisible();
      accounts = [{ ...accounts[0], available: ["deepseek-flash", "deepseek-flash[1m]", "deepseek-pro"], source: "provider" }];
      const main = page.getByTestId("provider-slot-model");
      await expect(main).toBeVisible({ timeout: 10_000 });
      await expect(main.locator("option")).toHaveText(["deepseek-flash · $0.27 in / $1.1 out per 1M",
        "deepseek-flash[1m] · $0.27 in / $1.1 out per 1M", "deepseek-pro · price unknown"]);
      // the preset's defaults where the list has them
      await expect(main).toHaveValue("deepseek-flash[1m]");
      await expect(page.getByTestId("provider-slot-haiku")).toHaveValue("deepseek-flash");
      await main.selectOption("deepseek-pro");
      await fits(page, viewport.width);
      await page.getByTestId("provider-models-save").click();
      await expect(page.getByTestId("provider-account-name")).toHaveText("DeepSeek · deepseek-pro");
      expect(chosen).toEqual([{ model: "deepseek-pro", opus: "deepseek-flash[1m]", sonnet: "deepseek-flash[1m]",
        haiku: "deepseek-flash", fast: "deepseek-flash" }]);
      // a choice for New session now; the key is shown nowhere, kept in no input
      await expect(page.getByTestId("machine-account-default")).toHaveCount(2);
      expect(await page.content()).not.toContain(KEY);
      expect(await page.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value).join("|")))
        .not.toContain(KEY);

      await page.getByTestId("provider-account-remove").click();
      await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
      await expect(page.getByTestId("provider-account")).toHaveCount(0);
    });

    test("a machine that reported no key yet says what to do; an older one offers no providers", async ({ page }) => {
      await signedIn(page);
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
        { machine_id: M, host: "KOMPUTER", repo_label: "", agents: ["claude-code"], last_seen: NOW, online: true,
          yours: true, usable: true, repos: [], account_settings: {}, providers: PRESETS, seal_key: null,
          accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true }] },
        { machine_id: "h-old", host: "OLDBOX", repo_label: "", agents: ["claude-code"], last_seen: NOW, online: true,
          yours: true, usable: true, repos: [], account_settings: {},
          accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true }] }] } }));
      await goHash(page, "settings?tab=machines");
      await page.getByTestId("provider-add").click();
      await expect(page.getByTestId("provider-no-key")).toContainText("has not reported a key to seal to");
      await expect(page.getByTestId("provider-accounts-none")).toContainText("update axor-wrap on OLDBOX");
      await fits(page, viewport.width);
    });
  });
}
