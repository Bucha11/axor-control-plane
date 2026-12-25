// Pricing: three plans, one price — what Team costs for so many developers and
// production agents (src/quote.ts, the same numbers as the backend's
// ee/pricing.py), and buying it by card.
import { expect, test } from "@playwright/test";
import { asFree, goHash, setConnection } from "./helpers";

test("one price: the calculator counts developers and production agents", async ({ page }) => {
  await goHash(page, "pricing");
  const calc = page.getByTestId("pricing-calculator");
  const cost = async (devs: number, agents: number, says: string) => {
    await calc.getByTestId("calc-devs").fill(String(devs));
    await calc.getByTestId("calc-agents").fill(String(agents));
    await expect(calc.getByTestId("calc-total")).toHaveText(says);
  };
  // up to three developers and one production agent: free, with one agent family
  await cost(3, 1, "Free — $0");
  await expect(calc.getByTestId("calc-lines")).toContainText("together are Team: $120 / month");
  await cost(4, 0, "Team — $120 / month");
  await cost(5, 0, "Team — $150 / month");
  await cost(10, 3, "Team — $390 / month");
  await expect(calc.getByTestId("calc-lines")).toHaveText("10 developers × $30 + 3 production agents × $30");
  await cost(10, 10, "Team — $600 / month");
  await expect(calc.getByTestId("calc-contract")).toHaveCount(0);
  await cost(0, 50, "Team — $1,500 / month");
  await cost(60, 40, "Team — $3,000 / month");
  await expect(calc.getByTestId("calc-contract")).toContainText("a contract can cost less");
  // a number past the cap is held at it, and said so (QA-013)
  await expect(calc.getByTestId("calc-capped")).toHaveCount(0);
  await calc.getByTestId("calc-agents").fill("1000000");
  await expect(calc.getByTestId("calc-agents")).toHaveValue("10000");
  await expect(calc.getByTestId("calc-capped")).toContainText("counts up to 10,000");
});

test("three plans, and only what ships: nothing planned, no safety for sale", async ({ page }) => {
  await goHash(page, "pricing");
  await expect(page.locator('[data-testid^="tier-"]')).toHaveCount(3);
  await expect(page.getByTestId("tier-community")).toContainText("Free");
  await expect(page.getByTestId("tier-community")).toContainText("the dangerous ones refused");
  await expect(page.getByTestId("tier-team")).toContainText("$30 / month");
  await expect(page.getByTestId("tier-team")).toContainText("the same per production agent");
  await expect(page.getByTestId("tier-team")).toContainText("one writes, another reviews");
  await expect(page.getByTestId("tier-enterprise")).toContainText("legal hold");
  await expect(page.locator("body")).not.toContainText(/planned|roadmap/i);
  await expect(page.locator("body")).toContainText("a license never decides what gets blocked");
});

// Card checkout: Paddle.js stubbed, so the test sees exactly what would be
// opened — the rung's price, and the organization a license must name here.
const PADDLE_STUB = `
  window.__paddle = [];
  window.Paddle = {
    Environment: { set: (e) => window.__paddle.push(["env", e]) },
    Initialize: (o) => { window.__paddleInit = o.eventCallback; window.__paddle.push(["init", o.token]); },
    Checkout: { open: (o) => window.__paddle.push(["open", o]) },
  };`;

const CLAIM = "c".repeat(64);

async function licensedTo(page: import("@playwright/test").Page, org?: string, hosted = false,
                          blocker: string | null = null) {
  await page.route("**/v1/license/status", (route) => route.fulfill({
    json: { active: false, vendor_key_configured: true, hosted, card_checkout_blocker: blocker,
            ...(org ? { licensed_to: org } : {}) },
  }));
  // what the checkout carries comes from the plane: self-hosted, a claim (SH-3)
  await page.route("**/v1/license/checkout", (route) => route.fulfill({
    json: { org, hosted, claim: hosted ? null : CLAIM },
  }));
  await page.route("https://cdn.paddle.com/**", (route) => route.fulfill({
    contentType: "application/javascript", body: PADDLE_STUB,
  }));
}

