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
  await request.post(`${base}/hosts/h1/report`, { data: { pool: "laptops", free: 4 } });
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
  await goHash(page, "govern");
  await page.getByTestId(`swarm-live-row-${swarm}`).click();
  await expect(page).toHaveURL(new RegExp(`#/govern/swarm/live/${swarm}$`));
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("1 of 2 agents ready");
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("short");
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
});

test("a new swarm is composed by clicks and sent to axor Keys", async ({ page, request }) => {
  const swarm = uniqueNode("built").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await page.getByTestId("swarm-new").click();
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
  expect(v.requests[0].spec.lanes).toEqual({ answers: { replicas: { default: 2 } },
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
  await page.getByTestId("swarm-build-add-ws").click();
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
  expect(v.requests[0].slots).toBe(2);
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

test("Factory: a repository is turned on, an issue asks for its signature, an agent's question can be answered", async ({ page, request }) => {
  const id = `issue-12-${uniqueNode("x").toLowerCase().replace(/[^a-z0-9._-]/g, "-")}`;
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] },
      { path: "/home/ada/bot", label: "acme/bot", skills: [], factory: { repo: "acme/bot", check: "pytest -q", mode: "tree", error: "", open: [3] } }] }] } }));
  await goHash(page, "factory");
  await expect(page.getByTestId("factory-repos")).toContainText("acme/bot");
  await expect(page.getByTestId("factory-repos")).toContainText("1 of 5 taken: #3");
  await page.getByTestId("factory-add").click();
  await expect(page.getByTestId("factory-on")).toBeDisabled();
  await page.getByTestId("swarm-build-pick").selectOption("/home/ada/app");
  await page.getByTestId("factory-check").fill("pytest -q");
  await page.getByTestId("factory-mode-swarm").check();
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toContainText("axor-wrap keys sign factory-acme-app");
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-app`)).json()).requests.slice(-1);
  expect(asked).toMatchObject({ kind: "factory", on: true, repo: "acme/app", checkout: "/home/ada/app",
    check: "pytest -q", mode: "swarm", agent: { runtime: "claude-code", provider: "anthropic" } });

  // what the laptop posts for a labelled issue
  expect((await request.post(`${BACKEND}/v1/swarms/${id}/requests`, { data: { kind: "launch", issue: 12,
    spec: { template: { id: "single", version: "1" }, pools: ["laptop"], lanes: { answers: { replicas: { default: 1 } } },
      variants: { default: { runtime: "claude-code", provider: "anthropic" } } },
    checkout: "/home/ada/app", check: "pytest -q",
    program: { feature: "Fix the login\n\nBEGIN", repo: "acme/app", workstreams: { work: ["**"] } } } })).ok()).toBe(true);
  await goHash(page, "govern");
  await expect(page.getByTestId("swarm-live-rows")).toBeVisible();
  await expect(page.getByTestId(`swarm-live-row-${id}`)).toHaveCount(0);      // the factory's, not a swarm
  await expect(page.getByTestId("swarm-live-row-factory-acme-app")).toHaveCount(0);
  await goHash(page, "factory");
  await expect(page.getByTestId(`swarm-live-row-${id}`)).toContainText("sign to start");
  await expect(page.getByTestId(`swarm-live-row-${id}`)).toContainText("one agent");
  await page.getByTestId(`swarm-live-row-${id}`).click();
  await expect(page.getByTestId("swarm-live-requests")).toContainText("issue #12");

  // signed, and its agent asks: the question is on the page, the form is filled to answer it
  expect((await request.post(`${BACKEND}/v1/programs/${id}`, { data: env({
    kind: "program", org: "acme", doc_id: `program/${id}`, seq: 1, issued_at: 1, not_after: 2 ** 40,
    namespace: `program/${id}`, scope: { program: id }, program: { id, feature: "Fix the login", repo: "acme/app" },
    route: { route_id: id, version: 1, gates: [{ id: "work", world: [{ kind: "tests_pass", args: { path: "work" } }] },
      { id: "ship", after: ["work"], world: [{ kind: "approved_by", args: { who: "ada" } }] }] }, ceiling: {},
    workstreams: { work: { paths: ["**"], gates: ["work"], members: ["ada"] } },
    members: { ada: { operator: "ada", workstreams: ["work"] } } }) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${id}/report`, { data: { seq: 1, legs: [{ workstream: "work", member: "ada",
    attempt: 1, status: "done", refused: ["its agent's run failed: asks you: Which login, web or phone?",
      "stopped after 1 attempts: its agent asks you; answer in the task and start it again"] }] } })).status()).toBe(204);
  await goHash(page, `govern/program/${id}`);
  await expect(page.getByTestId("program-asks-work")).toHaveText("Which login, web or phone?");
  await page.getByTestId("program-again-work").click();
  await expect(page.getByTestId("swarm-build-feature")).toHaveValue("Fix the login");
  await expect(page.getByTestId("swarm-build-pick")).toHaveValue("/home/ada/app");
});
