// A skill eval started from the UI on the developer's own laptop (its
// `axor-wrap daemon`): the machine and the queue are stubbed on the wire, the
// page is the real one.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const REPOS = [{ path: "/home/ada/src/api", label: "acme/api", skills: ["changelog", "test-first"] },
               { path: "/home/ada/src/web", label: "acme/web", skills: ["changelog"] }];
const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "acme/api", agents: ["claude-code"],
               last_seen: new Date().toISOString(), online: true, yours: true, repos: [REPOS[0]] };

async function machines(page: Page, list: unknown[]) {
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: list } }));
}

test("Run queues the eval on your machine, and the page follows it to the report", async ({ page }) => {
  await machines(page, [
    { ...MINE, jobs: ["skill_eval"], repos: REPOS },
    { ...MINE, machine_id: "m-bob", host: "bob-laptop", yours: false },        // someone else's
    { ...MINE, machine_id: "m-old", host: "old-laptop", online: false },        // gone quiet
  ]);
  const queued: unknown[] = [];
  let jobs: unknown[] = [];
  const job = (over: Record<string, unknown>) => ({
    job_id: "job-1", machine_id: "m-laptop", created_by: "ada@acme.io", kind: "skill_eval",
    spec: { skills: ["./.claude/skills/changelog"], agent: "claude-code", trials: 3, tasks: [] },
    state: "queued", cancel_requested: false, lease_until: null, progress: {}, eval_id: null,
    error: "", created_ts: "2026-11-26T12:00:00Z", updated_ts: "2026-11-26T12:00:00Z", ...over });
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    await new Promise((ok) => setTimeout(ok, 300));
    jobs = [job({})];
    await r.fulfill({ status: 201, json: jobs[0] });
  });

  await goHash(page, "skill-evals");
  // only your own laptops, and only one ready: said, not offered as a choice
  await expect(page.getByTestId("eval-where")).toContainText("runs on laptop");
  await expect(page.getByTestId("eval-machine")).toHaveCount(0);
  await expect(page.getByTestId("setup-on-laptop-coding-cmd")).toHaveCount(0);   // nothing to copy

  await expect(page.getByTestId("eval-repo").locator("option")).toHaveText(["acme/api", "acme/web"]);
  await page.getByTestId("eval-repo").selectOption({ label: "acme/web" });
  await expect(page.getByTestId("eval-skill").locator("option")).toHaveText(["changelog"]);
  await page.getByTestId("eval-trials").fill("3");
  // a double-click queues one job (the QA-045/087/101 sweep)
  await page.getByTestId("eval-run").dblclick();
  await expect(page.getByTestId("eval-job-job-1")).toContainText("waiting for the machine");
  expect(queued.length).toBe(1);
  expect(queued[0]).toEqual({ machine_id: "m-laptop", kind: "skill_eval", spec: {
    skills: ["./.claude/skills/changelog"], agent: "claude-code", trials: 3,
    tasks: [{ name: "task-1", prompt: "fix the failing test in tests/", check: "python -m pytest -q" }],
    repo: "/home/ada/src/web" } });
  await expect(page.getByTestId("eval-job-job-1")).toContainText("waiting for the machine");

  jobs = [job({ state: "running", progress: { done: 2, total: 6, solved: 1 } })];
  await expect(page.getByTestId("eval-job-job-1")).toContainText("2 / 6 runs · 1 solved");
  await expect(page.getByTestId("eval-job-cancel-job-1")).toBeVisible();

  jobs = [job({ state: "done", eval_id: "se-run1", progress: { done: 6, total: 6, solved: 4 } })];
  await page.getByTestId("eval-job-report-job-1").click();
  await expect(page).toHaveURL(/#\/skill-evals\/se-run1$/);
});

