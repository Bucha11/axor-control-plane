// A swarm the hosted controller runs (plans U7, U8): a row on Agents; its page
// shows lanes declared against live, slots, a gate's refused checks and the
// signer's refusals. It signs nothing: the command bar and the builder send
// signing requests to axor Keys (U0, U5).
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

function env(body: Record<string, unknown>) {
  return { doc: { body, sigs: [] }, chain: [] };
}

test("a live swarm: lanes, slots, a refused gate; a command goes to axor Keys", async ({ page, request }) => {
  const swarm = uniqueNode("swarm").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  const base = `${BACKEND}/v1/swarms/${swarm}`;
  expect((await request.post(`${base}/spec`, { data: env({
    kind: "spec", swarm, seq: 1, lanes: { answers: { replicas: 2 } },
    template: { id: "worker", version: "7" }, pools: ["laptops"] }) })).status()).toBe(204);
  await request.post(`${base}/hosts/h1/report`, { data: { pool: "laptops", free: 4, spent: 1_200_000 } });
  const { orders } = await (await request.get(`${base}/orders`)).json();
  // the signer signs one spawn and refuses the other
  await request.post(`${base}/orders/${orders[0].n}/answer`,
    { data: { signed: env({ ...orders[0].order, not_after: 9_999_999_999 }) } });
  await request.post(`${base}/orders/${orders[1].n}/answer`,
    { data: { refused: "beyond replicas (1) for answers/default", held: { attempt: 0, live: false } } });
  await request.post(`${base}/gates`, { data: env({
    kind: "gate_result", doc_id: "g1", repo: "acme/bot", lane: "answers", head_sha: "b".repeat(40),
    base_sha: "a".repeat(40), verdict: "fail", isolation: "sandbox",
    checks: [{ kind: "beats_main", holds: false, reason: "passes 1 of 3 counted items, main 1: no gain" }] }) });

  await seedNode(request, uniqueNode("swarm-agent"));   // Agents lists its rows once an agent reports
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "swarms");
  await page.getByTestId(`swarm-live-row-${swarm}`).click();
  await expect(page).toHaveURL(new RegExp(`#/govern/swarm/live/${swarm}$`));
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("1 of 2 agents ready");
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("short");
  await expect(page.getByTestId("swarm-live-tokens")).toContainText("1.2M in the last hour, 1.2M in all");
  await expect(page.getByTestId("swarm-live-gate-g1")).toContainText("no gain");
  await expect(page.getByTestId("swarm-live-refusals")).toContainText("beyond replicas");

  // the command bar: a lane chip, an action, how many running agents it reaches
  await page.getByTestId("swarm-command-open").click();
  await page.getByTestId("swarm-chip-lane-answers").click();
  await page.getByTestId("swarm-action-drain").click();
  await expect(page.getByTestId("swarm-command-reach")).toHaveText("finish, then stop on lane=answers: 1 of 1 agents");
  await page.getByTestId("swarm-command-send").click();
  await expect(page.getByTestId("swarm-command-note")).toContainText("Sign it");
  await expect(page.getByTestId("swarm-live-requests")).toContainText("finish, then stop on lane=answers");
  // widening is never a command: scaling down above the spec is refused by the plane
  await page.getByTestId("swarm-action-scale_down").click();
  await page.getByTestId("swarm-scale-to").fill("5");
  await page.getByTestId("swarm-command-send").click();
  await expect(page.getByTestId("swarm-command-note")).toContainText("only decrease");

  // the name starts over: said no, nothing changes; said yes, what was signed is gone
  await page.getByTestId("swarm-reset-more").locator("summary").click();
  await page.getByTestId("swarm-reset").click();
  await page.getByTestId("ask").getByRole("button").last().click();
  await expect(page.getByTestId("swarm-live")).toContainText("version 1");
  await page.getByTestId("swarm-reset").click();
  await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
  await expect(page.getByTestId("swarm-live")).toContainText("Not signed yet.");
  await expect(page.getByTestId("swarm-reset")).toHaveCount(0);
});

