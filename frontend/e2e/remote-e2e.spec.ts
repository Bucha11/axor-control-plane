// Remote sessions with E2E (docs/remote-sessions-e2e-v0.1.md) from the side
// the threat model is about: the plane relays every frame and could rewrite
// them. For a machine this browser holds a pair key for, what the plane says in
// the clear (its sessions, `sealed: false`, a `devices` list without this
// device) must not change what is shown or how commands go, and a sealed frame
// it sends again must not open again — not even after a reload.
//
// The plane's /v1/remote/* routes are answered by page.route; frames are sealed
// here with the vectors' pair key (test-vectors/remote-e2e-v1.json), as the
// laptop seals them, and the browser's commands are opened the same way.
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

let counter = 1732870000000000;

/** A feed frame the laptop seals for this device (h2d). */
async function sealed(inner: unknown, n = ++counter) {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad("h2d", n), tagLength: 128 },
    await pairKey(), new TextEncoder().encode(JSON.stringify(inner)));
  return { type: "sealed", to: DEV, n, nonce: Buffer.from(nonce).toString("base64url"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64url") };
}

/** A command the browser sent, opened as the laptop opens it (d2h). */
async function opened(body: { from: string; n: number; nonce: string; ct: string }) {
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(body.nonce, "base64url"),
    additionalData: aad("d2h", body.n), tagLength: 128 }, await pairKey(), Buffer.from(body.ct, "base64url"));
  return JSON.parse(new TextDecoder().decode(pt));
}

const session = (id: string, status = "waiting") => ({ id, agent: "claude-code", cwd: `/home/me/${id}`, title: id,
  status, profile: "personal", profile_color: "#7FA8CC", controllable: true, last_tool: "", terminal: "tmux",
  updated: new Date().toISOString() });
const listed = [{ id: DEV, label: "phone", rights: "control", allow_spawn: false }];

interface Plane { host: Record<string, unknown>; feed: unknown[]; sent: { type: string; [k: string]: unknown }[] }

/** The plane's remote routes: one host, a feed fed from `feed`, sends recorded. */
async function mockPlane(page: Page, host: Record<string, unknown>): Promise<Plane> {
  const plane: Plane = { host, feed: [], sent: [] };
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [plane.host] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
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

/** This browser's device and its pair key for the vector machine, stored as
 *  remoteCrypto.ts stores them (IndexedDB axor-remote/keys). */
async function storeKeys(page: Page, confirmed = true) {
  // a page of this origin without the app, which would read the store first
  await page.goto("/offline.html");
  await page.evaluate(async ({ machineId, deviceId, hostPub, raw, confirmed }) => {
    const bytes = Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    await new Promise<void>((done, fail) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onerror = () => fail(req.error);
      req.onsuccess = () => {
        const t = req.result.transaction("keys", "readwrite");
        t.objectStore("keys").put({ id: deviceId }, "device");
        t.objectStore("keys").put({ machineId, deviceId, hostPub, key, created: Date.now() - 3_600_000, confirmed },
          `machine:${machineId}`);
        t.oncomplete = () => { req.result.close(); done(); };
        t.onerror = () => fail(t.error);
      };
    });
  }, { machineId: M, deviceId: DEV, hostPub: v.host_pub, raw: v.pair_key, confirmed });
}

const keyKept = (page: Page) => page.evaluate((machineId) => new Promise<boolean>((done) => {
  const req = indexedDB.open("axor-remote", 1);
  req.onsuccess = () => {
    const g = req.result.transaction("keys").objectStore("keys").get(`machine:${machineId}`);
    g.onsuccess = () => { req.result.close(); done(!!g.result); };
  };
}), M);

