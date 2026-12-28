// Your own tools with axor (docs/outside-tools-v0.1.md §12): the Tools tab per
// computer, the Inbox line when one is guarded less than a factory asks, work
// from Orca on the factory's board with its level and a go only for who signs,
// an engine leaf in a lead's tree, the settings' "From your tools" and
// "Engines", and a session started by Orca read "via Orca"; the same for T3 Code.
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash, setConnection, uniqueNode } from "./helpers";

const now = () => Math.round(Date.now() / 1000);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function coding(page: Page) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: "coding", menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
}

const TOOLS = {
  known: ["orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad", "gnomish", "legion"], levels: ["per_call", "per_call_in_box", "contained", "result", "none"],
  machines: [{ machine_id: "m-ada", host: "KOMPUTER", online: true, last_seen: ago(2000), team: false, checks: true, tools: [
    { name: "orca", kind: "tool", version: "1.4.214", tested: true, level: "per_call", checked_ts: now() - 7200,
      connected: ["entry", "guard"], connect: "axor-wrap tools connect orca", wanted: [], low: false, last_check: null },
    { name: "bb", kind: "tool", version: "0.9.0", tested: false, level: "none", checked_ts: null, connected: [],
      connect: "axor-wrap tools connect bb", note: "BB_CLAUDE_CODE_EXECUTABLE points past the shim",
      wanted: [{ repo: "acme/shop", path: "/home/ada/shop", level: "contained" }], low: true, last_check: null }] }],
};

test("Tools: each computer's tools, their level, the command that connects one, and a check again", async ({ page }) => {
  await coding(page);
  let view = TOOLS;
  const queued: unknown[] = [];
  await page.route("**/v1/tools", (r) => r.fulfill({ json: view }));
  await page.route("**/v1/machine-jobs", async (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    queued.push(r.request().postDataJSON());
    const t = view.machines[0].tools;
    view = { ...view, machines: [{ ...view.machines[0], tools: [{ ...t[0], last_check: { job_id: "job-1", state: "queued", ts: ago(0), level: null, why: "" } }, t[1]] }] } as typeof TOOLS;
    await r.fulfill({ status: 201, json: { job_id: "job-1", state: "queued" } });
  });
  await goHash(page, "factory");
  // a tab beside Sessions, Swarms, Factory and Pair
  await page.getByRole("tab", { name: "Tools", exact: true }).click();
  await expect(page).toHaveURL(/#\/tools$/);
  const box = page.getByTestId("tools-machine-m-ada");
  await expect(box).toContainText("KOMPUTER");
  await expect(page.getByTestId("tool-level-m-ada-orca")).toHaveText("every call checked");
  await expect(page.getByTestId("tool-version-m-ada-orca")).toHaveText("1.4.214");
  await expect(page.getByTestId("tool-checked-m-ada-orca")).toHaveText("checked 2 h ago");
  await expect(page.getByTestId("tool-connected-m-ada-orca")).toHaveText("connected: hands work to Axor, guard");
  await expect(page.getByTestId("tool-connect-m-ada-orca")).toHaveCount(0);
  // bb: not tested, not guarded, below what a factory there asks, and the one command that connects it
  await expect(page.getByTestId("tool-version-m-ada-bb")).toHaveText("0.9.0 · not tested");
  await expect(page.getByTestId("tool-level-m-ada-bb")).toHaveText("not guarded");
  await expect(page.getByTestId("tool-checked-m-ada-bb")).toHaveText("never checked");
  await expect(page.getByTestId("tool-low-m-ada-bb")).toHaveText("acme/shop asks in its box: its work there is refused.");
  await expect(page.getByTestId("tool-m-ada-bb")).toContainText("BB_CLAUDE_CODE_EXECUTABLE points past the shim");
  await expect(page.getByTestId("tool-connect-m-ada-bb")).toHaveText("axor-wrap tools connect bb");
  await expect(page.getByTestId("tool-m-ada-bb").getByRole("button", { name: "copy" })).toBeVisible();
  await expect(page.getByTestId("tools-missing-m-ada")).toHaveText("Not found here: T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad, Gnomish, Legion");
  // the plane starts nothing there: it asks the computer for a check
  await page.getByTestId("tool-check-m-ada-orca").click();
  await expect(page.getByTestId("tool-check-m-ada-orca")).toHaveText("Checking…");
  await expect(page.getByTestId("tool-check-m-ada-orca")).toBeDisabled();
  await expect(page.getByTestId("tool-last-check-m-ada-orca")).toHaveText("Checking…");
  expect(queued).toEqual([{ machine_id: "m-ada", kind: "tool_check", spec: { tool: "orca" } }]);
});

test("Tools: a computer whose axor-wrap does not check from here says so; none says none", async ({ page }) => {
  await coding(page);
  let view: object = { ...TOOLS, machines: [{ ...TOOLS.machines[0], checks: false }] };
  await page.route("**/v1/tools", (r) => r.fulfill({ json: view }));
  await goHash(page, "tools");
  await expect(page.getByTestId("tool-check-m-ada-orca")).toHaveCount(0);
  await expect(page.getByTestId("tool-m-ada-orca")).toContainText("Update axor-wrap there to check it from here.");
  view = { ...TOOLS, machines: [] };
  await page.reload();
  await expect(page.getByTestId("tools-none")).toBeVisible();
});

test("Inbox: a tool guarded less than a factory asks says so, and where to fix it", async ({ page }) => {
  await coding(page);
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    asks: [], held_messages: [], pair_requests: [], incidents: { new: 0, items: [] }, observed: [], operator_keys: [],
    suggestions: [], handoffs: [], trees: [], service: [], hooks_off: [], nodes: {}, waiting: 0, to_look: 1, total: 0,
    tools_low: [{ machine_id: "m-ada", host: "KOMPUTER", tool: "orca", name: "Orca", level: "none", wants: "per_call",
      repos: ["acme/shop"], connect: "", check: "axor-wrap tools check orca" }] } }));
  await page.route("**/v1/tools", (r) => r.fulfill({ json: TOOLS }));
  await goHash(page, "inbox");
  const card = page.getByTestId("inbox-tool-low");
  await expect(card).toContainText("Orca on KOMPUTER is not guarded");
  await expect(card).toContainText("not guarded · acme/shop asks every call checked");
  await expect(card).toContainText("Its work there is refused. On KOMPUTER: axor-wrap tools check orca");
  await card.getByRole("button").first().click();
  await expect(page).toHaveURL(/#\/tools$/);
});

