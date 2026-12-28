// Your own tools added in Settings, with no terminal (docs/outside-tools-v0.1.md
// §6, §8.3, §10, §11.3): Settings → Machines → Your tools lists each of Orca,
// bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad, Gnomish and Legion per computer; Add, Remove and Check again are machine
// jobs that computer runs, their steps shown as they come; Orca's ask to trust
// its plugin is answered from the page; Gnomish takes an image and whether its
// project file changes; Legion only once its words were read. "Other tool"
// adds a command engine to a repository's factory settings, signed as the
// rest; MCP and ACP tools get two lines to paste. The Tools tab has the same
// buttons. The test plays the computer against the real plane.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { BACKEND, goHash, setConnection, uniqueNode } from "./helpers";

const FP = "SHA256:q2Xh0x+Hc/9aZ1kT3m=";
const KINDS = ["tool_check", "tool_connect", "tool_disconnect"];

async function coding(page: Page) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: "coding", menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
}

const tool = (name: string, more: object = {}) => ({ name, version: "1.4.214", tested: true, level: "none",
  checked_ts: Math.round(Date.now() / 1000) - 60, connected: [], ...more });

/** A computer of this run, as its heartbeat says it. */
function computer(request: APIRequestContext, tag: string) {
  const id = `m-${tag}`;
  const beat = async (tools: object[], more: object = {}) => {
    const r = await request.post(`${BACKEND}/v1/machines/heartbeat`, { data: {
      machine_id: id, host: `KOMPUTER-${tag}`, agents: ["claude-code", "codex"], jobs: KINDS, tools, ...more } });
    expect(r.status(), await r.text()).toBe(200);
  };
  /** The next job queued for it: claimed, as its axor-wrap would. */
  const next = async () => {
    let jobs: { job_id: string; kind: string; spec: Record<string, unknown> }[] = [];
    await expect.poll(async () => {
      jobs = (await (await request.get(`${BACKEND}/v1/machines/${id}/jobs`)).json()).jobs;
      return jobs.length;
    }).toBeGreaterThan(0);
    const [job] = jobs;
    expect((await request.post(`${BACKEND}/v1/machines/${id}/jobs/${job.job_id}/claim`)).status()).toBe(200);
    return job;
  };
  /** Its progress as axor-wrap sends it: steps done of total, the one it is on, the last lines. */
  const steps = (job: string, progress: object) =>
    request.post(`${BACKEND}/v1/machines/${id}/jobs/${job}/progress`, { data: { progress } });
  const finish = async (job: string, body: object) => {
    const r = await request.post(`${BACKEND}/v1/machines/${id}/jobs/${job}/complete`, { data: body });
    expect(r.status(), await r.text()).toBe(200);
  };
  return { id, beat, next, steps, finish };
}

