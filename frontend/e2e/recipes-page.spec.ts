// Recipes (Sessions → New session → edit recipes): every recipe with its
// steps; a built-in one is copied under a new name, a team one changed in
// place or deleted, a new one starts from the preset. Nothing runs here.
// The recipes are the real backend's.
import { expect, test } from "@playwright/test";
import { goHash } from "./helpers";

test("a built-in recipe is copied as the team's, changed in place, then deleted", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "coding" }, version: 0 })));
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await goHash(page, "sessions/recipes");
  const best = page.getByTestId("recipe-best-of-3");
  await expect(best).toContainText("built in");
  await expect(page.getByTestId("recipe-steps-best-of-3")).toContainText("attempt ×3 · Claude Code");
  await expect(page.getByTestId("tree-run")).toHaveCount(0);

  // a built-in one: saved only as a copy, under a name of its own
  await page.getByTestId("recipe-open-best-of-3").click();
  await expect(page.getByTestId("tree-count-0")).toHaveValue("3");
  await page.getByTestId("tree-count-0").fill("2");
  await expect(page.getByTestId("recipe-delete")).toHaveCount(0);
  await expect(page.getByTestId("recipe-save")).toBeDisabled();
  const name = `two tries ${Date.now().toString(36)}`;
  await page.getByTestId("recipe-name").fill(name);
  await expect(page.getByTestId("recipe-save")).toHaveText("Save as a team recipe");
  await page.getByTestId("recipe-save").click();
  const id = `team-${name.replace(/[^a-z0-9]+/g, "-")}`;
  await expect(page.getByTestId(`recipe-steps-${id}`)).toContainText("attempt ×2 · Claude Code");
  await expect(page.getByTestId("recipe-editor")).toHaveCount(0);

  // the team's: the same name saves changes in place
  await page.getByTestId(`recipe-open-${id}`).click();
  await expect(page.getByTestId("recipe-name")).toHaveValue(name);
  await page.getByTestId("tree-count-0").fill("4");
  await expect(page.getByTestId("recipe-save")).toHaveText("Save changes");
  await page.getByTestId("recipe-save").click();
  await expect(page.getByTestId(`recipe-steps-${id}`)).toContainText("attempt ×4 · Claude Code");
  await expect(page.locator(`[data-testid="recipe-${id}"]`)).toHaveCount(1);

  await page.reload();
  await page.getByTestId(`recipe-open-${id}`).click();
  await page.getByTestId("recipe-delete").click();
  await expect(page.getByTestId(`recipe-${id}`)).toHaveCount(0);
});

test("a new recipe starts from plan → build → review; a step with no name is said, not saved", async ({ page }) => {
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await goHash(page, "sessions/recipes");
  await page.getByTestId("recipe-new").click();
  await expect(page.getByTestId("tree-name-0")).toHaveValue("plan");
  await page.getByTestId("tree-name-0").fill("");
  await page.getByTestId("recipe-name").fill(`empty step ${Date.now().toString(36)}`);
  await expect(page.getByTestId("recipe-problems")).toBeVisible();
  await expect(page.getByTestId("recipe-save")).toBeDisabled();
  // a name of a built-in one is not taken
  await page.getByTestId("tree-name-0").fill("plan");
  await page.getByTestId("recipe-name").fill("quick: one agent");
  await expect(page.getByTestId("recipe-save")).toBeDisabled();
});

test("on a phone: one way back, and an open recipe's steps fit 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await goHash(page, "sessions/recipes");
  await expect(page.getByTestId("recipes-back")).toHaveCount(0);
  await expect(page.getByTestId("sessions-back")).toHaveText("New session");
  await page.getByTestId("recipe-open-plan-build-review").click();
  await expect(page.getByTestId("recipe-editor")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