test("a paid plan opens card checkout naming who the license is for", async ({ page }) => {
  await licensedTo(page, "Acme Inc");
  await goHash(page, "pricing");
  await expect(page.getByTestId("card-needs-org")).toHaveCount(0);
  await page.getByTestId("cta-team").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __paddle: unknown[] }).__paddle))
    .toEqual([
      ["env", "sandbox"],
      ["init", "test_e2e_token"],
      ["open", { items: [{ priceId: "pri_team", quantity: 1 }],
                 customData: { org: "Acme Inc", hosted: false, claim: CLAIM } }],
    ]);
});

test("the checkout says why nothing is due today, and knows who is paying (QA-014)", async ({ page }) => {
  await licensedTo(page, "Acme Inc");
  // signed in: who is signed in lives in the session half of the store
  await page.addInitScript(() => {
    window.localStorage.setItem("axor-app", JSON.stringify({ state: {}, version: 0 }));
    window.sessionStorage.setItem("axor-app", JSON.stringify(
      { state: { identityEmail: "buyer@acme.test" }, version: 0 }));
  });
  await goHash(page, "pricing");
  await expect(page.getByTestId("tier-team").getByTestId("card-billed-later"))
    .toContainText("each month is billed when it ends");
  await page.getByTestId("cta-team").click();
  await expect.poll(() => page.evaluate(() =>
    ((window as unknown as { __paddle?: unknown[] }).__paddle ?? []).at(-1)))
    .toEqual(["open", { items: [{ priceId: "pri_team", quantity: 1 }],
                        customData: { org: "Acme Inc", hosted: false, claim: CLAIM },
                        customer: { email: "buyer@acme.test" } }]);
});

test("with nobody to issue a license to, it says what is missing", async ({ page }) => {
  await licensedTo(page);
  await goHash(page, "pricing");
  const team = page.getByTestId("tier-team");
  await expect(team.getByTestId("card-needs-org")).toContainText("set AXOR_ORG");
  // nothing to click: an e-mail does not set AXOR_ORG
  await expect(page.getByTestId("cta-team")).toHaveCount(0);
});

test("signed out, a paid plan signs in first and comes back to its checkout, once", async ({ page }) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: r.request().headers()["authorization"]
    ? { auth_enabled: true, authenticated: true, guest_sessions: false, scopes: ["read", "ingest", "operate", "admin"] }
    : { auth_enabled: true, authenticated: false, guest_sessions: false, scopes: [] } }));
  await page.route("**/v1/license/status", (r) => r.request().headers()["authorization"]
    ? r.fulfill({ json: { active: false, vendor_key_configured: true, hosted: true, licensed_to: "org_acme" } })
    : r.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await page.route("**/v1/license/checkout", (r) => r.fulfill({ json: { org: "org_acme", hosted: true, claim: null } }));
  await page.route("https://cdn.paddle.com/**", (r) => r.fulfill({ contentType: "application/javascript", body: PADDLE_STUB }));
  await page.route("**/identity/v1/login", (r) => r.fulfill({ json: {
    access_token: "acc-token", refresh_token: "ref-token", token_type: "Bearer", expires_in: 900,
    user: { user_id: "usr_1", email: "ada@acme.io" }, org: { org_id: "org_acme", role: "owner", tier: "community" } } }));
  await goHash(page, "pricing");
  const cta = page.getByTestId("cta-team");
  await expect(cta).toHaveText("Sign in to get Team");
  await expect(cta).not.toHaveAttribute("href", /mailto:/);
  // the contract tier is still a conversation
  await expect(page.getByTestId("cta-enterprise")).toHaveAttribute("href", /^mailto:/);
  await cta.click();
  await expect(page).toHaveURL(/#\/signin\?next=/);
  const screen = page.getByTestId("sign-in-screen");
  await screen.getByLabel("email", { exact: true }).fill("ada@acme.io");
  await screen.getByLabel("password").fill("correct horse");
  await screen.getByRole("button", { name: "log in", exact: true }).click();
  // back on Pricing, and the plan's checkout opens
  const opened = () => page.evaluate(() =>
    ((window as unknown as { __paddle?: [string, { items?: { priceId: string }[] }][] }).__paddle ?? [])
      .filter(([k]) => k === "open").map(([, o]) => o.items?.[0].priceId));
  await expect.poll(opened).toEqual(["pri_team"]);
  await expect(page).toHaveURL(/#\/pricing$/);
  // signed in as the owner the card is the checkout, not an e-mail
  await expect(cta).toHaveText("Get Team");
  await expect(cta).not.toHaveAttribute("href", /mailto:/);
  // not again on a reload
  await page.reload();
  await expect(page.getByTestId("tier-team")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await opened()).toEqual([]);
});

test("a guest's paid plan is a sign-up, not an e-mail", async ({ page }) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: (r.request().headers()["authorization"] ?? "").includes("gs_")
    ? { auth_enabled: true, authenticated: true, guest: true, guest_sessions: true, scopes: ["read", "ingest", "operate"] }
    : { auth_enabled: true, authenticated: false, guest_sessions: true, scopes: [] } }));
  await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 201, json: {
    token: "gs_e2e_guest_token", org: "guest_e2e", ttl_seconds: 1800,
    expires_at: new Date(Date.now() + 29 * 60_000).toISOString() } }));
  await page.route("**/identity/v1/signup-mode", (r) => r.fulfill({ json: { mode: "open", signup: true } }));
  await goHash(page, "pricing");
  await page.waitForFunction(() => (sessionStorage.getItem("axor-app") ?? "").includes("gs_e2e_guest_token"));
  const team = page.getByTestId("tier-team");
  await expect(team.getByTestId("card-needs-org")).toContainText("a guest session has no workspace to license");
  await expect(page.getByTestId("cta-team")).toHaveText("Sign up to get Team");
  await page.getByTestId("cta-team").click();
  await expect(page.getByTestId("sign-in-screen").getByRole("button", { name: "create workspace" })).toBeVisible();
});

