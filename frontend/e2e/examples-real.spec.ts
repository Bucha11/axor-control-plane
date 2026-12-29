// The product's example never changes the workspace's real data, and never
// counts as the workspace's own work (QA-194, QA-215, QA-216).
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash, setConnection } from "./helpers";

async function journey(page: Page, j: string) {
  await page.addInitScript((value) => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    data.state.journey = value;
    data.state.menuAll = false;
    localStorage.setItem("axor-app", JSON.stringify(data));
  }, j);
}

const teamSkill = (name: string, example: boolean) => ({
  name, description: "", example, skill_md: "", live: null,
  latest: { version: "v1", by: "", ts: "2026-11-27T10:00:00Z", check: null, files: ["SKILL.md"] },
});

test("QA-216: the example skill does not count as waiting; the team's own does", async ({ page }) => {
  let team = [teamSkill("changelog-entries", true)];
  await page.route("**/v1/coding/skills", (route) => route.fulfill({ json: { off: [], attempts: {}, team } }));
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding");
  await page.route("**/v1/workspace", (route) => route.fulfill({ json: { journey: "coding", work_started: true } }));
  await page.addInitScript(() => sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
    apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
    vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } })));
  await page.route("**/identity/v1/me", (route) => route.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
    memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "coding" }] } }));
  await goHash(page, "home");
  await expect(page.getByTestId("home-skills")).toContainText("none shared with the team");
  await expect(page.getByTestId("home-skills")).not.toContainText("to turn on");
  team = [...team, teamSkill("release-notes", false)];
  await page.reload();
  await expect(page.getByTestId("home-skills")).toContainText("1 to turn on");
});

test("QA-215: Settings → start tour on a coding workspace runs the coding tour and leaves the workspace as it was", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    if (!data.state.tourSetUp) {   // only the first load: the app's own writes count after it
      Object.assign(data.state, { journey: "coding", menuAll: false, tourSide: "production", tourSetUp: true });
      localStorage.setItem("axor-app", JSON.stringify(data));
    }
  });
  await goHash(page, "settings?tab=learn");
  await page.getByRole("button", { name: "start tour", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "guided tour" });
  await expect(dialog.getByText("Your coding agents, on one plane")).toBeVisible({ timeout: 15_000 });
  // the tour opens on Sessions (a coding menu has no Fleet); the coding menu stays
  await expect(page.getByTestId("side-fleet")).toHaveCount(0);
  await expect(page.getByTestId("side-sessions")).toBeVisible();
  await dialog.getByRole("button", { name: "skip tour" }).click();
  await expect(dialog).toHaveCount(0);
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem("axor-app") ?? "{}").state);
  expect(state.journey).toBe("coding");
  expect(state.connection.mode).toBe("adapter");
  // still the coding menu after a reload: no production page in Governance
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-evidence")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("section-tab-evidence")).toBeVisible();
  await expect(page.getByTestId("section-tab-prevent")).toHaveCount(0);
});

test("QA-466: the tour's end asks the plane to take its examples away", async ({ page }) => {
  const drops: string[] = [];
  await page.route("**/v1/demo/examples", (route) => {
    drops.push(route.request().method());
    return route.fulfill({ json: { dropped: true } });
  });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding");
  await goHash(page, "settings?tab=learn");
  await page.getByRole("button", { name: "start tour", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "guided tour" });
  await expect(dialog.getByText("Your coding agents, on one plane")).toBeVisible({ timeout: 15_000 });
  expect(drops).toEqual([]);
  await dialog.getByRole("button", { name: "skip tour" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => drops).toEqual(["DELETE"]);
});
