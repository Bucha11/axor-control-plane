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

/** Lanes as the form makes them (@axor/client: lanes.usual). */
const LED = { pools: ["laptop"], agents: 8, run_tokens: 4_000_000, lead: "lead@1", review: "review",
  templates: { "lead@1": { runtime: "claude-code", provider: "anthropic" }, "review@1": { runtime: "claude-code", provider: "anthropic" },
    "claude-code@1": { runtime: "claude-code", provider: "anthropic" }, "codex@1": { runtime: "codex", provider: "openai", model: "g" } },
  lanes: { "claude-code": { template: "claude-code@1", share: 100, tokens: 30, paths: ["**"], hosts: ["self"] },
    codex: { template: "codex@1", share: 30, tokens: 30, paths: ["api/**"], hosts: ["self", "bob"] },
    review: { template: "review@1", share: 10, min: 1, tokens: 15, paths: ["**"], hosts: ["self"] } } };
const node = { kind: "leaf", parent: "root", state: "running", paths: ["server/**"], agents: 1, tokens: 0, used: 1200, at: 1, ended: 0, why: "", lane: "codex", host: "self", runs: "codex" };
const program = (id: string) => env({ kind: "program", org: "acme", doc_id: `program/${id}`, seq: 1, issued_at: 1, not_after: 2 ** 40,
  namespace: `program/${id}`, scope: { program: id }, program: { id, feature: "SSO login", repo: "acme/app" },
  route: { route_id: id, version: 1, gates: [{ id: "work", world: [{ kind: "tests_pass", args: { path: "work" } }] },
    { id: "ship", after: ["work"], world: [{ kind: "approved_by", args: { who: "ada" } }] }] }, ceiling: {},
  workstreams: { work: { paths: ["**"], gates: ["work"], members: ["ada"] } }, members: { ada: { operator: "ada", workstreams: ["work"] } } });