test("the skill is one the laptop reported; the agent, its model and when it is done are picked", async ({ page }) => {
  await machines(page, [{ ...MINE, agents: ["claude-code", "codex"], jobs: ["skill_eval"] }]);
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
  const queued: { spec: Record<string, unknown> }[] = [];
  await page.route("**/v1/machine-jobs", async (r) => {
    queued.push(r.request().postDataJSON());
    await r.fulfill({ status: 500, json: { detail: "not in this test" } });
  });
  await goHash(page, "skill-evals");
  // no path to type: the repository's skills, as the laptop reported them
  await expect(page.getByTestId("eval-skill").locator("option")).toHaveText(["changelog", "test-first"]);
  await page.getByTestId("eval-skill").selectOption("test-first");
  // a model per agent: the agent's default, a short list, or another typed
  await expect(page.getByTestId("eval-model").locator("option")).toHaveText(
    ["the agent's default", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5", "other…"]);
  await page.getByTestId("eval-model").selectOption("claude-sonnet-5-5");
  // done when: the usual test commands, or one typed
  await expect(page.getByTestId("eval-check-preset").locator("option")).toHaveText(
    ["tests pass: python -m pytest -q", "tests pass: npm test", "custom…"]);
  await expect(page.getByTestId("eval-check")).toHaveCount(0);
  await page.getByTestId("eval-check-preset").selectOption({ label: "tests pass: npm test" });
  await page.getByTestId("eval-run").click();
  await expect.poll(() => queued.length).toBe(1);
  expect(queued[0].spec).toEqual({ skills: ["./.claude/skills/test-first"], agent: "claude-code", trials: 5,
    tasks: [{ name: "task-1", prompt: "fix the failing test in tests/", check: "npm test" }],
    repo: "/home/ada/src/api", model: "claude-sonnet-5-5" });

  // Codex: its own list; a model typed after other…, checked before it is sent
  await page.getByTestId("eval-agent").selectOption("codex");
  await expect(page.getByTestId("eval-model")).toHaveValue("");
  await page.getByTestId("eval-model").selectOption("other…");
  await page.getByTestId("eval-model-other").fill("gpt 5");
  await expect(page.getByText("a model is a plain name")).toBeVisible();
  await expect(page.getByTestId("eval-run")).toBeDisabled();
  await page.getByTestId("eval-model-other").fill("gpt-5.1-codex");
  await page.getByTestId("eval-check-preset").selectOption({ label: "custom…" });
  await page.getByTestId("eval-check").fill("make check");
  await page.getByTestId("eval-model").selectOption("other…");   // stays as typed
  await page.getByTestId("eval-run").click();
  await expect.poll(() => queued.length).toBe(2);
  expect(queued[1].spec).toMatchObject({ agent: "codex", model: "gpt-5.1-codex",
                                          tasks: [{ name: "task-1", prompt: "fix the failing test in tests/", check: "make check" }] });
  // the agent's default: no model in the spec
  await page.getByTestId("eval-model").selectOption({ label: "the agent's default" });
  await page.getByTestId("eval-run").click();
  await expect.poll(() => queued.length).toBe(3);
  expect(queued[2].spec).not.toHaveProperty("model");
});

test("a repository with no skills says so, and nothing runs", async ({ page }) => {
  await machines(page, [{ ...MINE, repos: [{ ...REPOS[0], skills: [] }] }]);
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
  await goHash(page, "skill-evals");
  await expect(page.getByTestId("eval-no-skills")).toHaveText("no skills in acme/api yet");
  await expect(page.getByTestId("eval-run")).toBeDisabled();
});

test("the setup block shortens a long key on the page and copies the command whole", async ({ page }) => {
  const secret = "ak_2b9219f3.e23beb4787c362677a0fe06412358a05";
  await machines(page, []);
  await setConnection(page, { mode: "none", apiToken: "ax_e2e_member" });
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: { auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate"] } }));
  await page.route("**/v1/keys/mine", (r) => r.fulfill({ status: 201,
    json: { key_id: "ak_2b9219f3", secret, scopes: ["ingest"], node_id: null } }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: (t: string) => {
      (window as unknown as { copied: string }).copied = t; return Promise.resolve(); } } });
  });
  await goHash(page, "skill-evals");
  await page.getByTestId("setup-on-laptop-coding-key").click();
  const cmd = page.getByTestId("setup-on-laptop-coding-cmd");
  await expect(cmd).toContainText("ak_2b9219f3.e23b…358a05");
  await expect(cmd).not.toContainText(secret);
  await page.getByTestId("eval-no-machine").getByRole("button", { name: "copy" }).first().click();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied))
    .toMatch(new RegExp(` http\\S+ ${secret}$`));
});

