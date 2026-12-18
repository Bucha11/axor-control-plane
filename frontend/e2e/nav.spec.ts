// The sections and their pages (nav.ts): the sections' own addresses, the
// tabs by keyboard, and what moved into the header.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function journey(page: Page, j: string): Promise<void> {
  await page.addInitScript((value) => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: value, menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(data));
  }, j);
}

async function signedIn(page: Page, orgs: { org_id: string; name: string }[]): Promise<void> {
  await page.addInitScript(() => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  });
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: orgs[0].org_id, role: "owner",
    memberships: orgs.map((o) => ({ ...o, role: "owner", tier: "coding" })) } }));
}

test("a section's own address opens its first page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "production");
  await goHash(page, "fleet");
  await expect(page.getByTestId("side-fleet")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("topbar")).toContainText("Fleet");
  await goHash(page, "governance");
  await expect(page.getByTestId("side-governance")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("section-tab-policy")).toHaveAttribute("aria-selected", "true");
});

test("a coding menu has no Fleet: its address lands on Sessions → Team", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding");
  await goHash(page, "fleet");
  await expect(page).toHaveURL(/#\/sessions\/team$/);
});

test("the tabs by keyboard: arrows, Home and End move along them", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "production");
  await goHash(page, "policy");
  await page.getByTestId("section-tab-policy").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#\/evidence$/);
  await expect(page.getByTestId("section-tab-evidence")).toBeFocused();
  await page.keyboard.press("End");
  await expect(page).toHaveURL(/#\/health$/);
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("section-tab-health")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page).toHaveURL(/#\/policy$/);
});

test("on a phone the bell is in the header, and Governance counts its new incidents", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await signedIn(page, [{ org_id: "org_1", name: "Acme" }]);
  await page.route("**/v1/notices", (r) => r.fulfill({ json: { notices: [], seen: "", unread: 0 } }));
  // Incidents is one of Governance's pages: its count is on Governance
  await page.route("**/v1/incidents?*", async (r) => {
    const real = await (await r.fetch()).json();
    await r.fulfill({ json: { ...real, needs_a_look: 2 } });
  });
  await goHash(page, "inbox");
  await expect(page.getByTestId("bell")).toBeVisible();
  await expect(page.getByTestId("bar-badge-policy")).toHaveText("2");
});

test("another workspace is picked, then switched to with the button", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setConnection(page, { mode: "adapter" });
  await signedIn(page, [{ org_id: "org_1", name: "Acme" }, { org_id: "org_2", name: "Beta" }]);
  let switched = "";
  await page.route("**/identity/v1/switch", async (r) => {
    switched = r.request().postDataJSON().org_id ?? "";
    await r.fulfill({ json: { access_token: "acc-2", refresh_token: "ref-2", org: "org_2" } });
  });
  await goHash(page, "inbox");
  const side = page.getByTestId("side-workspace");
  await side.getByLabel("workspace").selectOption({ label: "Beta" });
  expect(switched).toBe("");
  await side.getByTestId("side-workspace-switch").click();
  await expect.poll(() => switched).toBe("org_2");
});

test("on a phone Governance's count is in sight: Incidents, with its number, is right after Policy", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding");
  // answered here, not passed through: the pages below move on before a fetched reply is read
  await page.route("**/v1/incidents?*", (r) => r.fulfill({ json: {
    new: { made_up: 0, workaround: 23, would_refuse: 0, refused: 0 }, needs_a_look: 23, items: [] } }));
  for (const at of ["policy", "evidence", "memory"]) {
    await goHash(page, at);
    // the page open is never past the row's edge
    await expect(page.getByTestId(`section-tab-${at}`)).toBeInViewport({ ratio: 1 });
  }
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-evidence")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("incidents-count")).toHaveText("23");
});