test("a new swarm is composed by clicks and sent to axor Keys", async ({ page, request }) => {
  const swarm = uniqueNode("built").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "swarms");
  await page.getByTestId("swarm-new").click();
  await page.getByTestId("swarm-build-way").selectOption("one");
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await expect(page).toHaveURL(/#\/govern\/swarm\/build$/);
  await page.getByTestId("swarm-build-name").fill(swarm);
  await page.getByTestId("swarm-build-template").fill("worker");
  await page.getByTestId("swarm-build-version").fill("7");
  await page.getByTestId("swarm-build-pools").fill("laptops");
  await page.getByTestId("swarm-build-add-lane").click();
  const lane = page.getByTestId("swarm-build-lane-1");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("not a name");
  await lane.getByLabel("lane name").fill("review");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("say what to build");
  // a lane field set in JSON survives the way back to the form
  await page.getByTestId("swarm-build-json").click();
  const text = page.getByTestId("swarm-build-json-text");
  const spec = JSON.parse(await text.inputValue());
  spec.lanes.review.open_prs = 3;
  // a variant outside the runtime × provider matrix is refused before Keys (H2)
  spec.variants = { default: { runtime: "codex", provider: "anthropic" } };
  await text.fill(JSON.stringify(spec));
  await page.getByTestId("swarm-build-json").click();
  await expect(page.getByTestId("swarm-build-problem")).toContainText("codex cannot drive provider");
  await page.getByTestId("swarm-build-json").click();
  spec.variants.default.provider = "openai";
  await page.getByTestId("swarm-build-json-text").fill(JSON.stringify(spec));
  await page.getByTestId("swarm-build-json").click();
  await page.getByTestId("swarm-build-send").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);

  const v = await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json();
  expect(v.spec_seq).toBeNull();
  expect(v.requests[0].spec.lanes).toEqual({ answers: { replicas: { default: 5 } },
    review: { replicas: { default: 1 }, open_prs: 3 } });
  expect(v.requests[0].spec.variants).toEqual({ default: { runtime: "codex", provider: "openai" } });
});

