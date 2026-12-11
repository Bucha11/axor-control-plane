// Settings — notifications, connection, and the EE license check (Settings.tsx).
// The notification subscribe hits the real backend; the license verify rejects
// a bad payload offline.
import { expect, test } from "@playwright/test";
import { asFree, BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

test.describe("settings", () => {
  test.beforeEach(async ({ page }) => {
    await setConnection(page, { mode: "adapter" });
  });

  test("subscribes a webhook to a trigger", async ({ page }) => {
    await goHash(page, "settings?tab=alerts");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await page.getByPlaceholder(/https:\/\/hooks.example\/…/).fill("https://sink.e2e/hook");
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /Subscribe/ }).click();
    await expect(page.getByRole("button", { name: "subscribed" })).toBeVisible();
  });

  test("a double-click on Subscribe subscribes once, and the trail has one row", async ({ page, request }) => {
    // QA-020: one subscription, two "subscribed alerts to" rows on the audit trail
    let posts = 0;
    await page.route("**/v1/notifications/subscribe", async (route) => {
      posts += 1;
      await new Promise((ok) => setTimeout(ok, 300));
      await route.continue();
    });
    await goHash(page, "settings?tab=alerts");
    const url = `https://sink.e2e/once-${Date.now()}`;
    await page.getByPlaceholder(/https:\/\/hooks.example\/…/).fill(url);
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /Subscribe/ }).dblclick();
    await expect(page.getByRole("button", { name: "subscribed" })).toBeVisible();
    expect(posts).toBe(1);
    const trail = await (await request.get(`${BACKEND}/v1/audit`, { params: { action: "alert_subscribed", target: url } })).json();
    expect(trail.total).toBe(1);
  });

  test("a subscribed webhook can be unsubscribed", async ({ page }) => {
    // A registered webhook fired forever: removing one meant editing the
    // database, while the body it receives carries node ids, levels and a
    // permalink.
    await goHash(page, "settings?tab=alerts");
    const url = `https://sink.e2e/drop-${Date.now()}`;
    await page.getByPlaceholder(/https:\/\/hooks.example\/…/).fill(url);
    await page.getByRole("checkbox").first().check();
    await page.getByRole("button", { name: /Subscribe/ }).click();
    await expect(page.getByText(url)).toBeVisible();

    await page.getByRole("button", { name: `unsubscribe ${url}` }).click();
    await expect(page.getByText(url)).toHaveCount(0);
  });

  test("surfaces the dead-letter log (delivery honesty)", async ({ page }) => {
    await goHash(page, "settings?tab=alerts");
    // The failure-honesty log is always surfaced; its contents depend on prior
    // deliveries, so assert the section, not emptiness.
    await expect(page.getByText("ALERTS THAT COULD NOT BE DELIVERED")).toBeVisible();
  });

  test("a license file is picked, not pasted: read and verified at once", async ({ page }) => {
    await goHash(page, "settings");
    const text = '{"license":{},"sig":"deadbeef"}';
    const [sent] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith("/v1/license/verify")),
      page.getByLabel("license file").setInputFiles({
        name: "axor-license.json", mimeType: "application/json", buffer: Buffer.from(text) }),
    ]);
    expect(sent.postDataJSON().license_json).toBe(text);
    await expect(page.getByText(/malformed license|signature invalid/).first()).toBeVisible();
  });

  test("rejects an invalid EE license offline", async ({ page }) => {
    await goHash(page, "settings");
    // this plane is licensed (Team, playwright.config.ts): the fold is open by itself
    await page.getByTestId("license-paste").click();
    await page.getByPlaceholder('{"license": {...}, "sig": "…"}').fill('{"license":{},"sig":"deadbeef"}');
    // No vendor-key field: the key a license is checked against is the
    // deployment's (AXOR_VENDOR_PUBKEY), not something this form accepts.
    await expect(page.getByPlaceholder("vendor public key (hex)")).toHaveCount(0);
    await page.getByRole("button", { name: /Verify license/ }).click();
    // A 4xx from the verify endpoint surfaces as a red error line — in words,
    // not the raw JSON body (QA-018)
    await expect(page.getByText(/malformed license|signature invalid/).first()).toBeVisible();
    await expect(page.getByText(/^\d{3} \{"detail"/)).toHaveCount(0);
  });

  test("every trigger the backend emits can be subscribed to", async ({ page }) => {
    // A trigger that fires and cannot be subscribed to is a notification
    // nobody receives — which is how license_expiring and behavioral_drift sat
    // here, emitted by the backend and absent from this list.
    await goHash(page, "settings?tab=alerts");
    for (const label of [
      /its own run contradicts/,
      /a dangerous call went through/,
      /a call the rules would refuse went through/,
      /agents did worse after the team memory changed/,
      /a context health check came out worse/,
      /restricted further/,
      /behaviour drifted/,
      /suspicious across sessions/,
      /stopped reporting/,
      /a policy change breaks a case you kept/,
    ]) {
      await expect(page.getByLabel(label)).toBeVisible();
    }
    // a license that expires is a licensed workspace's news: this one is on Team
    await expect(page.getByLabel(/the license is about to expire/)).toBeVisible();
  });

  test("an owner's Settings does not ask for what they cannot have (QA-042)", async ({ page }) => {
    // every load: GET /v1/funnel (the operator's) → 403, GET /v1/license/invoice
    // with no license → 404
    await page.route("**/v1/auth/status", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate", "admin"],
                             guest_sessions: false, guest: false, operator: false }) }));
    const asked: string[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === "GET" && (path === "/v1/funnel" || path === "/v1/license/invoice")) asked.push(path);
    });
    await goHash(page, "settings?tab=billing");
    await expect(page.getByTestId("billing-months")).toBeVisible();
    await page.getByTestId("settings-tab-workspace").click();
    await expect(page.getByTestId("license-fold")).toBeVisible();
    expect(asked).toEqual([]);
  });

  test("each month opens to its statement: the peak day it is billed on", async ({ page }) => {
    // The meter and its statement were reachable only by curl, then lived in
    // two panels beside the bill; they are the month rows' own detail now.
    await goHash(page, "settings?tab=billing");
    const months = page.getByTestId("billing-months");
    await expect(months).toBeVisible();
    await months.getByRole("button").first().click();
    await expect(months.getByTestId("bill-nodes").first()).toContainText("governed nodes at the peak");
  });

  test("the license panel reports the live posture, not just a paste", async ({ page }) => {
    // It rendered only the response to a verify, so a deployment licensed
    // months ago showed nothing until somebody pasted again — and the fields
    // with a deadline attached were not rendered at all.
    // this plane is licensed (Team, playwright.config.ts): the fold opens on it by itself
    await goHash(page, "settings");
    await expect(page.getByText("active · e2e · team · expires 2999-01-01")).toBeVisible();
    await expect(page.getByText(/no auto-renewal/)).toBeVisible();
    await expect(page.getByText(/usage not reported/)).toBeVisible();
  });

  test("license and billing words that do not contradict themselves (QA-035)", async ({ page }) => {
    // "no license active" sat beside "auto-renewal configured (AXOR_LICENSE_RENEWAL_URL)";
    // the paid-plan estimate called Team's $299 base "so far this month" with nothing used
    await page.route("**/v1/license/status", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ active: false, vendor_key_configured: true, licensed_to: "Acme",
                             auto_renewal: true, usage_reporting: false, hosted: false }) }));
    await page.route("**/v1/license/billing", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({
        plan: { tier: "community", licensed: false, organization: null, expires_at: null, base: "$0.00",
                base_cents: 0, per_node_cents: 0, seat: "$0.00", seat_cents: 0, included_nodes: 1,
                included_developers: 3, priced: true },
        current: null, history: [], forecast: null,
        if_paid: [{
          tier: "team", month: "2026-11", workspace_tier: "team", base: "$299.00", base_cents: 29900,
          included_nodes: 10, peak_nodes: 0, peak_day: null, billable_nodes: 0, overage: "$0.00",
          overage_cents: 0, included_developers: 0, active_developers: 0, billable_developers: 0,
          seats: "$0.00", seat_cents: 0, total: "$299.00", total_cents: 29900, provisional: true,
          priced: true, note: "", computed_on: "2026-11-27", developers: [] }],
      }) }));
    await goHash(page, "settings");
    const fold = page.getByTestId("license-fold");
    await fold.locator("summary").click();
    await expect(fold).toContainText("no license active on this deployment");
    await expect(fold).toContainText("a license applied here will renew itself before it expires");
    await expect(fold).not.toContainText("AXOR_");
    await page.getByTestId("settings-tab-billing").click();
    // one paid plan that fits, said as what this month WOULD come to — not a
    // base price called "so far this month" (QA-035)
    const hint = page.getByTestId("billing-upgrade-hint");
    await expect(hint).toContainText("this month would come to $299.00");
    await expect(hint).not.toContainText("so far this month");
  });

  test("tabs follow the journey:a coding team sees no security tab, plain alerts, keys with the lines to use them", async ({ page }) => {
});

  test("billing says how long the plan keeps runs", async ({ page }) => {
    await page.route("**/v1/license/entitlements", (r) => r.fulfill({ json: {
      tier: "community", free: true, developers: 1, agent_families: 1, agent_family: null,
      locked: {}, locked_trees: {}, reasons: {}, retention_days: 7 } }));
    await goHash(page, "settings");
    await page.getByTestId("settings-tabs").getByRole("tab", { name: "billing" }).click();
    await expect(page.getByTestId("billing-retention")).toContainText("runs are kept 7 days — a higher plan keeps more");
  });

  test("tabs follow the journey: a coding team sees no security tab, plain alerts, keys with the lines to use them", async ({ page }) => {
    await page.addInitScript(() => {
      const raw = localStorage.getItem("axor-app");
      const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
      data.state.journey = "coding";
      data.state.menuAll = false;
      localStorage.setItem("axor-app", JSON.stringify(data));
    });
    await asFree(page);
    await goHash(page, "settings");
    const tabs = page.getByTestId("settings-tabs");
    await expect(tabs.getByRole("tab", { name: "workspace" })).toHaveAttribute("aria-selected", "true");
    await expect(tabs.getByRole("tab", { name: "security" })).toHaveCount(0);
    await tabs.getByRole("tab", { name: "billing" }).click();
    await expect(page.getByTestId("billing-plan")).toContainText("Free");
    await expect(page.getByTestId("billing-months")).toContainText("DEVELOPERS");
    await expect(page.getByTestId("billing-months")).not.toContainText("AGENTS AT PEAK");
    // on the free plan: month by month at $0, and the one paid plan that fits
    await expect(page.getByTestId("billing-months")).toContainText("so far");
    await expect(page.getByTestId("billing-upgrade-hint")).toContainText("On Coding, this month would come to");
    await expect(page.getByTestId("billing-upgrade-hint")).not.toContainText("Security");
    await tabs.getByRole("tab", { name: "alerts" }).click();
    await expect(page).toHaveURL(/tab=alerts/);
    await expect(page.getByLabel(/its own run contradicts/)).toBeVisible();
    await expect(page.getByLabel(/restricted further/)).toHaveCount(0);
    await tabs.getByRole("tab", { name: "connect agents" }).click();
    await expect(page.getByTestId("keys-open")).toContainText("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  });

  test("a member makes a key for their own machine — not only the owner", async ({ page }) => {
    await page.route("**/v1/auth/status", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ auth_enabled: true, authenticated: true, scopes: ["read", "ingest"] }) }));
    let made = false;
    await page.route("**/v1/keys/mine", (r) => {
      if (r.request().method() === "POST") {
        made = true;
        return r.fulfill({ status: 201, contentType: "application/json",
          body: JSON.stringify({ key_id: "k_dev2", secret: "ak_dev2secret", scopes: ["ingest"], node_id: null }) });
      }
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(made
        ? [{ key_id: "k_dev2", label: "dev2@acme.io · coding agents", created_ts: "2026-11-21T18:00:00Z", scopes: ["ingest"] }]
        : []) });
    });
    await goHash(page, "settings?tab=connect");
    const mine = page.getByTestId("my-keys");
    await expect(mine).toContainText("A key for your machine");
    await page.getByTestId("my-key-create").click();
    // the one setup line: install and connect, nothing per repository after it
    await expect(page.getByTestId("my-key-connect")).toHaveText(/^& \(\[scriptblock\]::Create\(\(irm https:\/\/useaxor\.net\/install\.ps1\)\)\) http\S+ ak_dev2secret$/);
    await expect(page.getByTestId("my-key-steps")).toContainText("--key ak_dev2secret");
    await expect(mine).toContainText("k_dev2");
  });

  test("the owner changes what a key may do, in place", async ({ page }) => {
    await page.route("**/v1/auth/status", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate", "admin"] }) }));
    let scopes = ["ingest"];
    let put: unknown = null;
    await page.route("**/v1/keys", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify([{ key_id: "k_dev2", scopes, label: "dev2@acme.io · coding agents",
                              created_ts: "2026-11-21T18:00:00Z", node_id: null }]) }));
    await page.route("**/v1/keys/k_dev2", async (r) => {
      put = r.request().postDataJSON();
      scopes = (put as { scopes: string[] }).scopes;
      await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ key_id: "k_dev2", scopes }) });
    });
    await goHash(page, "settings?tab=connect");
    const role = page.getByLabel("role of k_dev2");
    await expect(role).toHaveValue("agent");
    await role.selectOption("agent+read");
    await expect(role).toHaveValue("agent+read");
    expect(put).toEqual({ scopes: ["read", "ingest"] });
  });

  test("a double-click on make a key makes one key", async ({ page }) => {
    // QA-017: the second click got through before the button turned disabled —
    // two keys minted, the second secret never shown
    await page.route("**/v1/auth/status", (r) => r.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify({ auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate", "admin"] }) }));
    let posts = 0;
    await page.route("**/v1/keys", async (r) => {
      if (r.request().method() !== "POST") {
        return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      }
      posts += 1;
      await new Promise((ok) => setTimeout(ok, 300));
      await r.fulfill({ status: 201, contentType: "application/json",
        body: JSON.stringify({ key_id: `k_${posts}`, secret: `ak_secret${posts}`, scopes: ["ingest"], node_id: null }) });
    });
    await goHash(page, "settings?tab=connect");
    await page.getByTestId("key-mint").dblclick();
    await expect(page.getByTestId("key-minted")).toContainText("ak_secret1");
    expect(posts).toBe(1);
    // QA-041: the "shown once" box had no padding — its text touched the border
    expect(await page.getByTestId("key-minted").evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("8px");
  });

  test("production sees how the plane is protected, wall by wall", async ({ page }) => {
    await goHash(page, "settings?tab=security");
    const posture = page.getByTestId("security-posture");
    await expect(posture).toContainText("down — fine on your own machine, not for a deployment");
    await expect(posture.getByTestId("posture-auth")).toContainText("set AXOR_API_TOKEN");
    await expect(posture.getByTestId("posture-command_signing")).toContainText("AXOR_OPERATOR_KEYS");
    await expect(page.getByTestId("federation-vault")).toBeVisible();
  });

  test("a workspace makes its own vault token, shown once (QA-007)", async ({ page }) => {
    // stubbed: a real token on the shared test plane would lock the vault for other specs
    let set = false;
    await page.route("**/v1/vault/tokens", (r) => r.fulfill({ json: {
      creds: { set, since: set ? "2026-11-27T10:00:00+00:00" : null, by: set ? "ada@acme.io" : null, deployment: false },
      signing: { set: false, since: null, by: null, deployment: false } } }));
    let posts = 0;
    await page.route("**/v1/vault/tokens/creds", (r) => {
      posts += 1; set = true;
      return r.fulfill({ status: 201, json: { subsystem: "creds", token: "axv_creds_secret1",
                                              header: "X-Vault-Creds-Token" } });
    });
    await goHash(page, "settings?tab=security");
    await page.getByTestId("vault-token-creds-make").dblclick();
    await expect(page.getByTestId("vault-token-shown")).toContainText("axv_creds_secret1");
    await expect(page.getByTestId("vault-token-shown")).toContainText("X-Vault-Creds-Token");
    await expect(page.getByTestId("vault-token-creds")).toContainText("ada@acme.io");
    await expect(page.getByTestId("vault-token-signing-make")).toBeVisible();
    expect(posts).toBe(1);
  });

  test("security: the cards stay in the column, the enrol error sits under enrol (QA-041)", async ({ page }) => {
    // SIGNING COMMANDS stuck out past the column's right edge, and a refused
    // enrolment was said under PUBLIC KEYS, a section below the form
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.route("**/v1/vault/creds/enroll", (r) => r.fulfill({ status: 400, contentType: "application/json",
      body: JSON.stringify({ detail: "needs at least one node in scope_nodes" }) }));
    await goHash(page, "settings?tab=security");
    const row = page.getByTestId("federation-vault");
    await expect(row).toBeVisible();
    const right = (await row.boundingBox())!;
    for (const card of await row.locator(":scope > div").all()) {
      const box = (await card.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(right.x + right.width + 0.5);
    }
    await page.getByRole("button", { name: "enrol a credential" }).click();
    const form = page.getByTestId("enrol-form");
    await form.getByLabel("tool", { exact: true }).fill("qa2tool");
    await form.getByLabel("endpoint").fill("https://api.example.com");
    await form.getByLabel("secret").fill("s3cret");
    await form.getByRole("button", { name: "enrol", exact: true }).click();
    await expect(form).toContainText("needs at least one node in scope_nodes");
  });

  test("billing: the plan, month by month, and one paid plan that fits", async ({ page }) => {
    // The tab showed a free workspace Coding, Team and Security side by side
    // and no months at all: now the months, at $0 on Free, and one line for
    // the plan that fits.
    const st = (month: string, devs: number, peak: number, provisional: boolean) => ({
      month, organization: "", workspace_tier: "community", currency: "USD", base_cents: 0,
      base: "$0.00", included_nodes: 1, peak_nodes: peak, peak_day: null, billable_nodes: 0,
      overage_cents: 0, overage: "$0.00", included_developers: 0, active_developers: devs,
      billable_developers: devs, seats: "$0.00", seat_cents: 0, total: "$0.00", total_cents: 0,
      provisional, priced: true, note: "", computed_on: "2026-11-27",
      developers: [{ developer: "dev-aaaaaaaaaaaa", sessions: 3, agents: ["claude-code"], first_day: `${month}-02`, seated: true }],
      seat_cap: null, over_cap: 0 });
    await page.route("**/v1/license/billing", (r) => r.fulfill({ json: {
      plan: { tier: "community", licensed: false, organization: "", expires_at: null, base: "$0.00",
              base_cents: 0, per_node_cents: 0, seat: "$0.00", seat_cents: 0, included_nodes: 1,
              included_developers: 0, priced: true },
      current: st("2026-11", 2, 3, true),
      history: [st("2026-10", 1, 2, false), st("2026-09", 1, 1, false)],
      if_paid: [
        { tier: "coding", ...st("2026-11", 2, 3, true), workspace_tier: "coding", total: "$200.00", total_cents: 20000 },
        { tier: "team", ...st("2026-11", 2, 3, true), workspace_tier: "team", total: "$379.00", total_cents: 37900 },
        { tier: "security", ...st("2026-11", 2, 3, true), workspace_tier: "security", total: "$1,500.00", total_cents: 150000 }],
      forecast: null } }));
    await goHash(page, "settings?tab=billing");
    await expect(page.getByTestId("billing-plan")).toContainText("Free");
    const months = page.getByTestId("billing-months");
    // each month names its own plan, not one plan for all of them (QA-303)
    await expect(page.getByText("MONTH BY MONTH", { exact: true })).toBeVisible();
    await expect(page.getByTestId("billing-month-2026-11")).toContainText("2026-11 · so far");
    await expect(page.getByTestId("billing-month-2026-10")).toContainText("$0.00");
    await expect(page.getByTestId("billing-month-2026-09")).toBeVisible();
    await page.getByTestId("billing-month-2026-10").getByRole("button").click();
    await expect(page.getByTestId("billing-month-2026-10")).toContainText("dev-aaaaaaaa");
    // Free's seats cost nothing: no per-seat price written into the line
    await expect(page.getByTestId("billing-month-2026-10")).not.toContainText("×");
    // one plan, the cheapest that fits — not three side by side
    const hint = page.getByTestId("billing-upgrade-hint");
    await expect(hint).toContainText("On Coding, this month would come to $200.00");
    await expect(page.getByText("Security Workspace")).toHaveCount(0);
  });
});

test.describe("developer seats on a paid plan", () => {
  const st = (developers: object[], extra: object = {}) => ({
    month: "2026-11", workspace_tier: "coding", base: "$0.00", base_cents: 0, included_nodes: 1,
    peak_nodes: 0, peak_day: null, billable_nodes: 0, overage: "$0.00", overage_cents: 0,
    included_developers: 0, active_developers: 2, billable_developers: 2, seats: "$50.00",
    seat_cents: 5000, total: "$50.00", total_cents: 5000, provisional: true, priced: true,
    note: "", computed_on: "2026-11-23", developers, ...extra,
  });

  test("this month's seats, where the bill is heading, and a limit an admin sets", async ({ page }) => {
    await page.addInitScript(() => {
      const raw = localStorage.getItem("axor-app");
      const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
      data.state.journey = "coding";
      localStorage.setItem("axor-app", JSON.stringify(data));
    });
    let cap: number | null = null;
    const put: unknown[] = [];
    await page.route("**/v1/license/seat-cap", async (route) => {
      const body = route.request().postDataJSON() as { cap: number | null };
      put.push(body);
      cap = body.cap;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ seat_cap: cap }) });
    });
    await page.route("**/v1/license/billing", (route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({
        plan: { tier: "coding", licensed: true, organization: "Acme", expires_at: null, base: "$0.00",
                base_cents: 0, per_node_cents: 0, seat: "$25.00", seat_cents: 2500, included_nodes: 1,
                included_developers: 0, priced: true },
        current: st([
          { developer: "ada@acme.io", sessions: 4, agents: ["claude-code"], first_day: "2026-11-02", seated: true },
          { developer: "bo@acme.io", sessions: 1, agents: ["codex"], first_day: "2026-11-09", seated: true },
        ], { seat_cap: cap, over_cap: 0 }),
        history: [], if_paid: [],
        forecast: { developers_so_far: 2, likely: [{ developer: "cy@acme.io", last_day: "2026-10-30" }],
                    projected_developers: cap ? Math.min(cap, 3) : 3,
                    projected_total_cents: 7500, projected_total: cap === 2 ? "$50.00" : "$75.00",
                    seat_cap: cap, seats_left: cap === null ? null : cap - 2, next_seat_cents: 2500 },
      }) }));
    await goHash(page, "settings?tab=billing");
    const seats = page.getByTestId("billing-seats");
    await expect(seats.getByTestId("seats-so-far")).toContainText("2 developers so far · $50.00");
    await expect(seats.getByTestId("seats-forecast")).toContainText("3 developers → $75.00");
    await expect(seats.getByTestId("seats-forecast")).toContainText("cy@acme.io ran agents in the last 30 days");
    await expect(seats.getByTestId("seats-list")).toContainText("ada@acme.io");
    await seats.getByTestId("seat-cap-edit").click();
    // the preview read "$-25.00" and "$25000000000.00" (QA-138)
    await seats.getByTestId("seat-cap-input").fill("-1");
    await expect(seats.getByTestId("seat-cap")).toContainText("a whole number of seats, 1 to 10,000");
    await expect(seats.getByTestId("seat-cap")).not.toContainText("$-");
    await seats.getByTestId("seat-cap-input").fill("1000000000");
    await expect(seats.getByTestId("seat-cap")).toContainText("a whole number of seats, 1 to 10,000");
    await seats.getByTestId("seat-cap-input").fill("2");
    await expect(seats.getByTestId("seat-cap")).toContainText("at most $25.00 × 2 = $50.00 a month");
    await seats.getByTestId("seat-cap-save").click();
    await expect(seats.getByTestId("seat-cap")).toContainText("2 · 0 left");
    await expect(seats.getByTestId("seats-forecast")).toContainText("2 developers → $50.00");
    expect(put).toEqual([{ cap: 2 }]);
  });
});