test.describe("remote sessions: what the plane says in the clear about a keyed machine", () => {
  test("its clear sessions and `sealed: false` are not taken: only sealed frames show, every command goes sealed", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
      terminals: ["tmux"], sealed: false, devices: listed, sessions: [session("forged-list")] });
    await storeKeys(page);
    await page.goto("/#/sessions");

    const host = page.getByTestId(`sessions-host-${M}`);
    await expect(host.getByTestId("host-sealed")).toBeVisible();
    await expect(page.getByTestId("host-downgraded")).toBeVisible();
    await expect(page.getByTestId("host-rights")).toBeVisible();     // paired, not "plain"

    // the sync this device asks for goes sealed, with its own id inside
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    const sync = await opened(plane.sent[0] as never);
    expect(sync).toMatchObject({ type: "sync" });
    expect(sync.id).toMatch(/^[0-9a-f]{16}$/);

    // clear content frames are the plane's words: dropped; the sealed one shows
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("real")], terminals: ["tmux"] }));
    await expect(page.getByTestId("session-row-real")).toBeVisible();
    await expect(page.getByTestId("session-row-forged-list")).toHaveCount(0);
    plane.feed.push({ type: "sessions", sessions: [session("forged-feed")], terminals: ["tmux"] });
    plane.feed.push({ type: "devices", sealed: false, devices: listed });
    await expect.poll(() => plane.feed.length).toBe(0);
    await page.waitForTimeout(1000);
    await expect(page.getByTestId("session-row-forged-feed")).toHaveCount(0);
    await expect(page.getByTestId("session-row-real")).toBeVisible();
    await expect(host.getByTestId("host-sealed")).toBeVisible();

    // a result is the answer to a command sent from here only by the id sealed
    // inside it: an unknown id, or a clear result, is dropped
    plane.feed.push({ type: "result", ref: 1, ok: false, error: "clear-forged" });
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "unknown-id", id: "0000000000000000" }));
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "the-real-one", id: sync.id }));
    await expect(page.getByTestId("sessions-toast")).toHaveText(["команда #1 не выполнена: the-real-one"]);

    // nothing ever went to it in the clear
    for (const b of plane.sent) expect(b.type).toBe("sealed");
  });

  test("a devices list without this device is shown, the key is kept; it goes only on the person's word", async ({ page }) => {
    await mockPlane(page, { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
      terminals: ["tmux"], sealed: true, devices: [{ ...listed[0], id: "d-someone-else" }], sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect(page.getByTestId("host-revoked")).toContainText("ноутбук больше не перечисляет это устройство");
    expect(await keyKept(page)).toBe(true);
    await page.reload();
    await expect(page.getByTestId("host-revoked")).toBeVisible();
    expect(await keyKept(page)).toBe(true);

    await page.getByTestId("forget-key").click();
    await expect(page.getByTestId("host-unpaired")).toBeVisible();
    expect(await keyKept(page)).toBe(false);
  });

  test("a sealed frame the plane sends again after a reload does not open", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    const old = await sealed({ type: "sessions", sessions: [session("old-screen")], terminals: ["tmux"] });
    plane.feed.push(old);
    await expect(page.getByTestId("session-row-old-screen")).toBeVisible();

    // a reload forgets what is in memory: the old frame, sent again, would show
    // its sessions (a sessions frame replaces the list, so it goes alone)
    await page.reload();
    await expect(page.getByTestId(`sessions-host-${M}`)).toBeVisible();
    plane.feed.push(old);
    await expect.poll(() => plane.feed.length).toBe(0);
    await page.waitForTimeout(1500);
    await expect(page.getByTestId("session-row-old-screen")).toHaveCount(0);
    // the feed itself works: a fresh frame shows
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("fresh")], terminals: ["tmux"] }));
    await expect(page.getByTestId("session-row-fresh")).toBeVisible();
  });

  test("a refused new session is said in the form, matched by its id, until the form changes (QA-518)", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
      terminals: ["tmux"], sealed: true, devices: [{ ...listed[0], allow_spawn: true }], sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    await page.getByTestId("new-session-cwd").fill("/home/me/api");
    const before = plane.sent.length;
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => {
      for (const b of plane.sent.slice(before)) if ((await opened(b as never)).type === "spawn") return true;
      return false;
    }).toBe(true);
    let spawn: { id: string } | null = null;
    for (const b of plane.sent.slice(before)) {
      const c = await opened(b as never);
      if (c.type === "spawn") spawn = c;
    }
    // another command's refusal is not this one's
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "not-this-one", id: "0000000000000000" }));
    plane.feed.push(await sealed({ type: "result", ref: 2, ok: false, error: "no such folder", id: spawn!.id }));
    const refused = page.getByTestId("new-session-refused");
    await expect(refused).toContainText("no such folder");
    await expect(refused).not.toContainText("not-this-one");
    await expect(page.getByText("Команда отправлена")).toHaveCount(0);
    // still there after the toast is gone
    await expect(page.getByTestId("sessions-toast")).toHaveCount(0, { timeout: 15_000 });
    await expect(refused).toBeVisible();
    // changing the form clears it
    await page.getByTestId("new-session-cwd").fill("/home/me/web");
    await expect(refused).toHaveCount(0);
  });
});