test("Settings: Orca is added with the agents it guards, trusted from the page, and removed", async ({ page, request }) => {
  const tag = uniqueNode("orca").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  await m.beat([tool("orca"), tool("gnomish", { level: "contained" })]);
  await coding(page);
  await goHash(page, "settings?tab=machines");
  await expect(page.getByText("YOUR TOOLS · Orca, bb, T3 Code, Paseo and others")).toBeVisible();
  const box = page.getByTestId(`your-tools-${m.id}`);
  await expect(box).toContainText(`KOMPUTER-${tag}`);
  // one that is not there: one line, and nothing else
  await expect(page.getByTestId(`settings-tool-${m.id}-bb`)).toHaveText("bb · not on this computer");
  await expect(page.getByTestId(`settings-tool-${m.id}-bb`).getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId(`settings-tool-${m.id}-legion`)).toHaveText("Legion · not on this computer");
  await expect(page.getByTestId(`settings-tool-${m.id}-t3code`)).toHaveText("T3 Code · not on this computer");
  const id = `${m.id}-orca`;
  await expect(page.getByTestId(`settings-tool-version-${id}`)).toHaveText("1.4.214");
  await expect(page.getByTestId(`settings-tool-level-${id}`)).toHaveText("not guarded");
  await expect(page.getByTestId(`settings-tool-connected-${id}`)).toHaveText("not connected");
  await expect(page.getByTestId(`tool-connect-${id}`)).toHaveText("axor-wrap tools connect orca");

  // a tick per agent found there: Codex left out
  await expect(page.getByTestId(`tool-runtime-${id}-claude-code`)).toBeChecked();
  await page.getByTestId(`tool-runtime-${id}-codex`).uncheck();
  await page.getByTestId(`tool-add-${id}`).click();
  const first = await m.next();
  expect([first.kind, first.spec]).toEqual(["tool_connect", { tool: "orca", runtimes: ["claude-code"] }]);
  await expect(page.getByTestId(`tool-add-${id}`)).toBeDisabled();
  // its steps, one short line each, as the computer says them
  expect((await m.steps(first.job_id, { done: 1, total: 3, current: "plugin axor",
    notes: ["guard in Claude Code — not done"] })).status()).toBe(200);
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText("· guard in Claude Code");
  await expect(page.getByTestId(`tool-steps-${id}-current`)).toHaveText("… plugin axor");
  await m.finish(first.job_id, { state: "done", result: { level: "none",
    steps: [{ what: "plugin axor: Orca asks you to trust it", done: false }],
    ask: { kind: "orca_approve", fingerprint: FP, plugin: "axor" } } });
  const ask = page.getByTestId(`tool-ask-${id}`);
  await expect(ask).toContainText("Orca asks to trust the axor plugin");
  await expect(page.getByTestId(`tool-fingerprint-${id}`)).toHaveText(FP);
  await expect(page.getByTestId(`tool-add-${id}`)).toHaveCount(0);
  await page.getByTestId(`tool-trust-${id}`).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText(`Waiting for KOMPUTER-${tag}`);
  const second = await m.next();
  expect([second.kind, second.spec]).toEqual(["tool_connect", { tool: "orca", runtimes: ["claude-code"], approve: FP }]);
  expect((await m.steps(second.job_id, { done: 1, total: 2, current: "guard in Claude Code", notes: ["plugin axor installed"] })).status()).toBe(200);
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText("✓ plugin axor installed");
  // the computer says what it is now; the job, the level it left
  await m.beat([tool("orca", { level: "per_call", connected: ["entry", "guard"] }), tool("gnomish", { level: "contained" })]);
  await m.finish(second.job_id, { state: "done", result: { level: "per_call",
    steps: [{ what: "plugin axor installed", done: true }, { what: "guard in Claude Code", done: true }] } });
  await expect(page.getByTestId(`tool-steps-${id}-level`)).toHaveText("Now: every call checked");
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText("guard in Claude Code");
  await expect(page.getByTestId(`settings-tool-level-${id}`)).toHaveText("every call checked");
  await expect(page.getByTestId(`settings-tool-connected-${id}`)).toHaveText("connected: hands work to Axor, guard");
  await expect(page.getByTestId(`tool-connect-${id}`)).toHaveCount(0);

  await page.getByTestId(`tool-remove-${id}`).click();
  const third = await m.next();
  expect([third.kind, third.spec]).toEqual(["tool_disconnect", { tool: "orca" }]);
  await expect(page.getByTestId(`tool-remove-${id}`)).toHaveText("Removing…");
  await m.finish(third.job_id, { state: "failed", error: "exit 1", result: { why: "orca is running a worker", steps: [] } });
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText("It failed: orca is running a worker");
  await expect(page.getByTestId(`tool-remove-${id}`)).toHaveText("Remove");

  // Check again is the one it had
  await page.getByTestId(`tool-check-${id}`).click();
  const check = await m.next();
  expect([check.kind, check.spec]).toEqual(["tool_check", { tool: "orca" }]);
});

