// What a tree run changed, on a phone. New tree run asks for tests to pick the
// best only for a tree with side-by-side attempts that change files; the run's
// page shows the branch, its files with +/−, the diff folded, and each attempt:
// what it changed, its tests passed or failed (their last lines folded), the
// one kept. The laptops and their jobs are stubbed on the wire; the recipes
// are the real backend's.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const NOW = new Date().toISOString();
const LAPTOP = { machine_id: "m-win", host: "ada-pc", repo_label: "", agents: ["claude-code", "codex"],
                 last_seen: NOW, online: true, yours: true, jobs: ["skill_eval", "tree_run"],
                 platform: "windows", capabilities: ["remote_sessions"],
                 repos: [{ path: "C:\\Users\\ada\\src\\flowvr", label: "flowvr/unity-flow-app", skills: [] }] };

const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

test("tests to pick the best are asked only for side-by-side attempts that change files, and go with the run",
  async ({ page }) => {
    const queued: { spec: Record<string, unknown> }[] = [];
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [LAPTOP] } }));
    await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
    await page.route("**/v1/machine-jobs", async (r) => {
      queued.push(r.request().postDataJSON());
      await r.fulfill({ status: 201, json: { job_id: "job-q", machine_id: "m-win", kind: "tree_run", state: "queued",
        spec: { task: "t", nodes: {} }, cancel_requested: false, progress: {}, error: "", created_by: "",
        lease_until: null, eval_id: null, created_ts: NOW, updated_ts: NOW } });
    });
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-task").fill("Make the search endpoint faster");
    await page.getByTestId("tree-folder").selectOption({ label: "flowvr/unity-flow-app" });

    await page.getByTestId("tree-recipe-quick").click();
    await expect(page.getByTestId("tree-check")).toHaveCount(0);
    await page.getByTestId("tree-recipe-best-of-3").click();
    const check = page.getByTestId("tree-check");
    await expect(check).toHaveAttribute("placeholder", "pnpm test");
    await expect(page.getByTestId("tree-check-why")).toContainText("attempts whose tests fail are never kept");
    await check.fill("pnpm test -- --run");
    await fits(page);
    await page.getByTestId("tree-run").click();
    await expect.poll(() => queued.length).toBe(1);
    expect(queued[0].spec.check).toBe("pnpm test -- --run");
    expect((queued[0].spec.nodes as Record<string, { access?: string }>).attempt.access).toBeUndefined(); // write

    // customize: a build run three times side by side asks for them too, and the file has it
    await page.getByTestId("tree-recipe-plan-build-review").click();
    await expect(page.getByTestId("tree-check")).toHaveCount(0);
    await page.getByTestId("tree-customize-open").click();
    await page.getByTestId("tree-count-1").fill("3");
    await expect(page.getByTestId("tree-check")).toHaveValue("pnpm test -- --run");
    await page.getByTestId("tree-yaml").locator("..").locator("summary").click();
    await expect(page.getByTestId("tree-yaml")).toContainText('check: "pnpm test -- --run"');
    await fits(page);
  });

const DIFF = ["diff --git a/src/search.ts b/src/search.ts", "--- a/src/search.ts", "+++ b/src/search.ts",
  "@@ -1,40 +1,52 @@", ...Array.from({ length: 60 }, (_, i) => `+const cachedResultForAVeryLongQueryName${i} = await `
    + "searchIndex.lookupWithAnExtremelyLongMethodNameThatWouldScrollSideways(query, { limit: 50 });")].join("\n");
const ATTEMPTS = [1, 2, 3].map((n) => ({
  node: "attempt", run: n, branch: `axor/tree-ab12cd34-attempt-${n}`,
  stat_total: { files: n, added: 10 * n, removed: n },
  check: { ok: n !== 2, tail: n === 2 ? "FAIL src/search.test.ts > returns cached results\n1 failed, 41 passed" : "42 passed" },
  chosen: n === 3,
}));
const RESULT = {
  branch: "axor/tree-ab12cd34", base: "a".repeat(40), head: "b".repeat(40),
  stat: [{ path: "src/search.ts", added: 52, removed: 40 }, { path: "src/search/cache.ts", added: 18, removed: 0 }],
  diff: DIFF, attempts: ATTEMPTS,
  notes: ["keep kept attempt 3: axor/tree-ab12cd34-attempt-3 merged into axor/tree-ab12cd34"],
};