test("Start: a new swarm is given its work, Keys is asked, the work page stops it", async ({ page, request }) => {
  const swarm = uniqueNode("solo").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  let planned: unknown;
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: ["program_plan"],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] }] }] } }));
  await page.route("**/v1/machine-jobs", (r) => {
    planned = r.request().postDataJSON();
    return r.fulfill({ status: 201, json: { job_id: "j1", state: "queued" } });
  });
  await page.route("**/v1/machine-jobs/j1", (r) => r.fulfill({ json: { job_id: "j1", state: "done", progress: {
    result: { checks: { api: ["make api"], ui: ["true"] }, asks: { api: [{ q: "The limit?", a: "10" }] }, agent: "claude-code" } } } }));
  await goHash(page, "govern/swarm/build");
  await expect(page.getByTestId("swarm-build-start")).toBeDisabled();
  await page.getByTestId("swarm-build-feature").fill("SSO login");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("pick the repository");
  await page.getByTestId("swarm-build-pick").selectOption("/home/ada/app");      // fills its name and its folder
  await expect(page.getByTestId("swarm-build-problem")).toContainText("the check each change must pass");
  await page.getByTestId("swarm-build-check").fill("pytest -q");
  // that is all a small piece of work needs: a name of its own, one part, any file
  await expect(page.getByTestId("swarm-build-start")).toBeEnabled();
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await expect(page.getByTestId("swarm-build-name")).toHaveValue(/^sso-login/);
  await page.getByTestId("swarm-build-name").fill(swarm);
  await page.getByTestId("swarm-build-way").selectOption("parts");
  await page.getByTestId("swarm-build-ws-0").fill("api");
  await page.getByTestId("swarm-build-ws-paths-0").fill("server/**, tests/server/**");
  await page.getByTestId("swarm-build-add-ws").click();
  await page.getByTestId("swarm-build-ws-1").fill("ui");
  await page.getByTestId("swarm-build-ws-paths-1").fill("web/**");
  await page.getByTestId("swarm-build-ws-after-1").fill("apx");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("ui waits for apx");
  await page.getByTestId("swarm-build-ws-after-1").fill("api");
  // the computer's agent proposes checks and questions; they open in the form
  await expect(page.getByTestId("swarm-build-suggest")).toBeEnabled();
  await page.getByTestId("swarm-build-ws-checks-1").fill("make ui");      // the owner's own stays
  await page.getByTestId("swarm-build-suggest").click();
  await expect(page.getByTestId("swarm-build-ws-checks-0")).toHaveValue("make api");
  await expect(page.getByTestId("swarm-build-ws-asks-0")).toHaveValue("The limit? => 10");
  expect(planned).toMatchObject({ machine_id: "m1", kind: "program_plan", spec: { repo: "/home/ada/app", after: { ui: ["api"] } } });
  await page.getByTestId("swarm-build-ws-asks-1").fill("no answer");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("question => expected answer");
  await page.getByTestId("swarm-build-ws-asks-1").fill("");
  await page.getByLabel("default runs").selectOption("codex");
  await page.getByTestId("swarm-build-start").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const v = await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json();
  expect(v.requests[0].kind).toBe("launch");
  expect(v.requests[0].spec.variants).toEqual({ default: { runtime: "codex", provider: "openai" } });
  expect(v.requests[0].slots).toBe(5);
  expect(v.requests[0].program.workstreams).toEqual({ api: ["server/**", "tests/server/**"], ui: ["web/**"] });
  expect(v.requests[0].program.after).toEqual({ ui: ["api"] });
  expect(v.requests[0].program.checks).toEqual({ api: ["make api"], ui: ["make ui"] });
  expect(v.requests[0].program.asks).toEqual({ api: [{ q: "The limit?", a: "10" }] });

  // what Keys posts once it signed: the program; the page shows it and stops it
  const gates = [{ id: "api", world: [{ kind: "tests_pass", args: { path: "api" } }] },
    { id: "ship", after: ["api"], world: [{ kind: "approved_by", args: { who: "ada" } }] }];
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: env({
    kind: "program", org: "acme", doc_id: `program/${swarm}`, seq: 1, issued_at: 1, not_after: 2 ** 40,
    namespace: `program/${swarm}`, scope: { program: swarm },
    program: { id: swarm, feature: "SSO login", repo: "acme/app" },
    route: { route_id: swarm, version: 1, gates }, ceiling: {},
    workstreams: { api: { paths: ["server/**"], gates: ["api"], members: ["ada"] } },
    members: { ada: { operator: "ada", workstreams: ["api"] } } }) })).status()).toBe(204);
  await page.getByTestId("swarm-build-open-program").click();
  await expect(page.getByTestId("program-state")).toContainText("waiting for your computer");

  // the computer reports: what the gate saw, against what the agent believed
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: {
    seq: 1, gates: { api: { reached: false, verdict: "belief_gap", saw: "tests lost: tests/test_a.py::test_b: removed" } },
  } })).status()).toBe(204);
  await expect(page.getByTestId("program-gate-saw-api")).toContainText("test_b: removed");
  await expect(page.getByTestId("program-gate-drift-api")).toContainText("the check says no");
  await expect(page.getByTestId("program-state")).toContainText("working");
  await page.getByTestId("program-stop").click();
  await expect(page.getByTestId("program-state")).toContainText("stopping");
  await expect(page.getByTestId("program-stop")).toHaveCount(0);
});

