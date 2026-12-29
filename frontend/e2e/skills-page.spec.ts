// Skills is a page of its own: not a tab of Governance, opened from Home's
// "Team knowledge" with a way back — and Home says the same numbers as the page
// ("0 shared skills" opened a page that listed ten, the laptop's own).
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const LAPTOP = { machine_id: "m-laptop", host: "laptop", repo_label: "", agents: ["claude-code"],
  last_seen: new Date().toISOString(), online: true, yours: true, jobs: ["skill_check", "skill_try", "skill_share"],
  accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true, skills: ["review-pr", "test-first"] }],
  // test-first is in both places: one skill
  repos: [{ path: "/home/ada/api", label: "acme/api", skills: ["changelog", "test-first"] },
          { path: "/home/ada/web", label: "acme/web", skills: [] }] };
const shared = (name: string, example = false) => ({ name, description: "", skill_md: "", example, live: null,
  latest: { version: "v1", by: "bob@acme.io", ts: "2026-12-01T10:00:00Z", files: ["SKILL.md"], check: null } });

async function home(page: Page, journey: "coding" | "both", team: unknown[], machines: unknown[] = [LAPTOP]) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript((j) => {
    const d = JSON.parse(localStorage.getItem("axor-app")!);
    d.state.journey = j;
    localStorage.setItem("axor-app", JSON.stringify(d));
    sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  }, journey);
  await page.route("**/v1/workspace", (r) => r.fulfill({ json: { journey, work_started: true } }));
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
    memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "team" }] } }));
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/coding/skills", (r) => r.fulfill({ json: { off: [], attempts: {}, team } }));
  await goHash(page, "home");
}

for (const [label, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
  test.describe(`Skills, a page of its own — ${label}`, () => {
    test.use({ viewport });

    test("Home says what the page shows; no Governance tabs on it; Back goes to Home", async ({ page }) => {
      await home(page, "coding", [shared("changelog-entries", true)]);      // the product's example counts as nobody's
      const words = "3 on laptop · none shared";
      await expect(page.getByTestId("home-skills")).toContainText(words);
      // said whole, not cut off at the number
      expect(await page.getByTestId("home-skills").getByText(words).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      await page.getByTestId("home-skills").click();
      await expect(page).toHaveURL(/#\/skills$/);
      await expect(page.getByTestId("skills-summary")).toHaveText(words);
      await expect(page.getByTestId("skills-home").locator("[data-testid^=skill-row-]")).toHaveCount(2);
      await expect(page.getByTestId("skills-project").locator("[data-testid^=skill-row-]")).toHaveCount(1);
      await expect(page.getByTestId("section-tabs")).toHaveCount(0);
      await expect(page.getByTestId("section-head")).toHaveCount(0);
      await expect(page.getByTestId(label === "phone" ? "bar-home" : "side-home")).toHaveAttribute("aria-current", "page");
      // another repository picked: the count follows the list
      await page.getByTestId("skills-repo").selectOption({ label: "acme/web" });
      await expect(page.getByTestId("skills-summary")).toHaveText("2 on laptop · none shared");
      await page.getByTestId("skills-back").click();
      await expect(page).toHaveURL(/#\/home$/);
      // the team's harness is Home's: Governance has none of it
      await expect(page.getByTestId("home-memory")).toBeVisible();
      await goHash(page, "policy");
      await expect(page.getByTestId("section-tab-memory")).toHaveCount(0);
      await expect(page.getByTestId("section-tab-skills")).toHaveCount(0);
    });
  });
}

test("opened from another page, Back returns there; from a link, to Home", async ({ page }) => {
  await home(page, "coding", []);
  await goHash(page, "skill-evals");
  await page.getByTestId("evals-to-skills").getByRole("button").click();
  await expect(page).toHaveURL(/#\/skills$/);
  await page.getByTestId("skills-back").click();
  await expect(page).toHaveURL(/#\/skill-evals$/);
  await goHash(page, "skills");
  await page.reload();
  await page.getByTestId("skills-back").click();
  await expect(page).toHaveURL(/#\/home$/);
});

test("both kinds of agents: the way to Skills is on Home too; no laptop, only the team's are counted", async ({ page }) => {
  await home(page, "both", [shared("release-notes")], []);
  await expect(page.getByTestId("home-skills")).toContainText("1 shared with the team");
  await expect(page.getByTestId("home-skills")).toContainText("1 to turn on");
  await expect(page.getByTestId("home-skills")).not.toContainText(" on laptop");
});
