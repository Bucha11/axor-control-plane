// New tree run, the short way: a task, a recipe ("auto" says what it picked and
// why), where (a folder the laptop knows, or a new one it makes), "ask me after
// the plan", Run. The node editor is under "customize", and a customized tree
// is saved as a team recipe. A run that waits after its plan is continued or
// stopped from the console; a node taken over by its fallback is said on the
// run. The laptops and their jobs are stubbed on the wire; the recipes, and
// auto's pick, are the real backend's.
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash } from "./helpers";

const NOW = new Date().toISOString();
const LAPTOP = { machine_id: "m-win", host: "ada-pc", repo_label: "", agents: ["claude-code", "codex"],
                 last_seen: NOW, online: true, yours: true, jobs: ["skill_eval", "tree_run"],
                 platform: "windows", capabilities: ["remote_sessions"], repos: [] };

function job(over: Record<string, unknown>) {
  return { job_id: "job-r1", machine_id: "m-win", created_by: "ada@acme.io", kind: "tree_run",
           spec: { task: "Create an auth app in a folder", nodes: {},
                   recipe: { id: "claude-builds-codex-reviews", name: "one family builds, another reviews",
                             why: "it touches auth: a second agent family reviews it" } },
           state: "running", cancel_requested: false, lease_until: null, progress: {}, eval_id: null, error: "",
           created_ts: NOW, updated_ts: NOW, ...over };
}

async function stub(page: Page, machines: unknown[] = [LAPTOP], jobs: unknown[] = []) {
  const queued: unknown[] = [];
  const asked: string[] = [];
  const state = { jobs };
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: state.jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    await r.fulfill({ status: 201, json: job({ state: "queued" }) });
  });
  const said: string[] = [];
  await page.route("**/v1/machine-jobs/*/continue", async (r) => {
    asked.push("continue");
    said.push((r.request().postDataJSON() as { text: string }).text);
    await r.fulfill({ json: { job_id: "job-r1", continues: "now" } });
  });
  await page.route("**/v1/machine-jobs/*/cancel", async (r) => {
    asked.push("stop");
    await r.fulfill({ json: { job_id: "job-r1", state: "running", stops: "after the run in progress" } });
  });
  return { queued, asked, said, state };
}

test("the simple form: auto picks a recipe for the task and says why; Run makes the new folder asked for on a laptop that knows none",
  async ({ page, request }) => {
    const { queued } = await stub(page);
    await goHash(page, "govern?build=1");
    // the laptop set up from a home folder knows no repository: a new folder, asked for
    await expect(page.getByTestId("tree-folder")).toHaveCount(0);
    await expect(page.getByTestId("tree-folder-where")).toHaveCount(0);
    await page.getByTestId("tree-new-folder").click();
    await expect(page.getByTestId("tree-folder-where")).toContainText("%USERPROFILE%\\projects");
    await expect(page.getByTestId("tree-recipe-auto")).toHaveAttribute("aria-checked", "true");
    // each recipe a card, named by its recipe's name
    const cards = page.getByTestId("tree-recipes").getByRole("radio");
    const names = ["auto: pick for the task", "quick: one agent", "plan → build → review", "one family builds, another reviews",
      "3 attempts, keep the best"];
    await expect(cards).toHaveCount(names.length);
    for (const [i, n] of names.entries()) await expect(cards.nth(i)).toHaveAccessibleName(n);

    await page.getByTestId("tree-task").fill("Create an auth app in a folder");
    await expect(page.getByTestId("tree-recipe-why")).toHaveText(
      "→ one family builds, another reviews: it touches auth: a second agent family reviews it");
    await expect(page.getByTestId("tree-problems")).toContainText("name the new folder");
    await expect(page.getByTestId("tree-run")).toBeDisabled();
    await page.getByTestId("tree-folder-name").fill("auth/app");
    await expect(page.getByTestId("tree-problems")).toContainText("a folder's name is letters");
    await page.getByTestId("tree-folder-name").fill("auth-app");
    await page.getByTestId("tree-ask-after-plan").check();
    await expect(page.getByTestId("tree-problems")).toHaveCount(0);
    // no node editor on the way: it is folded under "customize"
    await expect(page.getByTestId("tree-customize")).toHaveCount(0);
    await page.getByTestId("tree-run").click();
    await expect.poll(() => queued.length).toBe(1);

    const recipes = await (await request.get(`${BACKEND}/v1/tree-recipes`)).json();
    const picked = recipes.recipes.find((r: { id: string }) => r.id === "claude-builds-codex-reviews");
    expect(queued[0]).toEqual({ machine_id: "m-win", kind: "tree_run", spec: {
      task: "Create an auth app in a folder", nodes: picked.nodes, recipe: "auto",
      new_folder: "auth-app", pause_after: "plan" } });
    // every node of a recipe has the other agent to fall back on
    expect(Object.values(picked.nodes).map((n) => (n as { fallback: string }).fallback))
      .toEqual(["codex", "codex", "claude-code"]);
  });