test("a finished run's page shows what changed and each attempt — the kept one marked, failed tests folded",
  async ({ page }) => {
    const job = { job_id: "job-c1", machine_id: "m-win", created_by: "ada@acme.io", kind: "tree_run",
      spec: { task: "Make the search endpoint faster", nodes: {}, check: "pnpm test",
              recipe: { id: "best-of-3", name: "3 attempts, keep the best" } },
      state: "done", cancel_requested: false, lease_until: null, eval_id: null, error: "",
      created_ts: NOW, updated_ts: NOW, progress: { done: 4, total: 4, tree_run: "tree-chg12345", result: RESULT } };
    const { diff: _diff, ...listed } = RESULT;
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [LAPTOP] } }));
    await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [
      { ...job, progress: { ...job.progress, result: listed } }] } }));
    await page.route("**/v1/machine-jobs/job-c1", (r) => r.fulfill({ json: job }));
    await page.route("**/v1/trees/tree-chg12345", (r) => r.fulfill({ json: {
      tree_run: "tree-chg12345", status: "done", updated_ts: NOW, task: "Make the search endpoint faster",
      stages: [["attempt"], ["keep"]],
      nodes: { attempt: { agent: "claude-code", model: "", count: 3, access: "write", out: "text", after: [],
                          runs: [0, 1, 2].map((i) => ({ index: i, node_id: `node_a${i}`, status: "ok" })) },
               keep: { agent: "claude-code", model: "", count: 1, access: "write", out: "text", after: ["attempt"],
                       runs: [{ index: 0, node_id: "node_k0", status: "ok" }] } },
      items: [], flow: {}, excised: [] } }));
    await goHash(page, "govern/tree/tree-chg12345");

    const changes = page.getByTestId("tree-changes");
    await expect(page.getByTestId("tree-changes-branch")).toHaveText("axor/tree-ab12cd34");
    await expect(changes).toContainText("2 files · +70 −40");
    await expect(page.getByTestId("tree-changes-files")).toContainText("src/search/cache.ts+18 −0");
    await expect(page.getByTestId("tree-changes-notes")).toHaveText(RESULT.notes[0]);
    // the diff, read from the job itself, folded to its first lines
    const diff = page.getByTestId("tree-diff");
    await expect(diff).toContainText("diff --git a/src/search.ts");
    await expect(diff).not.toContainText("cachedResultForAVeryLongQueryName59");
    await page.getByTestId("tree-diff-all").click();
    await expect(diff).toContainText("cachedResultForAVeryLongQueryName59");
    await expect(page.getByTestId("tree-diff-all")).toHaveText("▴ fold");

    const kept = page.getByTestId("tree-attempt-attempt-3");
    await expect(page.getByTestId("tree-attempt-kept-attempt-3")).toHaveText("kept");
    await expect(page.locator("[data-testid^=tree-attempt-kept-]")).toHaveCount(1);
    await expect(kept).toContainText("3 files · +30 −3");
    await expect(page.getByTestId("tree-attempt-check-attempt-3")).toHaveText("tests passed");
    await expect(page.getByTestId("tree-attempt-check-attempt-2")).toHaveText("tests failed — never kept");
    const tail = page.getByTestId("tree-attempt-tail-attempt-2");
    await expect(tail.getByText("1 failed, 41 passed")).toBeHidden();
    await tail.locator("summary").click();
    await expect(tail.getByText("1 failed, 41 passed")).toBeVisible();

    // stacked on a phone: one attempt under the other
    const one = await page.getByTestId("tree-attempt-attempt-1").boundingBox();
    const two = await page.getByTestId("tree-attempt-attempt-2").boundingBox();
    expect(two!.y).toBeGreaterThan(one!.y + one!.height - 1);
    await fits(page);
  });