function boardOf(repo: string, items: object[]) {
  return { repo, check: "pytest -q", settings: { mode: "auto", at_once: 2 }, off: false, error: "", held: "", today: 0,
    days: {}, past: [], sources: [], issues: items };
}
const base = { title: "Add a dark mode", way: "swarm", round: 0, program: "", pr: "", tokens: 0, back: 0, why: "", ci: "", gates: [], log: [] };
const leaf = { state: "running", agents: 1, starts: 0, tokens: 0, used: 0, ended: 0, why: "", paths: ["ui/**"] };

async function machines(page: Page, repo: string, yours: boolean) {
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "",
    agents: ["claude-code"], last_seen: "", online: true, yours, jobs: [],
    repos: yours ? [{ path: "/home/ada/shop", label: repo, skills: [], factory: { repo, check: "pytest -q", error: "", settings: {} } }] : [] }] } }));
}

test("Factory: work from Orca is on the board with its source and level; its go is signed on the computer", async ({ page, request }) => {
  const slug = uniqueNode("tools").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`, board = `acme-${slug}`;
  // ids of this run: a backend kept from an earlier run must not show its items here
  const tag = slug.replace(/[^a-z0-9]/g, "").slice(-12), A = `w-a${tag}`, B = `w-b${tag}`; const N = 1000 + Math.floor(Math.random() * 90000);
  await coding(page);
  await machines(page, repo, true);
  const t = now();
  const post = () => request.post(`${BACKEND}/v1/factory/${board}/report`, { data: boardOf(repo, [
    { ...base, source: "work", item: A, from: "orca", level: "per_call", outside: true, stage: "waiting", at: t - 60,
      asks: [{ id: "a1", kind: "go", text: "A swarm waits for your go.", by: "axor" }], branch: `axor/work/${A}`, deliver: "branch" },
    { ...base, source: "work", item: B, from: "gnomish", level: "contained", stage: "working", way: "tree", round: 1, at: t - 300, tree: [
      { ...leaf, id: "root", parent: "", kind: "root", name: "root", does: "all", paths: ["**"], at: t - 300 },
      { ...leaf, id: "ui", parent: "root", kind: "leaf", name: "ui", does: "The dark theme", at: t - 200, engine: "legion", level: "result", counted: false, paid: "api" }] },
    { ...base, issue: N, title: "Fix login", stage: "working", way: "tree", round: 1, at: t - 100 }]) });
  expect((await post()).status()).toBe(200);
  await goHash(page, "factory");
  // waits for a go: with what it came from and what held
  await expect(page.getByTestId("factory-you").getByTestId(`factory-issue-${A}`)).toBeVisible();
  await expect(page.getByTestId(`factory-source-${A}`)).toHaveText("from Orca");
  await expect(page.getByTestId(`factory-level-${A}`)).toHaveText("every call checked");
  await expect(page.getByTestId(`factory-source-${B}`)).toHaveText("from Gnomish");
  await expect(page.getByTestId(`factory-level-${B}`)).toHaveText("in its box");
  await expect(page.getByTestId(`factory-source-${N}`)).toHaveText(`#${N}`);
  await expect(page.getByTestId(`factory-level-${N}`)).toHaveCount(0);

  await page.getByTestId(`factory-issue-${A}`).click();
  await expect(page).toHaveURL(new RegExp(`#/factory/${board}/${A}$`));
  await expect(page.getByTestId("factory-stage")).toHaveText("waits for a go");
  await expect(page.getByTestId("factory-issue-source")).toHaveText("from Orca");
  await expect(page.getByTestId("factory-asks")).toContainText("Your go A swarm waits for your go.");
  await expect(page.getByTestId("factory-issue")).toContainText(`axor/work/${A}`);
  await expect(page.getByRole("link", { name: "The issue" })).toHaveCount(0);
  await page.getByTestId("factory-go-ask").click();
  await expect(page.getByTestId("factory-go")).toContainText(`axor-wrap keys sign factory-acme-${slug}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-${slug}`)).json()).requests.slice(-1);
  expect(asked).toMatchObject({ kind: "go", repo, item: A });
  expect(asked.issue).toBeUndefined();

  // an engine leaf: its engine, its level, tokens it did not count, paid by API key
  await goHash(page, "factory");
  await page.getByTestId(`factory-issue-${B}`).click();
  await expect(page.getByTestId("factory-engine-ui")).toHaveText("by Legion");
  await expect(page.getByTestId("factory-engine-level-ui")).toHaveText("only the result checked");
  await expect(page.getByTestId("factory-node-ui")).toContainText("tokens not counted · paid by API key");
  await page.getByTestId("factory-prune-ui").click();
  await page.getByTestId("factory-stop").click();
  expect((await (await post()).json()).do).toEqual([
    expect.objectContaining({ item: B, act: "stop" })]);
});

