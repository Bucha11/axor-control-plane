// New tree run on a phone: who runs after whom. The chosen recipe is drawn as
// its steps (first, then, side by side) and who each one waits for; customize
// sets "runs after" with chips against any other node, refuses a circle in
// words, and queues the nodes in an order the laptop runs. "Ask me after the
// plan" is there only for a tree with a plan step; a run's failure reads in
// words, never an exception's name; and Run never goes out naming no folder.
// The laptops and the queue are stubbed on the wire; the recipes are the real
// backend's.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const NOW = new Date().toISOString();
const LAPTOP = { machine_id: "m-win", host: "ada-pc", repo_label: "", agents: ["claude-code", "codex"],
                 last_seen: NOW, online: true, yours: true, jobs: ["skill_eval", "tree_run"],
                 platform: "windows", capabilities: ["remote_sessions"],
                 repos: [{ path: "C:\\Users\\ada\\src\\flowvr", label: "flowvr/unity-flow-app", skills: [] }] };

async function stub(page: Page, machines: unknown[] = [LAPTOP], jobs: unknown[] = []) {
  const queued: { spec: Record<string, unknown> }[] = [];
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    await r.fulfill({ status: 201, json: { job_id: "job-q", machine_id: "m-win", kind: "tree_run", state: "queued",
      spec: { task: "t", nodes: {} }, cancel_requested: false, progress: {}, error: "", created_by: "",
      lease_until: null, eval_id: null, created_ts: NOW, updated_ts: NOW } });
  });
  return { queued };
}

const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

test("ask me after the plan is offered only for a recipe with a plan step, and then it waits after it", async ({ page }) => {
  const { queued } = await stub(page);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-task").fill("Add a login page");
  await page.getByTestId("tree-folder").selectOption({ label: "flowvr/unity-flow-app" });

  await page.getByTestId("tree-recipe-best-of-3").click();
  // no plan to wait after: no checkbox at all, nor a line about it
  await expect(page.getByTestId("tree-ask-after-plan")).toHaveCount(0);
  await expect(page.getByTestId("tree-builder")).not.toContainText("ask me after the plan");
  await page.getByTestId("tree-recipe-quick").click();
  await expect(page.getByTestId("tree-ask-after-plan")).toHaveCount(0);

  await page.getByTestId("tree-recipe-plan-build-review").click();
  const ask = page.getByTestId("tree-ask-after-plan");
  await expect(ask).toBeEnabled();
  await ask.check();
  await expect(ask).toBeChecked();
  await page.getByTestId("tree-run").click();
  await expect.poll(() => queued.length).toBe(1);
  expect(queued[0].spec.pause_after).toBe("plan");
  expect(queued[0].spec.repo).toBe("C:\\Users\\ada\\src\\flowvr");
  await fits(page);
});

test("the chosen recipe is drawn as its steps: who runs first, side by side, after whom, who weighs the attempts",
  async ({ page }) => {
    await stub(page);
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-recipe-best-of-3").click();
    const d = page.getByTestId("tree-diagram");
    await expect(d.getByTestId("tree-diagram-stage-0")).toHaveText("first");
    await expect(d.getByTestId("tree-diagram-node-attempt")).toContainText("attempt ×3 · Claude Code");
    await expect(d.getByTestId("tree-diagram-node-attempt")).toContainText("3 copies side by side");
    await expect(d.getByTestId("tree-diagram-stage-1")).toHaveText("then");
    await expect(d.getByTestId("tree-diagram-node-keep")).toContainText("compares the 3 answers it gets, then applies the best");
    await expect(d.getByTestId("tree-diagram-edge-attempt-keep")).toHaveText("attempt");

    await page.getByTestId("tree-recipe-claude-builds-codex-reviews").click();
    await expect(d.getByTestId("tree-diagram-node-plan")).toContainText("plans, changes nothing");
    await expect(d.getByTestId("tree-diagram-edge-plan-build")).toBeVisible();
    await expect(d.getByTestId("tree-diagram-node-review")).toContainText("review · Codex");
    await expect(d.getByTestId("tree-diagram-edge-build-review")).toBeVisible();
    await expect(d.locator("[data-testid^=tree-diagram-stage-]")).toHaveCount(3);

    await page.getByTestId("tree-recipe-quick").click();
    await expect(d.locator("[data-testid^=tree-diagram-node-]")).toHaveCount(1);
    await expect(d.locator("[data-testid^=tree-diagram-edge-]")).toHaveCount(0);
    await fits(page);
  });

