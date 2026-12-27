// The pair's chat against the real plane: pictures, history, names.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, setConnection } from "./helpers";

const ID = Date.now().toString(16).slice(-8);
const NODE = `claude-code-KOMPUTER-WSL-${ID}`;
const line = (seq: number, kind: string, payload: object) => ({
  schema_version: "1.0", seq, node_id: NODE, kind, ts: new Date(Date.now() - 600_000 + seq * 1000).toISOString(),
  causal_root: null, gate: null, verdict: null, payload });

test("a picture goes with a note; what was said is there under the heartbeats, and earlier on asking", async ({ page, request }) => {
  await request.post(`${BACKEND}/v1/plane/${NODE}/profile`, { data: {
    kind: "coding", agent: "claude-code", developer: "dev-ada" } });
  await request.post(`${BACKEND}/v1/plane/${NODE}/title`, { data: { title: "fix the login" } });
  const sub = `${NODE}.subagent-abc123`;
  await request.post(`${BACKEND}/v1/plane/${sub}/profile`, { data: {
    kind: "coding", agent: "claude-code", developer: "dev-ada", parent: NODE } });
  const said = Array.from({ length: 230 }, (_, i) => line(i, "intent", { role: "assistant", text: `said ${i}.` }));
  const beats = Array.from({ length: 250 }, (_, i) => line(230 + i, "heartbeat",
    { applied_version: 0, level: "NORMAL", budget_remaining: null }));
  const sent = await request.post(`${BACKEND}/v1/plane/${NODE}/telemetry`, { data: { run_id: `${NODE}-r`, events: [...said, ...beats] } });
  expect(sent.ok()).toBe(true);
  const { token } = await (await request.post(`${BACKEND}/v1/pair`, { data: { node_id: NODE } })).json();

  await setConnection(page, { mode: "adapter" });
  await page.setViewportSize({ width: 390, height: 844 });
  await goHash(page, "pair");
  await expect(page.getByTestId("pair-open")).toContainText("fix the login · KOMPUTER (WSL)");
  await expect(page.getByTestId("pair-home")).not.toContainText(ID);

  await goHash(page, `pair/${token}`);
  const feed = page.getByTestId("pair-feed");
  await expect(feed).toContainText("said 229.");
  await expect(feed).not.toContainText("said 29.");
  await expect.poll(() => feed.evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)).toBeLessThan(60);
  await page.getByTestId("pair-earlier").click();
  await expect(feed).toContainText("said 0.");
  await expect(page.getByTestId("pair-earlier")).toHaveCount(0);
  // the place read stays: not thrown to the end
  expect(await feed.evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)).toBeGreaterThan(500);

  // typed and not sent: there after a reload, gone once sent (below)
  const note = page.getByLabel("note to the agent");
  await note.fill("look at this");
  await page.reload();
  await expect(note).toHaveValue("look at this");

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.getByTestId("pair-picture-input").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: png });
  await expect(page.getByTestId("pair-picture")).toHaveCount(1);
  await page.getByTestId("pair-send").click();
  await expect(page.getByTestId("pair-note-image")).toHaveJSProperty("naturalWidth", 1);
  await expect(page.getByTestId("pair-picture")).toHaveCount(0);
  // one's own note is in view, wherever the history was read
  await expect.poll(() => feed.evaluate((b) => b.scrollHeight - b.scrollTop - b.clientHeight)).toBeLessThan(60);
  const { notes } = await (await request.get(`${BACKEND}/v1/coding/notes/${NODE}`)).json();
  expect(notes[0].images).toHaveLength(1);
  expect(notes[0].text).toBe("look at this");
  await expect(note).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("axor-drafts"))).toBe("{}");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "test-results/pair-chat.png" });
  await request.delete(`${BACKEND}/v1/pair/${token}`);
});

test("a session that once reported under another machine's name is paired on the one it reports as now", async ({ page }) => {
  // Windows and its WSL had one name once: the old record is silent since
  const [old, live] = ["claude-code-KOMPUTER-e3c2e44f", "claude-code-KOMPUTER-WSL-e3c2e44f"];
  const node = (node_id: string, ago: number) => ({
    node_id, example: false, example_hidden: false, facts: [], reputation: null, probe: null, desired: null,
    profile: { kind: "coding", agent: "claude-code", developer: "dev-1" },
    reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: new Date(Date.now() - ago).toISOString() } });
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [node(old, 7 * 86_400_000), node(live, 1000)] }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [{
    machine_id: "m-1", host: "KOMPUTER (WSL)", online: true, last_seen: new Date().toISOString(), terminals: ["tmux"],
    sealed: false, devices: [], sessions: [{ id: "claude-code:s1", agent: "claude-code",
      session_id: "e3c2e44f-1111-2222-3333-444455556666", cwd: "/home/ada/api", title: "api", status: "done", profile: "default",
      profile_color: null, controllable: true, terminal: "tmux", topic: "fix the login", updated: new Date().toISOString() }] }] } }));
  await goHash(page, "pair");
  await expect(page.getByTestId(`pair-session-${live}`)).toContainText("fix the login");
  await expect(page.getByTestId(`pair-session-${old}`)).toHaveCount(0);
});

test("on a phone every session's row has its words on the left and the button on the right", async ({ page }) => {
  const topics = ["Fix login", "Improvements of the repository and its infrastructure", "CDK-SYNC.md from runbook-ss-api-2026-11"];
  const short = ["a1b2c3d1", "a1b2c3d2", "a1b2c3d3"];
  const ids = short.map((s) => `claude-code-KOMPUTER-WSL-${s}`);
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: ids.map((node_id) => ({
    node_id, example: false, example_hidden: false, facts: [], reputation: null, probe: null, desired: null,
    profile: { kind: "coding", agent: "claude-code", developer: "dev-1" },
    reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: new Date().toISOString() } })) }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [{
    machine_id: "m-1", host: "KOMPUTER (WSL)", online: true, last_seen: new Date().toISOString(), terminals: ["tmux"],
    sealed: false, devices: [], sessions: short.map((s, i) => ({ id: `claude-code:s${i}`, agent: "claude-code",
      session_id: `${s}-1111-2222-3333-444455556666`, cwd: "/home/ada/agent-workflow", title: "agent-workflow", status: "done",
      profile: "default", profile_color: null, controllable: true, terminal: "tmux", topic: topics[i],
      updated: new Date().toISOString() })) }] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await goHash(page, "pair");
  for (const [i, id] of ids.entries()) await expect(page.getByTestId(`pair-session-${id}`)).toContainText(topics[i]);
  const rights: number[] = [];
  for (const id of ids) {
    const row = (await page.getByTestId(`pair-session-${id}`).boundingBox())!;
    const words = (await page.getByTestId(`pair-activity-${id}`).boundingBox())!;
    const button = (await page.getByTestId(`pair-start-${id}`).boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(words.x + words.width);
    expect(Math.abs(button.y + button.height / 2 - row.y - row.height / 2)).toBeLessThan(3);
    rights.push(Math.round(button.x + button.width));
  }
  expect(new Set(rights).size).toBe(1);
  if (process.env.SHOT) {
    await page.getByTestId(`pair-session-${ids[1]}`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT}/pair-rows.png` });
  }
});