test("Settings and Tools: T3 Code is added with the agents it guards, and removed", async ({ page, request }) => {
  const tag = uniqueNode("t3").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  await m.beat([tool("t3code", { version: "0.1.17" })]);
  await coding(page);
  await goHash(page, "settings?tab=machines");
  const id = `${m.id}-t3code`;
  const row = page.getByTestId(`settings-tool-${id}`);
  await expect(row).toContainText("T3 Code");
  await expect(page.getByTestId(`settings-tool-version-${id}`)).toHaveText("0.1.17");
  await expect(page.getByTestId(`settings-tool-level-${id}`)).toHaveText("not guarded");
  await expect(page.getByTestId(`tool-connect-${id}`)).toHaveText("axor-wrap tools connect t3code");
  // which of its agents get the guard: both found, Claude Code only asked
  await expect(page.getByTestId(`tool-runtime-${id}-codex`)).toBeChecked();
  await page.getByTestId(`tool-runtime-${id}-codex`).uncheck();
  await page.getByTestId(`tool-add-${id}`).click();
  const add = await m.next();
  expect([add.kind, add.spec]).toEqual(["tool_connect", { tool: "t3code", runtimes: ["claude-code"] }]);
  expect((await m.steps(add.job_id, { done: 1, total: 4, current: "axor_work",
    notes: ["T3 Code: axor is one of its providers (a local ACP command), beside Claude and Codex"] })).status()).toBe(200);
  await expect(page.getByTestId(`tool-steps-${id}`)).toContainText("✓ T3 Code: axor is one of its providers");
  await m.beat([tool("t3code", { version: "0.1.17", level: "per_call", connected: ["entry", "guard"] })]);
  await m.finish(add.job_id, { state: "done", result: { level: "per_call", steps: [
    { what: "T3 Code: axor is one of its providers (a local ACP command), beside Claude and Codex", done: true },
    { what: "t3code · claude-code: passed", done: true }] } });
  await expect(page.getByTestId(`tool-steps-${id}-level`)).toHaveText("Now: every call checked");
  await expect(page.getByTestId(`settings-tool-connected-${id}`)).toHaveText("connected: hands work to Axor, guard");

  // the Tools tab: the same row, and Remove
  await goHash(page, "tools");
  await expect(page.getByTestId(`tool-${id}`)).toContainText("T3 Code");
  await expect(page.getByTestId(`tool-level-${id}`)).toHaveText("every call checked");
  await page.getByTestId(`tool-remove-${id}`).click();
  const off = await m.next();
  expect([off.kind, off.spec]).toEqual(["tool_disconnect", { tool: "t3code" }]);
});

test("Settings: Paseo, Vibe Kanban, Symphony, Gas Town and Claude Squad show with their names; Add guards their agents", async ({ page, request }) => {
  const tag = uniqueNode("five").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  const five = [["paseo", "Paseo"], ["vibekanban", "Vibe Kanban"], ["symphony", "Symphony"],
    ["gastown", "Gas Town"], ["claudesquad", "Claude Squad"]] as const;
  await m.beat(five.map(([name]) => tool(name, { version: "0.3.1" })));
  await coding(page);
  await goHash(page, "settings?tab=machines");
  for (const [name, words] of five) {
    const id = `${m.id}-${name}`;
    await expect(page.getByTestId(`settings-tool-${id}`)).toContainText(words);
    await expect(page.getByTestId(`tool-connect-${id}`)).toHaveText(`axor-wrap tools connect ${name}`);
  }
  // Symphony runs Codex only: there is nothing else to tick
  const sym = `${m.id}-symphony`;
  await expect(page.getByTestId(`tool-runtime-${sym}-codex`)).toBeChecked();
  await expect(page.getByTestId(`tool-runtime-${sym}-claude-code`)).toHaveCount(0);
  const paseo = `${m.id}-paseo`;
  await expect(page.getByTestId(`tool-runtime-${paseo}-claude-code`)).toBeChecked();
  await page.getByTestId(`tool-add-${paseo}`).click();
  const add = await m.next();
  expect([add.kind, add.spec]).toEqual(["tool_connect", { tool: "paseo", runtimes: ["claude-code", "codex"] }]);
  await m.finish(add.job_id, { state: "done", result: { level: "per_call", steps: [
    { what: "paseo · claude-code: passed", done: true }] } });
  await expect(page.getByTestId(`tool-steps-${paseo}-level`)).toHaveText("Now: every call checked");
  await page.getByTestId(`tool-add-${sym}`).click();
  const sj = await m.next();
  expect([sj.kind, sj.spec]).toEqual(["tool_connect", { tool: "symphony", runtimes: ["codex"] }]);
});

