// Agents and Sessions as one: a coding session's subagents filled its row with
// "N subagents" of "subagent finished 4 Dec 20:47"; a session's row opened a
// panel beside the chat it already had; and its Stop, calls limit and what it
// did were only on that panel. Now a subagent is a row only while it needs the
// person or carries a flag of its own; a session's row opens its chat (sealed
// frames here, as a paired laptop sends them); and the chat's "⋯" holds Stop,
// the calls limit and the way to the agent's page.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { answerAsk, goHash, setConnection } from "./helpers";

const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../test-vectors/remote-e2e-v1.json"), "utf8"));
const M = v.machine_id as string;
const DEV = v.device_id as string;
const subtle = globalThis.crypto.subtle;
const pairKey = () => subtle.importKey("raw", Buffer.from(v.pair_key, "base64url"), "AES-GCM", false, ["encrypt", "decrypt"]);
let counter = 1742870000000000;

/** A feed frame the laptop seals for this device (h2d), as remote-e2e.spec.ts does. */
async function sealed(inner: unknown, n = ++counter) {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128,
    additionalData: new TextEncoder().encode(`axor-remote-v1|h2d|${M}|${DEV}|${n}`) },
  await pairKey(), new TextEncoder().encode(JSON.stringify(inner)));
  return { type: "sealed", to: DEV, n, nonce: Buffer.from(nonce).toString("base64url"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64url") };
}

/** This browser's device and its pair key for the vector machine (remoteCrypto.ts's store). */
async function storeKeys(page: Page) {
  await page.goto("/offline.html");
  await page.evaluate(async ({ machineId, deviceId, hostPub, raw }) => {
    const bytes = Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    await new Promise<void>((done, fail) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onerror = () => fail(req.error);
      req.onsuccess = () => {
        const t = req.result.transaction("keys", "readwrite");
        t.objectStore("keys").put({ id: deviceId }, "device");
        t.objectStore("keys").put({ machineId, deviceId, hostPub, key, created: Date.now() - 3_600_000, confirmed: true },
          `machine:${machineId}`);
        t.oncomplete = () => { req.result.close(); done(); };
        t.onerror = () => fail(t.error);
      };
    });
  }, { machineId: M, deviceId: DEV, hostPub: v.host_pub, raw: v.pair_key });
}

const now = () => new Date().toISOString();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const SESSION_ID = "e3c2e44f-1111-2222-3333-444455556666";
const NODE = "claude-code-KOMPUTER-e3c2e44f";          // the laptop's session, on this browser
const NO_CHAT = "codex-KOMPUTER-041c3686";             // a session this browser has no chat for
const PROD = "refund-copilot";
const SUB_DONE = Array.from({ length: 44 }, (_, i) => `${NODE}.subagent-${String(i).padStart(8, "0")}`);
const SUB_ASKS = `${NODE}.Explore-asks0001`;
const SUB_FLAG = `${NODE}.general-flag0001`;
const SESSION = {
  id: "claude-code:s1", agent: "claude-code", session_id: SESSION_ID, cwd: "/home/ada/api", title: "api",
  status: "working", profile: "default", profile_color: null, controllable: true, last_tool: "Bash", terminal: "tmux",
  topic: "fix the flaky test", updated: now() };
const node = (id: string, extra: object = {}, beat = 2000) => ({
  node_id: id, example: false, example_hidden: false, facts: [], reputation: null, probe: null,
  desired: { version: 1, state: {} },
  profile: { kind: "coding", agent: id.startsWith("codex") ? "codex" : "claude-code", developer: "dev-1" },
  reported: { applied_version: 1, level: "NORMAL", budget_remaining: null, updated_ts: ago(beat) }, ...extra });

interface Plane { nodes: ReturnType<typeof node>[]; feed: unknown[]; commands: { node: string; body: any }[]; sent: any[] }

