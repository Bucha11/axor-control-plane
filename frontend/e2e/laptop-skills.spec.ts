// Skills → on your laptop: the skills of a repository, as the laptop's
// `axor-wrap daemon` reports them, checked, tried and shared with a button —
// a job the laptop runs, its answer shown here. No command on the page unless
// the "or by hand" fold is opened. Machines and the queue are stubbed on the
// wire; the page is the real one.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const API = "/home/ada/src/api";
const KINDS = ["skill_check", "skill_try", "skill_share"];
const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "", agents: ["claude-code", "codex"],
               last_seen: new Date().toISOString(), online: true, yours: true,
               jobs: ["skill_eval", "tree_run", "setup_health", ...KINDS],
               repos: [{ path: API, label: "acme/api", skills: ["changelog", "release-notes"] },
                       { path: "/home/ada/src/web", label: "acme/web", skills: [] }] };
const MACHINES = [
  MINE,
  { ...MINE, machine_id: "m-quiet", host: "old-laptop", online: false },                  // asleep or off
  { ...MINE, machine_id: "m-older", host: "desk", jobs: ["skill_eval", "tree_run"] },    // before skill jobs
  { ...MINE, machine_id: "m-bob", host: "bob-laptop", yours: false },                     // someone else's
];

function job(over: Record<string, unknown>) {
  return { job_id: "job-s1", machine_id: "m-laptop", created_by: "ada@acme.io", kind: "skill_check",
           spec: { repo: API, skill: "changelog" }, state: "queued", cancel_requested: false, lease_until: null,
           progress: {}, eval_id: null, error: "", created_ts: "2026-12-01T12:00:00Z",
           updated_ts: "2026-12-01T12:00:00Z", ...over };
}

async function stub(page: Page, machines: unknown[] = MACHINES) {
  const queued: { kind: string; spec: Record<string, unknown>; machine_id: string }[] = [];
  const state = { jobs: [] as unknown[] };
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: state.jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    const body = r.request().postDataJSON();
    queued.push(body);
    const made = job({ job_id: `job-s${queued.length}`, kind: body.kind, spec: body.spec });
    state.jobs = [made, ...state.jobs];
    await r.fulfill({ status: 201, json: made });
  });
  await setConnection(page, { mode: "demo" });
  return { queued, state };
}

