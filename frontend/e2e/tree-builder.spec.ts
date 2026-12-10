// New tree run: a tree of coding agents built on Agents and run on the
// person's own machine (their `axor-wrap worker`). The machines and the queue
// are stubbed on the wire; the page and the recipes (the real backend's) are the
// real ones. The queued spec and the "copy as axor.tree.yaml" are the fixtures
// axor-wrap's tests feed parse_tree.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const FIXTURES = new URL("../../test-vectors/", import.meta.url);
const PRESET = JSON.parse(readFileSync(new URL("tree-preset.json", FIXTURES), "utf8"));
const PRESET_YAML = readFileSync(new URL("tree-preset.yaml", FIXTURES), "utf8");

const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "acme/api", agents: ["claude-code", "codex"],
               last_seen: new Date().toISOString(), online: true, yours: true, jobs: ["skill_eval", "tree_run"],
               repos: [{ path: "/home/ada/src/api", label: "acme/api", skills: [] },
                       { path: "/home/ada/src/web", label: "acme/web", skills: [] }] };
const MACHINES = [
  MINE,
  { ...MINE, machine_id: "m-quiet", host: "old-laptop", online: false },             // gone quiet
  { ...MINE, machine_id: "m-older", host: "desk", jobs: null },                      // an axor-wrap before trees
  { ...MINE, machine_id: "m-bob", host: "bob-laptop", yours: false },                // someone else's
  { ...MINE, machine_id: "m-host", host: "laptop", repo_label: "", jobs: null },     // `axor-wrap host`, no worker
];

function job(over: Record<string, unknown>) {
  return { job_id: "job-t1", machine_id: "m-laptop", created_by: "ada@acme.io", kind: "tree_run", spec: PRESET,
           state: "queued", cancel_requested: false, lease_until: null, progress: {}, eval_id: null, error: "",
           created_ts: "2026-12-01T12:00:00Z", updated_ts: "2026-12-01T12:00:00Z", ...over };
}

async function stub(page: Page) {
  const queued: unknown[] = [];
  const state = { jobs: [] as unknown[] };
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: MACHINES } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: state.jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    state.jobs = [job({})];
    await r.fulfill({ status: 201, json: state.jobs[0] });
  });
  return { queued, state };
}