test("the audit trail: who did what to which agent; its export is the Business plan's", async ({ page, request }) => {
  const node = uniqueNode("audited");
  await seedNode(request, node);
  await request.post(`${BACKEND}/v1/plane/${node}/command`, { data: { version: 1, state: { paused: true } } });
  await request.post(`${BACKEND}/v1/plane/${node}/command`,
    { data: { version: 2, state: { budget_cap_calls: 25 } } });
  // this plane is on Team, which has the whole trail: the page sees a workspace
  // below Business (the backend's window and 402 are test-covered there)
  await page.route("**/v1/audit?*", async (r) =>
    r.fulfill({ json: { ...(await (await r.fetch()).json()), window_days: 30 } }));
  await page.route("**/v1/audit/export?*", (r) => r.fulfill({ status: 402, json: { detail: {
    error: "plan_required", plan: "business",
    detail: "exporting the audit trail is on the Business plan ($40 per developer) — see Pricing" } } }));
  await goHash(page, "settings?tab=audit");
  const trail = page.getByTestId("audit-trail");
  await trail.getByPlaceholder("agent, rule, key…").fill(node);
  const rows = trail.getByTestId("audit-row");
  await expect(rows).toHaveCount(2);
  // the act in words, then whom it was done to
  await expect(rows.nth(0)).toContainText("capped the calls of");
  await expect(rows.nth(0)).toContainText(node);
  await expect(rows.nth(0)).toContainText("25 calls");
  await expect(rows.nth(1)).toContainText("paused");
  // without a Business license: the last 30 days, and no export
  await expect(trail.getByTestId("audit-window")).toContainText("the last 30 days");
  await trail.getByTestId("audit-export-csv").click();
  await expect(trail).toContainText("exporting the audit trail is on the Business plan");
  // the trail is a hash chain, and it is untouched
  await trail.getByTestId("trail-verify").click();
  await expect(trail.getByTestId("trail-ok")).toContainText("untouched");
});

