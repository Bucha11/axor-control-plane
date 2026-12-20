// A session's dialog as buttons on a phone (390px): the laptop reads Claude
// Code's permission menu (or its question, or Codex's approval) off the pane
// and sends it sealed (`prompt`, axor-wrap host); the chat shows it as a card,
// a tap goes back as a sealed `answer`, and the card goes when the laptop says
// the dialog is gone (`prompt_gone`, or a session list naming no prompt).
//
// The plane's /v1/remote/* routes are answered by page.route; the laptop's
// frames are sealed here with the vectors' pair key (test-vectors/remote-e2e-v1.json)
// and the browser's commands opened the same way, as session-changes.spec.ts does.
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

interface Plane { feed: unknown[]; sent: { type: string; [k: string]: unknown }[]; away?: number }

async function mockPlane(page: Page, rights: "view" | "control"): Promise<Plane> {
  const plane: Plane = { feed: [], sent: [] };
  const host = { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(), terminals: ["wezterm"],
    sealed: true, devices: [{ id: DEV, label: "phone", rights, allow_spawn: false }], sessions: [] };
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [host] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    // the plane restarting (a deploy): the next `away` sends are answered 503
    if (plane.away) { plane.away -= 1; return r.fulfill({ status: 503, json: { detail: "restarting" } }); }
    plane.sent.push(JSON.parse(r.request().postData()!));
    return r.fulfill({ json: { seq: ++seq } });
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

const CMD = "npm test -- --watch=false --reporter=verbose --testPathPattern='src/(api|db|auth|billing)/.*' "
  + "--coverage --coverageReporters=text-summary && rm -rf ./coverage/tmp-artifacts-from-the-last-run";
const PROMPT = { session: "s1", id: "a1b2c3d4e5f60718", kind: "permission", tool: "Bash",
  title: "Do you want to proceed?", detail: `${CMD}\n# Run the unit tests`,
  options: [
    { key: "1", label: "Yes" },
    { key: "2", label: "Yes, and don't ask again for npm test commands in /home/me/api" },
    { key: "3", label: "No, and tell Claude what to do differently", text: true },
  ] };
const S1 = { id: "s1", agent: "claude-code", session_id: "s1", cwd: "/home/me/api", title: "api", status: "permission",
  profile: "personal", profile_color: "#7FA8CC", controllable: true, last_tool: "Bash", terminal: "wezterm",
  topic: "Fix the login redirect", updated: new Date().toISOString(), prompt: PROMPT.id };

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

/** The session open, its pane asking for permission. */
async function openAsking(page: Page, plane: Plane) {
  await page.goto(`/#/sessions`);
  await waitFor(plane, "sync");
  plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["wezterm"] }));
  plane.feed.push(await sealed({ type: "prompt", ...PROMPT }));
  await page.getByTestId("session-row-s1").click();
  await expect(page.getByTestId("prompt-card")).toBeVisible();
}

