// A session that finished its task, on a phone (390px): the laptop's session
// list says `done` and when it last `finished` (axor-wrap host). The Inbox lists
// it under Finished — to look at, not waiting — until its chat is opened here;
// the chat ends with a quiet "✓ Done" while its turn is over.
//
// The plane's /v1/remote/* routes are answered by page.route; the laptop's
// frames are sealed here with the vectors' pair key (test-vectors/remote-e2e-v1.json),
// as prompt-card.spec.ts does.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../test-vectors/remote-e2e-v1.json"), "utf8"));
const M = v.machine_id as string;
const DEV = v.device_id as string;

const subtle = globalThis.crypto.subtle;
const pairKey = () => subtle.importKey("raw", Buffer.from(v.pair_key, "base64url"), "AES-GCM", false, ["encrypt", "decrypt"]);
const aad = (dir: string, n: number) => new TextEncoder().encode(`axor-remote-v1|${dir}|${M}|${DEV}|${n}`);
let counter = 1842870000000000;

async function sealed(inner: unknown, n = ++counter) {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad("h2d", n), tagLength: 128 },
    await pairKey(), new TextEncoder().encode(JSON.stringify(inner)));
  return { type: "sealed", to: DEV, n, nonce: Buffer.from(nonce).toString("base64url"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64url") };
}

async function opened(body: { from: string; n: number; nonce: string; ct: string }) {
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(body.nonce, "base64url"),
    additionalData: aad("d2h", body.n), tagLength: 128 }, await pairKey(), Buffer.from(body.ct, "base64url"));
  return JSON.parse(new TextDecoder().decode(pt));
}

interface Plane { feed: unknown[]; seen: Record<string, string>; sent: { type: string; [k: string]: unknown }[] }

async function mockPlane(page: Page): Promise<Plane> {
  const plane: Plane = { feed: [], seen: {}, sent: [] };
  const host = { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(), terminals: ["wezterm"],
    sealed: true, devices: [{ id: DEV, label: "phone", rights: "control", allow_spawn: false }], sessions: [], seen: plane.seen };
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [host] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    plane.sent.push(JSON.parse(r.request().postData()!));
    return r.fulfill({ json: { seq: ++seq } });
  });
  await page.route("**/v1/remote/hosts/*/seen", (r) => {
    const { session, finished } = r.request().postDataJSON() as { session: string; finished: string };
    plane.seen[session] = finished;
    return r.fulfill({ json: { ok: true } });
  });
  await page.route("**/v1/remote/feed*", async (r) => {
    if (!plane.feed.length) await new Promise((ok) => setTimeout(ok, 300));
    const items = plane.feed.splice(0).map((frame) => ({ seq: ++seq, machine_id: M, frame }));
    return r.fulfill({ json: { items, next: seq } }).catch(() => undefined);
  });
  return plane;
}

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

async function sentOf(plane: Plane, type: string, from = 0) {
  const out = [];
  for (const b of plane.sent.slice(from)) {
    const c = await opened(b as never);
    if (c.type === type) out.push(c);
  }
  return out;
}

async function waitFor(plane: Plane, type: string, from = 0) {
  await expect.poll(async () => (await sentOf(plane, type, from)).length).toBeGreaterThan(0);
  return (await sentOf(plane, type, from))[0];
}

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const session = (id: string, title: string, status: string, finished = "") => ({
  id, agent: "claude-code", session_id: id, cwd: `/home/me/${title}`, title, status, profile: "personal",
  profile_color: "#7FA8CC", controllable: true, last_tool: "", terminal: "wezterm", topic: "",
  started: ago(30), updated: finished || ago(1), finished });