test("on the hosted plane, a card plan has nothing to paste (QA-139)", async ({ page }) => {
  // there is no file on the hosted plane: a plan bought by card installs itself,
  // so the drop zone and the paste box were a dead end — the plan is named instead
  await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
    active: true, vendor_key_configured: true, hosted: true, auto_renewal: true,
    licensed_to: "org_acme", workspace_tier: "coding", expires_at: "2999-01-01" } }));
  await goHash(page, "settings?tab=workspace");
  await expect(page.getByTestId("license-hosted")).toHaveText("your plan: coding · change it in Pricing");
  await expect(page.getByTestId("license-fold")).toHaveCount(0);
  await expect(page.getByTestId("license-drop")).toHaveCount(0);
  await expect(page.getByText("LICENSE · the file you were sent")).toHaveCount(0);
  await page.getByTestId("license-hosted").getByRole("button", { name: "Pricing" }).click();
  await expect(page).toHaveURL(/#\/?pricing/);
});

test("a self-hosted plane keeps the license file: dropped or pasted", async ({ page }) => {
  await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
    active: false, vendor_key_configured: true, hosted: false, auto_renewal: false } }));
  await goHash(page, "settings?tab=workspace");
  await expect(page.getByText("LICENSE · the file you were sent")).toBeVisible();
  await page.getByTestId("license-fold").locator("summary").click();
  await expect(page.getByTestId("license-drop")).toBeVisible();
  await expect(page.getByTestId("license-hosted")).toHaveCount(0);
});

test("self-hosted, paid with the page closed: Settings fetches the license now (SH-3)", async ({ page }) => {
  await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
    active: false, vendor_key_configured: true, hosted: false, licensed_to: "org_install",
    auto_renewal: true, usage_reporting: true, card_checkout_blocker: null, claim_open: true } }));
  let claims = 0;
  await page.route("**/v1/license/claim", (r) => { claims += 1; return r.fulfill({ json: { installed: false, active: false } }); });
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "settings?tab=workspace");
  await page.getByTestId("license-fold").locator("summary").click();
  const fold = page.getByTestId("license-fold");
  await expect(fold).toContainText("fetched by this install after the payment");
  await page.getByTestId("license-claim").getByRole("button", { name: "fetch the license you paid for" }).click();
  await expect(page.getByTestId("license-claim")).toContainText("not there yet");
  expect(claims).toBeGreaterThan(0);
});
