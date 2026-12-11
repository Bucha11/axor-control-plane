// Skills, one list: every skill — on your laptop (as its `axor-wrap daemon`
// reports the repository), shared with the team, turned off for the team —
// with where it is and the buttons that apply. Check and Try it are jobs the
// laptop runs; Turn on for the team from the laptop is a share job, then the
// switch. Machines, the queue and the team's skills are stubbed on the wire;
// the page is the real one.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const API = "/home/ada/src/api";
const KINDS = ["skill_check", "skill_try", "skill_share"];
const MINE = { machine_id: "m-laptop", host: "laptop", repo_label: "", agents: ["claude-code", "codex"],
               last_seen: new Date().toISOString(), online: true, yours: true,
               jobs: ["skill_eval", "tree_run", "setup_health", ...KINDS],
               repos: [{ path: API, label: "acme/api", skills: ["changelog", "lint-fix", "release-notes"] },
                       { path: "/home/ada/src/web", label: "acme/web", skills: [] }] };
const ONE_REPO = { ...MINE, agents: ["claude-code"], repos: [MINE.repos[0]] };

const CHECK = (danger: number) => ({ summary: { danger, warn: 0, info: 1 },
  findings: danger ? [{ severity: "danger", what: "downloads code and runs it", where: "SKILL.md:3", snippet: "" }] : [] });
const shared = (name: string, over: Record<string, unknown> = {}) => ({
  name, description: `${name} for the team`, skill_md: `# ${name}`, example: false,
  latest: { version: "v2", by: "bob@acme.io", ts: "2026-12-01T10:00:00Z", files: ["SKILL.md"], check: CHECK(0) },
  live: null, ...over });
const ON = { version: "v1", by: "ada@acme.io", ts: "2026-11-30T10:00:00Z" };

function job(over: Record<string, unknown>) {
  return { job_id: "job-s1", machine_id: "m-laptop", created_by: "ada@acme.io", kind: "skill_check",
           spec: { repo: API, skill: "changelog" }, state: "queued", cancel_requested: false, lease_until: null,
           progress: {}, eval_id: null, error: "", created_ts: "2026-12-01T12:00:00Z",
           updated_ts: "2026-12-01T12:00:00Z", ...over };
}

async function stub(page: Page, machines: unknown[] = [ONE_REPO]) {
  const queued: { kind: string; spec: Record<string, unknown>; machine_id: string }[] = [];
  const put: { name: string; body: Record<string, unknown> }[] = [];
  const state = {
    jobs: [] as unknown[],
    skills: { off: [{ skill: "old-skill", ts: "2026-11-29T10:00:00Z", by: "ada@acme.io" }],
              attempts: { "old-skill": 2 } as Record<string, number>,
              team: [shared("release-notes"),                                        // on the laptop too, not on
                     shared("changelog", { live: { ...ON, version: "v2" } }),         // on, the laptop's
                     shared("house-style", { live: ON }),                             // on, a newer upload waits
                     shared("risky", { latest: { ...shared("x").latest, check: CHECK(2) } })] },
  };
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/coding/skills", (r) => r.fulfill({ json: state.skills }));
  await page.route("**/v1/coding/skills/*", async (r) => {
    const name = decodeURIComponent(r.request().url().split("/").pop()!);
    const body = r.request().postDataJSON();
    put.push({ name, body });
    await r.fulfill({ json: { name, team: body.team ?? false, version: "v2", skills_off: [] } });
  });
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: state.jobs } }));
  await page.route("**/v1/machine-jobs", async (r) => {
    const body = r.request().postDataJSON();
    queued.push(body);
    const made = job({ job_id: `job-s${queued.length}`, kind: body.kind, spec: body.spec });
    state.jobs = [made, ...state.jobs];
    await r.fulfill({ status: 201, json: made });
  });
  await setConnection(page, { mode: "demo" });
  return { queued, put, state };
}