test("a node may fall back to a provider account of the laptop: Claude → DeepSeek", async ({ page }) => {
  const deepseek = { id: "claude-code:provider-deepseek-a1b2c3", agent: "claude-code", name: "DeepSeek · deepseek-pro",
    standard: false, state: "ready", models: { model: "deepseek-pro" },
    provider: { id: "deepseek", name: "DeepSeek", region: "global", endpoint: "", base_url: "" } };
  const { queued } = await stub(page, [{ ...LAPTOP, repos: [{ path: "C:\\work\\api", label: "api", skills: [] }],
    accounts: [{ id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true }, deepseek,
               { ...deepseek, id: "claude-code:provider-kimi-0a0a0a", name: "Kimi", state: "listing" }] }]);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-recipe-best-of-3").click();
  await page.getByTestId("tree-customize-open").click();
  const fallback = page.getByTestId("tree-fallback-0");
  // only an account ready to start sessions is offered
  await expect(fallback.locator("option")).toContainText(["DeepSeek · deepseek-pro takes over"]);
  await expect(fallback.locator("option", { hasText: "Kimi" })).toHaveCount(0);
  await fallback.selectOption({ label: "DeepSeek · deepseek-pro takes over" });
  await expect(page.getByTestId("tree-yaml")).toContainText(`fallback_account: "${deepseek.id}"`);
  await page.getByTestId("tree-task").fill("Fix the flaky test");
  await page.getByTestId("tree-folder").selectOption("C:\\work\\api");
  await page.getByTestId("tree-run").click();
  await expect.poll(() => queued.length).toBe(1);
  const nodes = (queued[0] as { spec: { nodes: Record<string, Record<string, unknown>> } }).spec.nodes;
  expect(Object.values(nodes)[0]).toMatchObject({ fallback: "claude-code", fallback_account: deepseek.id });
});