test.describe("a session that finished its task", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the Inbox lists it under Finished, not as waiting, until its chat is opened", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/inbox");
    await waitFor(plane, "sync");
    const done = session("s1", "api", "done", ago(2));
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: [
      done,
      session("s2", "web", "working"),
      session("s3", "docs", "done"),               // started, never finished a task
    ] }));

    const finished = page.getByTestId("inbox-finished");
    await expect(finished.locator('[data-testid^="inbox-finished-s"]:not([data-testid*="seen"])')).toHaveCount(1);
    await expect(page.getByTestId("inbox-finished-s1")).toContainText("api");
    await expect(page.getByTestId("inbox-finished-s1")).toContainText("2 min ago");
    await expect(page.getByTestId("inbox-to-look")).toBeVisible();
    await expect(page.getByTestId("inbox-waiting")).toHaveCount(0);       // nobody waits on it
    await expect(page.getByTestId("needs-you-count")).toHaveCount(0);
    // yet the tab says there is something: a quiet number (the plane's incidents count in it too)
    await expect(page.getByTestId("bar-badge-inbox")).toHaveText(/^[1-9]/);
    await expect(page.getByTestId("bar-badge-inbox")).toHaveAttribute("data-quiet", "true");

    await page.getByTestId("inbox-finished-s1").click();
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await page.goto("/#/inbox");
    await expect(page.getByTestId("inbox")).toBeVisible();
    await expect(page.getByTestId("inbox-finished")).toHaveCount(0);

    // it worked again and finished again: back under Finished
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
      sessions: [{ ...done, finished: ago(0), updated: ago(0) }] }));
    await expect(page.getByTestId("inbox-finished-s1")).toBeVisible();
    // and after a reload too: the plane keeps what was opened
    const before = plane.sent.length;
    await page.reload();
    await waitFor(plane, "sync", before);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: [done] }));
    await expect(page.getByTestId("inbox-finished")).toHaveCount(0);
  });

  test("the session list marks it until its chat is opened, and again once it finished again", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/sessions");
    await waitFor(plane, "sync");
    const done = session("s1", "api", "done", ago(2));
    const others = [session("s2", "web", "working"), session("s3", "docs", "done")];   // s3 never finished a task
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: [done, ...others] }));
    const mark = page.getByTestId("session-row-s1").getByTestId("session-unread");
    await expect(mark).toBeVisible();
    await expect(page.getByTestId("session-unread")).toHaveCount(1);

    await page.getByTestId("session-row-s1").click();
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await page.getByTestId("sessions-back").click();
    await expect(page.getByTestId("session-row-s1")).toBeVisible();
    await expect(page.getByTestId("session-unread")).toHaveCount(0);

    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
      sessions: [{ ...done, finished: ago(0), updated: ago(0) }, ...others] }));
    await expect(mark).toBeVisible();
  });

  test("read on one device, read on all: at once, and on one that opens later", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/sessions");
    await waitFor(plane, "sync");
    const both = [session("s1", "api", "done", ago(2)), session("s4", "web", "done", ago(3))];
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: both }));
    await expect(page.getByTestId("session-unread")).toHaveCount(2);
    // the other device opened s1's chat: the plane says so on the feed
    plane.feed.push({ type: "seen", session: "s1", finished: both[0].finished });
    await expect(page.getByTestId("session-unread")).toHaveCount(1);
    await expect(page.getByTestId("session-row-s4").getByTestId("session-unread")).toBeVisible();
    // this one opens s4's: the plane is told, and nothing is kept here
    await page.getByTestId("session-row-s4").click();
    await expect.poll(() => plane.seen).toEqual({ s4: both[1].finished });
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes("opened")))).toEqual([]);
    // the app opened later, on a device that missed it all
    plane.seen.s1 = both[0].finished;
    await page.goto("/#/sessions");
    const before = plane.sent.length;
    await page.reload();
    await waitFor(plane, "sync", before);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: both }));
    await expect(page.getByTestId("session-row-s1")).toBeVisible();
    await expect(page.getByTestId("session-unread")).toHaveCount(0);
  });

  test("the model and the effort are picked from the chat: Claude Code's own commands are sent", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto(`/#/sessions/${M}/s1`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
      sessions: [{ ...session("s1", "api", "done", ago(2)), model: "claude-opus-5-6", effort: "xhigh" }] }));
    // named as the machine says it, not as a list written here once did (5.6 read "5.5")
    await expect(page.getByTestId("session-model")).toContainText("model: Opus 5.6");
    await expect(page.getByTestId("session-effort")).toContainText("effort: xhigh");
    await page.getByTestId("session-model").selectOption("sonnet");
    expect((await waitFor(plane, "text")).text).toBe("/model sonnet");
    const before = plane.sent.length;
    await page.getByTestId("session-effort").selectOption("high");
    expect((await waitFor(plane, "text", before)).text).toBe("/effort high");
    await expect(page.getByTestId("session-effort")).toHaveValue("");     // ready to pick again
    // above the message box, not under it where a thumb aiming at the box hit them
    const pickers = await page.getByTestId("session-model-effort").boundingBox();
    const box = await page.getByTestId("session-input").boundingBox();
    expect(pickers!.y + pickers!.height).toBeLessThanOrEqual(box!.y);
  });

  test("what is typed and not sent stays in its own chat, over a reload too, until it is sent", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto(`/#/sessions/${M}/s1`);
    await waitFor(plane, "sync");
    const list = { type: "sessions", terminals: ["wezterm"], sessions: [session("s1", "api", "done", ago(2)), session("s2", "web", "working")] };
    plane.feed.push(await sealed(list));
    const box = page.getByTestId("session-input");
    await box.fill("first line\nsecond");
    await page.getByTestId("sessions-back").click();
    await page.getByTestId("session-row-s2").click();
    await expect(page.getByTestId("session-title")).toHaveText("web");
    await expect(box).toHaveValue("");                       // another chat, another draft
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(box).toHaveValue("first line\nsecond");
    const before = plane.sent.length;
    await page.reload();
    await waitFor(plane, "sync", before);
    plane.feed.push(await sealed(list));
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await expect(box).toHaveValue("first line\nsecond");
    await page.getByTestId("session-send").click();
    expect((await waitFor(plane, "text")).text).toBe("first line\nsecond");
    await expect(box).toHaveValue("");
    expect(await page.evaluate(() => localStorage.getItem("axor-drafts"))).toBe("{}");
  });

  test("on a phone, a finished one's seen button is a circle", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/inbox");
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
      sessions: [{ ...session("s1", "a long topic that wraps onto two lines on a phone", "done", ago(2)) }] }));
    const seen = page.getByTestId("inbox-finished-seen-s1");
    await expect(seen).toBeVisible();
    const b = (await seen.boundingBox())!;
    expect(Math.abs(b.width - b.height)).toBeLessThanOrEqual(1);
  });

  test("seen, or a swipe left, takes a finished one off without opening it", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/inbox");
    await waitFor(plane, "sync");
    const both = [session("s1", "api", "done", ago(2)), session("s4", "web", "done", ago(3))];
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: both }));
    await expect(page.getByTestId("inbox-finished-s1")).toBeVisible();
    await page.getByTestId("inbox-finished-seen-s1").click();
    await expect(page.getByTestId("inbox-finished-s1")).toHaveCount(0);
    await expect(page).toHaveURL(/#\/inbox$/);                     // not opened
    // a swipe left on the other
    const row = page.getByTestId("inbox-finished-s4");
    const box = (await row.boundingBox())!;
    const y = box.y + box.height / 2;
    await row.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: box.x + 300, clientY: y }] });
    await row.dispatchEvent("touchmove", { touches: [{ identifier: 1, clientX: box.x + 150, clientY: y }] });
    await row.dispatchEvent("touchmove", { touches: [{ identifier: 1, clientX: box.x + 60, clientY: y }] });
    await row.dispatchEvent("touchend", { touches: [] });
    await expect(page.getByTestId("inbox-finished")).toHaveCount(0);
    await expect(page).toHaveURL(/#\/inbox$/);
    // and the next time the app opens, they stay off
    const before = plane.sent.length;
    await page.reload();
    await waitFor(plane, "sync", before);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: both }));
    await expect(page.getByTestId("inbox")).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId("inbox-finished")).toHaveCount(0);
  });

  test("opened from the Inbox, back leads to the Inbox; a swipe right is back too", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/inbox");
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
      sessions: [session("s1", "api", "done", ago(2)), session("s4", "web", "done", ago(3))] }));
    await page.getByTestId("inbox-finished-s1").click();
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await page.getByTestId("sessions-back").click();
    await expect(page).toHaveURL(/#\/inbox$/);
    // the other, by a swipe right from the edge
    await page.getByTestId("inbox-finished-s4").click();
    await expect(page.getByTestId("session-title")).toHaveText("web");
    const view = page.getByTestId("session-view");
    const swipe = async (fromX: number, toX: number) => {
      await view.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: fromX, clientY: 400 }] });
      await view.dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: toX, clientY: 410 }] });
    };
    await swipe(200, 240);                           // too short: nothing
    await expect(page.getByTestId("session-title")).toHaveText("web");
    // typing in the box: no back
    await page.getByTestId("session-input").dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 60, clientY: 800 }] });
    await page.getByTestId("session-input").dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 300, clientY: 800 }] });
    await expect(page.getByTestId("session-title")).toHaveText("web");
    // text being selected to copy: no back — a selection's handle dragged, or a long press
    await page.evaluate(() => window.getSelection()?.selectAllChildren(
      document.querySelector('[data-testid="session-title"]')!));
    await swipe(120, 320);
    await expect(page.getByTestId("session-title")).toHaveText("web");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await view.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 120, clientY: 400 }] });
    await page.waitForTimeout(450);
    await view.dispatchEvent("touchmove", { touches: [{ identifier: 1, clientX: 320, clientY: 405 }] });
    await view.dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 320, clientY: 405 }] });
    await expect(page.getByTestId("session-title")).toHaveText("web");
    await swipe(120, 320);                           // from the middle of the chat, not only the edge
    await expect(page).toHaveURL(/#\/inbox$/);
    // opened from Sessions: back (and a swipe) lead to Sessions
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await page.getByTestId("session-view").dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 8, clientY: 400 }] });
    await page.getByTestId("session-view").dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 180, clientY: 400 }] });
    await expect(page).toHaveURL(/#\/sessions$/);
  });

  test("every screen with a way back takes a swipe right as back: Recipes, New session", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    const swipe = async (testId: string) => {
      const el = page.getByTestId(testId);
      await el.dispatchEvent("touchstart", { touches: [{ identifier: 1, clientX: 40, clientY: 300 }] });
      await el.dispatchEvent("touchend", { touches: [], changedTouches: [{ identifier: 1, clientX: 260, clientY: 305 }] });
    };
    await page.goto("/#/sessions/recipes");
    await waitFor(plane, "sync");
    await expect(page.getByTestId("recipes")).toBeVisible();
    await swipe("recipes");
    await expect(page).toHaveURL(/#\/sessions\/new$/);
    await swipe("new-session");
    await expect(page).toHaveURL(/#\/sessions$/);
  });

  test("opened from Sessions, it is off the Inbox; the list puts the last active first", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/sessions");
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"], sessions: [
      { ...session("s2", "waits", "asks"), updated: ago(20) },
      { ...session("s3", "busy", "working"), updated: ago(10) },
      session("s1", "api", "done", ago(2))] }));
    // by when each last moved, whatever its state
    await expect(page.locator('[data-testid^="session-row-"]')).toHaveCount(3);
    const ids = await page.locator('[data-testid^="session-row-"]').evaluateAll(
      (els) => els.map((e) => e.getAttribute("data-testid")));
    expect(ids).toEqual(["session-row-s1", "session-row-s3", "session-row-s2"]);
    await page.getByTestId("session-row-s1").click();
    await expect(page.getByTestId("session-title")).toHaveText("api");
    await page.goto("/#/inbox");
    await expect(page.getByTestId("inbox")).toBeVisible();
    await expect(page.getByTestId("inbox-finished")).toHaveCount(0);
  });

  test("an agent's reply fits the phone: a long path wraps, a long command scrolls in its box", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/sessions");
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "api", "done", ago(3))],
      terminals: ["wezterm"] }));
    await page.getByTestId("session-row-s1").click();
    const asked = await waitFor(plane, "history");
    const path = "/home/ppqq/devstark/spreadsimple/_maintenance/domains_by_provider_and_certificate_stage.sh";
    const text = `The script is ready: \`${path}\` — it only reads.\n\n`
      + "1. Takes the showcases with a custom domain from the database, nothing archived\n\n"
      + `Run it:\n\n\`\`\`\n! ssh ss-api 'bash -s' < ${path} > /tmp/out.txt 2>&1\n\`\`\`\n\nThen I read the numbers.`;
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: asked.id,
      events: [{ id: "e1", role: "assistant", text, tool: "", is_error: false, ts: "" }] }));
    const reply = page.getByTestId("event-assistant");
    await expect(reply).toContainText("Then I read the numbers.");
    const box = (await reply.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    for (const el of await reply.locator("p, pre").all()) {
      const b = (await el.boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(390);
    }
    // the command keeps its line, in a box that scrolls
    const pre = reply.locator("pre");
    expect(await pre.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/chat-wrap-390.png` });
  });

  test("its chat ends with a quiet Done, gone once it works again", async ({ page }) => {
    const plane = await mockPlane(page);
    await storeKeys(page);
    await page.goto("/#/sessions");
    await waitFor(plane, "sync");
    const done = session("s1", "api", "done", ago(3));
    plane.feed.push(await sealed({ type: "sessions", sessions: [done], terminals: ["wezterm"] }));
    await page.getByTestId("session-row-s1").click();
    const asked = await waitFor(plane, "history");
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: asked.id,
      events: [{ id: "e1", role: "assistant", text: "All tests pass.", tool: "", is_error: false, ts: "" }] }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["All tests pass."]);
    await expect(page.getByTestId("session-done")).toHaveText("✓ Done · 3 min ago");
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/session-done-390.png` });

    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...done, status: "working", updated: ago(0) }],
      terminals: ["wezterm"] }));
    await expect(page.getByTestId("session-done")).toHaveCount(0);
  });
});