test("one list: each skill says where it is, and offers only what applies to it", async ({ page }) => {
  await stub(page);
  await goHash(page, "skills");
  const where = (name: string) => page.getByTestId(`skill-where-${name}`);
  const row = (name: string) => page.getByTestId(`skill-row-${name}`);
  await expect(where("changelog")).toHaveText("on your laptop (acme/api) · on for the team");
  await expect(where("lint-fix")).toHaveText("on your laptop (acme/api)");
  await expect(where("release-notes")).toHaveText("on your laptop (acme/api) · shared, not on");
  await expect(where("house-style")).toHaveText("on for the team · a newer upload waits");
  await expect(where("risky")).toHaveText("shared, not on");
  await expect(where("old-skill")).toHaveText("turned off for the team · 2 refused");
  // what waits for a decision comes first
  await expect(page.locator("[data-testid^=skill-row-]").first()).toHaveAttribute("data-testid", /house-style|release-notes|risky/);

  const buttons = async (name: string) => (await row(name).getByRole("button").allTextContents())
    .filter((t) => !/SKILL\.md/.test(t));
  expect(await buttons("lint-fix")).toEqual(["Check", "Try it", "Turn on for the team", "Turn off for the team"]);
  expect(await buttons("changelog")).toEqual(["Check", "Try it", "Update", "Turn off for the team"]);
  expect(await buttons("house-style")).toEqual(["Update", "Turn off for the team"]);
  expect(await buttons("risky")).toEqual(["Turn on for the team", "Turn off for the team"]);
  expect(await buttons("old-skill")).toEqual(["Turn back on"]);

  // one laptop, one repository, one agent: no picker; no command and no "how it works" open
  await expect(page.getByTestId("skills-where")).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toMatch(/axor-wrap (skill|worker)/);
  await expect(page.getByText("until the skill's folder is deleted")).toBeHidden();
  await expect(page.locator("details[open]")).toHaveCount(0);
  await expect(page.getByText("or by hand")).toHaveCount(1);
  await page.getByTestId("skills-by-hand").getByText("or by hand").click();
  await expect(page.getByTestId("skills-cmd")).toContainText("axor-wrap skill share ./.claude/skills/my-skill");
});

test("Check and Try it queue a job for that skill, and the answer opens under its row", async ({ page }) => {
  const { queued, state } = await stub(page, [MINE]);
  await goHash(page, "skills");
  const row = page.getByTestId("skill-row-changelog");
  await row.getByTestId("skill-check-changelog").dblclick();      // one job
  await expect(row.getByTestId("skill-job-job-s1")).toContainText("waiting for the laptop");
  await page.getByTestId("skills-agent").selectOption("codex");
  await page.getByTestId("skill-try-release-notes").click();
  await expect(page.getByTestId("skill-row-release-notes").getByTestId("skill-job-job-s2")).toBeVisible();
  await expect.poll(() => queued.length).toBe(2);
  expect(queued).toEqual([
    { machine_id: "m-laptop", kind: "skill_check", spec: { repo: API, skill: "changelog" } },
    { machine_id: "m-laptop", kind: "skill_try", spec: { repo: API, skill: "release-notes", agent: "codex" } },
  ]);

  state.jobs = [
    job({ job_id: "job-s2", kind: "skill_try", spec: { repo: API, skill: "release-notes", agent: "codex" },
          state: "done", progress: { result: { node_id: "skill-try.codex.release-notes.1", returncode: 0,
                                               answer: "wrote the notes", check: CHECK(0) } } }),
    job({ state: "done", progress: { result: CHECK(1) } }),
  ];
  await expect(row.getByTestId("skill-job-job-s1")).toContainText("check: 1 dangerous");
  await expect(row.getByTestId("skill-job-job-s1")).toContainText("downloads code and runs it — SKILL.md:3");
  const tried = page.getByTestId("skill-row-release-notes").getByTestId("skill-job-job-s2");
  await expect(tried).toContainText("the agent said: wrote the notes", { timeout: 15_000 });
  await expect(tried.getByTestId("skill-job-calls-job-s2")).toHaveText("see each call");

  // the repository picked at the top: another one, its own skills
  await page.getByTestId("skills-repo").selectOption({ label: "acme/web" });
  await expect(page.getByTestId("skills-none-here")).toHaveText("no skills in acme/web yet");
  await expect(page.getByTestId("skill-row-lint-fix")).toHaveCount(0);
  await expect(page.getByTestId("skill-row-house-style")).toBeVisible();   // the team's are still listed
});