test("Check, Try it and Share queue a job for that skill of that repository, and the answers show", async ({ page }) => {
  const { queued, state } = await stub(page);
  await goHash(page, "skills");
  const box = page.getByTestId("laptop-skills");

  // your own laptops: asleep, or too old for skill jobs, shown and not offered
  await expect(box.getByTestId("laptop-skills-machines").getByRole("button")).toHaveCount(3);
  await expect(box.getByTestId("laptop-skills-machine-m-quiet")).toContainText("the laptop is asleep or off");
  await expect(box.getByTestId("laptop-skills-machine-m-quiet")).toBeDisabled();
  await expect(box.getByTestId("laptop-skills-machine-m-older")).toContainText(
    "update axor-wrap: uv tool install --upgrade 'axor-wrap[plane]'");
  await expect(box.getByTestId("laptop-skills-machine-m-older")).toBeDisabled();

  // the repository's skills, as the laptop reported them
  await expect(box.getByTestId("laptop-skills-repo").locator("option")).toHaveText(["acme/api", "acme/web"]);
  await expect(box.getByTestId("laptop-skill-changelog")).toBeVisible();
  await expect(box.getByTestId("laptop-skill-release-notes")).toBeVisible();

  await box.getByTestId("laptop-skill-skill_check-changelog").dblclick();      // one job
  await expect(box.getByTestId("laptop-skill-job-job-s1")).toContainText("waiting for the laptop");
  await box.getByTestId("laptop-skills-agent-codex").click();
  await box.getByTestId("laptop-skill-skill_try-release-notes").click();
  await expect(box.getByTestId("laptop-skill-job-job-s2")).toBeVisible();
  await box.getByTestId("laptop-skill-skill_share-changelog").click();
  await expect(box.getByTestId("laptop-skill-job-job-s3")).toBeVisible();
  expect(queued).toEqual([
    { machine_id: "m-laptop", kind: "skill_check", spec: { repo: API, skill: "changelog" } },
    { machine_id: "m-laptop", kind: "skill_try", spec: { repo: API, skill: "release-notes", agent: "codex" } },
    { machine_id: "m-laptop", kind: "skill_share", spec: { repo: API, skill: "changelog" } },
  ]);

  // the laptop answered, in axor-wrap's shapes: a check's report, a try's run, a share's version
  const report = { name: "changelog", summary: { danger: 1, warn: 0, info: 2 },
                   findings: [{ severity: "danger", what: "downloads code and runs it", where: "SKILL.md:12" },
                              { severity: "info", what: "runs commands", where: "SKILL.md:20" }] };
  state.jobs = [
    job({ job_id: "job-s3", kind: "skill_share", state: "done",
          progress: { result: { name: "changelog", version: 3, live_version: 2, check: report } } }),
    job({ job_id: "job-s2", kind: "skill_try", spec: { repo: API, skill: "release-notes", agent: "codex" },
          state: "failed", error: "the agent exited 1" }),
    job({ state: "done", progress: { result: report } }),
  ];
  await expect(box.getByTestId("laptop-skill-job-job-s1")).toContainText("check: 1 dangerous");
  await expect(box.getByTestId("laptop-skill-job-job-s1")).toContainText("downloads code and runs it — SKILL.md:12");
  await expect(box.getByTestId("laptop-skill-job-job-s1")).not.toContainText("runs commands");
  await expect(box.getByTestId("laptop-skill-job-job-s2")).toContainText("failed — the agent exited 1");
  await expect(box.getByTestId("laptop-skill-job-job-s3")).toContainText(
    "shared as changelog v3 — turn it on for the team above");
  state.jobs = [job({ job_id: "job-s2", kind: "skill_try", state: "done", progress: { result: {
    node_id: "skill-try.codex.release-notes", returncode: 0, answer: "wrote the notes", check: report } } })];
  await page.reload();   // nothing was running: the page is not asking
  await expect(box.getByTestId("laptop-skill-job-job-s2")).toContainText("tried — the run is under dry runs below");
  await expect(box.getByTestId("laptop-skill-job-job-s2")).toContainText("the agent said: wrote the notes");

  // another repository, its own skills
  await box.getByTestId("laptop-skills-repo").selectOption({ label: "acme/web" });
  await expect(box.getByTestId("laptop-skills-none")).toContainText("no skills in acme/web");
});

test("no command on the page by default: Skills says where the buttons are, the fold has the lines", async ({ page }) => {
  await stub(page);
  await goHash(page, "skills");
  await expect(page.getByTestId("laptop-skill-changelog")).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(/axor-wrap (skill|worker)/);
  for (const line of ["axor-wrap skill check", "axor-wrap skill try", "axor-wrap skill share", "axor-wrap worker"]) {
    for (const el of await page.getByText(line).all()) await expect(el).toBeHidden();
  }
  const fold = page.getByTestId("laptop-skills-by-hand");
  await fold.getByText("or by hand").click();
  await expect(fold.getByTestId("laptop-skills-cmd")).toContainText("axor-wrap skill check ./.claude/skills/my-skill");
  await expect(fold.getByTestId("laptop-skills-cmd")).toContainText("axor-wrap skill share ./.claude/skills/my-skill");
});

test("a laptop that has not reported a repository yet, and no laptop at all", async ({ page }) => {
  await stub(page, [{ ...MINE, repos: [] }]);
  await goHash(page, "skills");
  await expect(page.getByTestId("laptop-skills-no-repo")).toContainText("laptop has reported no repository yet");
  await expect(page.getByTestId("laptop-skill-changelog")).toHaveCount(0);

  await page.unroute("**/v1/machines");
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [MACHINES[3]] } }));
  await page.reload();
  await expect(page.getByTestId("laptop-skills-setup-cmd")).toContainText(
    "uv tool install 'axor-wrap[plane]'\naxor-wrap connect http");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the laptop's skills, with their buttons and an answer, fit a 390px screen", async ({ page }) => {
    const { state } = await stub(page);
    state.jobs = [job({ state: "done", progress: { result: { name: "changelog",
                                                             summary: { danger: 0, warn: 0, info: 1 }, findings: [] } } })];
    await goHash(page, "skills");
    await expect(page.getByTestId("laptop-skill-skill_share-changelog")).toBeVisible();
    await expect(page.getByTestId("laptop-skill-job-job-s1")).toContainText("nothing risky");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