test("self-hosted, not set up to pay by card: the card says what the install lacks (SH-5)", async ({ page }) => {
  await licensedTo(page, "org_install", false, "set AXOR_USAGE_REPORTING=1 — a card plan is billed from the month's developer and node counts");
  await goHash(page, "pricing");
  const team = page.getByTestId("tier-team");
  await expect(team.getByTestId("card-needs-setup")).toContainText("AXOR_USAGE_REPORTING=1");
  await expect(page.getByTestId("cta-team")).toHaveAttribute("href", /^mailto:/);
});

test("self-hosted, after paying: the page fetches the license and says so (SH-3, SH-4)", async ({ page }) => {
  await licensedTo(page, "org_install");
  let claims = 0;
  await page.route("**/v1/license/claim", (route) => { claims += 1; return route.fulfill({ json: { installed: false, active: false } }); });
  await goHash(page, "pricing");
  await page.getByTestId("cta-team").click();
  await expect.poll(() => page.evaluate(() =>
    ((window as unknown as { __paddle?: unknown[] }).__paddle ?? []).length)).toBeGreaterThan(2);
  // the stub's checkout completes: Paddle.js says so through its event callback
  await page.evaluate(() => {
    const init = (window as unknown as { __paddleInit?: (e: { name: string }) => void }).__paddleInit;
    init?.({ name: "checkout.completed" });
  });
  await expect(page.getByTestId("plan-note")).toContainText("fetching this install's license");
  await expect.poll(() => claims, { timeout: 15_000 }).toBeGreaterThan(0);
});

test("on the hosted plane the checkout says so, for the license to be installed here", async ({ page }) => {
  await licensedTo(page, "org_acme", true);
  // a slow plane: the button waits for it, it led to the sign-in page meanwhile
  await page.route("**/v1/license/status", async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.fallback();
  });
  await goHash(page, "pricing");
  await page.getByTestId("cta-team").click();
  // Paddle.js loads after the click: until it has, there is no __paddle to
  // read, and the poll must go round again rather than throw
  await expect.poll(() => page.evaluate(() =>
    ((window as unknown as { __paddle?: unknown[] }).__paddle ?? []).at(-1)))
    .toEqual(["open", { items: [{ priceId: "pri_team", quantity: 1 }],
                        customData: { org: "org_acme", hosted: true } }]);
});

test("on the hosted plane, nobody signed in is told to sign in", async ({ page }) => {
  await licensedTo(page, undefined, true);
  await goHash(page, "pricing");
  await expect(page.getByTestId("tier-team").getByTestId("card-needs-org"))
    .toContainText("sign in to a workspace");
});