async function plane(page: Page, opts: { sealed?: boolean; flagged?: boolean } = {}): Promise<Plane> {
  const p: Plane = {
    nodes: [node(NODE, { profile: { kind: "coding", agent: "claude-code", developer: "dev-1", title: "fix the flaky test" } }),
      node(NO_CHAT),
      ...[...SUB_DONE, SUB_ASKS, SUB_FLAG].map((id) => node(id, { profile: { kind: "coding", agent: "claude-code",
        developer: "dev-1", parent: NODE } }, 60 * 60_000)),
      node(PROD, { profile: { kind: "agent", agent: "langchain", developer: "", title: "Refund copilot" } })],
    feed: [], commands: [], sent: [] };
  await setConnection(page, { mode: "adapter" });
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [{
    machine_id: M, host: "KOMPUTER", online: true, last_seen: now(), terminals: ["tmux"],
    sealed: !!opts.sealed, devices: opts.sealed ? [{ id: DEV, label: "phone", rights: "control", allow_spawn: false }] : [],
    sessions: opts.sealed ? [] : [SESSION] }] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const ref = ++seq;
    p.sent.push(body.command ?? body);
    // the laptop typed it: its result
    p.feed.push({ type: "result", ref, ok: true, error: null });
    return r.fulfill({ json: { seq: ref } });
  });
  await page.route("**/v1/plane/*/runs", (r) => r.fulfill({ json: { runs: [{ run_id: "r-7", scenario: null,
    started_ts: now(), last_ts: now(), active: false, tool_calls: 3, tools: ["Bash"], tainted_refs: [],
    denied: 0, evidence: [], probe: null, intervened: false }] } }));
  await page.route("**/v1/remote/feed*", async (r) => {
    if (!p.feed.length) await new Promise((ok) => setTimeout(ok, 300));
    const items = p.feed.splice(0).map((frame) => ({ seq: ++seq, machine_id: M, frame }));
    return r.fulfill({ json: { items, next: seq } }).catch(() => undefined);
  });
  await page.route(`**/v1/remote/hosts/${M}/sessions/*`, (r) => r.fulfill({ json: {
    session: SESSION, events: [], screen: null } }));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: p.nodes }));
  await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: { since: now(),
    totals: { runs: 1, calls: 30, tainted: 0, denied: 0, lies: 0, active: 0 },
    nodes: p.nodes.map((n) => ({ node_id: n.node_id, active_run: null, current_tool: null, last_ts: null, runs: 1,
      calls: n.node_id === NODE ? 30 : 0, tainted: 0, denied: 0, lies: 0 })) } }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  const refused = (id: string, k: number) => ({ id: `refused:${id}:${k}`, kind: "refused", ts: now(), node_id: id,
    run_id: "r-1", seq: k, what: "ran a command built from outside text", detail: "", count: 1, status: "new" });
  await page.route("**/v1/incidents**", (r) => r.fulfill({ json: {
    items: [refused(SUB_FLAG, 1), ...(opts.flagged ? [refused(NODE, 2), refused(NODE, 3)] : [])],
    new: { made_up: 0, dangerous: 0, would_refuse: 0, refused: 1 }, needs_a_look: 1 } }));
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    asks: [], held_messages: [], pair_requests: [], incidents: { new: 0, items: [] }, observed: [],
    operator_keys: [], nodes: { [SUB_ASKS]: 1 }, total: 1 } }));
  await page.route("**/v1/coding/brake", (r) => r.fulfill({ json: { on: false } }));
  await page.route("**/v1/plane/*/command", async (r) => {
    const id = decodeURIComponent(r.request().url().split("/v1/plane/")[1].split("/")[0]);
    const body = JSON.parse(r.request().postData() ?? "{}");
    p.commands.push({ node: id, body });
    const n = p.nodes.find((x) => x.node_id === id)!;
    n.desired = { version: body.version, state: { ...n.desired.state, ...body.state } };
    return r.fulfill({ json: { node_id: id, version: body.version, state: n.desired.state } });
  });
  return p;
}

test.describe("Agents: a session's subagents", () => {
  test("a subagent is a row only while it needs you or carries a flag; the finished ones are no rows", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    await expect(page.getByTestId(`agent-row-${NODE}`)).toBeVisible();
    // no fold of 44 finished ones
    await expect(page.getByTestId(`subagents-toggle-${NODE}`)).toHaveCount(0);
    await expect(page.getByText(/\d+ subagents/)).toHaveCount(0);
    for (const id of SUB_DONE.slice(0, 3)) await expect(page.getByTestId(`subagent-row-${id}`)).toHaveCount(0);
    await expect(page.locator('[data-testid^="subagent-row-"]')).toHaveCount(2);
    // the one that asks, and the one refused, each under its session
    await expect(page.getByTestId(`subagent-row-${SUB_ASKS}`)).toContainText("Explore subagent");
    await expect(page.getByTestId(`subagent-row-${SUB_FLAG}`)).toContainText("ran a command built from outside text");
    // its panel leads back to the session
    await page.getByTestId(`subagent-row-${SUB_FLAG}`).click();
    await expect(page.getByTestId("agent-panel-parent")).toContainText("subagent of “fix the flaky test”");
  });

  test("the session's own agent page says how many subagents it started, as plain text", async ({ page }) => {
    await plane(page);
    await goHash(page, `govern/${NODE}`);
    await expect(page.getByTestId("agent-panel-subagents")).toHaveText("46 subagents");
    await expect(page.getByTestId("agent-panel-subagents").locator("button")).toHaveCount(0);
  });
});