test("customize opens on the recipe's nodes; a changed tree is saved as a team recipe, listed, and deleted",
  async ({ page }) => {
    await stub(page);
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-recipe-best-of-3").click();
    await expect(page.getByTestId("tree-recipe-why")).toContainText("three Claude Code attempts");
    await expect(page.getByTestId("tree-ask-after-plan")).toHaveCount(0);

    await page.getByTestId("tree-customize-open").click();
    await expect(page.getByTestId("tree-name-0")).toHaveValue("attempt");
    await expect(page.getByTestId("tree-count-0")).toHaveValue("3");
    await expect(page.getByTestId("tree-access-0")).toHaveValue("write");
    await expect(page.getByTestId("tree-fallback-0")).toHaveValue("codex|");
    await expect(page.getByTestId("tree-name-1")).toHaveValue("keep");
    await expect(page.getByTestId("tree-customized")).toHaveCount(0);
    // the YAML copy carries the fallback too
    await expect(page.getByTestId("tree-yaml")).toContainText("fallback: codex");

    await page.getByTestId("tree-count-0").fill("2");
    await page.getByTestId("tree-fallback-1").selectOption({ label: "Codex takes over · luna" });
    await expect(page.getByTestId("tree-customized")).toBeVisible();
    await expect(page.getByTestId("tree-yaml")).toContainText("fallback_model: luna");

    const name = `two tries ${Date.now().toString(36)}`;
    await page.getByTestId("tree-save-name").fill(name);
    await page.getByTestId("tree-save").click();
    await expect(page.getByTestId("tree-saved")).toBeVisible();
    const id = `team-${name.replace(/[^a-z0-9]+/g, "-")}`;
    const chip = page.getByTestId(`tree-recipe-${id}`);
    await expect(chip).toHaveAccessibleName(name);
    await expect(chip).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("tree-customized")).toHaveCount(0);

    // listed with the built-in ones, for the next tree too
    await page.reload();
    await page.getByTestId(`tree-recipe-${id}`).click();
    await expect(page.getByTestId("tree-recipe-why")).toContainText("your team's recipe");
    await page.getByTestId("tree-customize-open").click();
    await expect(page.getByTestId("tree-count-0")).toHaveValue("2");
    await page.getByTestId("tree-recipe-delete").click();
    await expect(page.getByTestId(`tree-recipe-${id}`)).toHaveCount(0);
    await expect(page.getByTestId("tree-recipe-auto")).toHaveAttribute("aria-checked", "true");
  });

test("a run that waits after its plan is continued — or stopped — from the console, on its tree's page too",
  async ({ page }) => {
    const waiting = job({ progress: { done: 1, total: 3, tree_run: "tree-wait1234", waiting: "plan",
                                      plan: "1. make the folder\n2. add a login page" } });
    const { asked, said, state } = await stub(page, [LAPTOP], [waiting]);
    await goHash(page, "govern?build=1");
    const row = page.getByTestId("tree-job-job-r1");
    await expect(row.getByTestId("tree-job-recipe-job-r1")).toHaveText(
      "recipe: one family builds, another reviews — it touches auth: a second agent family reviews it");
    await expect(page.getByTestId("tree-job-plan-job-r1")).toHaveText("1. make the folder\n2. add a login page");
    // what to change in the plan goes with Continue
    await page.getByTestId("tree-job-text-job-r1").fill("keep sessions in Redis");
    await page.getByTestId("tree-job-continue-job-r1").click();
    await expect.poll(() => asked).toEqual(["continue"]);
    expect(said).toEqual(["keep sessions in Redis"]);
    await expect(page.getByTestId("tree-job-continue-job-r1")).toHaveText("continuing…");
    state.jobs = [job({ progress: { done: 2, total: 3, tree_run: "tree-wait1234" } })];
    await expect(page.getByTestId("tree-job-waiting-job-r1")).toHaveCount(0, { timeout: 15_000 });

    // on the tree's own page (a phone opens it from the notification or the list): Stop
    state.jobs = [waiting];
    await page.route("**/v1/trees/tree-wait1234", (r) => r.fulfill({ json: {
      tree_run: "tree-wait1234", status: "paused", updated_ts: NOW, task: "Create an auth app in a folder",
      stages: [["plan"], ["build"], ["review"]],
      nodes: { plan: { agent: "claude-code", model: "", count: 1, access: "read", out: "plan", after: [],
                       runs: [{ index: 0, node_id: "node_p0", status: "ok" }] },
               build: { agent: "claude-code", model: "", count: 1, access: "write", out: "text", after: ["plan"], runs: [] },
               review: { agent: "codex", model: "", count: 1, access: "read", out: "text", after: ["build"], runs: [] } },
      items: [], flow: {}, excised: [] } }));
    await goHash(page, "govern/tree/tree-wait1234");
    // it reads as a chat: the plan waits for your go in it, and its box stops it
    await expect(page.getByTestId("recipe-chat-waits")).toContainText("add a login page");
    await expect(page.getByTestId("recipe-chat-send")).toHaveText("Go on");
    await page.getByTestId("recipe-chat-stop").click();
    await expect.poll(() => asked).toEqual(["continue", "stop"]);
  });