test("Turn on for the team: the laptop shares it, then it goes on — asked first when it is dangerous", async ({ page }) => {
  const { queued, put, state } = await stub(page);
  await goHash(page, "skills");
  await page.getByTestId("skill-on-lint-fix").click();
  await expect.poll(() => queued).toEqual([{ machine_id: "m-laptop", kind: "skill_share", spec: { repo: API, skill: "lint-fix" } }]);
  await expect(page.getByTestId("skill-on-lint-fix")).toHaveText("sharing…");
  expect(put).toEqual([]);
  state.jobs = [job({ kind: "skill_share", spec: { repo: API, skill: "lint-fix" }, state: "done",
                      progress: { result: { name: "lint-fix", version: "v1", live_version: null, check: CHECK(0) } } })];
  await expect.poll(() => put, { timeout: 15_000 }).toEqual([{ name: "lint-fix", body: { team: true } }]);
  await expect(page.getByTestId("skill-job-job-s1")).toContainText("share: shared with the team");

  // the laptop's copy, when its check finds something dangerous: not on until said so
  await page.getByTestId("skill-on-release-notes").click();
  await expect.poll(() => queued.length).toBe(2);
  state.jobs = [job({ job_id: "job-s2", kind: "skill_share", spec: { repo: API, skill: "release-notes" }, state: "done",
                      progress: { result: { name: "release-notes", version: "v3", live_version: null, check: CHECK(1) } } }),
                ...state.jobs];
  const sure = page.getByTestId("skill-confirm-release-notes");
  await expect(sure).toContainText("dangerous in its files — every developer's agent gets them", { timeout: 15_000 });
  expect(put.length).toBe(1);
  await sure.getByTestId("skill-on-anyway-release-notes").click();
  await expect.poll(() => put.at(-1)).toEqual({ name: "release-notes", body: { team: true } });

  // shared and not on this laptop: the switch itself, dangerous asked first
  await page.getByTestId("skill-on-risky").click();
  await expect(page.getByTestId("skill-confirm-risky")).toContainText("2 dangerous in its files");
  expect(put.length).toBe(2);
  await page.getByTestId("skill-confirm-risky").getByRole("button", { name: "cancel" }).click();
  await expect(page.getByTestId("skill-confirm-risky")).toHaveCount(0);
});

test("Update, Turn off and Turn back on call the team's switches", async ({ page }) => {
  const { put, queued } = await stub(page);
  await goHash(page, "skills");
  await page.getByTestId("skill-update-house-style").click();
  await expect.poll(() => put.at(-1)).toEqual({ name: "house-style", body: { team: true } });
  await page.getByTestId("skill-off-house-style").click();
  await expect.poll(() => put.at(-1)).toEqual({ name: "house-style", body: { off: true } });
  await page.getByTestId("skill-back-on-old-skill").click();
  await expect.poll(() => put.at(-1)).toEqual({ name: "old-skill", body: { off: false } });
  // the laptop's copy of one on for the team: Update shares it again, then turns it on
  await page.getByTestId("skill-update-changelog").click();
  await expect.poll(() => queued).toEqual([{ machine_id: "m-laptop", kind: "skill_share", spec: { repo: API, skill: "changelog" } }]);
});

test("the picker shows only with a choice; an asleep laptop is not offered; no laptop: the setup block", async ({ page }) => {
  await stub(page, [MINE, { ...MINE, machine_id: "m-quiet", host: "old-laptop", online: false },
                    { ...MINE, machine_id: "m-bob", host: "bob-laptop", yours: false }]);
  await goHash(page, "skills");
  await expect(page.getByTestId("skills-where")).toHaveCount(0);         // one laptop is ready
  await expect(page.getByTestId("skills-project").getByTestId("skills-repo").locator("option"))
    .toHaveText(["acme/api", "acme/web"]);

  await page.unroute("**/v1/machines");
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...MINE, yours: false }] } }));
  await page.reload();
  await expect(page.getByTestId("setup-on-laptop-coding-cmd")).toContainText("& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
  await expect(page.getByTestId("skill-row-house-style")).toBeVisible();
  await expect(page.getByTestId("skill-check-house-style")).toHaveCount(0);
});

// The laptop's own skills — each account's skills folder, which every
// repository's sessions of that account get — come first, by account; the
// repository picked shows only its own .claude/skills, under them.
const ACCOUNTS = [
  { id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true, skills: ["review-pr", "test-first"] },
  { id: "claude-code:.claude-work", agent: "claude-code", name: "work", standard: false, skills: ["rogii-release", "test-first"] },
  { id: "codex:.codex", agent: "codex", name: "personal", standard: true, skills: [] },
];
const WITH_HOMES = { ...MINE, accounts: ACCOUNTS,
                     account_settings: { accounts: { "claude-code:.claude-work": { name: "ROGII" } } } };