test("Settings: Symphony on a Windows computer says it does not run there, and has no Add", async ({ page, request }) => {
  const tag = uniqueNode("symw").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  await m.beat([tool("symphony")], { platform: "windows" });
  await coding(page);
  await goHash(page, "settings?tab=machines");
  const id = `${m.id}-symphony`;
  await expect(page.getByTestId(`tool-windows-${id}`)).toHaveText("Symphony does not run on Windows.");
  await expect(page.getByTestId(`tool-add-${id}`)).toHaveCount(0);
});

test("Settings: Gnomish takes its image and whether its project file changes; Legion needs its words read", async ({ page, request }) => {
  const tag = uniqueNode("gl").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  await m.beat([tool("gnomish", { level: "contained" }), tool("legion", { level: "result" })]);
  await coding(page);
  await goHash(page, "settings?tab=machines");
  const g = `${m.id}-gnomish`, l = `${m.id}-legion`;
  await expect(page.getByTestId(`tool-image-${g}`)).toHaveAttribute("placeholder", "image: the project's");
  await expect(page.getByTestId(`tool-runtime-${g}-codex`)).toHaveCount(0);
  await page.getByTestId(`tool-image-${g}`).fill("Not An Image");
  await expect(page.getByTestId(`tool-add-${g}`)).toBeDisabled();
  await page.getByTestId(`tool-image-${g}`).fill("ghcr.io/acme/box:1.2");
  await page.getByTestId(`tool-write-${g}`).check();
  await page.getByTestId(`tool-add-${g}`).click();
  const gj = await m.next();
  expect([gj.kind, gj.spec]).toEqual(["tool_connect", { tool: "gnomish", image: "ghcr.io/acme/box:1.2", write: true }]);
  await m.finish(gj.job_id, { state: "done", result: { level: "per_call_in_box", steps: [
    { what: "image axor-gnomish:0.7 built", done: true }, { what: "project file changed, a copy kept", done: true }] } });
  await expect(page.getByTestId(`tool-steps-${g}-level`)).toHaveText("Now: calls checked in its box");

  await expect(page.getByTestId(`tool-legion-words-${l}`)).toHaveText(
    "Legion runs on API keys, not your subscription. The task and the repository's files go to your Hugging Face dataset. It has no licence, and it changes without warning.");
  await expect(page.getByTestId(`tool-add-${l}`)).toBeDisabled();
  await page.getByTestId(`tool-read-${l}`).check();
  await page.getByTestId(`tool-add-${l}`).click();
  const lj = await m.next();
  expect([lj.kind, lj.spec]).toEqual(["tool_connect", { tool: "legion", read_words: true }]);
});

test("Settings: another tool is a command engine signed into a repository's factory; MCP and ACP lines copy", async ({ page, context, request }) => {
  const slug = uniqueNode("eng").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const repo = `acme/${slug}`;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await coding(page);
  const factory = (r: string) => ({ repo: r, check: "pytest -q", error: "",
    settings: { mode: "tree", at_once: 3, engines: { gnomish: { on: true } } } });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m1", host: "laptop", repo_label: "",
    agents: ["claude-code"], last_seen: "", online: true, yours: true, jobs: [],
    repos: [{ path: "/home/ada/other", label: "other", skills: [], factory: factory("acme/other") },
            { path: `/home/ada/${slug}`, label: slug, skills: [], factory: factory(repo) }] }] } }));
  await page.route("**/v1/tools", (r) => r.fulfill({ json: { machines: [], known: ["orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad", "gnomish", "legion"], levels: [] } }));
  await goHash(page, "settings?tab=machines");
  await expect(page.getByTestId("your-tools-none")).toBeVisible();
  const other = page.getByTestId("other-tool");
  await page.getByTestId("other-tool-name").fill("My Agent");
  await page.getByTestId("other-tool-command").fill("./bin/agent --fast");
  await expect(other).toContainText("a name: a-z, 0-9, - and _");
  await expect(page.getByTestId("other-tool-add")).toBeDisabled();
  await page.getByTestId("other-tool-name").fill("gnomish");
  await expect(page.getByTestId("other-tool-add")).toBeDisabled();
  await page.getByTestId("other-tool-name").fill("my-agent");
  await expect(other).toContainText("pick a repository");
  await page.getByTestId("other-tool-repo").selectOption(`/home/ada/${slug}`);
  await page.getByTestId("other-tool-add").click();
  await expect(page.getByTestId("other-tool-sent")).toContainText(`axor-wrap keys sign factory-acme-${slug}`);
  const [asked] = (await (await request.get(`${BACKEND}/v1/swarms/factory-acme-${slug}`)).json()).requests.slice(-1);
  expect(asked).toMatchObject({ kind: "factory", on: true, repo, checkout: `/home/ada/${slug}`, check: "pytest -q" });
  // the rest of its settings as they were signed; the engine beside Gnomish
  expect(asked.settings).toMatchObject({ mode: "tree", at_once: 3, label: "axor:ready" });
  expect(asked.settings.engines).toEqual({ gnomish: { on: true }, "my-agent": { on: true, command: "./bin/agent --fast" } });

  await expect(page.getByTestId("other-tool-mcp")).toHaveText("axor-wrap work mcp");
  await expect(page.getByTestId("other-tool-acp")).toHaveText("axor-wrap work acp");
  await page.getByTestId("other-tool-copy-mcp").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("axor-wrap work mcp");
  await page.getByTestId("other-tool-copy-acp").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("axor-wrap work acp");
});