test("a hosted guest is told to sign in, not handed a link that does nothing", async ({ page }) => {
  // the hosted posture, as e2e/guest.spec.ts puts it on the wire
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: false, scopes: [], guest_sessions: true, guest: false } }));
  await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 201, json: {
    token: "gs_e2e_pricing", org: "guest_e2e", ttl_seconds: 1800,
    expires_at: new Date(Date.now() + 20 * 60_000).toISOString() } }));
  // what the plane answers a guest on /v1/license (guests.ACCOUNT_ONLY)
  await page.route("**/v1/license/status", (r) => r.fulfill({ status: 403, json: {
    error: "account_required", feature: "licences" } }));
  await setConnection(page, { mode: "demo" });
  await goHash(page, "pricing");
  await expect(page.getByTestId("tier-team").getByTestId("card-needs-org"))
    .toContainText("sign up or sign in to pay by card");
});

test("the Connect copy quotes the card's price (QA-012)", async ({ page }) => {
  await asFree(page);
  await setConnection(page, { mode: "none" });
  await page.route("**/v1/plane/nodes", (route) => route.fulfill({ json: [] }));
  await goHash(page, "connect?for=both");
  const free = page.getByTestId("coding-free");
  await expect(free).toContainText("free for up to 3 developers with one agent, and 1 production agent");
  await expect(free).toContainText("$30 a month per developer, and the same per production agent");
});

// QA-132/136: the plan is the owner's; a payment says what happens next; a
// payment page that cannot load says so.
const signedInAs = async (page: import("@playwright/test").Page, scopes: string[]) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: true, scopes } }));
  await page.addInitScript(() => {
    window.localStorage.setItem("axor-app", JSON.stringify({ state: {}, version: 0 }));
    window.sessionStorage.setItem("axor-app", JSON.stringify(
      { state: { identityEmail: "someone@acme.test" }, version: 0 }));
  });
};

test("a viewer is not offered the workspace's checkout (QA-132)", async ({ page }) => {
  await licensedTo(page, "org_acme", true);
  await signedInAs(page, ["read"]);
  await goHash(page, "pricing");
  await expect(page.getByTestId("tier-team").getByTestId("card-owner-only"))
    .toContainText("the workspace owner chooses the plan");
  await expect(page.getByTestId("cta-team")).toHaveCount(0);
});

test("on the hosted plane the free plan starts here, not on GitHub (QA-300)", async ({ page }) => {
  await licensedTo(page, "org_acme", true);
  await goHash(page, "pricing");
  const cta = page.getByTestId("cta-community");
  await expect(cta).toHaveAttribute("href", "#/connect");
  await cta.click();
  await expect(page).toHaveURL(/#\/connect/);
});

test("waiting for the payment provider is said once the checkout is paid, not when it opens (QA-302)", async ({ page }) => {
  await page.route("**/v1/license/checkout", (r) => r.fulfill({ json: { org: "org_acme", hosted: true, claim: null } }));
  await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
    active: false, vendor_key_configured: true, hosted: true, licensed_to: "org_acme" } }));
  await page.route("https://cdn.paddle.com/**", (r) => r.fulfill({ contentType: "application/javascript", body: `
    window.__paddle = [];
    window.Paddle = {
      Environment: { set: () => {} },
      Initialize: (o) => { window.__paddleEvent = o.eventCallback; },
      Checkout: { open: (o) => window.__paddle.push(["open", o]) },
    };` }));
  await goHash(page, "pricing");
  await page.getByTestId("cta-team").click();
  await expect.poll(() => page.evaluate(() => ((window as unknown as { __paddle?: unknown[] }).__paddle ?? []).length))
    .toBe(1);
  // the overlay is open; nothing is paid yet
  await page.waitForTimeout(500);
  await expect(page.getByText(/Waiting for the payment provider/)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { __paddleEvent: (e: unknown) => void })
    .__paddleEvent({ name: "checkout.completed", data: {} }));
  await expect(page.getByTestId("plan-note")).toContainText("Waiting for the payment provider");
});

test("a payment page that cannot load says so (QA-136)", async ({ page }) => {
  await page.route("**/v1/license/checkout", (r) => r.fulfill({ json: { org: "org_acme", hosted: true, claim: null } }));
  await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
    active: false, vendor_key_configured: true, hosted: true, licensed_to: "org_acme" } }));
  await page.route("https://cdn.paddle.com/**", (r) => r.abort());
  await goHash(page, "pricing");
  await page.getByTestId("cta-team").click();
  await expect(page.getByTestId("plan-note")).toContainText("the payment page could not load");
  await expect(page).toHaveURL(/#\/pricing/);
});

