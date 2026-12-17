// A coding menu has no Agents: its sessions are on Sessions (Mine / Team), and
// what only Agents offered moved there — a new tree run and the brake in
// Sessions' header, the tree runs in its list. Its old address lands on
// Sessions → Team. Production agents and both kinds keep Agents.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const now = () => new Date().toISOString();
const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "acme/api", agents: ["claude-code"],
               last_seen: now(), online: true, yours: true, jobs: ["tree_run"],
               repos: [{ path: "/home/dev/src/api", label: "acme/api", skills: [] }] };

async function as(page: Page, journey: string): Promise<void> {
  await page.addInitScript((j) => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: j }, version: 0 })), journey);
}

async function laptop(page: Page): Promise<void> {
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [MINE] } }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [
    { tree_run: "tree-run-live", status: "running", updated_ts: now(), task: "add rate limiting", nodes: 3, agents: 3 },
    { tree_run: "tree-run-old", status: "done", updated_ts: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      task: "last week's tree", nodes: 1, agents: 1 },
  ] } }));
}

test.describe("coding: no Agents", () => {
  test("the sidebar has no Fleet; team memory is Governance's", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await as(page, "coding");
    await goHash(page, "sessions");
    const side = page.getByTestId("sidebar");
    await expect(side.getByRole("button", { name: "Sessions", exact: true })).toBeVisible();
    await expect(page.getByTestId("side-fleet")).toHaveCount(0);
    await page.getByTestId("side-governance").click();
    await page.getByTestId("section-tab-memory").click();
    await expect(page).toHaveURL(/#\/memory$/);
    await expect(page.getByTestId("topbar")).not.toContainText("Agents");
  });

  test("Incidents says the work is from your sessions, and leads there — not to Agents", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await as(page, "coding");
    await goHash(page, "evidence");
    const link = page.getByTestId("incidents-from-agents");
    await expect(link).toHaveText("sessions");
    await link.click();
    await expect(page).toHaveURL(/#\/sessions$/);
  });

  test("the phone's account menu has no Agents, and Team memory is Governance's", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await as(page, "coding");
    await goHash(page, "inbox");
    await expect(page.getByTestId("bar-govern")).toHaveCount(0);
    await page.getByTestId("menu-button").click();
    const sheet = page.getByTestId("more-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("Agents", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("Fleet", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("Team memory", { exact: true })).toHaveCount(0);
    await sheet.getByRole("button", { name: "close" }).click();
    await page.getByTestId("bar-policy").click();
    await expect(page.getByTestId("section-tab-memory")).toBeVisible();
  });

  test("#/govern lands on Sessions → Team; ?build=1 on the new tree run form", async ({ page }) => {
    // the tree's page answered here: a tree on the shared plane would be
    // counted by the specs after this one
    const tree = "tree-run-live";
    await page.route(`**/v1/trees/${tree}`, (r) => r.fulfill({ json: {
      tree_run: tree, updated_ts: now(), task: "add rate limiting", status: "done", stages: [["impl"]],
      items: [], flow: {}, excised: [],
      nodes: { impl: { agent: "claude-code", model: "claude-opus-5-5", count: 1, access: "write", out: "text",
                       after: [], runs: [] } } } }));
    await as(page, "coding");
    await laptop(page);
    await goHash(page, "govern");
    await expect(page).toHaveURL(/#\/sessions\/team$/);
    await expect(page.getByTestId("sessions-mine-team")).toBeVisible();
    // a tree run is New session's, by its recipe: no form of its own
    await goHash(page, "trees?build=1");
    await expect(page).toHaveURL(/#\/sessions\/new$/);
    await expect(page.getByTestId("tree-builder")).toHaveCount(0);
    // a tree's own page stays, and its way back is Sessions
    await goHash(page, `govern/tree/${tree}`);
    await expect(page).toHaveURL(new RegExp(`#/govern/tree/${tree}$`));
    await expect(page.getByTestId("tree-back")).toHaveText(/Sessions/);
    await page.getByTestId("tree-back").click();
    await expect(page).toHaveURL(/#\/sessions$/);
  });

  test("Sessions: tree runs are listed, no second form to start one, the brake asks first", async ({ page }) => {
    await as(page, "coding");
    await laptop(page);
    let held = false;
    await page.route("**/v1/coding/brake", (r) => {
      if (r.request().method() !== "GET") held = true;
      return r.fulfill({ json: { on: false } });
    });
    await goHash(page, "sessions");
    // the running tree is listed, last week's is not
    const trees = page.getByTestId("sessions-trees");
    await expect(trees).toContainText("add rate limiting");
    await expect(trees).not.toContainText("last week's tree");
    await page.getByTestId("sessions-tree-tree-run-live").click();
    await expect(page).toHaveURL(/#\/govern\/tree\/tree-run-live$/);
    await goHash(page, "sessions");

    // no "New tree run" beside New: a tree is a recipe of New session
    await expect(page.getByTestId("sessions-new-tree")).toHaveCount(0);

    await page.getByTestId("brake-pull").click();
    const ask = page.getByTestId("ask");
    await expect(ask).toContainText(/Hold (every|all your) coding agent/);
    await ask.getByRole("button", { name: "cancel" }).click();
    await expect(ask).toHaveCount(0);
    expect(held).toBe(false);
  });

  test("on a phone, Sessions' header fits 390px with New, New tree run and the brake", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await as(page, "coding");
    await laptop(page);
    await page.route("**/v1/coding/brake", (r) => r.fulfill({ json: { on: false } }));
    await goHash(page, "sessions");
    for (const id of ["sessions-new", "brake-pull"]) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    // side by side, in the title's row: one height, one line
    const [hold, add] = [(await page.getByTestId("brake-pull").boundingBox())!,
                         (await page.getByTestId("sessions-new").boundingBox())!];
    expect(Math.abs(hold.y - add.y)).toBeLessThan(2);
    expect(Math.abs(hold.height - add.height)).toBeLessThan(2);
    await expect(page.getByTestId("brake-pull")).toHaveText("Hold all");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (process.env.AXOR_SHOTS) {
      await page.screenshot({ path: `${process.env.AXOR_SHOTS}/sessions-header-390.png` });
    }
  });
});

for (const journey of ["production", "both"]) {
  test(`${journey}: Fleet → Agents is still in the menu, and #/govern stays`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await as(page, journey);
    await goHash(page, "govern");
    await expect(page).toHaveURL(/#\/govern$/);
    await expect(page.getByTestId("side-fleet")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("topbar")).toContainText("Fleet");
  });
}