for (const [label, viewport] of [["desktop", { width: 1440, height: 1000 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(`the laptop's own skills first — ${label}`, () => {
    test.use({ viewport });

    test("each account's own skills come first; the repository picked shows only its own", async ({ page }) => {
      const { put } = await stub(page, [WITH_HOMES]);
      await goHash(page, "skills");
      const home = page.getByTestId("skills-home");
      const project = page.getByTestId("skills-project");
      await expect(home).toContainText("ON LAPTOP · IN EVERY REPOSITORY");
      const personal = home.getByTestId("skills-account-claude-code:.claude");
      const work = home.getByTestId("skills-account-claude-code:.claude-work");
      await expect(personal).toContainText("Claude Code · personal");
      await expect(personal.locator("[data-testid^=skill-row-]")).toHaveCount(2);
      await expect(personal.getByTestId("skill-row-review-pr")).toBeVisible();
      await expect(personal.getByTestId("skill-row-test-first")).toBeVisible();
      // the name its owner gave the account; a skill in two accounts is listed once, and says so
      await expect(work).toContainText("Claude Code · ROGII");
      await expect(work.getByTestId("skill-row-rogii-release")).toBeVisible();
      await expect(page.getByTestId("skill-where-test-first")).toHaveText("also in Claude Code · ROGII");
      await expect(home.getByTestId("skills-account-codex:.codex")).toContainText("Codex · personal");
      await expect(home.getByTestId("skills-account-codex:.codex")).toContainText("no skills of its own");

      // above the repository's, which is the first skill on the page
      expect((await home.boundingBox())!.y).toBeLessThan((await project.boundingBox())!.y);
      await expect(page.locator("[data-testid^=skill-row-]").first()).toHaveAttribute("data-testid", "skill-row-review-pr");
      await expect(project.locator("[data-testid^=skill-row-]")).toHaveCount(3);
      await expect(project.getByTestId("skill-row-lint-fix")).toBeVisible();

      // another repository: its own skills (none), the laptop's own stay
      await project.getByTestId("skills-repo").selectOption({ label: "acme/web" });
      await expect(project.getByTestId("skills-none-here")).toHaveText("no skills in acme/web yet");
      await expect(page.getByTestId("skill-row-lint-fix")).toHaveCount(0);
      await expect(personal.getByTestId("skill-row-test-first")).toBeVisible();
      await expect(work.getByTestId("skill-row-rogii-release")).toBeVisible();

      // turned off by its name, like any other: the hooks refuse it in every folder
      await page.getByTestId("skill-off-rogii-release").click();
      await expect.poll(() => put.at(-1)).toEqual({ name: "rogii-release", body: { off: true } });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
  });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the team's skills are switched from the phone: turn off, back on, update, turn on", async ({ page }) => {
    // installing is on the computer; what is installed is run from anywhere
    const { put } = await stub(page, []);
    await goHash(page, "skills");
    await page.getByTestId("skill-off-house-style").click();
    await expect.poll(() => put.at(-1)).toEqual({ name: "house-style", body: { off: true } });
    await page.getByTestId("skill-back-on-old-skill").click();
    await expect.poll(() => put.at(-1)).toEqual({ name: "old-skill", body: { off: false } });
    await page.getByTestId("skill-update-house-style").click();
    await expect.poll(() => put.at(-1)).toEqual({ name: "house-style", body: { team: true } });
    await page.getByTestId("skill-on-release-notes").click();
    await expect.poll(() => put.at(-1)).toEqual({ name: "release-notes", body: { team: true } });
  });

  test("the list, its buttons and an answer fit a 390px screen", async ({ page }) => {
    const { state } = await stub(page, [MINE]);
    state.jobs = [job({ state: "done", progress: { result: CHECK(1) } })];
    await goHash(page, "skills");
    await expect(page.getByTestId("skill-job-job-s1")).toContainText("1 dangerous");
    await expect(page.getByTestId("skill-on-lint-fix")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(page.getByText("or by hand")).toHaveCount(0);
  });

  test("no command block on a phone: no laptop yet is one line and a link to send", async ({ page }) => {
    await stub(page, []);
    for (const route of ["skills", "skill-evals"]) {
      await goHash(page, route);
      await expect(page.getByTestId("setup-on-laptop-coding-phone")).toContainText(
        "Connect your laptop — open this page on your computer");
      await expect(page.getByTestId("setup-on-laptop-coding-phone").getByTestId("send-to-computer"))
        .toHaveText("Send the link to my computer");
      await expect(page.locator("pre")).toHaveCount(0);
      await expect(page.getByTestId("skill-check-before")).toHaveCount(0);   // installing is on the computer
      await expect(page.getByText(/axor-wrap|uv tool install|--operator-key/)).toHaveCount(0);
      await expect(page.getByText("or by hand")).toHaveCount(0);
    }
  });
});