test("customize: the preset fills the rows, Run queues that tree on your machine, and the page follows it", async ({ page }) => {
  const { queued, state } = await stub(page);
  await goHash(page, "govern");
  await page.getByTestId("agents-new-tree").click();
  await expect(page).toHaveURL(/#\/govern\?build=1$/);

  await page.getByTestId("tree-customize-open").click();
  await page.getByTestId("tree-preset").click();
  await expect(page.getByTestId("tree-name-0")).toHaveValue("plan");
  await expect(page.getByTestId("tree-agent-1")).toHaveValue("codex");
  await expect(page.getByTestId("tree-count-1")).toHaveValue("5");
  await expect(page.getByTestId("tree-access-1")).toHaveValue("read");
  await expect(page.getByTestId("tree-takes-1")).toHaveValue("plan");
  await expect(page.getByTestId("tree-model-2")).toHaveValue("claude-opus-5-5");
  await expect(page.getByTestId("tree-mixed")).toContainText("paid plan");

  // only your own workers; one gone quiet or too old is shown, not offered
  const machines = page.getByTestId("tree-machines");
  await expect(machines.getByRole("button")).toHaveCount(3);
  await expect(page.getByTestId("tree-machine-m-laptop")).toBeEnabled();
  await expect(page.getByTestId("tree-machine-m-quiet")).toBeDisabled();
  await expect(page.getByTestId("tree-machine-m-quiet")).toContainText("the laptop is asleep or off");
  await expect(page.getByTestId("tree-machine-m-older")).toBeDisabled();
  // said plainly, with no command to type
  await expect(page.getByTestId("tree-machine-m-older")).toContainText("can't run this");
  await expect(page.getByTestId("tree-machine-m-older")).not.toContainText("axor-wrap");
  // the folder: one of those the laptop reported, none until picked; a new one is its own button
  await expect(page.getByTestId("tree-folder").locator("option")).toHaveText(["pick a folder…", "acme/api", "acme/web"]);
  await expect(page.getByTestId("tree-folder")).toHaveValue("");
  await expect(page.getByTestId("tree-new-folder")).toHaveText("or a new folder…");
  await page.getByTestId("tree-folder").selectOption({ label: "acme/web" });

  // no task yet: said, and nothing to run
  await expect(page.getByTestId("tree-problems")).toContainText("say what the tree should do");
  await expect(page.getByTestId("tree-run")).toBeDisabled();
  await page.getByTestId("tree-task").fill(PRESET.task);
  await expect(page.getByTestId("tree-problems")).toHaveCount(0);

  // the file is the same tree axor-wrap's parse_tree reads
  expect(await page.getByTestId("tree-yaml").textContent()).toBe(PRESET_YAML);

  // a double-click queues one job
  await page.getByTestId("tree-run").dblclick();
  await expect(page.getByTestId("tree-job-job-t1")).toContainText("waiting for the machine");
  // the customized tree, and the recipe it started from (the plane says it was customized)
  expect(queued).toEqual([{ machine_id: "m-laptop", kind: "tree_run",
                            spec: { ...PRESET, recipe: "auto", repo: "/home/ada/src/web" } }]);

  state.jobs = [job({ state: "running", progress: { done: 0, total: 7, tree_run: "tree-abc12345" } })];
  await page.getByTestId("tree-job-open-job-t1").click();
  await expect(page).toHaveURL(/#\/govern\/tree\/tree-abc12345$/);
});

test("what would not run is said, row by row, and Run waits for it", async ({ page }) => {
  await stub(page);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-task").fill("Tidy the auth module");
  await page.getByTestId("tree-customize-open").click();
  await page.getByTestId("tree-preset").click();
  await expect(page.getByTestId("tree-problems")).toContainText("pick where it runs");
  await page.getByTestId("tree-folder").selectOption({ label: "acme/api" });

  await page.getByTestId("tree-count-1").fill("9");
  await expect(page.getByTestId("tree-problems")).toContainText("read: how many is 1 to 8");
  await page.getByTestId("tree-count-1").fill("2");

  await page.getByTestId("tree-name-2").fill("read");
  await expect(page.getByTestId("tree-problems")).toContainText("two nodes are named read");
  await page.getByTestId("tree-name-2").fill("impl");

  await page.getByTestId("tree-model-0").selectOption("other…");
  await page.getByTestId("tree-model-other-0").fill("opus 5");
  await expect(page.getByTestId("tree-problems")).toContainText("plan: a model is a plain name");
  await expect(page.getByTestId("tree-run")).toBeDisabled();
  await page.getByTestId("tree-model-other-0").fill("claude-opus-5-5");

  // the planner answers with the work now: the readers have no questions to split
  await page.getByTestId("tree-out-0").selectOption("text");
  await expect(page.getByTestId("tree-problems")).toContainText(
    "read: takes questions from a node it runs after that answers with a plan");
  await page.getByTestId("tree-out-0").selectOption("plan");

  // a renamed planner keeps its readers
  await page.getByTestId("tree-name-0").fill("planner");
  await expect(page.getByTestId("tree-takes-1")).toHaveValue("planner");
  await expect(page.getByTestId("tree-yaml")).toContainText("shard: planner.questions");
  // the implementer waits for both: said in the file
  await page.getByTestId("tree-after-2-planner").click();
  await expect(page.getByTestId("tree-yaml")).toContainText("after: [planner, read]");

  await expect(page.getByTestId("tree-problems")).toHaveCount(0);
  await expect(page.getByTestId("tree-run")).toBeEnabled();

  // removing the planner leaves the readers taking what came before
  await page.getByTestId("tree-remove-0").click();
  await expect(page.getByTestId("tree-name-0")).toHaveValue("read");
  await expect(page.getByTestId("tree-yaml")).not.toContainText("shard");
  for (let i = 0; i < 6; i++) await page.getByTestId("tree-add").click();
  await expect(page.getByTestId("tree-add")).toBeDisabled();
});

test("the copied YAML reads back as the queued tree", async ({ page }) => {
  // parse it as `axor-wrap tree run` would (PyYAML) when this machine has it
  let parsed: unknown;
  try {
    parsed = JSON.parse(execFileSync("python3", ["-c",
      "import sys, json, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))"], { input: PRESET_YAML }).toString());
  } catch {
    test.skip(true, "no python3 with PyYAML here");
  }
  expect(parsed).toEqual(PRESET);
  await stub(page);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-customize-open").click();
  await page.getByTestId("tree-preset").click();
  await page.getByTestId("tree-task").fill(PRESET.task);
  expect(await page.getByTestId("tree-yaml").textContent()).toBe(PRESET_YAML);
});

test("with no laptop of yours, the builder shows the one setup block", async ({ page }) => {
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [MACHINES[3]] } }));
  await goHash(page, "govern?build=1");
  const cmd = page.getByTestId("tree-setup-cmd");
  await expect(cmd).toContainText("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  await expect(cmd).not.toContainText("worker");
  await expect(page.getByTestId("tree-builder")).not.toContainText("axor-wrap worker");
  await expect(page.getByTestId("tree-run")).toBeDisabled();
});

test("Connect → coding leads to the builder on Sessions, not to YAML", async ({ page }) => {
  await stub(page);
  await goHash(page, "connect?for=coding");
  await expect(page.getByTestId("cmd-tree")).toHaveCount(0);
  await page.getByTestId("coding-build-tree").click();
  // a coding menu has no Agents: the form opens on Sessions
  await expect(page).toHaveURL(/#\/sessions\/tree-new$/);
  await expect(page.getByTestId("tree-builder")).toBeVisible();
  await page.getByTestId("tree-builder-close").click();
  await expect(page).toHaveURL(/#\/sessions$/);
  await expect(page.getByTestId("tree-builder")).toHaveCount(0);
  await page.getByTestId("sessions-new-tree").click();
  await expect(page.getByTestId("tree-builder")).toBeVisible();
});

test("with no agents yet and a laptop connected, New tree run sits beside Open Sessions — it is not \"No agents connected\"", async ({ page }) => {
  await stub(page);
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [] }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  await goHash(page, "govern");
  await expect(page.getByTestId("agents-open-sessions")).toBeVisible();
  await expect(page.getByTestId("agents-connect")).toHaveCount(0);
  await page.getByTestId("agents-new-tree").click();
  await expect(page).toHaveURL(/#\/govern\?build=1$/);
  await expect(page.getByTestId("tree-builder")).toBeVisible();
  await expect(page.getByTestId("agents-open-sessions")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the builder, filled, fits a 390px screen", async ({ page }) => {
    await stub(page);
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-task").fill("Create an auth app in a folder");
    await expect(page.getByTestId("tree-recipe-why")).toContainText("auth");
    await page.getByTestId("tree-customize-open").click();
    await page.getByTestId("tree-preset").click();
    await page.getByTestId("tree-model-1").selectOption("other…");
    await expect(page.getByTestId("tree-machine-m-older")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