test.describe("Agents: a coding session's row opens its chat", () => {
  test("a session this browser has (sealed frames) opens in Sessions; its flag still opens the details", async ({ page }) => {
    await storeKeys(page);
    const p = await plane(page, { sealed: true, flagged: true });
    await goHash(page, "govern");
    await expect(page.getByTestId(`agent-row-${NODE}`)).toBeVisible();
    p.feed.push(await sealed({ type: "sessions", sessions: [SESSION], terminals: ["tmux"] }));
    // the laptop's own topic, from the sealed frame: the session is known here now
    await expect(page.getByTestId(`agent-where-${NODE}`)).toContainText("api");
    // the red flag goes where it goes: the details
    await page.getByTestId(`agent-look-${NODE}`).click();
    await expect(page).toHaveURL(new RegExp(`#/evidence\\?agent=${NODE}$`));
    await goHash(page, "govern");
    p.feed.push(await sealed({ type: "sessions", sessions: [SESSION], terminals: ["tmux"] }));
    await expect(page.getByTestId(`agent-where-${NODE}`)).toContainText("api");
    await page.getByTestId(`agent-name-${NODE}`).click();
    await expect(page).toHaveURL(new RegExp(`#/sessions/${M}/${encodeURIComponent(SESSION.id)}$`));
    await expect(page.getByTestId("session-view")).toBeVisible();
  });

  test("a session with no chat here, and a production agent, keep their agent page", async ({ page }) => {
    await plane(page);
    await goHash(page, "govern");
    await page.getByTestId(`agent-row-${NO_CHAT}`).click();
    await expect(page).toHaveURL(/#\/govern$/);
    await expect(page.getByTestId("agent-panel-name")).toHaveText("“Codex session”");
    await page.getByTestId(`agent-row-${PROD}`).click();
    await expect(page.getByTestId("agent-panel-name")).toHaveText("“Refund copilot”");
  });
});

test.describe("Sessions: the session's ⋯", () => {
  const open = (page: Page) => goHash(page, `sessions/${M}/${encodeURIComponent(SESSION.id)}`);

  test("on a phone the menu opens inside the screen, its right edge at the button's", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await plane(page);
    await open(page);
    await page.getByTestId("session-more").click();
    const menu = await page.getByTestId("session-more-menu").boundingBox();
    expect(menu!.x).toBeGreaterThanOrEqual(0);
    expect(menu!.x + menu!.width).toBeLessThanOrEqual(390);
    await expect(page.getByTestId("session-end")).toBeInViewport({ ratio: 1 });
  });

  test("Share with a teammate pairs this session, here — then its pair page; a pair open on it already is where it goes", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await plane(page);
    let pairs: unknown[] = [];
    const opened: Record<string, unknown>[] = [];
    await page.route("**/v1/pair", async (r) => {
      if (r.request().method() === "POST") {
        opened.push(r.request().postDataJSON());
        pairs = [{ token: "tok-share-1", node_id: NODE, created_by: "ada@acme.io", created_ts: "2026-12-15T10:00:00Z",
          expires_ts: "2026-12-15T18:00:00Z", outside: false, guests: [], invited: [], title: "api", yours: true }];
        return r.fulfill({ json: { token: "tok-share-1", node_id: NODE, outside: false, expires_ts: "2026-12-15T18:00:00Z" } });
      }
      return r.fulfill({ json: { pairs } });
    });
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-share")).toHaveText(/Share with a teammate/);
    await page.getByTestId("session-share").click();
    // no detour through the Pair page's list: the choice is made here
    await expect(page.getByTestId("share-session")).toBeInViewport({ ratio: 1 });
    await expect(page).not.toHaveURL(/#\/pair/);
    await page.getByTestId("share-start").click();
    await expect(page).toHaveURL(/#\/pair\/tok-share-1$/);
    expect(opened).toEqual([{ node_id: NODE, outside: false, invite: [] }]);
    // back on the session: its pair is open, and ⋯ goes there
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-share")).toHaveText(/Open its pair/);
    await page.getByTestId("session-share").click();
    await expect(page).toHaveURL(/#\/pair\/tok-share-1$/);
    expect(opened).toHaveLength(1);
  });

  test("Interrupt types Esc into its terminal; End asks, then Esc and /exit — no kill switch here", async ({ page }) => {
    const p = await plane(page);
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-stop")).toHaveCount(0);
    await page.getByTestId("session-interrupt").click();
    await expect.poll(() => p.sent.length).toBe(1);
    expect(p.sent[0]).toMatchObject({ type: "keys", session: SESSION.id, keys: ["esc"] });
    await expect(page.getByTestId("session-more-menu")).toHaveCount(0);
    await page.getByTestId("session-more").click();
    await page.getByTestId("session-end").click();
    const title = (await page.getByTestId("session-title").innerText()).trim();
    await expect(page.getByTestId("ask")).toContainText(`End “${title}”?`);
    await expect(page.getByTestId("ask")).toContainText("Resume starts it again");
    await answerAsk(page);
    await expect.poll(() => p.sent.length).toBe(3);
    expect(p.sent[1]).toMatchObject({ type: "keys", keys: ["esc"] });
    expect(p.sent[2]).toMatchObject({ type: "text", session: SESSION.id, text: "/exit", submit: true });
    expect(p.commands).toHaveLength(0);           // nothing sent to the plane's kill switch
  });

  test("a calls limit is chosen, not typed: N more calls from where it is; then lowered or removed", async ({ page }) => {
    const p = await plane(page);
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-cap")).toHaveText("calls limit: none");
    await expect(page.getByTestId("session-more-menu").locator("input")).toHaveCount(0);
    await page.getByTestId("session-cap-100").click();
    await answerAsk(page);
    await expect.poll(() => p.commands.length).toBe(1);
    // 30 calls so far + 100 more
    expect(p.commands[0]).toMatchObject({ node: NODE, body: { state: { budget_cap_calls: 130 } } });
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-cap")).toHaveText("calls limit: 130 · 100 left");
    // while it runs a cap can only be lowered: no 500
    await expect(page.getByTestId("session-cap-500")).toHaveCount(0);
    await page.getByTestId("session-cap-20").click();
    await expect.poll(() => p.commands.length).toBe(2);
    expect(p.commands[1].body.state).toMatchObject({ budget_cap_calls: 50 });
    await page.getByTestId("session-more").click();
    await page.getByTestId("session-cap-remove").click();
    await expect.poll(() => p.commands.length).toBe(3);
    expect(p.commands[2].body.state).toMatchObject({ budget_cap_calls: null });
  });

  test("Activity, beside Terminal, says what needs a look and its runs — no trip to Agents", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await plane(page, { flagged: true });
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-what-it-did")).toHaveCount(0);
    await page.getByTestId("session-more").click();
    await page.getByTestId("session-activity-tab").click();
    await expect(page.getByTestId("agent-needs-a-look")).toContainText("ran a command built from outside text");
    await expect(page.getByTestId("node-runs")).toContainText("1 recent");
    await expect(page).toHaveURL(new RegExp(`#/sessions/`));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("while Activity's runs load it shows a spinner, not a bare word", async ({ page }) => {
    await plane(page);
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    await page.route("**/v1/plane/*/runs", async (r) => { await held; await r.fallback(); });
    await open(page);
    await page.getByTestId("session-activity-tab").click();
    await expect(page.getByTestId("loading")).toContainText("Loading runs");
    release();
    await expect(page.getByTestId("loading")).toHaveCount(0);
    await expect(page.getByTestId("node-runs")).toContainText("Runs · 1 recent");
  });

  test("a viewer gets no calls limit; with no node the menu keeps what the laptop does", async ({ page }) => {
    const p = await plane(page);
    await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
      auth_enabled: true, authenticated: true, scopes: ["read"] } }));
    await open(page);
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-end")).toBeVisible();
    await expect(page.getByTestId("session-cap")).toHaveCount(0);
    p.nodes.splice(0, p.nodes.length);
    await page.reload();
    await expect(page.getByTestId("session-view")).toBeVisible();
    await page.getByTestId("session-more").click();
    await expect(page.getByTestId("session-end")).toBeVisible();
    await expect(page.getByTestId("session-cap")).toHaveCount(0);
  });
});