test("a step that asks its person: the tree needs you, the Inbox takes the answer and Continue sends it",
  async ({ page }) => {
    const progress = { done: 1, total: 3, tree_run: "tree-ask12345", waiting: "build", wait: "w2",
                       question: "Keep sessions in Redis or in memory?" };
    const { said, state } = await stub(page, [LAPTOP], [job({ progress })]);
    const inboxTree = { job_id: "job-r1", tree_run: "tree-ask12345", task: "Create an auth app in a folder",
                        node: "build", wait: "w2", waits: "question", question: progress.question, ts: NOW };
    const inbox = { trees: [inboxTree] as unknown[] };
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
      trees: inbox.trees, asks: [], held_messages: [], pair_requests: [], incidents: { new: 0, items: [] },
      observed: [], operator_keys: [], suggestions: [], handoffs: [],
      nodes: inbox.trees.length ? { "tree-ask12345": 1 } : {}, total: inbox.trees.length } }));
    await page.route("**/v1/trees/tree-ask12345", (r) => r.fulfill({ json: {
      tree_run: "tree-ask12345", status: "paused", updated_ts: NOW, task: "Create an auth app in a folder",
      stages: [["plan"], ["build"]],
      nodes: { plan: { agent: "claude-code", model: "", count: 1, access: "read", out: "plan", after: [],
                       told: "keep it small", runs: [{ index: 0, node_id: "node_p0", status: "ok" }] },
               build: { agent: "claude-code", model: "", count: 1, access: "write", out: "text", after: ["plan"],
                        runs: [{ index: 0, node_id: "node_b0", status: "needs_you", question: progress.question,
                                 reason: "asks you: Keep sessions in Redis or in memory?" }] } },
      items: [], flow: {}, excised: [] } }));
    await page.route("**/v1/trees/tree-ask12345/runs/node_b0/steps", (r) => r.fulfill({ json: {
      node_id: "node_b0", steps: [{ id: 1, ts: NOW, kind: "said", role: "developer", text: "Build the login page" }] } }));

    // the tree's page: it needs you, the step says what it asks
    await goHash(page, "govern/tree/tree-ask12345");
    await expect(page.getByTestId("tree-status")).toHaveText("● needs you");
    // the chat says what it asks; the steps are folded under it
    await expect(page.getByTestId("recipe-chat-waits")).toContainText(progress.question);
    await page.getByTestId("tree-details").locator("summary").click();
    await expect(page.getByTestId("tree-run-question-build-0")).toHaveText("asks you: Keep sessions in Redis or in memory?");
    await expect(page.getByTestId("tree-node-told-plan")).toContainText("keep it small");
    // the step's run, read-only, with its question
    await page.getByTestId("tree-run-build-0").click();
    await expect(page.getByTestId("tree-step-prompt")).toHaveText("Build the login page");
    await expect(page.getByTestId("tree-step-asked")).toContainText(progress.question);
    await expect(page.getByTestId("tree-step-chat").locator("textarea")).toHaveCount(0);

    // the Inbox: the question, the answer, Continue
    await goHash(page, "inbox");
    const card = page.getByTestId("inbox-tree-job-r1");
    await expect(card.getByTestId("tree-job-question-job-r1")).toHaveText(progress.question);
    const go = card.getByTestId("tree-job-continue-job-r1");
    await expect(go).toBeDisabled();
    await card.getByTestId("tree-job-text-job-r1").fill("Redis");
    await go.click();
    await expect.poll(() => said).toEqual(["Redis"]);
    inbox.trees = [];
    state.jobs = [job({ progress: { done: 2, total: 3, tree_run: "tree-ask12345" } })];
    await page.reload();
    await expect(page.getByTestId("inbox-tree-job-r1")).toHaveCount(0);
  });

