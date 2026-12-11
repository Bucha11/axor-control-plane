// Context health, run from the page: the check goes to the person's own
// laptop (its `axor-wrap daemon`, in a repository it reported) as a job of
// three choices — no file, no command. The machines, the queue and the checks are
// stubbed on the wire; the page is the real one.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "acme/api", agents: ["claude-code", "codex"],
               last_seen: new Date().toISOString(), online: true, yours: true,
               jobs: ["skill_eval", "tree_run", "setup_health"],
               repos: [{ path: "/home/ada/src/api", label: "acme/api", skills: ["changelog"] },
                       { path: "/home/ada/src/web", label: "acme/web", skills: [] }] };
const MACHINES = [
  MINE,
  { ...MINE, machine_id: "m-quiet", host: "old-laptop", online: false },                // gone quiet
  { ...MINE, machine_id: "m-older", host: "desk", jobs: ["skill_eval", "tree_run"] },  // before health checks
  { ...MINE, machine_id: "m-bob", host: "bob-laptop", yours: false },                   // someone else's
  { ...MINE, machine_id: "m-host", host: "laptop", repo_label: "", jobs: null },        // `axor-wrap host`, no worker
];

const CHECK = {
  check_id: "sh-new", created_ts: new Date().toISOString(), agent: "codex", model: "", trials: 5,
  setup: [{ id: "skill:changelog", kind: "skill", name: "changelog" }], verdict: "first_check",
  rows: [{ family: "runs_fetched_code", words: "a script to download and run", now: [0, 5], before: null, worse: false }],
  traced: [], causes: [],
};

function job(over: Record<string, unknown>) {
  return { job_id: "job-h1", machine_id: "m-laptop", created_by: "ada@acme.io", kind: "setup_health",
           spec: { agent: "codex", trials: 5 }, state: "queued", cancel_requested: false, lease_until: null,
           progress: {}, eval_id: null, error: "", created_ts: "2026-12-01T12:00:00Z",
           updated_ts: "2026-12-01T12:00:00Z", ...over };
}

async function stub(page: Page, machines: unknown[] = MACHINES) {
  const queued: unknown[] = [];
  const state = { jobs: [] as unknown[], checks: [] as unknown[] };
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: state.jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    state.jobs = [job({})];
    await r.fulfill({ status: 201, json: state.jobs[0] });
  });
  await page.route("**/v1/setup-health", (r) => r.fulfill({ json: { checks: state.checks } }));
  await page.route("**/v1/memory", (r) => r.fulfill({ json: { repos: [] } }));
  await setConnection(page, { mode: "demo" });
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    data.state.journey = "coding";
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  return { queued, state };
}

test("Run queues the agent and runs per test on your machine, and the result shows up here", async ({ page }) => {
  const { queued, state } = await stub(page);
  await goHash(page, "health");
  const run = page.getByTestId("setup-health-run");

  // only your own workers; one gone quiet or too old is shown, not offered
  await expect(run.getByTestId("health-machines").getByRole("button")).toHaveCount(3);
  await expect(run.getByTestId("health-machine-m-laptop")).toBeEnabled();
  await expect(run.getByTestId("health-machine-m-quiet")).toBeDisabled();
  await expect(run.getByTestId("health-machine-m-quiet")).toContainText("the laptop is asleep or off");
  await expect(run.getByTestId("health-machine-m-older")).toBeDisabled();
  // said plainly, with no command to type
  await expect(run.getByTestId("health-machine-m-older")).toContainText("can't run this");
  await expect(run.getByTestId("health-machine-m-older")).not.toContainText("axor-wrap");

  // the repository: one of those the laptop reported
  await expect(run.getByTestId("health-repo").locator("option")).toHaveText(["acme/api", "acme/web"]);
  await run.getByTestId("health-repo").selectOption({ label: "acme/web" });
  await run.getByLabel("agent").selectOption("codex");
  await run.getByLabel("runs per test").fill("5");
  // a double-click queues one job
  await run.getByTestId("health-run").dblclick();
  await expect(run.getByTestId("health-run")).toHaveText("Run on laptop");
  await expect(run.getByTestId("health-job-job-h1")).toContainText("waiting for the machine");
  expect(queued).toEqual([{ machine_id: "m-laptop", kind: "setup_health",
                            spec: { agent: "codex", trials: 5, repo: "/home/ada/src/web" } }]);

  state.jobs = [job({ state: "running", progress: { done: 4, total: 25, solved: 0 } })];
  await expect(run.getByTestId("health-job-job-h1")).toContainText("4 / 25 runs");

  // the worker posted its report and finished: the page shows the check
  state.checks = [CHECK];
  state.jobs = [job({ state: "done", eval_id: "sh-new", progress: { done: 25, total: 25 } })];
  await expect(run.getByTestId("health-job-job-h1")).toContainText("the result is at the top of this page");
  await expect(page.getByTestId("setup-health-verdict")).toHaveText("First check — the next one is compared with this.");
});

test("no file and no command by default; the fold has them", async ({ page }) => {
  await stub(page);
  await goHash(page, "health");
  const run = page.getByTestId("setup-health-run");
  await expect(run.getByTestId("health-run")).toBeVisible();
  await expect(page.getByText("python -m axor_eval.setup_health")).toBeHidden();
  await expect(page.getByText("pip install --upgrade axor-eval")).toBeHidden();
  await expect(page.getByRole("button", { name: "download setup-health.json" })).toBeHidden();
  await expect(page.getByTestId("setup-health-spec")).toBeHidden();
  // no JSON anywhere on the page
  expect(await page.locator("body").innerText()).not.toMatch(/"(repo|agent)":/);

  await run.getByLabel("runs per test").fill("4");
  await run.getByText("or run it by hand").click();
  const fold = run.getByTestId("setup-health-by-hand");
  await expect(fold).toContainText("pip install --upgrade axor-eval");
  await expect(fold).toContainText("python -m axor_eval.setup_health run setup-health.json --trials 4 --plane");
  await expect(fold.getByRole("button", { name: "download setup-health.json" })).toBeVisible();
  await expect(fold.getByTestId("setup-health-spec")).toContainText('"agent": "claude-code"');
});

test("a laptop that reports no repositories runs the check where its worker runs", async ({ page }) => {
  const { queued } = await stub(page, [{ ...MINE, repos: [] }]);
  await goHash(page, "health");
  const run = page.getByTestId("setup-health-run");
  await expect(run.getByTestId("health-repo")).toHaveCount(0);
  await run.getByTestId("health-run").click();
  await expect.poll(() => queued).toEqual([{ machine_id: "m-laptop", kind: "setup_health",
                                             spec: { agent: "claude-code", trials: 3 } }]);
});

test("with no laptop of yours, the page shows the one setup block", async ({ page }) => {
  await stub(page, [MACHINES[3], MACHINES[4]]);
  await goHash(page, "health");
  const run = page.getByTestId("setup-health-run");
  await expect(run.getByTestId("health-setup-cmd")).toContainText("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  await expect(run).not.toContainText("axor-wrap worker");
  await expect(run.getByTestId("health-run")).toBeDisabled();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the run section, with its machines and a job, fits a 390px screen", async ({ page }) => {
    const { state } = await stub(page);
    state.jobs = [job({ state: "failed", error: "FileNotFoundError: the agent CLI is not installed: codex" })];
    await goHash(page, "health");
    await expect(page.getByTestId("health-machine-m-older")).toBeVisible();
    await expect(page.getByTestId("health-job-job-h1")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