test("the lanes of a swarm that an agent leads: who works in each, lowered by a command, raised by a new version", async ({ page, request }) => {
  const swarm = uniqueNode("lanes").toLowerCase().replace(/[^a-z0-9._-]/g, "-"), base = `${BACKEND}/v1/swarms/${swarm}`;
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "", agents: ["claude-code", "codex"],
    last_seen: "", online: true, yours: true, jobs: [], repos: [{ path: "/home/ada/app", label: "acme/app", skills: [],
      neighbours: [{ name: "bob", operator: "bob", agents: 8, runs: [], online: true }, { name: "eve", operator: "eve", agents: 4, runs: [], online: true }] }] }] } }));
  expect((await request.post(`${base}/spec`, { data: env({ kind: "spec", swarm, seq: 1, ...LED }) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: program(swarm) })).status()).toBe(204);
  const told = (name: string, live: number, used: number) => ({ name, template: "", runs: "", cap: 9, live, used, tokens: 9, hosts: [], paths: [], into: [], reads: false, held: false });
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: { seq: 1, tree: [{ ...node, id: "root", parent: "", kind: "root", name: "root", does: "", lane: "" },
    { ...node, id: "web", name: "web", does: "the server's side", host: "bob" }], composition: { agents: 8, live: 4, starts: 5, spawns_total: 48, used: 900_000, run_tokens: 4_000_000,
    lanes: [told("claude-code", 1, 200_000), told("codex", 2, 500_000), told("review", 0, 0)],
    decided: [{ at: 1, kind: "SPAWN_REFUSED", lane: "codex", who: "api--db", host: "", why: "2 of 2 agents work in it" }] } } })).status()).toBe(204);

  await goHash(page, `govern/program/${swarm}`);
  await expect(page.getByTestId("factory-node-web")).toContainText("lane codex · on bob");
  await expect(page.getByTestId("lanes-all")).toContainText("4 of 8 agents at once");
  await page.getByTestId("lanes-refused").locator("summary").click();
  await expect(page.getByTestId("lanes-refused")).toContainText("api--db, codex: 2 of 2 agents work in it");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/program-lanes.png`, fullPage: true });
  await page.getByTestId("program-more").locator("summary").first().click();
  await page.getByTestId("program-agents").click();
  const codex = page.getByTestId("lane-codex");
  await expect(codex).toContainText("2 of 2 at work · 500k of 1.2M tokens · the lead's computer, then bob · api/**");
  await expect(codex).toContainText("full");
  await expect(page.getByTestId("lane-review")).toContainText("0 of 1 at work");

  // down: a command, and nothing above what is signed
  await page.getByTestId("swarm-command-open").click();
  await page.getByTestId("swarm-action-lower").click();
  await page.getByTestId("swarm-chip-lane-claude-code").click();
  await page.getByTestId("swarm-lower-agents").fill("101");
  await expect(page.getByTestId("swarm-command-send")).toBeDisabled();
  await page.getByTestId("swarm-lower-agents").fill("50");
  await page.getByTestId("swarm-lower-tokens").fill("20");
  await expect(page.getByTestId("swarm-command-reach")).toContainText("Lane claude-code: up to 4 at once, 20% of tokens");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/swarm-lanes.png`, fullPage: true });
  await page.getByTestId("swarm-command-send").click();
  await expect(page.getByTestId("swarm-command-note")).toContainText("Sign it");
  await expect(page.getByTestId("swarm-live-requests")).toContainText("lane=claude-code: down to 50% of the agents, at least 0");
  await expect(page.getByTestId("swarm-live-requests")).toContainText("down to 20% of the tokens");
  expect((await request.post(`${base}/commands`, { data: env({ kind: "command", swarm, spec_seq: 1, doc_id: "c1", action: "pause", selector: { lane: "codex" }, params: {} }) })).status()).toBe(204);
  await expect(codex).toContainText("held");

  // up: a new version; what a share comes to is said at once
  await page.getByTestId("swarm-live-edit").click();
  const review = page.getByTestId("lanes-edit-review");
  await expect(page.getByTestId("lanes-cap-review")).toHaveText("up to 1 at once");
  await review.getByLabel("review: at least").fill("0");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("10% of 8 agents is none");
  await review.getByLabel("review: share of agents").fill("25");
  await expect(page.getByTestId("lanes-cap-review")).toHaveText("up to 2 at once");
  await page.getByTestId("lanes-edit-codex").getByLabel("codex: model").fill("h");
  await page.getByTestId("lanes-edit-codex").getByRole("button", { name: "eve" }).click();
  await page.getByTestId("lanes-edit-codex").getByLabel("lane name").fill("api");
  await page.getByTestId("lanes-add-rule").click();
  await page.getByTestId("lanes-rule-0").getByLabel("files").fill("migrations/**");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("once more before it signs");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/lanes-edit.png`, fullPage: true });
  // the same as JSON, and back
  await page.getByTestId("swarm-build-json").click();
  await expect(page.getByTestId("swarm-build-json-text")).toHaveValue(/"codex@2"/);
  await page.getByTestId("swarm-build-json").click();
  await page.getByTestId("lanes-agents").fill("12");
  await page.getByTestId("swarm-build-send").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const { spec } = (await (await request.get(base)).json()).requests.slice(-1)[0];
  expect(spec).toMatchObject({ agents: 12, lead: "lead@1", review: "review", assign: [{ paths: ["migrations/**"], lane: "claude-code" }],
    templates: { "codex@2": { runtime: "codex", provider: "openai", model: "h" } },
    lanes: { api: { template: "codex@2", hosts: ["self", "bob", "eve"], paths: ["api/**"] }, review: { share: 25 } } });
  expect(spec.templates["codex@1"]).toBeUndefined();
});

test("a swarm's checkpoints: what code saw, what copies of its agents answered, a new version signed in Keys, a suggestion from the computer", async ({ page, request }) => {
  const swarm = uniqueNode("route").toLowerCase().replace(/[^a-z0-9._-]/g, "-"), base = `${BACKEND}/v1/swarms/${swarm}`;
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "", agents: ["claude-code", "codex"],
    last_seen: "", online: true, yours: true, jobs: ["route_plan"], repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] }] }] } }));
  let queued: Record<string, unknown> | null = null;
  await page.route("**/v1/machine-jobs", (r) => { queued = r.request().postDataJSON(); return r.fulfill({ json: { job_id: "job-r1", state: "queued" } }); });
  await page.route("**/v1/machine-jobs/job-r1", (r) => r.fulfill({ json: { job_id: "job-r1", state: "done", progress: { result: { route: [
    { id: "docs", goal: "the discount is told in the docs", world: [{ kind: "file_exists", args: { path: "docs/discount.md" } }], outputs: [],
      questions: [{ id: "q0", text: "Which rounding?", schema: "enum", expected: "down", choices: ["down", "up"], sure: true }] }] } } } }));
  expect((await request.post(`${base}/spec`, { data: env({ kind: "spec", swarm, seq: 1, ...LED }) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: program(swarm) })).status()).toBe(204);
  const q0 = { id: "q0", text: "Does an order of exactly 100 get the discount?", schema: "yesno", expected: "no", sure: true };
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: { seq: 1, route: { version: 1, hash: "h".repeat(64),
    refused: { version: 2, why: "it is not signed by the owner of this swarm" },
    gates: [{ id: "fails", goal: "a test shows the bug", world: [{ kind: "test_fails_at_base", args: { test: "$out.proof" } }],
      outputs: [{ name: "proof", kind: "test" }], attempts: 2, ask: true, state: "reached", saw: "tests/test_discount.py fails at the base", questions: [q0] },
    { id: "fixed", goal: "the discount holds", world: [{ kind: "tests_pass", args: {} }], outputs: [], attempts: 3, ask: true, state: "open", saw: "", questions: [] }],
    answers: [{ key: "fails.q0", who: "api", said: "no", right: true }, { key: "fails.q0", who: "web", said: "yes", right: false }],
    misled: ["web: Does an order of exactly 100 get the discount? yes"], again: 1, tokens: 42_000 } } })).status()).toBe(204);

  await goHash(page, `govern/program/${swarm}`);
  const route = page.getByTestId("route-live");
  await expect(page.getByTestId("route-refused")).toContainText("Version 2 of its checkpoints did not hold: it is not signed by the owner of this swarm. It walks version 1.");
  const fails = page.getByTestId("route-gate-fails");
  await expect(fails).toContainText("reached");
  await expect(fails).toContainText("the test its output proof fails on the code the work began from");
  await expect(fails).toContainText("Code saw: tests/test_discount.py fails at the base");
  const asked = page.getByTestId("route-question-fails-q0");
  await expect(asked).toContainText("hidden from the agents · confirmed: a wrong answer holds the piece");
  await expect(asked).toContainText("api: no");
  await expect(asked).toContainText("web: yes");
  await expect(page.getByTestId("route-gate-fixed")).toContainText("next");
  await expect(page.getByTestId("route-sums")).toContainText("1 piece went again for a confirmed point · asking the copies took 42k tokens");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/program-route.png`, fullPage: true });

  // a new version: written here, suggested on the computer, signed in axor Keys
  await route.getByTestId("route-change").click();
  await expect(page.getByTestId("route-suggest")).toContainText("an agent of another kind reads the task again");
  await page.getByTestId("route-edit-add").click();
  await expect(page.getByTestId("route-edit-problem")).toContainText("gate-3: say what holds there");
  await page.getByTestId("route-edit-goal-2").fill("the discount is told in the docs");
  await page.getByTestId("route-edit-ask-2").click();
  const q = page.getByTestId("route-edit-question-2-0");
  await q.getByLabel("question").fill("Which rounding?");
  await q.getByLabel("answered as").selectOption("enum");
  await q.getByLabel("choices").fill("down, up");
  await q.getByLabel("expected answer").fill("sideways");
  await expect(page.getByTestId("route-edit-problem")).toContainText("the answer is one of the choices");
  await q.getByLabel("expected answer").fill("down");
  await expect(page.getByTestId("route-edit-problem")).toHaveText("");
  await page.getByTestId("route-edit-send").click();
  await expect(route).toContainText(`axor-wrap keys sign ${swarm}`);
  const asks = (await (await request.get(base)).json()).requests;
  expect(asks.slice(-1)[0]).toMatchObject({ kind: "route", gates: [{ id: "fails", attempts: 2, questions: [{ ...q0, id: "q0" }] },
    { id: "fixed", attempts: 3 }, { id: "gate-3", goal: "the discount is told in the docs",
      questions: [{ text: "Which rounding?", schema: "enum", expected: "down", choices: ["down", "up"] }] }] });
  await goHash(page, `govern/swarm/live/${swarm}`);
  await expect(page.getByTestId("swarm-live-requests")).toContainText("a new version of its checkpoints: a test shows the bug → the discount holds → the discount is told in the docs");

  await goHash(page, `govern/program/${swarm}`);
  await page.getByTestId("route-change").click();
  await page.getByTestId("route-suggest-ask").click();
  await expect(page.getByTestId("route-suggest")).toContainText("Filled in above");
  expect(queued).toMatchObject({ machine_id: "m1", kind: "route_plan", spec: { repo: "/home/ada/app", text: "SSO login", agent: "claude-code", reader: "codex" } });
  await expect(page.getByTestId("route-edit-goal-0")).toHaveValue("the discount is told in the docs");
});