test("a node its agent could not run is said on the run: codex out of quota, reviewed by Claude", async ({ page }) => {
  const line = "review: codex was out of quota → reviewed by claude-code";
  await stub(page, [LAPTOP], [job({ state: "done", progress: { done: 3, total: 3, tree_run: "tree-fall1234",
                                                                notes: [line] } })]);
  await goHash(page, "govern?build=1");
  await expect(page.getByTestId("tree-job-note-job-r1")).toHaveText(line);

  await page.route("**/v1/trees/tree-fall1234", (r) => r.fulfill({ json: {
    tree_run: "tree-fall1234", status: "done", updated_ts: NOW, task: "Create an auth app in a folder",
    stages: [["build"], ["review"]],
    nodes: { build: { agent: "claude-code", model: "", count: 1, access: "write", out: "text", after: [],
                      runs: [{ index: 0, node_id: "node_b0", status: "ok" }] },
             review: { agent: "codex", model: "", count: 1, access: "read", out: "text", after: ["build"],
                       runs: [{ index: 0, node_id: "node_r0", status: "ok",
                                fallback: "codex was out of quota → reviewed by claude-code" }] } },
    items: [], flow: {}, excised: [] } }));
  await goHash(page, "govern/tree/tree-fall1234");
  await expect(page.getByTestId("recipe-chat-fallback")).toHaveText("codex was out of quota → reviewed by claude-code");
  await page.getByTestId("tree-details").locator("summary").click();
  await expect(page.getByTestId("tree-run-fallback-review-0")).toHaveText(
    "codex was out of quota → reviewed by claude-code");
  await expect(page.getByTestId("tree-run-job").getByTestId("tree-job-note-job-r1")).toHaveText(line);
});

test("a recipe described in words: the laptop's agent drafts the nodes, which open in the editor to save",
  async ({ page }) => {
    const { queued } = await stub(page, [{ ...LAPTOP, jobs: ["tree_run", "recipe_draft"] }]);
    const nodes = { plan: { agent: "claude-code", access: "read", out: "plan" },
                    build: { agent: "codex", count: 3, fallback: "claude-code" },
                    keep: { agent: "claude-code", prompt: "keep the best; end with KEEP: <number>" } };
    let polls = 0;
    await page.route("**/v1/machine-jobs/job-r1", (r) => r.fulfill({ json: job({
      kind: "recipe_draft", spec: { text: "x", agent: "claude-code" },
      ...(++polls < 2 ? { state: "running" }
        : { state: "done", progress: { result: { name: "codex tries", about: "Codex tries it three times", nodes,
                                                  agent: "claude-code" } } }) }) }));
    await goHash(page, "govern?build=1");
    await page.getByTestId("tree-customize-open").click();
    await page.getByTestId("tree-describe-text").fill("Claude plans, Codex builds it three times, Claude keeps the best");
    await page.getByTestId("tree-describe-draft").click();
    await expect(page.getByTestId("tree-describe-done")).toContainText("Codex tries it three times");
    expect(queued[0]).toEqual({ machine_id: "m-win", kind: "recipe_draft",
      spec: { text: "Claude plans, Codex builds it three times, Claude keeps the best", agent: "claude-code" } });
    await expect(page.getByTestId("tree-name-0")).toHaveValue("plan");
    await expect(page.getByTestId("tree-name-1")).toHaveValue("build");
    await expect(page.getByTestId("tree-count-1")).toHaveValue("3");
    await expect(page.getByTestId("tree-save-name")).toHaveValue("codex tries");
  });

test("a laptop whose axor-wrap does not draft recipes says to update it", async ({ page }) => {
  await stub(page);
  await goHash(page, "govern?build=1");
  await page.getByTestId("tree-customize-open").click();
  await expect(page.getByTestId("tree-describe-update")).toContainText("update axor-wrap there");
  await expect(page.getByTestId("tree-describe-draft")).toBeDisabled();
});