// Every call the agents made: on the Incidents page, folded.
test.describe("the activity list", () => {
  test("is on the Incidents page", async ({ page }) => {
    const node = "claude-code-laptop-abcd1234";
    await page.route("**/v1/plane/activity", (r) => r.fulfill({ json: { events: [
      { ts: ago(1), node_id: node, kind: "tool_call", run_id: "r1", verdict: "allow",
        payload: { tool_call_id: "t1", tool: "Bash", args: { command: "ls -la src" } } }] } }));
    await page.goto("/#/evidence");
    await page.getByTestId("incidents-activity").getByTestId("activity-toggle").click();
    await expect(page.getByTestId("incidents-activity")).toContainText("Bash");
  });
});

test.describe("pairing on an open session", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a session open on the laptop, its turn over, is one to pair on — not only one stepping this very moment",
    async ({ page }) => {
      const plane = await mockPlane(page);
      await storeKeys(page);
      const sid = "abcdef12-0000-4000-8000-000000000001";
      const node = "claude-code-laptop-abcdef12";
      await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [{ node_id: node, desired: null, reported: null,
        facts: [], profile: { kind: "coding", title: "api", agent: "claude-code", developer: "" } }] }));
      // its last step 5 minutes ago: no run active on the plane's count
      await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: { since: ago(1440), nodes: [{ node_id: node,
        active_run: null, current_tool: null, last_ts: ago(5), runs: 1, calls: 3, tainted: 0, denied: 0, held: 0, lies: 0 }],
        totals: { runs: 1, calls: 3, tainted: 0, denied: 0, lies: 0, active: 0 } } }));
      await page.goto("/#/pair");
      await waitFor(plane, "sync");
      plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
        sessions: [{ ...session(sid, "api", "done", ago(5)), session_id: sid }] }));
      await expect(page.getByTestId(`pair-session-${node}`)).toBeVisible();
      await expect(page.getByTestId(`pair-activity-${node}`)).toContainText("open · last step 5 min ago");
      // ended on the laptop: no longer one to pair on
      plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm"],
        sessions: [{ ...session(sid, "api", "ended", ago(5)), session_id: sid }] }));
      await expect(page.getByTestId(`pair-session-${node}`)).toHaveCount(0);
    });
});