test("Factory: work from T3 Code says so on the board and in the item", async ({ page, request }) => {
  const slug = uniqueNode("t3w").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`, board = `acme-${slug}`;
  const item = `w-t${slug.replace(/[^a-z0-9]/g, "").slice(-12)}`;
  await coding(page);
  await machines(page, repo, true);
  expect((await request.post(`${BACKEND}/v1/factory/${board}/report`, { data: boardOf(repo, [
    { ...base, source: "work", item, from: "t3code", level: "per_call", outside: true, stage: "working", way: "single",
      at: now() - 60, branch: `axor/work/${item}`, deliver: "branch" }]) })).status()).toBe(200);
  await goHash(page, "factory");
  await expect(page.getByTestId(`factory-source-${item}`)).toHaveText("from T3 Code");
  await expect(page.getByTestId(`factory-level-${item}`)).toHaveText("every call checked");
  await page.getByTestId(`factory-issue-${item}`).click();
  await expect(page.getByTestId("factory-issue-source")).toHaveText("from T3 Code");
});

test("Factory settings: work from T3 Code is taken once it is ticked, and signed", async ({ page, request }) => {
  const slug = uniqueNode("t3s").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`;
  await coding(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "",
    agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/shop", label: repo, skills: [] }] }] } }));
  await page.route("**/v1/factory", (r) => r.fulfill({ json: { boards: [] } }));
  await goHash(page, "factory");
  await page.getByTestId("swarm-build-pick").selectOption({ label: repo });
  const outside = page.getByTestId("factory-sec-outside");
  await outside.locator("summary").click();
  await expect(outside).toContainText("Orca, bb, T3 Code, Paseo or another of your tools hand work to this factory.");
  await page.getByTestId("factory-from-t3code").check();
  await expect(outside.locator("summary")).toContainText("T3 Code; in its box");
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toContainText(`axor-wrap keys sign factory-acme-${slug}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-${slug}`)).json()).requests.slice(-1);
  expect(asked.settings.outside.from).toEqual(["t3code"]);
});