test("a swarm that no agent leads is changed as JSON", async ({ page, request }) => {
  const swarm = uniqueNode("built").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  expect((await request.post(`${BACKEND}/v1/swarms/${swarm}/spec`, { data: env({ kind: "spec", swarm, seq: 1, lanes: { answers: { replicas: { default: 5 } } },
    template: { id: "worker", version: "6" }, pools: ["laptop"], variants: { default: { runtime: "claude-code", provider: "anthropic" } } }) })).status()).toBe(204);
  await goHash(page, `govern/swarm/live/${swarm}/edit`);
  const text = page.getByTestId("swarm-build-json-text"), spec = JSON.parse(await text.inputValue());
  await text.fill("{");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("does not parse");
  spec.variants.default.runtime = "codex";            // the plane reads it as Keys will
  await text.fill(JSON.stringify(spec));
  await page.getByTestId("swarm-build-send").click();
  await expect(page.getByTestId("swarm-build-error")).toBeVisible();
  spec.variants.default.provider = "openai";
  spec.lanes.answers.replicas.default = 3;
  await text.fill(JSON.stringify(spec));
  await page.getByTestId("swarm-build-send").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const v = await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json();
  expect(v.requests[0].spec).toMatchObject({ lanes: { answers: { replicas: { default: 3 } } }, variants: { default: { runtime: "codex" } } });
});