test("Factory: a repository is turned on, its issues are led by themselves, a question is answered on the issue", async ({ page, request }) => {
  const id = `issue-12-${uniqueNode("x").toLowerCase().replace(/[^a-z0-9._-]/g, "-")}-5f89`;
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [], checks: [{ run: "/w/python -m pytest -q", note: "its own Python" }, { run: "make test", note: "" }] },
      { path: "/home/ada/bot", label: "acme/bot", skills: [], factory: { repo: "acme/bot", check: "pytest -q", error: "", settings: {} } }] }] } }));
  // what the laptop signed and reported for a labelled issue: its agent asks
  expect((await request.post(`${BACKEND}/v1/programs/${id}`, { data: env({
    kind: "program", org: "acme", doc_id: `program/${id}`, seq: 1, issued_at: 1, not_after: 2 ** 40,
    namespace: `program/${id}`, scope: { program: id }, program: { id, feature: "Fix the login", repo: "acme/bot" },
    route: { route_id: id, version: 1, gates: [{ id: "work", world: [{ kind: "tests_pass", args: { path: "work" } }] },
      { id: "ship", after: ["work"], world: [{ kind: "approved_by", args: { who: "ada" } }] }] }, ceiling: {},
    workstreams: { work: { paths: ["**"], gates: ["work"], members: ["ada"] } },
    members: { ada: { operator: "ada", workstreams: ["work"] } } }) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${id}/report`, { data: { seq: 1, legs: [{ workstream: "work", member: "ada",
    attempt: 1, status: "done", refused: ["its agent's run failed: asks you: Which login, web or phone?",
      "stopped after 1 attempts: its agent asks you; answer in the task and start it again"] }] } })).status()).toBe(204);

  // ...and its board, as the laptop posts it every minute
  const board = `acme-bot-${id.slice(9, 30)}`.replace(/[^a-z0-9-]/g, "-"), now = Math.round(Date.now() / 1000);
  const issue = { title: "Fix the login", way: "tree", round: 1, program: id, pr: "", tokens: 120000, at: now - 600, back: 0, why: "", ci: "", gates: [], log: [] };
  const past = { round: 1, program: id, pr: "", at: now - 90000, ended: now - 600, result: "merged" };
  const agent = { state: "running", agents: 1, starts: 0, tokens: 200000, used: 20000, at: now - 300, ended: 0, why: "" };
  const post = () => request.post(`${BACKEND}/v1/factory/${board}/report`, { data: { repo: "acme/bot", check: "pytest -q",
    settings: { mode: "tree", at_once: 2 }, off: false, error: "", held: "", today: 5000, days: {}, past: [
      { ...past, issue: 3, title: "An old one", way: "tree", tokens: 90000, back: 1, did: undefined },
      { ...past, issue: 4, title: "Round it", way: "tree", tokens: 100000, back: 0, did: { chosen: "you", rounds: 1, agents: 1, worked: 600, to_pr: 600 } },
      { ...past, issue: 5, title: "Name it", way: "tree", tokens: 300000, back: 3, result: "closed", did: { chosen: "planner", rounds: 2, agents: 2, worked: 1800, fixes: 1, theirs: true } },
      { ...past, issue: 6, title: "Two modules", way: "swarm", tokens: 700000, back: 2, did: { chosen: "planner", rounds: 1, agents: 4, asked: 1, worked: 1200 } },
      // what a released axor-wrap called "lead", and what one says now, are both a swarm that somebody led
      { ...past, issue: 7, title: "Three modules", way: "lead", tokens: 400000, back: 0, did: { chosen: "you", rounds: 1, agents: 3, worked: 600 } },
      { ...past, issue: 8, title: "Four modules", way: "swarm", swarm: "led", tokens: 500000, back: 1, did: { chosen: "you", rounds: 1, agents: 5, worked: 1200 } }],
    sources: [{ id: "file:docs/old.md", level: "WATCH", why: "2 agents" }],
    issues: [{ ...issue, issue: 12, stage: "asks", why: "Which login, web or phone?" },
      { ...issue, issue: 13, title: "Round each line", stage: "working", way: "swarm", agents: 4, back: 1, round: 2,
        log: [{ at: now - 60, what: "ci", why: "CI is red: test (3.10)" }, { at: now - 50, what: "round", why: "round 2" }] },
      { ...issue, issue: 14, title: "Three layers", stage: "plan", way: "swarm", round: 0, why: "The plan: several agents side by side." },
      { ...issue, issue: 15, title: "A new store", stage: "working", way: "swarm", swarm: "led", agents: 3, tree: [
        { ...agent, id: "root", parent: "", kind: "root", name: "root", does: "all", paths: ["**"], agents: 5, starts: 30, used: 90000 },
        { ...agent, id: "api", parent: "root", kind: "parent", name: "api", does: "The store's interface", paths: ["store/**"], agents: 3, starts: 6 },
        { ...agent, id: "api--db", parent: "api", kind: "leaf", name: "db", does: "Its tables", paths: ["store/db.py"] },
        { ...agent, id: "docs", parent: "root", kind: "leaf", name: "docs", does: "Its page", paths: ["docs/**"], state: "refused", ended: now, why: "red: docs" }] }] } });
  expect((await post()).status()).toBe(200);

  await goHash(page, "swarms");
  await expect(page.getByTestId("swarm-live-rows")).toBeVisible();
  await expect(page.getByTestId(`program-row-${id}`)).toHaveCount(0);      // the factory's, not a swarm
  await goHash(page, "factory");
  await expect(page.getByTestId("factory-you")).toContainText("Which login, web or phone?");
  await expect(page.getByTestId("factory-back-13")).toContainText("CI on GitHub was red: CI is red: test (3.10)");
  await expect(page.getByTestId("factory-sources")).toContainText("docs/old.md");
  await expect(page.getByTestId("factory-checked")).toHaveText("pytest -q");
  await page.getByTestId("factory-past").locator("summary").click();
  await expect(page.getByTestId("factory-ways-tree")).toHaveText("Tree1 of 2200k20 min1.51.500.5");      // the one from before it was counted is left out
  await expect(page.getByTestId("factory-ways-swarm")).toHaveText("Swarm2 of 2450k15 min40.500");
  await expect(page.getByTestId("factory-ways-cut")).toHaveText("Swarm, cut at checkpoints1 of 1700k20 min4210");
  await expect(page.getByTestId("factory-past")).toContainText("Three modules");
  await expect(page.getByTestId("factory-past")).toContainText("#7 · Swarm");
  await expect(page.getByTestId("factory-past")).toContainText("30 min of work · 300k tokens · 2 agents · came back 3× · mended 1× after its PR · others' commits too");
  await page.getByTestId("factory-pause").click();
  await expect(page.getByTestId("factory-repos")).toContainText("paused");
  await page.getByTestId("factory-issue-13").click();
  await expect(page.getByTestId("factory-log")).toContainText("Round 2");
  await expect(page.getByTestId("factory-issue")).toContainText("4 pieces in work");
  await page.getByTestId("factory-stop").click();
  await expect(page.getByTestId("factory-stop")).toBeDisabled();
  expect(await (await post()).json()).toMatchObject({ paused: true, do: [{ issue: 13, act: "stop" }] });
  // a plan is approved by a signature on that computer, not by the page
  await goHash(page, "factory");
  await page.getByTestId("factory-issue-14").click();
  await expect(page.getByTestId("factory-again")).toHaveText("Go");
  await page.getByTestId("factory-again").click();
  await expect(page.getByTestId("factory-go")).toContainText("axor-wrap keys sign factory-acme-bot");
  const go = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-bot`)).json()).requests;
  expect(go.slice(-1)[0]).toMatchObject({ kind: "go", repo: "acme/bot", issue: 14 });
  // the laptop hears of the stop alone
  expect((await (await post()).json()).do).toEqual([expect.objectContaining({ issue: 13, act: "stop" })]);
  // a lead's tree: who started whom, and a stop for one of them with all below it
  await goHash(page, "factory");
  await page.getByTestId("factory-issue-15").click();
  await expect(page.getByTestId("factory-tree")).toContainText("up to 5 agents, 30 starts");
  await expect(page.getByTestId("factory-node-docs")).toContainText("red: docs");
  await expect(page.getByTestId("factory-prune-docs")).toHaveCount(0);
  await page.getByTestId("factory-prune-api").click();
  await expect(page.getByTestId("factory-prune-api")).toBeDisabled();
  await expect(page.getByTestId("factory-prune-api--db")).toBeEnabled();
  await expect(page.getByTestId("factory-stop")).toBeEnabled();
  expect((await (await post()).json()).do).toContainEqual(expect.objectContaining({ issue: 15, act: "prune", node: "api" }));

  await goHash(page, "factory");
  await page.getByTestId("factory-issue-12").click();
  await page.getByRole("button", { name: "Its agents" }).click();
  await expect(page.getByTestId("program-asks-work")).toHaveText("Which login, web or phone?");
  await expect(page.getByTestId("program-answer-work")).toHaveAttribute("href", "https://github.com/acme/bot/issues/12");

  await goHash(page, "factory");
  await page.getByTestId("factory-add").click();
  await expect(page.getByTestId("factory-on")).toBeDisabled();
  await page.getByTestId("swarm-build-pick").selectOption("/home/ada/app");
  await expect(page.getByTestId("factory-check")).toHaveValue("");      // its computer finds it
  await expect(page.getByTestId("factory-on")).toBeEnabled();
  await page.getByTestId("factory-check").selectOption("make test");
  await page.getByTestId("factory-check").selectOption("Another command…");
  await page.getByTestId("factory-check").fill("pytest -q");
  await expect(page.getByTestId("factory-mode-auto")).toBeChecked();
  await page.getByTestId("factory-sec-ways").locator("summary").click();
  await expect(page.getByTestId("factory-way-swarm")).toBeChecked();          // one way, which an agent leads
  await expect(page.getByTestId("factory-way-lead")).toHaveCount(0);
  await expect(page.getByTestId("factory-sec-swarm")).toContainText("one agent leads it");
  await page.getByTestId("factory-sec-limits").locator("summary").click();
  await page.getByTestId("factory-tokens-issue").fill("1.5");
  await page.getByTestId("factory-sec-start").locator("summary").click();
  await page.getByTestId("factory-who").fill("@ada, bob");
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toContainText("axor-wrap keys sign factory-acme-app");
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-app`)).json()).requests.slice(-1);
  expect(asked).toMatchObject({ kind: "factory", on: true, repo: "acme/app", checkout: "/home/ada/app",
    check: "pytest -q", settings: { mode: "auto", tokens_issue: 1500000, who: ["ada", "bob"], agent: { runtime: "claude-code" } } });
  expect(asked.settings).not.toHaveProperty("swarm");      // the usual is not said: an older axor-wrap would refuse the word

  // what was said to a computer that has "lead" of its own, and to one that knows how a swarm works
  const change = async (settings: object, then: () => Promise<void> = async () => {}) => {
    expect((await request.post(`${BACKEND}/v1/factory/${board}/report`, { data: { repo: "acme/bot", check: "pytest -q", settings, off: false,
      error: "", held: "", today: 0, days: {}, past: [], sources: [], issues: [] } })).status()).toBe(200);
    await goHash(page, "swarms");
    await page.reload();
    await goHash(page, "factory");
    await page.getByTestId("factory-change").click();
    await then();
    await page.getByTestId("factory-on").click();
    await expect(page.getByTestId("factory-sent")).toBeVisible();
    return (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-bot`)).json()).requests.slice(-1)[0].settings;
  };
  const old = await change({ mode: "lead", ways: ["tree", "lead"], at_once: 2 }, () => expect(page.getByTestId("factory-mode-swarm")).toBeChecked());
  expect(old).toMatchObject({ mode: "lead", ways: ["tree", "lead"] });
  expect(old).not.toHaveProperty("swarm");
  expect(await change({ mode: "swarm", ways: ["tree", "swarm"], swarm: "led", at_once: 2 }, async () => {
    await page.getByTestId("factory-sec-swarm").locator("summary").click();
    await page.getByTestId("factory-swarm-cut").check();
  })).toMatchObject({ mode: "swarm", ways: ["tree", "swarm"], swarm: "cut" });
});