test("Factory: work from your tools waits for its computer's owner; nobody else gets the go", async ({ page, request }) => {
  const slug = uniqueNode("theirs").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`, board = `acme-${slug}`;
  await coding(page);
  await machines(page, repo, false);
  expect((await request.post(`${BACKEND}/v1/factory/${board}/report`, { data: boardOf(repo, [
    { ...base, source: "work", item: "w-0c0ffe", from: "bb", level: "per_call", stage: "waiting", at: now() - 60 }]) })).status()).toBe(200);
  await goHash(page, `factory/${board}/w-0c0ffe`);
  await expect(page.getByTestId("factory-issue-source")).toHaveText("from bb");
  await expect(page.getByTestId("factory-go-theirs")).toHaveText("Waits for a go from the owner of its computer.");
  await expect(page.getByTestId("factory-go-ask")).toHaveCount(0);
});

test("Factory settings: From your tools and Engines are signed with the rest, Legion's words first", async ({ page, request }) => {
  const slug = uniqueNode("set").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`;
  await coding(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "",
    agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/shop", label: repo, skills: [] }] }] } }));
  await page.route("**/v1/factory", (r) => r.fulfill({ json: { boards: [] } }));
  await goHash(page, "factory");
  await page.getByTestId("swarm-build-pick").selectOption({ label: repo });
  const outside = page.getByTestId("factory-sec-outside");
  await expect(outside.locator("summary")).toContainText("From your tools none");
  await outside.locator("summary").click();
  await page.getByTestId("factory-from-orca").check();
  await page.getByTestId("factory-from-gnomish").check();
  await expect(outside.locator("summary")).toContainText("Orca, Gnomish; in its box");
  await expect(page.getByTestId("factory-out-way-single")).toBeChecked();
  await expect(page.getByTestId("factory-out-go-swarm")).toBeDisabled();
  await page.getByTestId("factory-out-way-swarm").check();
  await expect(page.getByTestId("factory-out-go-swarm")).toHaveValue("always");
  await page.getByTestId("factory-out-go-tree").selectOption("big");
  await page.getByTestId("factory-tokens-item").fill("0.5");
  await page.getByTestId("factory-deliver-pr").check();
  await page.getByTestId("factory-out-level").selectOption("per_call");
  await page.getByTestId("factory-deliver-branch").uncheck();
  await page.getByTestId("factory-deliver-pr").uncheck();
  await expect(page.getByText("choose how their work comes back")).toBeVisible();
  await expect(page.getByTestId("factory-on")).toBeDisabled();
  await page.getByTestId("factory-deliver-branch").check();

  const engines = page.getByTestId("factory-sec-engines");
  await engines.locator("summary").click();
  await page.getByTestId("factory-engine-gnomish").check();
  await expect(page.getByTestId("factory-legion-words")).toHaveText(
    "Legion runs on API keys, not your subscription. The task and the repository's files go to your Hugging Face dataset. It has no licence, and it changes without warning.");
  await page.getByTestId("factory-engine-legion").check();
  await expect(page.getByTestId("factory-on")).toBeDisabled();             // its dataset first
  await page.getByTestId("factory-legion-harness").selectOption("codex");
  await page.getByTestId("factory-legion-model").fill("gpt-5");
  await page.getByTestId("factory-legion-dataset").fill("ada/axor-tasks");
  await page.getByTestId("factory-command-add").click();
  await page.getByTestId("factory-command-name-0").fill("My Agent");
  await page.getByTestId("factory-command-run-0").fill("./bin/agent --fast");
  await expect(page.getByText("give each command a short name")).toBeVisible();
  await page.getByTestId("factory-command-name-0").fill("my-agent");
  await expect(engines.locator("summary")).toContainText("Gnomish, Legion, my-agent");
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toContainText(`axor-wrap keys sign factory-acme-${slug}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-${slug}`)).json()).requests.slice(-1);
  expect(asked.settings.outside).toEqual({ from: ["orca", "gnomish"], ways: ["single", "tree", "swarm"],
    go: { single: "never", tree: "big", swarm: "always", engine: "always" }, at_once: 2, tokens_item: 500000,
    deliver: ["branch"], level: "per_call" });
  expect(asked.settings.engines).toEqual({ gnomish: { on: true },
    legion: { on: true, harness: "codex", model: "gpt-5", inference: "", dataset: "ada/axor-tasks" },
    "my-agent": { on: true, command: "./bin/agent --fast" } });
});