test("Settings: a repository with no factory yet is told to turn one on", async ({ page }) => {
  await coding(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await page.route("**/v1/tools", (r) => r.fulfill({ json: { machines: [], known: ["orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad", "gnomish", "legion"], levels: [] } }));
  await goHash(page, "settings?tab=machines");
  await expect(page.getByTestId("other-tool-no-factory")).toHaveText("Turn on a factory for a repository first.");
  await expect(page.getByTestId("other-tool-mcp")).toBeVisible();
});

test("Tools: the same Add and Remove, the command as a small fallback line", async ({ page, request }) => {
  const tag = uniqueNode("tab").replace(/[^a-z0-9]/g, "").slice(-14);
  const m = computer(request, tag);
  await m.beat([tool("bb"), tool("orca", { level: "per_call", connected: ["entry", "guard"] })]);
  await coding(page);
  await goHash(page, "tools");
  const b = `${m.id}-bb`, o = `${m.id}-orca`;
  await expect(page.getByTestId(`tools-machine-${m.id}`)).toContainText(`KOMPUTER-${tag}`);
  await expect(page.getByTestId(`tool-m-${tag}-bb`)).toContainText("or in a terminal there: axor-wrap tools connect bb");
  await expect(page.getByTestId(`tool-remove-${o}`)).toBeVisible();
  await expect(page.getByTestId(`tool-add-${o}`)).toHaveCount(0);
  await expect(page.getByTestId(`tool-runtime-${b}-codex`)).toBeChecked();
  await page.getByTestId(`tool-add-${b}`).click();
  const job = await m.next();
  expect([job.kind, job.spec]).toEqual(["tool_connect", { tool: "bb", runtimes: ["claude-code", "codex"] }]);
  // one agent guarded while another is there: not guarded, and why
  await m.finish(job.job_id, { state: "done", result: { level: "none", steps: [{ what: "ACP agent axor added", done: true }],
    why: "Codex is here and not guarded" } });
  await expect(page.getByTestId(`tool-steps-${b}`)).toContainText("ACP agent axor added");
  await expect(page.getByTestId(`tool-steps-${b}-level`)).toHaveText("Now: not guarded");
  await expect(page.getByTestId(`tool-steps-${b}-why`)).toHaveText("Codex is here and not guarded");
  await page.getByTestId(`tool-remove-${o}`).click();
  const off = await m.next();
  expect([off.kind, off.spec]).toEqual(["tool_disconnect", { tool: "orca" }]);
  // a computer whose axor-wrap does not add from here: the command only
  await m.beat([tool("bb")], { jobs: ["tool_check"] });
  await page.reload();
  await expect(page.getByTestId(`tool-m-${tag}-bb`)).toContainText("Update axor-wrap there to add it from here.");
  await expect(page.getByTestId(`tool-add-${b}`)).toHaveCount(0);
});