test("Start without the factory: an agent leads, its tree is shown and one agent of it stopped", async ({ page, request }) => {
  const swarm = uniqueNode("led").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] }] }] } }));
  await goHash(page, "govern/swarm/build");
  await page.getByTestId("swarm-build-feature").fill("SSO login");
  await page.getByTestId("swarm-build-pick").selectOption("/home/ada/app");
  await page.getByTestId("swarm-build-check").fill("pytest -q");
  // the task, the repository and the check are all it needs: nothing is cut by hand
  await expect(page.getByTestId("swarm-build-way")).toHaveValue("lead");
  await page.getByTestId("swarm-build-reviewer").selectOption("codex");
  await page.getByTestId("swarm-build-most").fill("1");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("2 to 64");
  await page.getByTestId("swarm-build-most").fill("6");
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await page.getByTestId("swarm-build-name").fill(swarm);
  await page.getByTestId("swarm-build-start").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json()).requests;
  expect(asked).toMatchObject({ kind: "launch", slots: 6, program: { feature: "SSO login", workstreams: { work: ["**"] } },
    spec: { template: { id: "lead", version: "1" }, lanes: { work: { replicas: { default: 1 } } },
      variants: { default: { runtime: "claude-code", provider: "anthropic" }, reviewer: { runtime: "codex", provider: "openai" } } } });

  expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: env({
    kind: "program", org: "acme", doc_id: `program/${swarm}`, seq: 1, issued_at: 1, not_after: 2 ** 40,
    namespace: `program/${swarm}`, scope: { program: swarm }, program: { id: swarm, feature: "SSO login", repo: "acme/app" },
    route: { route_id: swarm, version: 1, gates: [{ id: "work", world: [{ kind: "tests_pass", args: { path: "work" } }] },
      { id: "ship", after: ["work"], world: [{ kind: "approved_by", args: { who: "ada" } }] }] }, ceiling: {},
    workstreams: { work: { paths: ["**"], gates: ["work"], members: ["ada"] } },
    members: { ada: { operator: "ada", workstreams: ["work"] } } }) })).status()).toBe(204);
  const node = { kind: "leaf", parent: "root", state: "running", paths: ["server/**"], agents: 1, starts: 0, tokens: 0, used: 1200, at: 1, ended: 0, why: "" };
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: { seq: 1, tree: [
    { ...node, id: "root", parent: "", kind: "root", name: "root", does: "" }, { ...node, id: "api", name: "api", does: "the server's side" }] } })).status()).toBe(204);
  await page.getByTestId("swarm-build-open-program").click();
  await expect(page.getByTestId("factory-node-api")).toContainText("the server's side");
  await page.getByTestId("factory-prune-api").click();
  await expect(page.getByTestId("factory-prune-api")).toHaveText("Stopping");
  expect((await (await request.get(`${BACKEND}/v1/programs/${swarm}`)).json()).prune).toEqual(["api"]);
  // its page is Swarms', and the list there has the same agents under it
  await expect(page.getByTestId("section-tab-swarms")).toHaveAttribute("aria-selected", "true");
  await page.getByTestId("section-tab-swarms").click();
  await expect(page.getByTestId(`program-row-${swarm}`)).toContainText("working");
  await expect(page.getByTestId("factory-node-api")).toContainText("the server's side");
  await page.getByTestId("section-tab-sessions").click();
  await expect(page.getByTestId(`program-row-${swarm}`)).toHaveCount(0);
  if (process.env.SHOT) {
    await goHash(page, "swarms");
    await expect(page.getByTestId("factory-node-api")).toBeVisible();
    await page.screenshot({ path: `${process.env.SHOT}/swarms-wide.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.SHOT}/swarms-phone.png` });
  }
});