test("Start: a new swarm is given its work, Keys is asked, the work page stops it", async ({ page, request }) => {
  const swarm = uniqueNode("solo").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] }] }] } }));
  await goHash(page, "swarms");
  await page.getByTestId("swarm-new").click();
  await expect(page).toHaveURL(/#\/govern\/swarm\/build$/);
  await expect(page.getByTestId("swarm-build-start")).toBeDisabled();
  await page.getByTestId("swarm-build-feature").fill("SSO login");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("pick the repository");
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/app" });      // fills its name and its folder
  await expect(page.getByTestId("swarm-build-problem")).toContainText("the check each change must pass");
  await page.getByTestId("swarm-build-check").fill("pytest -q");
  // that is all it needs: nothing is cut by hand, and the name is its own
  await expect(page.getByTestId("swarm-build-start")).toBeEnabled();
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await expect(page.getByTestId("swarm-build-name")).toHaveValue(/^sso-login/);
  await page.getByTestId("swarm-build-name").fill(swarm);
  await expect(page.getByTestId("swarm-build-way")).toHaveCount(0);
  await page.getByTestId("swarm-build-hidden").fill("make api\n\nmake ui");
  await page.getByTestId("swarm-build-start").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const v = await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json();
  expect(v.requests[0].kind).toBe("launch");
  expect(v.requests[0].spec).toMatchObject({ agents: 8, run_tokens: 4_000_000, lead: "lead@1", review: "review",
    lanes: { "claude-code": { share: 100, tokens: 60, hosts: ["self"] }, parts: { spawn_into: ["claude-code"], max_depth: 1 }, review: { min: 1 } } });
  expect(v.requests[0].spec.template).toBeUndefined();
  expect(v.requests[0].program).toMatchObject({ workstreams: { work: ["**"] }, checks: { work: ["make api", "make ui"] } });
  expect(v.requests[0].neighbours).toBeUndefined();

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
  const agent = { state: "running", agents: 1, lane: "claude-code", host: "self", runs: "claude-code", tokens: 200000, used: 20000, at: now - 300, ended: 0, why: "" };
  const post = () => request.post(`${BACKEND}/v1/factory/${board}/report`, { data: { repo: "acme/bot", check: "pytest -q",
    settings: { mode: "tree", at_once: 2 }, off: false, error: "", held: "", today: 5000, days: {}, past: [
      { ...past, issue: 3, title: "An old one", way: "tree", tokens: 90000, back: 1, did: undefined },
      { ...past, issue: 4, title: "Round it", way: "tree", tokens: 100000, back: 0, did: { chosen: "you", rounds: 1, agents: 1, worked: 600, to_pr: 600 } },
      { ...past, issue: 5, title: "Name it", way: "tree", tokens: 300000, back: 3, result: "closed", did: { chosen: "planner", rounds: 2, agents: 2, worked: 1800, fixes: 1, theirs: true } },
      { ...past, issue: 6, title: "Two modules", way: "swarm", tokens: 700000, back: 2, did: { chosen: "planner", rounds: 1, agents: 4, asked: 1, worked: 1200 } }],
    sources: [{ id: "file:docs/old.md", level: "WATCH", why: "2 agents" }],
    issues: [{ ...issue, issue: 12, stage: "asks", why: "Which login, web or phone?" },
      { ...issue, issue: 13, title: "Round each line", stage: "working", way: "swarm", agents: 4, back: 1, round: 2,
        log: [{ at: now - 60, what: "ci", why: "CI is red: test (3.10)" }, { at: now - 50, what: "round", why: "round 2" }] },
      { ...issue, issue: 14, title: "Three layers", stage: "plan", way: "swarm", round: 0, why: "The plan: several agents side by side." },
      { ...issue, issue: 15, title: "A new store", stage: "working", way: "swarm", agents: 3, tree: [
        { ...agent, id: "root", parent: "", kind: "root", name: "root", does: "all", paths: ["**"], lane: "", used: 90000 },
        { ...agent, id: "api", parent: "root", kind: "parent", name: "api", does: "The store's interface", paths: ["store/**"], lane: "parts" },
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
  // a board of another spec may share the plane: this one's row
  await expect(page.getByTestId(`factory-repo-${board}`).getByTestId("factory-checked")).toHaveText("pytest -q");
  await page.getByTestId("factory-past").locator("summary").click();
  await expect(page.getByTestId("factory-ways-tree")).toHaveText("Tree1 of 2200k20 min1.51.500.5");      // the one from before it was counted is left out
  await expect(page.getByTestId("factory-ways-swarm")).toHaveText("Swarm1 of 1700k20 min4210");
  await expect(page.getByTestId("factory-past")).toContainText("30 min of work · 300k tokens · 2 agents · came back 3× · mended 1× after its PR · others' commits too");
  await page.getByTestId(`factory-repo-${board}`).getByTestId("factory-pause").click();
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
  await expect(page.getByTestId("factory-tree")).toContainText("leads a part · lane parts");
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
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/app" });
  await expect(page.getByTestId("factory-check")).toHaveValue("");      // its computer finds it
  await expect(page.getByTestId("factory-on")).toBeEnabled();
  await page.getByTestId("factory-check").selectOption("make test");
  await page.getByTestId("factory-check").selectOption("Another command…");
  await page.getByTestId("factory-check").fill("pytest -q");
  await expect(page.getByTestId("factory-mode-auto")).toBeChecked();
  await page.getByTestId("factory-sec-ways").locator("summary").click();
  await expect(page.getByTestId("factory-way-swarm")).toBeChecked();
  await page.getByTestId("factory-sec-limits").locator("summary").click();
  await page.getByTestId("factory-tokens-issue").fill("1.5");
  await page.getByTestId("factory-sec-start").locator("summary").click();
  await page.getByTestId("factory-who").fill("@ada, bob");
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toContainText("axor-wrap keys sign factory-acme-app");
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-app`)).json()).requests.slice(-1);
  expect(asked).toMatchObject({ kind: "factory", on: true, repo: "acme/app", checkout: "/home/ada/app",
    check: "pytest -q", settings: { mode: "auto", tokens_issue: 1500000, who: ["ada", "bob"], agent: { runtime: "claude-code" } } });

  // settings that name a way that is gone wait for another, and are signed without it
  expect((await request.post(`${BACKEND}/v1/factory/${board}/report`, { data: { repo: "acme/bot", check: "pytest -q", settings: { mode: "lead", ways: ["tree", "lead"] },
    off: false, error: "", held: "", today: 0, days: {}, past: [], sources: [], issues: [] } })).status()).toBe(200);
  await goHash(page, "swarms");
  await page.reload();
  await goHash(page, "factory");
  await page.getByTestId(`factory-repo-${board}`).getByTestId("factory-change").click();
  await expect(page.getByTestId("factory-on")).toBeDisabled();
  await page.getByTestId("factory-mode-swarm").check();
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toBeVisible();
  const [anew] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-bot`)).json()).requests.slice(-1);
  expect(anew.settings).toMatchObject({ mode: "swarm", ways: ["tree"] });
});

test("Start with Claude Code and Codex together: the tree is shown and one agent of it stopped", async ({ page, request }) => {
  const swarm = uniqueNode("led").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop",
    repo_label: "", agents: ["claude-code", "codex"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/app", label: "acme/app", skills: [] }] }] } }));
  await goHash(page, "govern/swarm/build");
  await page.getByTestId("swarm-build-feature").fill("SSO login");
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/app" });
  await page.getByTestId("swarm-build-check").fill("pytest -q");
  await expect(page.getByTestId("swarm-build-on-codex")).not.toBeChecked();
  await page.getByTestId("swarm-build-on-codex").check();
  await page.getByLabel("Codex: model").fill("big");
  await page.getByTestId("swarm-build-reviewer").selectOption("codex");
  await page.getByTestId("swarm-build-most").fill("1");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("2 to 64");
  await page.getByTestId("swarm-build-most").fill("6");
  await page.getByTestId("swarm-build-tokens").fill("a lot");
  await expect(page.getByTestId("swarm-build-problem")).toContainText("how many tokens");
  await page.getByTestId("swarm-build-tokens").fill("2M");
  await expect(page.getByTestId("lane-codex")).toContainText("up to 6 at once · 600k tokens · the lead's computer");
  await expect(page.getByTestId("lanes-all")).toContainText("36 starts in all");
  // the lanes by hand take the place of the ticks, and give way to them again
  await page.getByTestId("swarm-build-lanes").click();
  await expect(page.getByTestId("swarm-build-on-codex")).toHaveCount(0);
  await page.getByTestId("lanes-edit-codex").getByLabel("codex: files").fill("api/**, docs/**");
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await page.getByTestId("swarm-build-name").fill(swarm);
  await page.getByTestId("swarm-build-start").click();
  await expect(page.getByTestId("swarm-build-sent")).toContainText(`axor-wrap keys sign ${swarm}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json()).requests;
  expect(asked).toMatchObject({ kind: "launch", program: { feature: "SSO login", workstreams: { work: ["**"] } },
    spec: { agents: 6, run_tokens: 2_000_000, lead: "lead@1", templates: { "lead@1": { runtime: "claude-code" }, "review@1": { runtime: "codex", model: "big" }, "codex@1": { provider: "openai", model: "big" } },
      lanes: { "claude-code": { tokens: 30, paths: ["**"] }, codex: { tokens: 30, paths: ["api/**", "docs/**"] }, parts: { spawn_into: ["claude-code", "codex"] } } } });

  // started again it is as it was: here with its lanes changed by hand
  expect((await request.post(`${BACKEND}/v1/swarms/${swarm}/spec`, { data: env({ kind: "spec", swarm, seq: 1, ...asked.spec }) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: program(swarm) })).status()).toBe(204);
  expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: { seq: 1, tree: [
    { ...node, id: "root", parent: "", kind: "root", name: "root", does: "" }, { ...node, id: "api", name: "api", does: "the server's side" }] } })).status()).toBe(204);
  await page.getByTestId("swarm-build-open-program").click();
  await expect(page.getByTestId("factory-node-api")).toContainText("the server's side");
  await expect(page.getByTestId("factory-node-api")).toContainText("lane codex");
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
  await goHash(page, `govern/swarm/build/${swarm}`);
  await expect(page.getByTestId("lanes-edit-codex").getByLabel("codex: files")).toHaveValue("api/**, docs/**");
  await page.getByTestId("swarm-build-lanes").click();
  await expect(page.getByTestId("swarm-build-on-codex")).toBeVisible();
  if (process.env.SHOT) {
    await goHash(page, "swarms");
    await expect(page.getByTestId("factory-node-api")).toBeVisible();
    await page.screenshot({ path: `${process.env.SHOT}/swarms-wide.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.SHOT}/swarms-phone.png` });
  }
});

test("New swarm: a colleague's computer is asked for, said yes to, ticked and removed", async ({ page, request }) => {
  const swarm = uniqueNode("near").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  const base = { repo_label: "", agents: ["claude-code", "codex"], last_seen: "", online: true, jobs: [], capabilities: ["neighbours"] };
  let near: object[] = [], asks: object[] = [];
  const posted: Record<string, unknown> = {};
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
    { ...base, machine_id: "m1", host: "ada-mac", yours: true, repos: [{ path: "/home/ada/app", label: "acme/app", skills: [], neighbours: near },
      { path: "/home/ada/web", label: "acme/web", skills: [], neighbours: near }] },
    { ...base, machine_id: "m2", host: "bob-linux", yours: false, who: "bob@acme.dev", repos: [] },
    { ...base, machine_id: "m3", host: "old-pc", yours: false, who: "eve@acme.dev", capabilities: [], repos: [] }] } }));
  const ask = { id: "r1", side: "from", who: "bob@acme.dev", repo: "acme/app", machine_id: "m2", host: "bob-linux", asker_machine: "m1", asker_host: "ada-mac", name: "bob", why: "", at: 1 };
  await page.route(/\/v1\/neighbours/, (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { asks } });
    const path = new URL(r.request().url()).pathname;
    posted[path] = r.request().postDataJSON();
    asks = path.endsWith("/close") ? [] : [path.endsWith("/end") ? { ...ask, id: "r2", state: "ending", repo: "" } : { ...ask, state: "asked" }];
    return path.endsWith("/close") ? r.fulfill({ status: 204 }) : r.fulfill({ json: { id: "r1" } });
  });
  await goHash(page, "govern/swarm/build");
  await expect(page.getByTestId("computer-add")).toBeDisabled();             // whose repository is not known yet
  await page.getByTestId("swarm-build-feature").fill("The monolith's billing becomes a service");
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/app" });
  await page.getByTestId("swarm-build-check").fill("pytest -q");
  await page.getByTestId("computer-add").click();
  await expect(page.getByTestId("computer-pick")).toContainText("bob@acme.dev");
  await expect(page.getByTestId("computer-pick")).toContainText("its axor-wrap is to be updated first");
  await expect(page.getByTestId("computer-ask-for-m3")).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/form-pick.png`, fullPage: true });
  await page.getByTestId("computer-ask-for-m2").click();
  expect(posted["/v1/neighbours"]).toEqual({ machine_id: "m2", asker_machine: "m1", repo: "acme/app" });
  await expect(page.getByTestId("computer-ask-r1")).toContainText("waits for a yes of bob@acme.dev");
  asks = [{ ...ask, state: "offered" }];
  await expect(page.getByTestId("computer-ask-r1")).toContainText("Now yours, on ada-mac");
  await expect(page.getByTestId("computer-ask-r1")).toContainText("axor-wrap neighbour sign r1");
  asks = [{ ...ask, state: "joined" }];
  near = [{ name: "bob", operator: "bob", agents: 8, runs: ["claude-code", "codex"], online: true }];
  const bob = page.getByTestId("computer-bob");
  await expect(bob).toContainText("up to 8 agents · Claude Code and Codex");
  await expect(bob.getByRole("checkbox")).toBeChecked();
  await expect(page.getByTestId("computer-ask-r1")).toHaveCount(0);
  // another repository, and back: the ones that are there are ticked again
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/web" });
  await expect(bob.getByRole("checkbox")).toBeChecked();
  await page.getByTestId("swarm-build-pick").selectOption({ label: "acme/app" });
  await expect(bob.getByRole("checkbox")).toBeChecked();
  await page.getByTestId("swarm-build-check").fill("pytest -q");         // each repository has its own
  await page.getByTestId("swarm-build-on-codex").check();
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1280, height: 1360 });
    await page.screenshot({ path: `${process.env.SHOT}/form-wide.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${process.env.SHOT}/form-phone.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  await bob.getByRole("button", { name: "Remove bob" }).click();
  expect(posted["/v1/neighbours/end"]).toEqual({ machine_id: "m1", name: "bob" });
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByTestId("computer-ask-r2")).toHaveCount(0);
  await page.getByTestId("swarm-build-more").locator("summary").first().click();
  await page.getByTestId("swarm-build-name").fill(swarm);
  await page.getByTestId("swarm-build-start").click();
  await expect(page.getByTestId("swarm-build-sent")).toBeVisible();
  const [sent] = (await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json()).requests;
  expect(sent.spec.lanes).toMatchObject({ codex: { hosts: ["self", "bob"] }, parts: { hosts: ["self", "bob"] }, review: { hosts: ["self"] } });
});

test("Swarm settings: for every repository and for one; New swarm starts with them; a swarm at work has its own", async ({ page, request }) => {
  const swarm = uniqueNode("kept").toLowerCase().replace(/[^a-z0-9._-]/g, "-"), repo = `acme/${swarm}`;
  await seedNode(request, uniqueNode("swarm-agent"));
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "", agents: ["claude-code", "codex"],
    last_seen: "", online: true, yours: true, jobs: [], repos: [{ path: "/home/ada/one", label: repo, skills: [],
      neighbours: [{ name: "bob", operator: "bob", agents: 8, runs: [], online: true }, { name: "eve", operator: "eve", agents: 4, runs: [], online: true }] },
      { path: "/home/ada/two", label: `${repo}-two`, skills: [] }] }] } }));
  try {
    await goHash(page, "swarms");
    await page.getByTestId("swarm-settings-open").click();
    await expect(page).toHaveURL(/#\/govern\/swarm\/settings$/);
    await expect(page.getByTestId("section-tab-swarms")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("computer-add")).toHaveCount(0);           // no repository, no other computers
    await page.getByTestId("swarm-build-on-codex").check();
    await page.getByLabel("Codex: model").fill("big");
    await page.getByTestId("swarm-build-most").fill("99");
    await expect(page.getByTestId("swarm-settings-save")).toBeDisabled();
    await page.getByTestId("swarm-build-most").fill("6");
    await page.getByTestId("swarm-settings-save").click();
    await expect(page.getByTestId("swarm-settings-said")).toContainText("Saved");
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/settings-wide.png`, fullPage: true });

    // one repository starts from those, and then has its own: its check and its computers too
    await page.getByTestId("swarm-settings-repo").selectOption(repo);
    await expect(page.getByTestId("swarm-settings-whose")).toContainText("those for every repository");
    await expect(page.getByLabel("Codex: model")).toHaveValue("big");
    await page.getByTestId("swarm-settings-check").fill("make test");
    await page.getByTestId("computer-eve").getByRole("checkbox").uncheck();
    await page.getByTestId("swarm-build-tokens").fill("2M");
    await page.getByTestId("swarm-settings-save").click();
    await expect(page.getByTestId("swarm-settings-whose")).toContainText("settings of its own");
    const { settings } = await (await request.get(`${BACKEND}/v1/swarm-settings`)).json();
    expect(settings[repo]).toMatchObject({ check: "make test", spec: { agents: 6, run_tokens: 2_000_000, lanes: { codex: { hosts: ["self", "bob"] } } } });
    expect(settings[""]).toMatchObject({ check: "", spec: { run_tokens: 3_000_000, lanes: { codex: { hosts: ["self"] } } } });
    if (process.env.SHOT) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${process.env.SHOT}/settings-phone.png`, fullPage: true });
      await goHash(page, "swarms");
      await expect(page.getByTestId("swarm-new")).toBeVisible();
      await page.screenshot({ path: `${process.env.SHOT}/swarms-phone-head.png` });
      await page.setViewportSize({ width: 1280, height: 720 });
    }

    // New swarm starts with them: the other repository with those for every one
    await page.reload();
    await goHash(page, "govern/swarm/build");
    await page.getByTestId("swarm-build-pick").selectOption({ label: `${repo}-two` });
    await expect(page.getByLabel("Codex: model")).toHaveValue("big");
    await expect(page.getByTestId("swarm-build-tokens")).toHaveValue("3M");
    await page.getByTestId("swarm-build-pick").selectOption({ label: repo });
    await expect(page.getByTestId("swarm-build-tokens")).toHaveValue("2M");
    await expect(page.getByTestId("swarm-build-check")).toHaveValue("make test");
    await expect(page.getByTestId("computer-bob").getByRole("checkbox")).toBeChecked();
    await expect(page.getByTestId("computer-eve").getByRole("checkbox")).not.toBeChecked();
    await expect(page.getByTestId("swarm-build-keep")).toHaveCount(0);
    // changed for this one, and kept from here
    await page.getByTestId("swarm-build-most").fill("4");
    await page.getByTestId("swarm-build-keep").click();
    await expect(page.getByTestId("swarm-build-kept")).toBeVisible();
    await page.getByTestId("swarm-build-feature").fill("SSO login");
    await page.getByTestId("swarm-build-more").locator("summary").first().click();
    await page.getByTestId("swarm-build-name").fill(swarm);
    await page.getByTestId("swarm-build-start").click();
    await expect(page.getByTestId("swarm-build-sent")).toBeVisible();
    const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/${swarm}`)).json()).requests;
    expect(asked).toMatchObject({ check: "make test", spec: { agents: 4, run_tokens: 2_000_000, lanes: { codex: { hosts: ["self", "bob"] } } } });

    // the one at work: its settings are one press from its page
    expect((await request.post(`${BACKEND}/v1/swarms/${swarm}/spec`, { data: env({ kind: "spec", swarm, seq: 1, ...asked.spec }) })).status()).toBe(204);
    expect((await request.post(`${BACKEND}/v1/programs/${swarm}`, { data: program(swarm) })).status()).toBe(204);
    expect((await request.post(`${BACKEND}/v1/programs/${swarm}/report`, { data: { seq: 1, composition: { agents: 4, live: 1, starts: 1, spawns_total: 24, used: 0, run_tokens: 2_000_000, lanes: [], decided: [] } } })).status()).toBe(204);
    await goHash(page, `govern/program/${swarm}`);
    await page.getByTestId("program-settings").click();
    await expect(page).toHaveURL(new RegExp(`${swarm}/edit$`));
    await expect(page.getByTestId("lanes-edit-codex")).toBeVisible();

    // its own are taken away: those for every repository again
    await goHash(page, "govern/swarm/settings");
    await page.getByTestId("swarm-settings-repo").selectOption(repo);
    await page.getByTestId("swarm-settings-drop").click();
    await expect(page.getByTestId("swarm-settings-whose")).toContainText("those for every repository");
    await expect(page.getByTestId("swarm-build-tokens")).toHaveValue("3M");
  } finally {
    for (const r of ["", repo]) await request.put(`${BACKEND}/v1/swarm-settings`, { data: { repo: r, spec: null } });      // the other specs start with the usual
  }
});