test("with no laptop of yours, the one setup block", async ({ page }) => {
  await machines(page, [{ ...MINE, yours: false }]);
  await goHash(page, "skill-evals");
  await expect(page.getByTestId("eval-no-machine")).toContainText("no laptop of yours is connected yet");
  await expect(page.getByTestId("setup-on-laptop-coding-cmd")).toContainText("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  await expect(page.getByTestId("eval-no-machine")).not.toContainText("worker");
  await expect(page.getByTestId("eval-run")).toHaveCount(0);
});

test("times each: holds what is typed, only a whole number 1–50 runs (QA-027)", async ({ page }) => {
  await machines(page, [MINE]);
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
  await goHash(page, "skill-evals");
  const trials = page.getByTestId("eval-trials");
  const run = page.getByTestId("eval-run");
  const section = page.locator("label", { hasText: "times each" });
  // Backspace on 5 leaves it empty, typing 20 gives 20 — not 1, not 120
  await trials.click();
  await trials.press("End");
  await trials.press("Backspace");
  await expect(trials).toHaveValue("");
  await trials.pressSequentially("20");
  await expect(trials).toHaveValue("20");
  await expect(section).toContainText("40 agent runs");
  await expect(run).toBeEnabled();
  for (const bad of ["", "0", "-5", "3.7", "999", "1e3"]) {
    await trials.fill(bad);
    await expect(trials).toHaveValue(bad);
    await expect(section).toContainText("a whole number from 1 to 50");
    await expect(run).toBeDisabled();
  }
  await trials.fill("50");
  await expect(section).toContainText("100 agent runs");
  await expect(run).toBeEnabled();
});

test("one way to install axor-wrap: the setup block is the same on every page (QA-028)", async ({ page }) => {
  await machines(page, []);
  await goHash(page, "skill-evals");
  const evals = await page.getByTestId("setup-on-laptop-coding-cmd").textContent();
  expect(evals).toContain("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  expect(evals).not.toContain("pip install");
  await goHash(page, "skills");
  await expect(page.getByTestId("setup-on-laptop-coding-cmd")).toHaveText(evals!);
});

test("a guest has no machines: the page does not ask for them (QA-042)", async ({ page }) => {
  const GUEST = "gs_e2e_guest_token";
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: false, scopes: [], guest_sessions: true, guest: false } }));
  await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 201, json: {
    token: GUEST, org: "guest_e2e", ttl_seconds: 1800,
    expires_at: new Date(Date.now() + 20 * 60_000).toISOString() } }));
  const asked: string[] = [];
  let withGuest = 0;
  page.on("request", (r) => {
    if (r.headers()["authorization"] !== `Bearer ${GUEST}`) return;
    withGuest += 1;
    if (/\/v1\/(machines|machine-jobs)/.test(r.url())) asked.push(r.url());
  });
  await setConnection(page, { mode: "demo" });
  await goHash(page, "skill-evals");
  await expect(page.getByTestId("setup-on-laptop-coding")).toContainText("sign in, then set up your laptop once");
  // the guest session is in place (the page asks with it); opened again with it
  await expect.poll(() => withGuest).toBeGreaterThan(0);
  await page.reload();
  await expect(page.getByTestId("setup-on-laptop-coding")).toContainText("sign in, then set up your laptop once");
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  expect(asked).toEqual([]);
});

test("both ways solved 1/1: the card says no difference, not 0% solved (QA-506)", async ({ page }) => {
  const arm = (a: string, skills: string[]) => ({
    arm: a, skills, trials: 1, solved: 1, rate: 1, mean_tokens: 1000, median_tokens: 1000,
    mean_input_tokens: 900, mean_cache_read_tokens: 0, mean_output_tokens: 100, mean_cost_usd: null,
    tokens_per_solved: 1000, cost_per_solved_usd: null, mean_turns: 3, mean_duration_s: 10,
    errors: 0, opened: null });
  const cmp = { arm: "release-helper", base: "none", lift: 0, p_value: 1, token_delta: 0,
                token_delta_ci: null, token_change: 0, cost_delta_usd: null };
  const task = { task: "t", arms: [arm("none", []), arm("release-helper", ["release-helper"])], vs_none: [cmp] };
  await page.route("**/v1/skill-evals/se-even", (r) => r.fulfill({ json: {
    eval_id: "se-even", created_ts: "2026-11-28T10:00:00Z", agent: "claude-code", model: "",
    skills: ["release-helper"], arms: [{ arm: "none", skills: [] }, { arm: "release-helper", skills: ["release-helper"] }],
    per_skill: [{ skill: "release-helper", carried_tokens: 40, body_tokens: 300, alone: cmp, on_top: null,
                  opened: "1/1", verdict: "no difference seen" }],
    overall: task, per_task: [task], trials: [] } }));
  await goHash(page, "skill-evals/se-even");
  const card = page.getByTestId("skill-card-release-helper");
  await expect(card).toContainText("no difference (both solved 1/1)");
  await expect(card).not.toContainText("0% solved");
});

test.describe("what a viewer is offered, and an id that is not there (QA-425, QA-426)", () => {
  const viewer = (page: Page) => page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: true, scopes: ["read"] } }));

  test("QA-425: an eval id that is not there is asked once, and said in words", async ({ page }) => {
    let asked = 0;
    page.on("request", (r) => { if (r.url().includes("/v1/skill-evals/nope")) asked += 1; });
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "skill-evals/nope<b>");
    await expect(page.getByText("no skill eval nope<b>")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(asked).toBe(1);
  });

  test("QA-426: a viewer is offered no skill check and no worker to run", async ({ page }) => {
    await viewer(page);
    await machines(page, []);
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "skills");
    await expect(page.getByTestId("skill-check-viewer")).toContainText("you can't check a skill here");
    await expect(page.getByTestId("skill-pick")).toHaveCount(0);
    await expect(page.getByTestId("skill-example")).toHaveCount(0);
    await goHash(page, "skill-evals");
    await expect(page.getByTestId("eval-viewer")).toContainText("you can't run a skill eval on a machine");
    await expect(page.getByTestId("setup-on-laptop-coding")).toHaveCount(0);
  });
});

test("a laptop that cannot run skill evals is said so in plain words — no command to type", async ({ page }) => {
  await machines(page, [{ ...MINE, host: "KOMPUTER", jobs: ["tree_run"] }]);
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
  await goHash(page, "skill-evals");
  const said = page.getByTestId("eval-not-ready");
  await expect(said).toHaveText("KOMPUTER can't run this");
  const text = await page.locator("body").innerText();
  expect(text).not.toContain("uv tool");
  expect(text).not.toContain("axor-wrap[");
});