test.describe("a session's dialog on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("shows the whole command and its options; Yes answers it, and the card goes when the dialog does", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openAsking(page, plane);
    const card = page.getByTestId("prompt-card");
    await expect(page.getByTestId("prompt-title")).toHaveText("Do you want to proceed?");
    await expect(page.getByTestId("prompt-detail")).toHaveText(`${CMD}\n# Run the unit tests`);
    await expect(card).toContainText("asks for permission · Bash");
    const options = card.getByTestId("prompt-option");
    await expect(options).toHaveText(["Yes", "Yes, and don't ask again for npm test commands in /home/me/api",
      "No, and tell Claude what to do differently"]);
    await expect(options.first()).toHaveCSS("border-color", "rgb(52, 94, 134)");     // the safe default
    await expect(options.last()).toHaveCSS("color", "rgb(163, 50, 54)");                 // the refusal
    expect(await fits(page)).toBeLessThanOrEqual(390);                                  // the command wraps
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/prompt-390.png` });
    // the card's buttons are how it is answered: no key row beside them
    await expect(page.getByRole("button", { name: "Enter", exact: true })).toHaveCount(0);

    const from = plane.sent.length;
    await options.first().click();
    const answer = await waitFor(plane, "answer", from);
    expect(answer).toMatchObject({ type: "answer", session: "s1", prompt_id: PROMPT.id, choice: "1" });
    expect(answer.text).toBeUndefined();
    plane.feed.push(await sealed({ type: "result", ref: 1, id: answer.id, ok: true, error: null }));
    await expect(card.getByTestId("prompt-answered")).toHaveText("answered: Yes");
    await expect(options.first()).toBeDisabled();

    plane.feed.push(await sealed({ type: "prompt_gone", session: "s1", id: PROMPT.id }));
    await expect(page.getByTestId("prompt-card")).toHaveCount(0);
    await expect(page.getByTestId("prompt-answered")).toHaveText("answered: Yes");      // said quietly
    for (const b of plane.sent) expect(b.type).toBe("sealed");
  });

  test("telling Claude what to do instead opens a field and sends its text with the choice", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openAsking(page, plane);
    await expect(page.getByTestId("prompt-text")).toHaveCount(0);
    await page.getByTestId("prompt-option").last().click();
    await page.getByTestId("prompt-text").fill("run only the api tests");
    const from = plane.sent.length;
    await page.getByTestId("prompt-text-send").click();
    const answer = await waitFor(plane, "answer", from);
    expect(answer).toMatchObject({ type: "answer", session: "s1", prompt_id: PROMPT.id, choice: "3",
      text: "run only the api tests" });
    plane.feed.push(await sealed({ type: "result", ref: 1, id: answer.id, ok: true, error: null }));
    await expect(page.getByTestId("prompt-answered"))
      .toHaveText("answered: No, and tell Claude what to do differently — “run only the api tests”");
  });

  test("a question of many choices: taps tick, Submit sends them, through a plane that restarts", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    const multi = { session: "s1", id: "f0e1d2c3b4a59687", kind: "question", title: "Features",
      detail: "Which features do you want to enable?", multi: true, submit: true, options: [
        { key: "1", label: "Dark mode", checked: false }, { key: "2", label: "Offline cache", checked: true },
        { key: "3", label: "Type something else", checked: false, text: true }] };
    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...S1, status: "asks", prompt: multi.id }],
      terminals: ["wezterm"] }));
    plane.feed.push(await sealed({ type: "prompt", ...multi }));
    await page.getByTestId("session-row-s1").click();
    await expect(page.getByTestId("prompt-card")).toContainText("Submit sends them");
    // the Submit row is a button of its own, not an option
    await expect(page.getByTestId("prompt-option")).toHaveCount(3);
    plane.away = 2;
    const from = plane.sent.length;
    await page.getByTestId("prompt-submit").click();
    const answer = await waitFor(plane, "answer", from);
    expect(answer).toMatchObject({ session: "s1", prompt_id: multi.id, choice: "submit" });
    await expect(page.getByTestId("prompt-error")).toHaveCount(0);
  });

  test("a question with no Submit is finished on the laptop's screen", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    const multi = { session: "s1", id: "f0e1d2c3b4a59688", kind: "question", title: "Features", detail: "Which?",
      multi: true, options: [{ key: "1", label: "Dark mode", checked: false }] };
    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...S1, status: "asks", prompt: multi.id }],
      terminals: ["wezterm"] }));
    plane.feed.push(await sealed({ type: "prompt", ...multi }));
    await page.getByTestId("session-row-s1").click();
    await page.getByTestId("prompt-open-screen").click();
    plane.feed.push(await sealed({ type: "screen", session: "s1", text: "1. [ ] Dark mode" }));
    await expect(page.getByTestId("screen-keys")).toBeVisible();
    await expect(page.getByTestId("prompt-card")).toContainText("the keys below");
  });

  test("a dialog no card came for: the chat offers the laptop's screen", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...S1, prompt: "" }], terminals: ["wezterm"] }));
    await page.getByTestId("session-row-s1").click();
    await page.getByTestId("session-unseen-ask-open").click();
    await expect(page.getByTestId("session-screen")).toBeVisible();
    await expect(page.getByTestId("session-unseen-ask")).toHaveCount(0);
  });

  test("an answered dialog offers no screen while its command still runs", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openAsking(page, plane);
    // the laptop keeps the status until the allowed command is done
    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...S1, prompt: "" }], terminals: ["wezterm"] }));
    await expect(page.getByTestId("prompt-card")).toHaveCount(0);
    await page.waitForTimeout(5000);        // past the note's own delay (UNSEEN_ASK_MS)
    await expect(page.getByTestId("session-unseen-ask")).toHaveCount(0);
  });

  test("a dialog that changed is said on the card; a session list naming no prompt clears it", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openAsking(page, plane);
    const from = plane.sent.length;
    await page.getByTestId("prompt-option").first().click();
    const answer = await waitFor(plane, "answer", from);
    plane.feed.push(await sealed({ type: "result", ref: 1, id: answer.id, ok: false,
      error: "the question changed — look again" }));
    await expect(page.getByTestId("prompt-error")).toHaveText("the question changed — look again");
    await expect(page.getByTestId("prompt-option").first()).toBeEnabled();              // may try again

    // the laptop's list says the session asks nothing now: a missed prompt_gone
    plane.feed.push(await sealed({ type: "sessions", sessions: [{ ...S1, status: "working", prompt: "" }],
      terminals: ["wezterm"] }));
    await expect(page.getByTestId("prompt-card")).toHaveCount(0);
  });

  test("the Inbox says what the session asks and opens it with the card", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["wezterm"] }));
    plane.feed.push(await sealed({ type: "prompt", ...PROMPT }));
    await expect(page.getByTestId("session-row-s1")).toBeVisible();
    await page.goto(`/#/inbox`);
    await expect(page.getByTestId("inbox-session-asks")).toHaveText(CMD);
    await page.getByTestId("inbox-session-s1").click();
    await expect(page.getByTestId("prompt-card")).toBeVisible();
    await expect(page.getByTestId("prompt-option")).toHaveCount(3);
  });

  test("a view-only device sees the card but cannot answer", async ({ page }) => {
    const plane = await mockPlane(page, "view");
    await storeKeys(page);
    await openAsking(page, plane);
    await expect(page.getByTestId("prompt-option").first()).toBeDisabled();
    await expect(page.getByTestId("prompt-card")).toContainText("this device may watch, not answer");
  });
});