test("customize sets runs after by chips — any other node — refuses a circle in words, and queues in run order",
  async ({ page }) => {
    const { queued } = await stub(page);
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-task").fill("Add a login page");
    await page.getByTestId("tree-recipe-plan-build-review").click();
    await page.getByTestId("tree-customize-open").click();
    await page.getByTestId("tree-folder").selectOption({ label: "flowvr/unity-flow-app" });

    // the planner may run after the reviewer too: that is a circle, said and not run
    await page.getByTestId("tree-after-0-review").click();
    await expect(page.getByTestId("tree-problems")).toContainText(
      "plan waits for review, review for build, build for plan — a circle, so none of them could start: "
      + "take one “runs after” off");
    await expect(page.getByTestId("tree-run")).toBeDisabled();
    await page.getByTestId("tree-after-0-review").click();
    await expect(page.getByTestId("tree-problems")).toHaveCount(0);

    // review right after the plan, beside build
    await page.getByTestId("tree-after-2-build").click();
    await page.getByTestId("tree-after-2-plan").click();
    const d = page.getByTestId("tree-diagram");
    await expect(d.getByTestId("tree-diagram-stage-1")).toHaveText("then, side by side");
    await expect(d.getByTestId("tree-diagram-edge-plan-review")).toBeVisible();
    await expect(d.getByTestId("tree-diagram-edge-build-review")).toHaveCount(0);

    // a node added last that build waits for: queued before build
    await page.getByTestId("tree-add").click();
    await page.getByTestId("tree-after-3-review").click();      // at the start
    await page.getByTestId("tree-after-1-node4").click();       // build waits for it too
    await expect(d.getByTestId("tree-diagram-edge-node4-build")).toBeVisible();
    await expect(page.getByTestId("tree-problems")).toHaveCount(0);
    await page.getByTestId("tree-run").click();
    await expect.poll(() => queued.length).toBe(1);
    const nodes = queued[0].spec.nodes as Record<string, { after?: string[] }>;
    // each after what it waits for (parse_tree's rule), otherwise as listed
    expect(Object.keys(nodes)).toEqual(["plan", "review", "node4", "build"]);
    expect(nodes.review.after).toBeUndefined();          // the node before it: the default
    expect(nodes.node4.after).toEqual([]);
    expect(nodes.build.after).toEqual(["plan", "node4"]);
    await fits(page);
  });

test("a failed run reads in words, the laptop's raw error under details", async ({ page }) => {
  const raw = "ValueError: the job names no repository, and this machine has no default one "
    + "(`axor-wrap connect` was not run in one)";
  await stub(page, [LAPTOP], [{
    job_id: "job-f1", machine_id: "m-win", created_by: "ada@acme.io", kind: "tree_run",
    spec: { task: "создай в папке приложение для авторизации на ноде", nodes: {} }, state: "failed",
    cancel_requested: false, lease_until: null, progress: {}, eval_id: null, error: raw,
    created_ts: NOW, updated_ts: NOW }]);
  await goHash(page, "govern?build=1");
  const error = page.getByTestId("tree-job-error-job-f1");
  await expect(error).toContainText("The laptop stopped this run with an error");
  await expect(error).not.toContainText("ValueError");
  await error.getByText("details").click();
  await expect(page.getByTestId("tree-job-error-detail-job-f1")).toHaveText(
    "the job names no repository, and this machine has no default one (`axor-wrap connect` was not run in one)");
  await fits(page);
});

test("Run never goes out naming no folder: another laptop's folder picked before is no pick here", async ({ page }) => {
  const bare = { ...LAPTOP, machine_id: "m-mac", host: "ada-mac", platform: "darwin", repos: [] };
  const { queued } = await stub(page, [LAPTOP, bare]);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-task").fill("Add a login page");
  await page.getByTestId("tree-folder").selectOption({ label: "flowvr/unity-flow-app" });
  await page.getByTestId("tree-machine-m-mac").click();
  await expect(page.getByTestId("tree-no-folders")).toHaveText("ada-mac reports no repositories yet");
  await expect(page.getByTestId("tree-problems")).toContainText("pick where it runs");
  await expect(page.getByTestId("tree-run")).toBeDisabled();
  await page.getByTestId("tree-new-folder").click();
  await expect(page.getByTestId("tree-problems")).toContainText("name the new folder");
  await expect(page.getByTestId("tree-run")).toBeDisabled();
  await page.getByTestId("tree-folder-name").fill("login-app");
  await page.getByTestId("tree-run").click();
  await expect.poll(() => queued.length).toBe(1);
  expect(queued[0].spec.new_folder).toBe("login-app");
  expect(queued[0].spec.repo).toBeUndefined();
});