// A card payment is made in the owner's name: an unconfirmed address is asked
// to confirm first, where the identity service can mail the link.
const unconfirmed = async (page: import("@playwright/test").Page) => {
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "usr_1", email: "someone@acme.test", email_verified: false }, active_org: "org_acme",
    role: "owner", memberships: [{ org_id: "org_acme", role: "owner", name: "Acme", tier: "community" }] } }));
  await page.route("**/identity/v1/email", (r) => r.fulfill({ json: { available: true } }));
  await page.route("**/identity/v1/email/verify/send", (r) => r.fulfill({ json: { sent_to: "someone@acme.test" } }));
};

test("an unconfirmed owner is asked to confirm the address before paying by card", async ({ page }) => {
  await licensedTo(page, "org_acme", true);
  let opened = 0;
  await page.route("**/v1/license/checkout", (r) => { opened += 1; return r.fulfill({ json: { org: "org_acme", hosted: true, claim: null } }); });
  await signedInAs(page, ["read", "ingest", "operate", "admin"]);
  await unconfirmed(page);
  await goHash(page, "pricing");
  const ask = page.getByTestId("tier-team").getByTestId("card-confirm-first");
  await expect(ask).toContainText("confirm your e-mail to pay by card");
  await expect(page.getByTestId("cta-team")).toHaveCount(0);
  await ask.getByRole("button", { name: "resend link" }).click();
  await expect(ask).toContainText("link sent to someone@acme.test");
  expect(opened).toBe(0);
});

for (const tier of ["team", "enterprise"]) {
  test(`the plan in force is not sold again (QA-131, QA-157): ${tier}`, async ({ page }) => {
    await page.route("**/v1/license/status", (r) => r.fulfill({ json: {
      active: true, vendor_key_configured: true, hosted: true, auto_renewal: true,
      licensed_to: "org_acme", workspace_tier: tier } }));
    await signedInAs(page, ["read", "ingest", "operate", "admin"]);
    await goHash(page, "pricing");
    await expect(page.getByTestId(`tier-${tier}`).getByTestId("card-in-force")).toHaveText("your plan");
    await expect(page.getByTestId("cta-team")).toHaveCount(0);
    await expect(page.getByTestId("card-billed-later")).toHaveCount(0);
    await expect(page.getByTestId("cta-enterprise")).toHaveCount(tier === "team" ? 1 : 0);
  });
}

test("an address confirmed on another device: the refused checkout is asked again with a fresh token", async ({ page }) => {
  // the access token still said "not confirmed"; the plane refused it, the
  // console refreshed the session once and asked again
  await licensedTo(page, "org_acme", true);
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: { auth_enabled: true, authenticated: true,
    scopes: ["read", "ingest", "operate", "admin"] } }));
  await page.addInitScript(() => {
    window.localStorage.setItem("axor-app", JSON.stringify({ state: {}, version: 0 }));
    window.sessionStorage.setItem("axor-app", JSON.stringify({ state: {
      identityEmail: "someone@acme.test", apiToken: "acc-old", refreshToken: "ref-1" }, version: 0 }));
  });
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "someone@acme.test", email_verified: true }, active_org: "org_acme", role: "owner",
    memberships: [{ org_id: "org_acme", role: "owner", name: "Acme", tier: "free" }] } }));
  let refreshes = 0;
  await page.route("**/identity/v1/refresh", (r) => { refreshes += 1;
    return r.fulfill({ json: { access_token: "acc-fresh", refresh_token: "ref-2", user: { email: "someone@acme.test" } } }); });
  const sentWith: string[] = [];
  await page.route("**/v1/license/checkout", (r) => {
    const auth = r.request().headers()["authorization"] ?? "";
    sentWith.push(auth);
    return auth.includes("acc-fresh")
      ? r.fulfill({ json: { org: "org_acme", hosted: true, claim: null } })
      : r.fulfill({ status: 403, json: { detail: "confirm your e-mail address first — we sent you a link; Settings can send it again" } });
  });
  await goHash(page, "pricing");
  await page.getByTestId("cta-team").click();
  await expect.poll(() => sentWith.length).toBe(2);
  expect(refreshes).toBe(1);
  expect(sentWith[1]).toContain("acc-fresh");
});