test("Factory settings: a repository that hands nothing to or from your tools signs none of it", async ({ page, request }) => {
  const slug = uniqueNode("plain").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`;
  await coding(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "",
    agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/shop", label: repo, skills: [] }] }] } }));
  await page.route("**/v1/factory", (r) => r.fulfill({ json: { boards: [] } }));
  await goHash(page, "factory");
  await page.getByTestId("swarm-build-pick").selectOption({ label: repo });
  await page.getByTestId("factory-on").click();
  await expect(page.getByTestId("factory-sent")).toBeVisible();
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-${slug}`)).json()).requests.slice(-1);
  expect(asked.settings).not.toHaveProperty("outside");
  expect(asked.settings).not.toHaveProperty("engines");
});

for (const [launcher, agent, words, tag] of [["orca", "claude-code", "Claude Code via Orca", "0rca1234"],
  ["t3code", "codex", "Codex via T3 Code", "7e3c0de1"], ["paseo", "claude-code", "Claude Code via Paseo", "9a5e0a11"],
  ["symphony", "codex", "Codex via Symphony", "5f0e1a22"], ["claudesquad", "claude-code", "Claude Code via Claude Squad", "c1a5d333"]] as const) {
test(`Sessions: a session ${words.split(" via ")[1]} started reads ${words}`, async ({ page }) => {
  const node = `${agent}-KOMPUTER-${tag}`;
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "both" }, version: 0 })));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [{ node_id: node, desired: null, facts: [], reputation: null, probe: null,
    profile: { kind: "coding", agent, developer: "ada@acme.io", title: "add a dark mode", launcher },
    reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: ago(2000) } }] }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: {
    nodes: [{ node_id: node, active_run: null, current_tool: null, last_ts: null, runs: 0, calls: 0, tainted: 0, denied: 0, lies: 0 }],
    totals: { runs: 0, calls: 0, tainted: 0, denied: 0, lies: 0, active: 0 }, since: ago(0) } }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  await page.route("**/v1/incidents**", (r) => r.fulfill({ json: { items: [], new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 0 }, needs_a_look: 0 } }));
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: { asks: [], held_messages: [], pair_requests: [], incidents: { new: 0, items: [] },
    observed: [], operator_keys: [], nodes: {}, total: 0 } }));
  await page.route("**/v1/coding/brake", (r) => r.fulfill({ json: { on: false } }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
  await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
  await goHash(page, "sessions/team");
  await expect(page.getByTestId(`agent-name-${node}`)).toHaveText("add a dark mode");
  await expect(page.getByTestId(`agent-where-${node}`)).toHaveText(`${words} · KOMPUTER`);
});
}
