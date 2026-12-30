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

const session = (id: string, status = "asks") => ({ id, agent: "claude-code", cwd: `/home/me/${id}`, title: id,
  status, profile: "personal", profile_color: "#7FA8CC", controllable: true, last_tool: "", terminal: "tmux",
  updated: new Date().toISOString() });
const listed = [{ id: DEV, label: "phone", rights: "control", allow_spawn: false }];
// the laptop's accounts, as its heartbeat says them (axor_wrap.remote.accounts)
const ACCOUNTS = [
  { id: "claude-code:.claude", agent: "claude-code", name: "personal", standard: true },
  { id: "claude-code:.claude-work", agent: "claude-code", name: "work", standard: false },
  { id: "codex:.codex", agent: "codex", name: "personal", standard: true }];
// where the screenshots go, when asked for
const SHOTS = process.env.AXOR_SHOTS;

interface Plane {
  host: Record<string, unknown>; feed: unknown[]; sent: { type: string; [k: string]: unknown }[];
  failSends?: boolean;    // the plane refuses every command (503)
}

/** The plane's remote routes: one host, a feed fed from `feed`, sends recorded. */
async function mockPlane(page: Page, host: Record<string, unknown>): Promise<Plane> {
  const plane: Plane = { host, feed: [], sent: [] };
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [plane.host] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    if (plane.failSends) return r.fulfill({ status: 503, json: { detail: "the plane is busy" } });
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
    await expect(page.getByTestId("host-downgraded")).toBeVisible();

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
    await expect(page.getByTestId("host-downgraded")).toBeVisible();

    // a result is the answer to a command sent from here only by the id sealed
    // inside it: an unknown id, or a clear result, is dropped
    plane.feed.push({ type: "result", ref: 1, ok: false, error: "clear-forged" });
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "unknown-id", id: "0000000000000000" }));
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "the-real-one", id: sync.id }));
    await expect(page.getByTestId("sessions-toast")).toHaveText(["the machine could not do it: the-real-one"]);

    // nothing ever went to it in the clear
    for (const b of plane.sent) expect(b.type).toBe("sealed");
  });

  test("a devices list without this device is shown, the key is kept; it goes only on the person's word", async ({ page }) => {
    await mockPlane(page, { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
      terminals: ["tmux"], sealed: true, devices: [{ ...listed[0], id: "d-someone-else" }], sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect(page.getByTestId("host-revoked")).toContainText("the laptop no longer lists this device");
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
    // no folder known: a new one, asked for, by name
    await page.getByTestId("new-session-new-folder").click();
    await page.getByTestId("new-session-folder-name").fill("api");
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
    await page.getByTestId("new-session-folder-name").fill("web");
    await expect(refused).toHaveCount(0);

    // the machine's own error (a timed-out command line, a traceback) is said in
    // words: no paths, no command, no exception
    const again = plane.sent.length;
    await page.getByTestId("new-session-submit").click();
    let next: { id: string } | null = null;
    await expect.poll(async () => {
      for (const b of plane.sent.slice(again)) {
        const c = await opened(b as never);
        if (c.type === "spawn") next = c;
      }
      return next !== null;
    }).toBe(true);
    plane.feed.push(await sealed({ type: "result", ref: 3, ok: false, id: next!.id,
      error: "C:\\Program Files\\WezTerm\\wezterm.EXE: Command '['C:\\\\Program Files\\\\WezTerm\\\\wezterm.EXE', 'cli', "
        + "'spawn', '--', 'wsl.exe', '--exec', '/usr/bin/env', 'PATH=/home/u/.local/bin']' timed out after 10 seconds" }));
    await expect(refused).toHaveText("The machine did not start the session: WezTerm did not answer in time — try again");
    await expect(page.getByTestId("sessions-toast")).not.toContainText("Program Files");
  });
});

test.describe("remote sessions: a paired device lowers rights from the console", () => {
  const tablet = { id: "d-tablet", label: "tablet", rights: "control", allow_spawn: true };
  const hostWith = (devices: unknown[]) => ({ machine_id: M, host: "laptop", online: true,
    last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices, sessions: [] });

  /** the commands this browser sent, opened as the laptop opens them */
  async function commands(plane: Plane) {
    const out: { type: string; [k: string]: unknown }[] = [];
    for (const b of plane.sent) out.push(await opened(b as never));
    return out;
  }

  test("the Sessions list says a machine's name and whether it is on; its devices are in Settings", async ({ page }) => {
    await mockPlane(page, hostWith([{ ...listed[0], allow_spawn: true }, tablet]));
    await storeKeys(page);
    await page.goto("/#/sessions");
    const host = page.getByTestId(`sessions-host-${M}`);
    await expect(host.getByTestId("host-no-sessions")).toBeVisible();     // paired: its sessions are read
    await expect(host).toHaveText(/^laptop\s*online\s*no sessions$/i);
  });

  test("view only and remove this device ask first, then go sealed as a rights command", async ({ page }) => {
    const plane = await mockPlane(page, hostWith([{ ...listed[0], allow_spawn: true }, tablet]));
    await storeKeys(page);
    await page.goto("/#/settings?tab=machines");
    const host = page.getByTestId(`machine-devices-${M}`);
    // paired is full rights: nothing tells this device to go to the laptop
    await expect(host.getByTestId(`host-device-${DEV}`)).toContainText("phone (this device)");
    await expect(host.getByTestId(`host-device-${DEV}`)).toContainText("types and starts sessions");

    await host.getByTestId("host-device-view-d-tablet").click();
    await expect(host.getByTestId("host-device-confirm-d-tablet")).toContainText(
      "tablet will only watch: no typing, no new sessions.");
    const before = plane.sent.length;
    await host.getByTestId("host-device-yes-d-tablet").click();
    await expect(host.getByTestId("host-device-d-tablet")).toContainText("set to view only — the laptop applies it");
    await expect.poll(async () => (await commands(plane)).filter((c) => c.type === "rights").length).toBe(1);

    await host.getByTestId(`host-device-remove-${DEV}`).click();
    await expect(host.getByTestId(`host-device-confirm-${DEV}`)).toContainText(
      "phone will no longer see or steer this machine.");
    await host.getByTestId(`host-device-confirm-${DEV}`).getByRole("button", { name: "cancel" }).click();
    await expect(host.getByTestId(`host-device-confirm-${DEV}`)).toHaveCount(0);
    await host.getByTestId(`host-device-remove-${DEV}`).click();
    await host.getByTestId(`host-device-yes-${DEV}`).click();
    await expect(host.getByTestId(`host-device-${DEV}`)).toContainText("removed — the laptop applies it");

    await expect.poll(async () => (await commands(plane)).filter((c) => c.type === "rights").length).toBe(2);
    const rights = (await commands(plane)).filter((c) => c.type === "rights");
    expect(rights.map(({ id: _id, ...c }) => c)).toEqual([
      { type: "rights", device: "d-tablet", rights: "view", allow_spawn: false },
      { type: "rights", device: DEV, rights: "none", allow_spawn: false },
    ]);
    for (const c of rights) expect(c.id).toMatch(/^[0-9a-f]{16}$/);
    for (const b of plane.sent.slice(before)) expect(b.type).toBe("sealed");
    // a device that is only view has no "view only" to press
    await expect(host.getByTestId(`host-device-view-${DEV}`)).toHaveCount(0);
  });

  test("a device the laptop made view only is told so with no laptop command", async ({ page }) => {
    await mockPlane(page, hostWith([{ ...listed[0], rights: "view" }]));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    const form = page.getByTestId("new-session");
    await expect(form).toContainText("view only — this device may watch, not type. Pair it again for full rights");
    await expect(page.locator("body")).not.toContainText("axor-wrap host devices");
    await expect(page.locator("body")).not.toContainText("grant");
  });

  test("a device the machine has not listed yet has what pairing gives: everything", async ({ page }) => {
    await mockPlane(page, { ...hostWith([]), devices: undefined });
    await storeKeys(page);
    await page.goto("/#/settings?tab=machines");
    await expect(page.getByTestId("host-rights")).toHaveText("this device types and starts sessions");
    await expect(page.getByTestId("host-devices")).toHaveCount(0);
  });

  test("with no machine yet, the one setup block", async ({ page }) => {
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
    await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
    await page.goto("/#/sessions");
    await expect(page.getByTestId("sessions-setup-cmd")).toContainText(
      "& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) http");
    await expect(page.getByTestId("sessions-empty")).not.toContainText("axor-wrap host");
    await page.goto("/#/sessions/new");
    await expect(page.getByTestId("new-session-connect")).toBeVisible();
  });

  test("a Windows laptop is said as it is: no sessions from the phone there yet", async ({ page }) => {
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
    await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
      { machine_id: "h-win", host: "WIN-DESK", repo_label: "acme/api", agents: ["claude-code"], yours: true,
        online: true, last_seen: new Date().toISOString(), jobs: ["tree_run"], repos: [],
        platform: "windows", capabilities: [] },
      // an older axor-wrap never said: a sessions host, listed by /v1/remote/hosts when it runs
      { machine_id: "h-old", host: "old-mac", repo_label: "", agents: [], yours: true, online: true,
        last_seen: new Date().toISOString(), jobs: null, platform: null, capabilities: null },
    ] } }));
    await page.goto("/#/sessions");
    await expect(page.getByTestId("sessions-no-remote-h-win")).toContainText("WIN-DESK");
    await expect(page.getByTestId("sessions-no-remote-h-win")).toContainText(
      "sessions from the phone: not on Windows yet");
    await expect(page.getByTestId("sessions-no-remote-h-old")).toHaveCount(0);
    await expect(page.getByTestId("sessions-empty")).toHaveCount(0);       // no setup block: it is set up
    await expect(page.getByTestId("host-unpaired")).toHaveCount(0);        // nothing offered to pair
  });

  test("on a paired Windows laptop: any terminal starts a session to type into, and its console window to open one in", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "WIN-DESK", online: true, last_seen: new Date().toISOString(),
      terminals: ["console"], sealed: true, devices: [{ ...listed[0], allow_spawn: true }], sessions: [] });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: M, host: "WIN-DESK",
      repo_label: "", agents: ["claude-code"], yours: true, online: true, last_seen: new Date().toISOString(),
      jobs: ["tree_run"], repos: [], platform: "windows", capabilities: ["remote_sessions"] }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions");
    // any terminal is the way, said where there is nothing yet
    await expect(page.getByTestId("host-no-sessions")).toContainText(
      "no sessions — start one with New session, or run claude (or codex) on the laptop");
    await expect(page.getByTestId("host-no-sessions")).not.toContainText("axor-wrap");
    // a session started without it is read only, and the way is said there too
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"],
      sessions: [{ ...session("plain-claude"), controllable: false, terminal: "" }] }));
    await page.getByTestId("session-row-plain-claude").click();
    await expect(page.getByTestId("session-readonly")).toHaveText(
      "read only: it runs in a terminal Axor cannot type into — once it is closed there, resume it here");
    await expect(page.getByTestId("session-readonly")).not.toContainText("axor-wrap");
    await page.goto("/#/sessions/new");
    // its console window is the one terminal there: nothing to choose
    await expect(page.getByTestId("new-session")).toBeVisible();
    await expect(page.getByTestId("new-session-terminal")).toHaveCount(0);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test("the devices and their confirmation fit a 390px screen", async ({ page }) => {
      await mockPlane(page, hostWith([{ ...listed[0], allow_spawn: true },
        { ...tablet, label: "a tablet with a rather long name for its owner" }]));
      await storeKeys(page);
      await page.goto("/#/settings?tab=machines");
      if (process.env.AXOR_SHOTS) {
        await expect(page.getByTestId("host-device-d-tablet")).toBeVisible();
        await page.screenshot({ path: `${process.env.AXOR_SHOTS}/machine-devices-390.png` });
      }
      await page.getByTestId("host-device-remove-d-tablet").click();
      await expect(page.getByTestId("host-device-confirm-d-tablet")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });
  });
});

test.describe("remote sessions: a new session from a phone, nothing to type but the prompt", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  const host = { machine_id: M, host: "KOMPUTER", online: true, last_seen: new Date().toISOString(),
    terminals: ["console"], sealed: true, devices: [{ ...listed[0], allow_spawn: true }], sessions: [] };
  const machines = (repos: unknown[]) => ({ machines: [{ machine_id: M, host: "KOMPUTER", repo_label: "",
    agents: ["claude-code", "codex", "qwen-code"], yours: true, online: true, last_seen: new Date().toISOString(), jobs: ["tree_run"],
    platform: "windows", capabilities: ["remote_sessions"], repos }] });
  const at = (cwd: string, ago: number, profile = "default") => ({ ...session(cwd.split("\\").pop()!), cwd, profile,
    updated: new Date(Date.now() - ago).toISOString() });

  /** the spawn commands the browser sent, opened */
  async function spawns(plane: Plane) {
    const out = [];
    for (const b of plane.sent) { const c = await opened(b as never); if (c.type === "spawn") out.push(c); }
    return out;
  }

  test("the laptop's repositories first, then its sessions' folders; none chosen until picked; one profile and one terminal ask nothing", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([
      { path: "C:\\Users\\me\\projects\\axor-api", label: "axor-api", skills: [] },
      // the same folder as a session's, said another way: listed once
      { path: "c:/projects/unity-flow-app/", label: "unity-flow-app", skills: [] }]) }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      at("C:\\work\\old-tool", 86_400_000), at("C:\\projects\\unity-flow-app", 1000)] }));

    const options = page.getByTestId("new-session-folder");
    await expect(options).toHaveCount(3);
    await expect(options.nth(0)).toContainText("axor-api");
    await expect(options.nth(1)).toContainText("unity-flow-app");
    await expect(options.nth(1)).toHaveAttribute("title", "c:/projects/unity-flow-app/");
    await expect(options.nth(2)).toContainText("old-tool");
    for (const o of await options.all()) await expect(o).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("new-session-new-folder")).toHaveText("new folder…");
    await expect(page.getByTestId("new-session-submit")).toBeDisabled();
    await options.nth(1).click();
    // one account, the console window the only terminal: nothing asked
    await expect(page.getByTestId("new-session-accounts")).toHaveCount(0);
    await expect(page.getByTestId("new-session-terminal")).toHaveCount(0);
    // nothing to type but the prompt
    await expect(page.getByTestId("new-session").locator("input")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    const [spawn] = await spawns(plane);
    expect(spawn).toMatchObject({ cwd: "c:/projects/unity-flow-app/", profile: null, terminal: null });
    expect(spawn.new_folder).toBeUndefined();
    for (const b of plane.sent) expect(b.type).toBe("sealed");
  });

  test("the folders agents were started in come first; not a swarm agent's scratch folder, nor where an agent went with cd", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([
      { path: "/home/me/work/api", label: "acme/api", skills: [] },
      { path: "/home/me/work/web", label: "acme/web", skills: [] }]) }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"],
      sessions: [at("/tmp/axor-piece-1", 1000), at("/home/me/work/web/src", 2000)],
      folders: ["/home/me/work", "/home/me/work/web"] }));

    await expect.poll(() => page.getByTestId("new-session-folder").evaluateAll((l) => l.map((x) => x.getAttribute("title"))))
      .toEqual(["/home/me/work", "/home/me/work/web", "/home/me/work/api"]);
    await expect(page.getByTestId("new-session-folder").nth(1)).toContainText("acme/web");
  });

  test("a session in the laptop's home folder is no folder to offer", async ({ page }) => {
    // a plain `claude` in a fresh terminal ran in C:\Users\Aleksandra: Claude Code asks
    // "Is this a project you trust?" there every time, and nobody answers it from the phone
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([]) }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\Users\\Aleksandra", 1000), home_folder: true },
      at("C:\\projects\\unity-flow-app", 60_000)] }));

    const options = page.getByTestId("new-session-folder");
    await expect(options).toHaveCount(1);
    await expect(options.nth(0)).toContainText("unity-flow-app");
    await expect(options.nth(0)).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("new-session-folders")).not.toContainText("Aleksandra");
    await options.nth(0).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    expect((await spawns(plane))[0]).toMatchObject({ cwd: "C:\\projects\\unity-flow-app" });
  });

  test("Windows and WSL on one laptop share its name: the machine list says which is which", async ({ page }) => {
    const plane = await mockPlane(page, host);
    const wsl = "m-wsl";
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [plane.host, { ...host, machine_id: wsl }] } }));
    const both = machines([{ path: "C:\\projects\\unity-flow-app", label: "unity-flow-app", skills: [] }]);
    both.machines.push({ ...both.machines[0], machine_id: wsl, platform: "linux",
      repos: [{ path: "/home/me/work/axor-api", label: "axor-api", skills: [] }] });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: both }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    const pick = page.getByTestId("new-session").locator("select").first();
    await expect(pick.locator("option")).toHaveText(["KOMPUTER · Windows", "KOMPUTER · Linux"]);
    await expect(page.getByTestId("new-session-folders")).toContainText("unity-flow-app");
    await pick.selectOption(wsl);
    await expect(page.getByTestId("new-session-folders")).toContainText("axor-api");
    await expect(page.getByTestId("new-session-folders")).not.toContainText("unity-flow-app");
  });

  test("a new folder by a plain name, made by the laptop; a name it cannot make is said and not sent", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([
      { path: "C:\\Users\\me\\projects\\axor-api", label: "axor-api", skills: [] }]) }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    await page.getByTestId("new-session-new-folder").click();
    const name = page.getByTestId("new-session-folder-name");
    await expect(page.getByTestId("new-session-folder-note")).toContainText("made in your projects folder on KOMPUTER");
    await expect(page.getByTestId("new-session-submit")).toBeDisabled();
    for (const bad of ["con", "../up", "a/b"]) {
      await name.fill(bad);
      await expect(page.getByTestId("new-session-folder-note")).toContainText("a folder's name is letters, digits");
      await expect(page.getByTestId("new-session-submit")).toBeDisabled();
    }
    await name.fill("my app");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    const [spawn] = await spawns(plane);
    expect(spawn).toMatchObject({ new_folder: "my app" });
    expect(spawn.cwd).toBeUndefined();
  });

  test("a coding menu: a queued recipe run opens its own page once the laptop starts it", async ({ page }) => {
    await mockPlane(page, host);
    await page.addInitScript(() => {
      const raw = localStorage.getItem("axor-app");
      const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
      Object.assign(data.state, { journey: "coding" });
      localStorage.setItem("axor-app", JSON.stringify(data));
    });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([
      { path: "C:\\Users\\me\\projects\\axor-api", label: "axor-api", skills: [] }]) }));
    await page.route("**/v1/tree-recipes", (r) => r.fulfill({ json: { default: "best", mixed_ok: true, recipes: [
      { id: "best", name: "3 attempts, keep the best", about: "three", nodes: { attempt: { agent: "claude-code" } }, builtin: true, mixed: false }] } }));
    await page.route("**/v1/machine-jobs", (r) => r.request().method() === "POST"
      ? r.fulfill({ json: { job_id: "j7", machine_id: M, kind: "tree_run", state: "queued", spec: {}, progress: {} } })
      : r.fulfill({ json: { jobs: [] } }));
    let started = false;
    await page.route("**/v1/machine-jobs/j7", (r) => r.fulfill({ json: { job_id: "j7", machine_id: M, kind: "tree_run",
      state: started ? "running" : "queued", spec: {}, progress: started ? { tree_run: "tree-j7" } : {} } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    await page.getByTestId("new-session-recipe").nth(1).click();
    await page.getByTestId("new-session-folder").click();
    await page.getByTestId("new-session-prompt").fill("fix the login page");
    await page.getByTestId("new-session-submit").click();
    // said above the button, where a phone shows it
    await expect(page.getByTestId("new-session-queued")).toBeVisible();
    started = true;
    await expect(page).toHaveURL(/#\/govern\/tree\/tree-j7$/);
  });

  test("a recipe from the list runs the task as a tree in one of the laptop's repositories", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([
      { path: "C:\\Users\\me\\projects\\axor-api", label: "axor-api", skills: [] }]) }));
    const nodes = { plan: { agent: "claude-code", access: "read", out: "plan" }, build: { agent: "claude-code" } };
    await page.route("**/v1/tree-recipes", (r) => r.fulfill({ json: { default: "plan-build", mixed_ok: true, recipes: [
      { id: "quick", name: "quick: one agent", about: "one", nodes: { build: { agent: "claude-code" } }, builtin: true, mixed: false },
      { id: "plan-build", name: "plan → build", about: "plans, then builds", nodes, builtin: true, mixed: false }] } }));
    const queued: { machine_id: string; kind: string; spec: Record<string, unknown> }[] = [];
    await page.route("**/v1/machine-jobs", (r) => {
      queued.push(JSON.parse(r.request().postData()!));
      return r.fulfill({ json: { job_id: "j1", machine_id: M, kind: "tree_run", state: "queued", spec: {} } });
    });
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\work\\old-tool", 1000)] }));

    // one agent (a session) until a recipe is picked; the one-agent recipe is that, not listed twice
    const recipes = page.getByTestId("new-session-recipe");
    await expect(recipes).toHaveText(["one agent", "plan → build"]);
    await expect(recipes.nth(0)).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("new-session-folder")).toHaveCount(2);
    await recipes.nth(1).click();
    await expect(page.getByTestId("new-session-recipe-about")).toHaveText("plans, then builds");
    await expect(page.getByRole("group", { name: "agent" })).toHaveCount(0);
    // a tree runs where the laptop's worker serves: its repositories, not a session's folder
    await expect(page.getByTestId("new-session-folder")).toHaveCount(1);
    await page.getByTestId("new-session-folder").click();
    await expect(page.getByTestId("new-session-submit")).toBeDisabled();
    // a grey Start says why
    await expect(page.getByTestId("new-session-why")).toHaveText("Say what the agents should do, at the top: a recipe needs it.");
    await page.getByTestId("new-session-prompt").fill("add rate limiting");
    await expect(page.getByTestId("new-session-why")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId("new-session-submit").click();
    await expect(page.getByTestId("new-session-to-agents")).toBeVisible();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ machine_id: M, kind: "tree_run", spec: {
      task: "add rate limiting", recipe: "plan-build", repo: "C:\\Users\\me\\projects\\axor-api",
      nodes: { plan: { agent: "claude-code", access: "read", out: "plan" }, build: { agent: "claude-code" } } } });
    expect(await spawns(plane)).toHaveLength(0);
    // recipes are changed on their own page, a link away: nothing runs there
    await page.goto("/#/sessions/new");
    await page.getByTestId("new-session-edit-recipes").click();
    await expect(page).toHaveURL(/#\/sessions\/recipes$/);
    await expect(page.getByTestId("recipe-plan-build")).toContainText("plan · Claude Code → build · Claude Code");
    // a phone: one way back, the header's, to New session
    await expect(page.getByTestId("recipes-back")).toHaveCount(0);
    await expect(page.getByTestId("sessions-back")).toHaveText("New session");
    await page.getByTestId("sessions-back").click();
    await expect(page).toHaveURL(/#\/sessions\/new$/);
  });

  test("Start opens the session it started as soon as the laptop lists it", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([]) }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    // another session in the folder, there before: not the one started
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\work\\api", 60_000)] }));
    await page.getByTestId("new-session-folder").click();
    await page.getByTestId("new-session-submit").click();
    await expect(page.getByTestId("new-session-opening")).toBeVisible();
    // the button itself spins until the session opens: the words under it may be off a phone's screen
    await expect(page.getByTestId("new-session-submit")).toHaveText("Starting…");
    await expect(page.getByTestId("new-session-submit")).toBeDisabled();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      at("C:\\work\\api", 60_000), { ...at("C:\\work\\api", 0), id: "new-one", title: "api" }] }));
    await expect(page).toHaveURL(new RegExp(`#/sessions/${M}/new-one$`));
    await expect(page.getByTestId("session-view")).toBeVisible();
  });

  test("a session is renamed, and an ended one deleted from the list, on the laptop's word", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await storeKeys(page);
    await page.goto(`/#/sessions/${M}/s1`);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [session("s1", "done")] }));
    await expect(page.getByTestId("session-title")).toHaveText("s1");
    // a session that runs is renamed, never deleted
    await expect(page.getByTestId("session-delete")).toHaveCount(0);
    await page.getByTestId("session-rename").click();
    await page.getByTestId("session-rename-input").fill("  rate limiter ");
    await page.getByTestId("session-rename-save").click();
    const sentOf = async (type: string) => {
      for (const b of plane.sent) { const c = await opened(b as never); if (c.type === type) return c; }
      return undefined;
    };
    await expect.poll(() => sentOf("rename")).toMatchObject({ type: "rename", session: "s1", name: "rate limiter" });
    const rename = (await sentOf("rename"))!;
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, error: "the session's record could not be written", id: rename.id }));
    await expect(page.getByTestId("session-manage-problem")).toHaveText("the session's record could not be written");
    await page.getByTestId("session-rename-save").click();
    await expect.poll(async () => {
      let n = 0;
      for (const b of plane.sent) if ((await opened(b as never)).type === "rename") n++;
      return n;
    }).toBe(2);
    let last: { id: string } | undefined;
    for (const b of plane.sent) { const c = await opened(b as never); if (c.type === "rename") last = c; }
    plane.feed.push(await sealed({ type: "result", ref: 2, ok: true, error: null, id: last!.id }));
    await expect(page.getByTestId("session-rename-input")).toHaveCount(0);
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"],
      sessions: [{ ...session("s1", "ended"), title: "rate limiter" }] }));
    await expect(page.getByTestId("session-title")).toHaveText("rate limiter");

    await page.getByTestId("session-delete").click();
    await page.getByTestId("session-delete-confirm").click();
    await expect.poll(() => sentOf("delete")).toMatchObject({ type: "delete", session: "s1" });
    plane.feed.push(await sealed({ type: "result", ref: 3, ok: true, error: null, id: (await sentOf("delete"))!.id }));
    await expect(page).toHaveURL(/#\/sessions$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("a machine's one terminal per kind is offered; two accounts are chips, the folder's preselected and said why", async ({ page }) => {
    const plane = await mockPlane(page, { ...host, terminals: ["wezterm", "console"] });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: ACCOUNTS, account_settings: { folders: [{ path: "C:\\work", account: "claude-code:.claude-work" }] } }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["wezterm", "console"], sessions: [
      at("C:\\work\\api", 1000), at("C:\\a", 2000)] }));
    await expect(page.getByTestId("new-session-terminal").locator("option"))
      .toHaveText(["the usual one", "WezTerm", "console window"]);
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\work\\api" }).click();
    const chips = page.getByTestId("new-session-account");
    // Codex's one account is no choice: only Claude Code's two
    await expect(chips).toHaveText(["personal", "work"]);
    await expect(chips.nth(1)).toHaveAttribute("aria-checked", "true");
    const why = page.getByTestId("new-session-account-why");
    await expect(why).toContainText("C:\\work → work");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/accounts-new-session.png`, fullPage: true });
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    expect((await spawns(plane))[0]).toMatchObject({ cwd: "C:\\work\\api", account: "claude-code:.claude-work" });

    // a folder no account was given: the default; changed for this one session
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    await expect(chips.nth(0)).toHaveAttribute("aria-checked", "true");
    await expect(why).toContainText("the default account: personal");
    await chips.nth(1).click();
    await expect(why).toContainText("chosen for this session");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(2);
    expect((await spawns(plane))[1]).toMatchObject({ cwd: "C:\\a", account: "claude-code:.claude-work" });
    await page.getByRole("group", { name: "agent" }).getByRole("button", { name: "Codex" }).click();
    await expect(chips).toHaveCount(0);
  });

  test("an account picked before the folder stays picked once the folder is", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: ACCOUNTS, account_settings: {} }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    const chips = page.getByTestId("new-session-account");
    await chips.filter({ hasText: "work" }).click();
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    await expect(chips.filter({ hasText: "work" })).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    expect((await spawns(plane))[0]).toMatchObject({ cwd: "C:\\a", account: "claude-code:.claude-work" });
  });

  test("a recipe's steps each pick their agent, model and account: one family plans, builds and reviews", async ({ page }) => {
    await mockPlane(page, host);
    const repo = "C:\\Users\\me\\projects\\axor-api";
    const laptop = (caps: string[]) => ({ machines: [{ ...machines([{ path: repo, label: "axor-api", skills: [] }])["machines"][0],
      agents: ["claude-code", "codex"], accounts: ACCOUNTS, account_settings: {}, capabilities: caps }] });
    let caps = ["remote_sessions"];
    await page.route("**/v1/machines", (r) => r.fulfill({ json: laptop(caps) }));
    const nodes = { plan: { agent: "claude-code", access: "read", out: "plan", fallback: "codex" },
                    build: { agent: "claude-code", fallback: "codex" },
                    review: { agent: "codex", access: "read", fallback: "claude-code" } };
    await page.route("**/v1/tree-recipes", (r) => r.fulfill({ json: { default: "x", mixed_ok: true, recipes: [
      { id: "claude-builds-codex-reviews", name: "one family builds, another reviews", about: "", nodes,
        builtin: true, mixed: true }] } }));
    const queued: { spec: { nodes: Record<string, Record<string, unknown>> } }[] = [];
    await page.route("**/v1/machine-jobs", (r) => {
      queued.push(JSON.parse(r.request().postData()!));
      return r.fulfill({ json: { job_id: "j1", machine_id: M, kind: "tree_run", state: "queued", spec: {} } });
    });
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    await page.getByTestId("new-session-recipe").filter({ hasText: "one family builds" }).click();
    // a laptop whose axor-wrap runs every step on its default account says so: no account to pick
    await expect(page.getByTestId("new-session-steps-no-accounts")).toContainText("update axor-wrap");
    await expect(page.getByTestId("new-session-step-account-build")).toHaveCount(0);
    caps = ["remote_sessions", "step_accounts"];
    await page.reload();
    await page.getByTestId("new-session-recipe").filter({ hasText: "one family builds" }).click();
    await expect(page.getByTestId("new-session-step-agent-review")).toHaveValue("codex");
    await page.getByTestId("new-session-step-model-plan").selectOption("claude-fable-5-2");
    await page.getByTestId("new-session-step-model-build").selectOption("claude-opus-5-5");
    await page.getByTestId("new-session-step-account-build").selectOption({ label: "work" });
    await page.getByTestId("new-session-step-agent-review").selectOption("claude-code");
    await page.getByTestId("new-session-step-model-review").selectOption("claude-sonnet-5-5");
    // the account picked holds when the folder is picked after it
    await page.getByTestId("new-session-folder").click();
    await expect(page.getByTestId("new-session-step-account-build")).toHaveValue("claude-code:.claude-work");
    await page.getByTestId("new-session-prompt").fill("add rate limiting");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId("new-session-submit").click();
    await expect.poll(() => queued.length).toBe(1);
    expect(queued[0].spec.nodes).toEqual({
      plan: { agent: "claude-code", model: "claude-fable-5-2", access: "read", out: "plan", fallback: "codex",
              account: "claude-code:.claude" },
      build: { agent: "claude-code", model: "claude-opus-5-5", fallback: "codex", account: "claude-code:.claude-work" },
      // Claude Code reviews now: its fallback, once Claude Code, is the recipe's Codex
      review: { agent: "claude-code", model: "claude-sonnet-5-5", access: "read", fallback: "codex",
                account: "claude-code:.claude" } });
  });

  test("on the free plan a recipe of two agent families is shown locked, and a recipe's steps share one agent", async ({ page }) => {
    await mockPlane(page, host);
    const repo = "C:\\Users\\me\\projects\\axor-api";
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{
      ...machines([{ path: repo, label: "axor-api", skills: [] }])["machines"][0], agents: ["claude-code", "codex"] }] } }));
    const pbr = { plan: { agent: "claude-code", access: "read", out: "plan", fallback: "codex" },
                  build: { agent: "claude-code", fallback: "codex" },
                  review: { agent: "claude-code", access: "read", fallback: "codex" } };
    await page.route("**/v1/tree-recipes", (r) => r.fulfill({ json: { default: "plan-build-review", mixed_ok: false, recipes: [
      { id: "plan-build-review", name: "plan → build → review", about: "", nodes: pbr, builtin: true, mixed: false },
      { id: "claude-builds-codex-reviews", name: "one family builds, another reviews", about: "",
        nodes: { ...pbr, review: { agent: "codex", access: "read", fallback: "claude-code" } }, builtin: true, mixed: true }] } }));
    const queued: { spec: { nodes: Record<string, Record<string, unknown>> } }[] = [];
    await page.route("**/v1/machine-jobs", (r) => {
      queued.push(JSON.parse(r.request().postData()!));
      return r.fulfill({ json: { job_id: "j1", machine_id: M, kind: "tree_run", state: "queued", spec: {} } });
    });
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    // the two-family recipe: there, said why, never picked
    const locked = page.getByTestId("new-session-recipe-locked");
    await expect(locked).toContainText("one family builds, another reviews");
    await expect(locked).toContainText("paid plan");
    await expect(page.getByTestId("new-session-recipe")).toHaveText(["one agent", "plan → build → review"]);
    await page.getByTestId("new-session-recipe").nth(1).click();
    // one agent for every step; no agent per step
    await expect(page.getByTestId("new-session-one-family")).toBeVisible();
    await expect(page.getByTestId("new-session-step-agent-review")).toHaveCount(0);
    await page.getByTestId("new-session-steps").locator("..").getByRole("group", { name: "agent" })
      .getByRole("button", { name: "Codex" }).click();
    await page.getByTestId("new-session-step-model-build").selectOption("luna");
    await page.getByTestId("new-session-folder").click();
    await page.getByTestId("new-session-prompt").fill("add rate limiting");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(() => queued.length).toBe(1);
    const agents = Object.values(queued[0].spec.nodes).map((n) => n.agent);
    expect(agents).toEqual(["codex", "codex", "codex"]);
    expect(queued[0].spec.nodes.build).toMatchObject({ agent: "codex", model: "luna", fallback: "claude-code" });
    // Recipes says which are the paid plan's
    await page.goto("/#/sessions/recipes");
    await expect(page.getByTestId("recipe-paid-claude-builds-codex-reviews")).toHaveText(" · paid plan");
    await expect(page.getByTestId("recipe-paid-plan-build-review")).toHaveCount(0);
  });

  test("a provider account is a chip by provider and model; its session says what it really talks to", async ({ page }) => {
    const deepseek = { id: "claude-code:provider-deepseek-a1b2c3", agent: "claude-code", name: "DeepSeek · deepseek-pro",
      standard: false, provider: { id: "deepseek", name: "DeepSeek", region: "global", endpoint: "", base_url: "" },
      models: { model: "deepseek-pro" }, state: "ready", available: ["deepseek-pro"] };
    const waiting = { ...deepseek, id: "claude-code:provider-kimi-0a0a0a", name: "Kimi", state: "listing",
      provider: { ...deepseek.provider, id: "kimi", name: "Kimi" }, models: {} };
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: [...ACCOUNTS, deepseek, waiting], account_settings: {} }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    const chips = page.getByTestId("new-session-account");
    // one still waiting for its models is no choice yet
    await expect(chips).toHaveText(["personal", "work", "DeepSeek · deepseek-pro"]);
    await chips.nth(2).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    expect((await spawns(plane))[0]).toMatchObject({ account: deepseek.id });

    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\api", 1000), account: deepseek.id, provider: "DeepSeek", model: "deepseek-pro" },
      { ...at("C:\\home-app", 2000), account: "claude-code:.claude" }] }));
    await expect(page.getByTestId("session-row-api").getByTestId("session-backend")).toHaveText("DeepSeek · deepseek-pro");
    await expect(page.getByTestId("session-row-home-app").getByTestId("session-backend")).toHaveText("Claude Code");
    await page.getByTestId("session-row-api").click();
    await expect(page.getByTestId("session-view").getByTestId("session-backend")).toHaveText("DeepSeek · deepseek-pro");
  });

  test("New session offers only the agents the machine is signed in to", async ({ page }) => {
    const plane = await mockPlane(page, host);
    // Qwen Code installed, but nobody signed in to it
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: ACCOUNTS, account_settings: {} }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    const agents = page.getByRole("group", { name: "agent" }).getByRole("button");
    await expect(agents).toHaveText([/Claude Code$/, /Codex$/]);
  });

  test("Qwen Code starts from the phone: its own home or a Qwen provider account", async ({ page }) => {
    const qwen = { id: "claude-code:provider-qwen-a1b2c3", agent: "claude-code", agents: ["claude-code", "qwen-code"],
      name: "Qwen · qwen3.7-max", standard: false,
      provider: { id: "qwen", name: "Qwen", region: "global", endpoint: "Pay-as-you-go", base_url: "" },
      models: { model: "qwen3.7-max" }, state: "ready", available: ["qwen3.7-max"] };
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: [...ACCOUNTS, { id: "qwen-code:.qwen", agent: "qwen-code", name: "personal", standard: true }, qwen],
      account_settings: {} }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    await page.getByRole("group", { name: "agent" }).getByRole("button", { name: "Qwen Code" }).click();
    const chips = page.getByTestId("new-session-account");
    // its own home, and the Qwen provider account (it speaks OpenAI's API too)
    await expect(chips).toHaveText(["personal", "Qwen · qwen3.7-max"]);
    await chips.nth(1).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId("new-session-submit").click();
    await expect.poll(async () => (await spawns(plane)).length).toBe(1);
    expect((await spawns(plane))[0]).toMatchObject({ agent: "qwen-code", cwd: "C:\\a", account: qwen.id });
  });

  test("an account on a provider the team turned off is not offered; a session wears its data region and its cost", async ({ page }) => {
    const deepseek = { id: "claude-code:provider-deepseek-a1b2c3", agent: "claude-code", name: "DeepSeek · deepseek-pro",
      standard: false, provider: { id: "deepseek", name: "DeepSeek", region: "cn", endpoint: "", base_url: "" },
      models: { model: "deepseek-pro" }, state: "ready", available: ["deepseek-pro"],
      refused: "DeepSeek is a China (CN) provider, and those are turned off by your team's policy" };
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: [...ACCOUNTS, deepseek], account_settings: {} }] } }));
    await page.route("**/v1/models/costs", (r) => r.fulfill({ json: {
      sessions: [{ node_id: "n1", session: "s-api", provider: "deepseek", region: "cn", models: ["deepseek-pro"],
                   usd: 0.4213, unknown: [], tokens: 1_200_000 },
                 { node_id: "n2", session: "s-home", provider: "anthropic", region: "global", models: ["claude-opus-5-5"],
                   usd: null, unknown: ["claude-opus-5-5"], tokens: 10 }],
      providers: [{ provider: "deepseek", name: "DeepSeek", region: "cn", sessions: 1, tokens: 1_200_000, usd: 0.4213, unpriced: 0 },
                  { provider: "anthropic", name: "Anthropic", region: "global", sessions: 1, tokens: 10, usd: 0, unpriced: 1 }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    await expect(page.getByTestId("new-session-account")).toHaveText(["personal", "work"]);
    await expect(page.getByTestId("new-session-turned-off")).toHaveText(
      "not offered: DeepSeek · deepseek-pro — DeepSeek is a China (CN) provider, and those are turned off by your team's policy");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\api", 1000), session_id: "s-api", provider_id: "deepseek", region: "cn", provider: "DeepSeek",
        model: "deepseek-pro" },
      { ...at("C:\\home-app", 2000), session_id: "s-home", provider_id: "anthropic", region: "global" }] }));
    const api = page.getByTestId("session-row-api");
    await expect(api.getByTestId("session-cost")).toHaveText("$0.42");
    // where a provider keeps data is the policy screen's business, not a chip on every session
    await expect(page.getByTestId("data-residency")).toHaveCount(0);
    await expect(page.getByTestId("session-row-home-app").getByTestId("session-cost")).toHaveText("price unknown");
    await expect(page.getByTestId("provider-cost")).toHaveCount(2);
    await expect(page.getByTestId("provider-cost").first()).toContainText("DeepSeek");
    await expect(page.getByTestId("provider-cost").first().getByTestId("provider-cost-usd")).toHaveText("$0.42");
    await expect(page.getByTestId("provider-cost").nth(1)).toContainText("+ 1 price unknown");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await api.click();
    const view = page.getByTestId("session-view");
    await expect(view.getByTestId("session-cost")).toHaveText("$0.42");
    await expect(view.getByTestId("data-residency")).toHaveCount(0);
  });

  test("Qwen Code turned off: its own sign-in is not offered; a Qwen Code session is listed", async ({ page }) => {
    const words = "Qwen is turned off by your team's policy";
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: [...ACCOUNTS, { id: "qwen-code:.qwen", agent: "qwen-code", name: "personal", standard: true, refused: words }],
      account_settings: {} }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions/new");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\a", 2000)] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "C:\\a" }).click();
    await page.getByRole("group", { name: "agent" }).getByRole("button", { name: "Qwen Code" }).click();
    await expect(page.getByTestId("new-session-account")).toHaveCount(0);
    await expect(page.getByTestId("new-session-turned-off")).toHaveText(`not offered: personal — ${words}`);

    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\api", 1000), session_id: "s-qwen", agent: "qwen-code", provider_id: "qwen-cn", region: "cn",
        provider: "Qwen (China)", model: "qwen3-coder-plus" }] }));
    await expect(page.getByTestId("session-row-api")).toBeVisible();
    await expect(page.getByTestId("data-residency")).toHaveCount(0);
  });

  test("each session wears its account, in the list and in the session", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: ACCOUNTS, account_settings: { accounts: { "claude-code:.claude-work": { name: "ROGII", color: "#f59e0b" } } } }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\api", 1000), account: "claude-code:.claude-work" },
      { ...at("C:\\home-app", 2000), account: "claude-code:.claude" }] }));
    const badges = page.getByTestId("session-account");
    await expect(badges).toHaveText(["ROGII", "personal"]);
    // the profile every session has without a profiles file says nothing beside it
    await expect(page.getByTestId("session-row-api").getByText("default", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/accounts-sessions-list.png`, fullPage: true });
    await page.getByTestId("session-row-api").click();
    await expect(page.getByTestId("session-view").getByTestId("session-account")).toHaveText("ROGII");
  });

  test("a session that finished its turn is quietly done; one that asks waits for you and counts; accounts filter the list", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([])["machines"][0],
      accounts: ACCOUNTS, account_settings: { accounts: { "claude-code:.claude-work": { name: "ROGII", color: "#f59e0b" } } } }] } }));
    await storeKeys(page);
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\api", 1000), status: "done", account: "claude-code:.claude-work" },
      { ...at("C:\\home-app", 2000), status: "asks", account: "claude-code:.claude" },
      { ...at("C:\\old", 3000), status: "ended", controllable: false, terminal: "", account: "claude-code:.claude" }] }));
    const done = page.getByTestId("session-row-api").getByTestId("session-status");
    await expect(done).toHaveText("done");
    await expect(done).toHaveCSS("font-weight", "400");                 // quiet: not the amber fill
    await expect(page.getByTestId("session-row-home-app").getByTestId("session-status")).toHaveText("waits for you");
    await expect(page.getByTestId("bar-badge-sessions")).toHaveText("1");  // the one that asks, not the done one
    // the sessions' accounts filter the list; the profiles' leftover "default" is gone
    await expect(page.getByRole("group", { name: "profile filter" })).toHaveCount(0);
    const filter = page.getByRole("group", { name: "account filter" });
    await expect(filter.getByRole("button")).toHaveText(["All", "ROGII", "personal"]);
    await filter.getByRole("button", { name: "ROGII" }).click();
    await expect(page.getByTestId("session-row-api")).toBeVisible();
    await expect(page.getByTestId("session-row-home-app")).toHaveCount(0);
    await filter.getByRole("button", { name: "All" }).click();
    await expect(page.getByTestId("session-row-home-app")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/sessions-done-asks.png`, fullPage: true });
    // an ended session says it ended, not that its terminal is to blame
    await page.getByTestId("session-row-old").click();
    await expect(page.getByTestId("session-readonly")).toHaveText(
      "this session has ended — resume it to go on with the same chat");
  });

  test("two sessions in one folder tell apart by their topic and when they started", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([]) }));
    await storeKeys(page);
    await page.goto("/#/sessions");
    const started = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      { ...at("C:\\work\\wdc-lite", 60_000), id: "claude-code:a", topic: "<pasted_content id=\"1\">WSS-5372</pasted_content>",
        started: started(9, 5) },
      { ...at("C:\\work\\wdc-lite", 180_000), id: "claude-code:b", topic: "Массовые отклики на вакансии",
        started: started(11, 40) }] }));
    const a = page.getByTestId("session-row-claude-code:a"), b = page.getByTestId("session-row-claude-code:b");
    await expect(a).toContainText("wdc-lite");
    await expect(b).toContainText("wdc-lite");
    await expect(a.getByTestId("session-topic")).toHaveText("WSS-5372");
    await expect(b.getByTestId("session-topic")).toHaveText("Массовые отклики на вакансии");
    await expect(a.getByTestId("session-when")).toHaveText("started 09:05 · active 1m ago");
    await expect(b.getByTestId("session-when")).toHaveText("started 11:40 · active 3m ago");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("one account: no filter over the list", async ({ page }) => {
    const plane = await mockPlane(page, host);
    await page.route("**/v1/machines", (r) => r.fulfill({ json: machines([]) }));
    await storeKeys(page);
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [
      at("C:\\work\\api", 1000), at("C:\\home-app", 2000, "work")] }));
    await expect(page.getByTestId("session-row-api")).toBeVisible();
    await expect(page.getByRole("group", { name: "account filter" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "profile filter" })).toHaveCount(0);
  });

  test("Settings → machines: name the accounts, pick the default, give a folder (and so its subfolders) to work", async ({ page }) => {
    const plane = await mockPlane(page, host);
    const put: unknown[] = [];
    let settings = {};
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...machines([
      { path: "C:\\work\\web", label: "web", skills: [] }])["machines"][0], accounts: ACCOUNTS, account_settings: settings }] } }));
    await page.route("**/v1/machine-accounts/*", (r) => {
      settings = JSON.parse(r.request().postData()!);
      put.push(settings);
      return r.fulfill({ json: settings });
    });
    await storeKeys(page);
    await page.goto("/#/settings?tab=machines");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["console"], sessions: [at("C:\\work\\api", 1000)] }));
    const card = page.getByTestId(`machine-accounts-${M}`);
    await expect(card.getByTestId("machine-account")).toHaveCount(2);         // Codex has one: no choice
    await expect(card.getByTestId("machine-account-default").first()).toBeChecked();
    const add = card.getByTestId("machine-account-add-folder");
    // the laptop's folders and the folders above them; nothing typed
    await expect.poll(() => add.locator("option").allTextContents()).toEqual([
      "+ a folder that starts with this account…", "C:\\work", "C:\\work\\api", "C:\\work\\web"]);
    await add.selectOption("C:\\work");
    await expect(card.getByTestId("machine-account-folder")).toHaveText(["C:\\work"]);
    await card.getByTestId("machine-account-name").nth(1).fill("ROGII");
    await card.getByRole("button", { name: "colour #f59e0b" }).nth(1).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/accounts-settings.png`, fullPage: true });
    await card.getByTestId("machine-accounts-save").click();
    await expect.poll(() => put.length).toBe(1);
    expect(put[0]).toEqual({
      accounts: { "claude-code:.claude-work": { name: "ROGII", color: "#f59e0b" } }, defaults: {},
      folders: [{ path: "C:\\work", account: "claude-code:.claude-work" }] });
    // work made the default: its folders go, personal may be given some
    await card.getByTestId("machine-account-default").nth(1).check();
    await expect(card.getByTestId("machine-account-folder")).toHaveCount(0);
    await card.getByTestId("machine-accounts-save").click();
    await expect.poll(() => put.length).toBe(2);
    expect(put[1]).toMatchObject({ defaults: { "claude-code": "claude-code:.claude-work" }, folders: [] });
  });
});

test.describe("remote sessions: the terminal view uses the room it has", () => {
  const host = { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
    terminals: ["tmux"], sealed: true, devices: listed, sessions: [] };
  // a typical Claude Code screen: a 160-column rule and a long line
  const SCREEN = "─".repeat(160) + "\n> fix the failing test in packages/axor-backend/tests/test_remote_sessions.py "
    + "and run the whole suite again, then tell me what changed and why it broke in the first place\n";

  async function openTerminal(page: Page) {
    const plane = await mockPlane(page, host);
    await storeKeys(page);
    await page.goto(`/#/sessions/${M}/s1`);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    // in the ⋯ menu, not a tab beside Chat
    await expect(page.getByRole("button", { name: "Terminal", exact: true })).toHaveCount(0);
    await page.getByTestId("session-more").click();
    await page.getByTestId("session-show-screen").click();
    plane.feed.push(await sealed({ type: "screen", session: "s1", text: SCREEN }));
    const box = page.getByTestId("session-screen");
    await expect(box.locator("pre")).toContainText("fix the failing test");
    return Object.assign(box, { plane });
  }

  test.describe("on a desktop", () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test("long lines wrap: no sideways scrolling, a thin dark scrollbar", async ({ page }) => {
      const box = await openTerminal(page);
      const fits = await box.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(fits.scroll).toBeLessThanOrEqual(fits.client);
      await expect(box).toHaveCSS("overflow-x", "hidden");
      await expect(box).toHaveCSS("scrollbar-width", "thin");
      await expect(page.getByTestId("session-chat").or(box)).toHaveClass(/axor-scroll/);
      // the view takes the room the page has: it reaches the page's right edge
      const view = (await page.getByTestId("session-view").boundingBox())!;
      expect(view.x + view.width).toBeGreaterThan(1440 - 60);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/session-terminal-desktop.png` });
    });
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test("the screen keeps its columns and scrolls inside its box, the page does not", async ({ page }) => {
      const box = await openTerminal(page);
      await expect(box.locator("pre")).toHaveCSS("white-space", "pre");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });

    test("a link the terminal broke over lines is shown whole, one tap to copy", async ({ page, context }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const { plane } = await openTerminal(page);
      const url = "https://oidc.us-east-1.amazonaws.com/authorize?response_type=code&client_id=AbC123"
        + "&redirect_uri=http%3A%2F%2F127.0.0.1%3A36879%2Foauth%2Fcallback&state=14eecc7b-3bd1-4170"
        + "&code_challenge=X9eRhZ-PIdivGxCymixKxPOtBjWqjAw";
      // as Claude Code draws it: 60 columns, the rest under an indent
      const first = "    gio: " + url;
      const lines = [first.slice(0, 60)];
      for (let rest = first.slice(60); rest; rest = rest.slice(54)) lines.push("      " + rest.slice(0, 54));
      lines[lines.length - 1] += ": Operation not supported";
      const text = ["! aws sso login --profile ss-prod", ...lines, "    … +2 lines (1m 6s)", "", "> "].join("\n");
      plane.feed.push(await sealed({ type: "screen", session: "s1", text }));
      const link = page.getByTestId("screen-link");
      await expect(link).toHaveCount(1);
      await expect(link.locator("a")).toHaveAttribute("href", url);
      await link.getByTestId("screen-link-copy").click();
      await expect(link.getByTestId("screen-link-copy")).toContainText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/session-terminal-link-390.png` });
    });

    test("Claude Code's full screen keeps no scrollback: the arrows page the agent itself", async ({ page }) => {
      const { plane } = await openTerminal(page);
      const before = plane.sent.length;
      await page.getByTestId("screen-page-up").click();
      await page.getByTestId("screen-page-down").click();
      const keys = async () => {
        const out: Record<string, unknown>[] = [];
        for (const b of plane.sent.slice(before)) {
          const c = await opened(b as never);
          if (c.type === "keys") out.push(c);
        }
        return out;
      };
      await expect.poll(async () => (await keys()).length).toBe(2);
      const [up, down] = await keys();
      expect(up).toMatchObject({ session: "s1", keys: ["page_up"] });
      expect(down).toMatchObject({ session: "s1", keys: ["page_down"] });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/session-terminal-paging-390.png` });
    });

    test("the screen has the keys a dialog takes; Back to chat leaves them", async ({ page }) => {
      const { plane } = await openTerminal(page);
      const before = plane.sent.length;
      await page.getByTestId("screen-keys").getByRole("button", { name: "Tab", exact: true }).click();
      await expect.poll(async () => {
        const got = [];
        for (const b of plane.sent.slice(before)) got.push(await opened(b as never));
        return got.filter((c) => c.type === "keys").map((c) => c.keys);
      }).toEqual([["tab"]]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.getByTestId("screen-close").click();
      await expect(page.getByTestId("session-chat")).toBeVisible();
      await expect(page.getByTestId("screen-keys")).toHaveCount(0);
    });
  });
});

test.describe("remote sessions: a chat kept on the phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  const said = (id: string, text: string) => ({ id, role: "assistant", text, tool: "", is_error: false, ts: "" });
  const cachedChat = (page: Page) => page.evaluate((slot) => new Promise<unknown>((done) => {
    const req = indexedDB.open("axor-remote", 1);
    req.onsuccess = () => {
      const g = req.result.transaction("keys").objectStore("keys").get(slot);
      g.onsuccess = () => { req.result.close(); done(g.result ?? null); };
    };
  }), `chat:${M}|s1`);
  const history = async (plane: Plane, from: number) => {
    await expect.poll(async () => {
      for (const b of plane.sent.slice(from)) if ((await opened(b as never)).type === "history") return true;
      return false;
    }).toBe(true);
    for (const b of plane.sent.slice(from)) {
      const c = await opened(b as never);
      if (c.type === "history") return c;
    }
  };

  test("reopened, it shows at once and asks only for what came after its cursor", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();

    // the first open: nothing cached, the newest events come with a cursor
    const first = await history(plane, 0);
    expect(first).toMatchObject({ type: "history", session: "s1" });
    expect(first.after).toBeUndefined();
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "one"), said("e2", "two")],
      reset: true, cursor: "100:aaaa", id: first.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["one", "two"]);
    await expect.poll(() => cachedChat(page)).toMatchObject({ cursor: "100:aaaa", deviceId: DEV });

    // the app opened again (cold, as an iPhone PWA does) straight on the chat:
    // the cached chat shows with no spinner, before the laptop says anything
    const sentBefore = plane.sent.length;
    await page.goto("/offline.html");
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(page.getByTestId("event-assistant")).toHaveText(["one", "two"]);
    await expect(page.getByText("loading…")).toHaveCount(0);
    const again = await history(plane, sentBefore);
    expect(again).toMatchObject({ type: "history", session: "s1", after: "100:aaaa" });
    await expect(page.getByText("loading…")).toHaveCount(0);

    // a live frame before the answer is shown after it, in order
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e4", "four")], cursor: "400:dddd" }));
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e3", "three")],
      reset: false, cursor: "300:cccc", id: again.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["one", "two", "three", "four"]);
    // written at most every 15 s, so not yet; the app sent to the background writes it
    await page.waitForTimeout(1000);
    expect(await cachedChat(page)).toMatchObject({ cursor: "100:aaaa" });
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => cachedChat(page)).toMatchObject({ cursor: "400:dddd" });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-cached-390.png` });
  });

  test("a resume rereads the transcript's tail: what came before it stays; a rewritten one replaces", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "ended")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const n = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => said(`e${from + i}`, `m${from + i}`));
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: n(1, 6), reset: true, cursor: "10:aaaa", id: first!.id }));
    const said$ = page.getByTestId("event-assistant");
    await expect(said$).toHaveText(["m1", "m2", "m3", "m4", "m5", "m6"]);

    // resumed: the laptop sends the tail it can fit, from m4 on, and what is new
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: n(4, 8), reset: true, cursor: "20:bbbb" }));
    await expect(said$).toHaveText(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"]);

    // a transcript rewritten (none of it shown here): it replaces
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("x1", "fresh")], reset: true, cursor: "1:cccc" }));
    await expect(said$).toHaveText(["fresh"]);
  });

  test("opened — and reopened cold — the chat is at its newest message; tool calls fold into one line; no key buttons", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const tool = (id: string, role: string, text: string) => ({ id, role, text, tool: "Bash", is_error: false, ts: "" });
    const events = [];
    for (let i = 0; i < 12; i++) {
      events.push(said(`a${i}`, `step ${i}\n${"a long line of the agent's answer ".repeat(8)}`));
      for (let k = 0; k < 3; k++) {
        events.push(tool(`t${i}-${k}`, "tool", `Bash: grep -n thing file${k}`), tool(`r${i}-${k}`, "tool_result", `file${k}:1: thing`));
      }
    }
    events.push(said("last", "the newest message"));
    plane.feed.push(await sealed({ type: "chat", session: "s1", events, reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant").last()).toHaveText("the newest message");
    const chat = page.getByTestId("session-chat");
    const atBottom = () => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4);
    await expect.poll(atBottom).toBe(true);

    // each run of tool calls is one line, opened on a click
    await expect(page.getByTestId("event-tools")).toHaveCount(12);
    await expect(page.getByTestId("event-tool")).toHaveCount(0);
    await expect(page.getByTestId("event-tools").first()).toContainText("3 tool calls");
    await page.getByTestId("event-tools").first().getByRole("button").first().click();
    await expect(page.getByTestId("event-tool")).toHaveCount(3);
    await expect(page.getByTestId("event-tool_result")).toHaveCount(3);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-tools-390.png` });

    // no key buttons over the input
    for (const name of ["Stop", "Enter", "Mode", "↑", "↓", "1", "2", "3", "Ctrl‑C"]) {
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
    }

    // the app opened again straight on the chat: the cached one, at its bottom
    await expect.poll(() => cachedChat(page)).toMatchObject({ cursor: "100:aaaa" });
    await page.goto("/offline.html");
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(page.getByTestId("event-assistant").last()).toHaveText("the newest message");
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await expect.poll(atBottom).toBe(true);
  });

  test("a message the laptop does not take is said so: silent after 20 s, offline when the plane says so", async ({ page }) => {
    await page.clock.install();
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "on it")],
      reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["on it"]);

    await page.getByTestId("session-input").fill("again");
    await page.getByTestId("session-send").click();
    const state = page.getByTestId("event-pending-state");
    await expect(state).toHaveText("sending…");
    await page.clock.fastForward(25_000);
    await expect(state).toContainText("the laptop has not answered for");
    await expect(state).toContainText("it may be off the network");

    // the plane says the laptop went offline: the note says so
    plane.host.online = false;
    await page.clock.fastForward(60_000);
    await expect(state).toHaveText("the laptop is offline — it gets this once it is back");
  });

  test("a \"!\" command typed without a space is the one the laptop says as \"! cmd\"", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "ready")],
      reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["ready"]);
    const before = plane.sent.length;
    await page.getByTestId("session-input").fill("!ls -la");
    await page.getByTestId("session-send").click();
    await expect(page.getByTestId("event-pending")).toHaveCount(1);
    let cmd: { id?: string; type?: string } | undefined;
    await expect.poll(async () => {
      for (const b of plane.sent.slice(before)) {
        const c = await opened(b as never);
        if (c.type === "text") cmd = c;
      }
      return !!cmd;
    }).toBe(true);
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: true, error: null, id: cmd!.id }));
    // Claude Code's bash mode: the laptop says the command "! ls -la", and its output a result
    plane.feed.push(await sealed({ type: "chat", session: "s1", cursor: "200:bbbb", events: [
      { id: "b1", role: "user", text: "! ls -la", tool: "", is_error: false, ts: new Date().toISOString() },
      { id: "b2", role: "tool_result", text: "total 0", tool: "Bash", is_error: false, ts: new Date().toISOString() }] }));
    await expect(page.getByTestId("event-pending")).toHaveCount(0);
    await expect(page.getByTestId("event-user").last()).toHaveText("! ls -la");
  });

  test("a message the laptop typed is settled by the person's next message in the chat, whatever its words", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "working on it")],
      reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["working on it"]);
    const before = plane.sent.length;
    await page.getByTestId("session-input").fill("nothing in the terminal");
    await page.getByTestId("session-send").click();
    let cmd: { id?: string; type?: string } | undefined;
    await expect.poll(async () => {
      for (const b of plane.sent.slice(before)) {
        const c = await opened(b as never);
        if (c.type === "text") cmd = c;
      }
      return !!cmd;
    }).toBe(true);
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: true, error: null, id: cmd!.id }));
    await expect(page.getByTestId("event-pending-state")).toContainText("sent");
    // the transcript has it in other words (typed twice in one): the person's
    // message after it was sent is the agent reading it — the bubble goes
    const user = (id: string, text: string) => ({ id, role: "user", text, tool: "", is_error: false,
      ts: new Date().toISOString() });
    plane.feed.push(await sealed({ type: "chat", session: "s1", cursor: "200:bbbb",
      events: [user("u1", "nothing in the terminalnothing in the terminal")] }));
    await expect(page.getByTestId("event-user")).toHaveCount(1);
    await expect(page.getByTestId("event-pending")).toHaveCount(0);
  });

  test("a call Axor's rule refused is a quiet line in the chat, not the agent's red error", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const at = new Date().toISOString();
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: first!.id,
      events: [
        { id: "c1", role: "tool", text: "Bash: cat .env", tool: "Bash", is_error: false, ts: at },
        { id: "c2", role: "tool_result", text: "axor: rule 'secrets' refuses it — allow once from the phone",
          tool: "", is_error: true, ts: at },
        { id: "c3", role: "tool_result", text: "pytest: 2 failed", tool: "", is_error: true, ts: at }] }));
    // folded: the rule's refusal is not counted a failure
    await expect(page.getByTestId("event-tools")).toContainText("1 tool call· 1 failed· 1 refused by a rule");
    await expect(page.getByTestId("tool-step-refused")).toHaveCount(1);
    await page.getByTestId("event-tools").getByRole("button").first().click();
    await expect(page.getByTestId("event-refused")).toHaveCount(1);
    await expect(page.getByTestId("event-refused"))
      .toHaveText("Axor's rule refused this: rule 'secrets' refuses it — allow once from the phone");
    // the tool's own failure stays an error
    await expect(page.getByTestId("event-tool_result")).toHaveCount(1);
  });

  test("the agent's Markdown reads as text: bold, lists, code — no stars", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: first!.id,
      events: [said("e1", "## Plan\n\n**Sources**\n- the ticket, `api/locale.ts`\n- [docs](https://example.com/d)\n\n```\nnpm test\n```\nStart *now*?")] }));
    const reply = page.getByTestId("event-assistant");
    await expect(reply.locator("strong")).toHaveText("Sources");
    await expect(reply.locator("code").first()).toHaveText("api/locale.ts");
    await expect(reply.locator("pre")).toHaveText("npm test");
    await expect(reply.locator("a")).toHaveAttribute("href", "https://example.com/d");
    await expect(reply.locator("em")).toHaveText("now");
    await expect(reply).not.toContainText("**");
    await expect(reply).not.toContainText("##");
    await expect(reply).toContainText("•");
  });

  test("a message sent shows at once, is said sent on the laptop's result, and the transcript's own replaces it", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "on it")],
      reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["on it"]);
    const texts = async (from: number) => {
      const out = [];
      for (const b of plane.sent.slice(from)) {
        const c = await opened(b as never);
        if (c.type === "text") out.push(c);
      }
      return out;
    };

    // the agent is mid-turn: Claude Code writes the message to its transcript
    // only when it takes it — the bubble shows at once all the same
    const before = plane.sent.length;
    await page.getByTestId("session-input").fill("  also run the tests  ");
    await page.getByTestId("session-send").click();
    const bubble = page.getByTestId("event-pending");
    await expect(bubble.getByTestId("event-pending-text")).toHaveText("also run the tests");
    await expect(bubble.getByTestId("event-pending-state")).toHaveText("sending…");
    await expect(page.getByTestId("session-input")).toHaveValue("");
    await expect.poll(async () => (await texts(before)).length).toBe(1);
    const [cmd] = await texts(before);
    expect(cmd).toMatchObject({ session: "s1", text: "also run the tests", submit: true });
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: true, error: null, id: cmd.id }));
    await expect(bubble.getByTestId("event-pending-state")).toHaveText("sent · the agent reads it at its next turn");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-pending-390.png` });

    // closing the chat and opening it again keeps it
    const reopened = plane.sent.length;
    await page.getByTestId("sessions-back").click();
    await page.getByTestId("session-row-s1").click();
    await expect(page.getByTestId("event-pending-state")).toHaveText("sent · the agent reads it at its next turn");
    const asked = await history(plane, reopened);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [], cursor: "100:aaaa", id: asked!.id }));

    // the turn ends, the transcript has it: one bubble, the real one
    plane.feed.push(await sealed({ type: "chat", session: "s1", cursor: "200:bbbb", events: [
      { id: "u1", role: "user", text: "also run the tests", tool: "", is_error: false, ts: new Date().toISOString() }] }));
    await expect(page.getByTestId("event-user")).toHaveText(["also run the tests"]);
    await expect(page.getByTestId("event-pending")).toHaveCount(0);
    // yours stays where it was sent: on the right, as a chat reads
    const mine = (await page.getByTestId("event-user").boundingBox())!;
    const chat = (await page.getByTestId("speaker-you").boundingBox())!;
    expect(mine.x + mine.width).toBeGreaterThan(chat.x + chat.width - 50);
    expect(mine.x).toBeGreaterThan(chat.x + 100);
    await expect(page.getByText("also run the tests")).toHaveCount(1);

    // the same words again: the earlier event is not taken for them
    const again = plane.sent.length;
    await page.getByTestId("session-input").fill("also run the tests");
    await page.getByTestId("session-send").click();
    await expect(page.getByTestId("event-pending-state")).toHaveText("sending…");
    await expect(page.getByTestId("event-user")).toHaveCount(1);

    // refused on the laptop: said on the bubble (no toast), and sent again with retry
    await expect.poll(async () => (await texts(again)).length).toBe(1);
    const [cmd2] = await texts(again);
    plane.feed.push(await sealed({ type: "result", ref: 2, ok: false, id: cmd2.id,
      error: "the agent no longer runs in that terminal — nothing was typed" }));
    await expect(page.getByTestId("event-pending-state"))
      .toHaveText("not sent: the agent no longer runs in that terminal — nothing was typed");
    await expect(page.getByTestId("sessions-toast")).toHaveCount(0);
    const retried = plane.sent.length;
    await page.getByTestId("event-pending-retry").click();
    await expect(page.getByTestId("event-pending-state")).toHaveText("sending…");
    await expect.poll(async () => (await texts(retried)).length).toBe(1);
    const [cmd3] = await texts(retried);
    expect(cmd3).toMatchObject({ text: "also run the tests" });
    plane.feed.push(await sealed({ type: "result", ref: 3, ok: true, error: null, id: cmd3.id }));
    await expect(page.getByTestId("event-pending-state")).toHaveText("sent · the agent reads it at its next turn");
    await expect(page.getByTestId("event-pending")).toHaveCount(1);
    // the plane restarting (a deploy: 502 for a while): the message is said
    // again by itself, the same message id each time, and is sent once
    let down = 2;
    const tried: string[] = [];
    await page.route("**/v1/remote/hosts/*/send", async (r) => {
      if (down > 0) {
        down -= 1;
        tried.push(r.request().postData()!);
        await r.fulfill({ status: 502, body: "<html>502 Bad Gateway</html>" });
      } else await r.fallback();
    });
    const away = plane.sent.length;
    await page.getByTestId("session-input").fill("revert later?");
    await page.getByTestId("session-send").click();
    await expect.poll(async () => (await texts(away)).length, { timeout: 15_000 }).toBe(1);
    const [resent] = await texts(away);
    expect(resent).toMatchObject({ text: "revert later?", mid: expect.any(String) });
    expect(tried).toHaveLength(2);
    for (const t of tried) expect((await opened(JSON.parse(t))).mid).toBe(resent.mid);
    expect(resent.mid).not.toBe(cmd.mid);
    plane.feed.push(await sealed({ type: "result", ref: 2, ok: true, error: null, id: resent.id }));
    await expect(page.getByTestId("event-pending-state").last()).toHaveText("sent · the agent reads it at its next turn");
    await page.unroute("**/v1/remote/hosts/*/send");
  });

  test("a plane that restarted knows no laptop yet: the laptop stays as it was, not offline and empty", async ({ page }) => {
    test.setTimeout(60_000);
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    let down = false;
    let asked = 0;
    await page.route((url) => url.pathname.startsWith("/v1/"), (r) => (down
      ? r.fulfill({ status: 502, contentType: "text/html", body: "<html>502 Bad Gateway</html>" }) : r.fallback()));
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("real")], terminals: ["tmux"] }));
    await expect(page.getByTestId("session-row-real")).toBeVisible();
    down = true;
    await expect(page.getByTestId("plane-away")).toContainText("Axor is updating");
    await expect(page.getByTestId("session-row-real")).toBeVisible();
    // up again, with nothing in its memory: the feed says so
    plane.host = { ...plane.host, online: false, last_seen: null, devices: [], terminals: [] };
    await page.route("**/v1/remote/hosts", (r) => { asked += 1; return r.fallback(); });
    await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 1, reset: true } }), { times: 1 });
    down = false;
    await expect(page.getByTestId("plane-away")).toBeHidden();
    await expect.poll(() => asked).toBeGreaterThan(0);
    const host = page.getByTestId(`sessions-host-${M}`);
    await expect(page.getByTestId("session-row-real")).toBeVisible();
    await expect(host).toContainText("online");
    await expect(host).not.toContainText("offline");
    // a laptop that does not come back is said offline soon after
    await expect(host).toContainText("offline", { timeout: 25_000 });
  });

  test("a table reads as a table: its columns line up, a wide one scrolls in its own box", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const long = "a notification centre: only push today, a list of the latest and a read mark are needed";
    const reply = "### B. A small backend\n\n| # | What | Missing | Size |\n|---|:---|---|---:|\n"
      + `| B1 | **Bell** | ${long} | S / M |\n| B2 | Search in the header: sessions, runs, skills, memory | only \`/runs/search\` | M |\n\nafter the table`;
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: first!.id,
      events: [said("t", reply)] }));
    const table = page.getByTestId("chat-table");
    await expect(table).toHaveCount(1);
    await expect(table.locator("th")).toHaveText(["#", "What", "Missing", "Size"]);
    await expect(table.locator("tbody tr")).toHaveCount(2);
    await expect(table.locator("tbody tr").first().locator("td").nth(1).locator("strong")).toHaveText("Bell");
    await expect(table.locator("code")).toHaveText("/runs/search");
    await expect(page.getByTestId("event-assistant")).not.toContainText("|---");
    await expect(page.getByTestId("event-assistant")).toContainText("after the table");
    // the page never scrolls sideways: the table does, in its box
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const fit = await table.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(fit.scroll).toBeGreaterThan(fit.client);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-table-390.png` });
  });

  test("a reply copies, its code block copies, a file it names downloads from the laptop, the chat goes back down", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const reply = "The report is in `out/report.pdf`, see `host.notify`.\n\n```\nnpm run build\n```"
      + "\n\nThe answer to send:\n\n> Hi Ana,\n>\n> 1. **It was not us.** Every version.\n> 2. One address.";
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: first!.id,
      events: [...Array.from({ length: 30 }, (_, i) => said(`e${i}`, `line ${i}\n\nmore of it`)), said("last", reply)] }));
    const last = page.getByTestId("event-assistant").last();
    await expect(last).toContainText("The report is in");

    // the whole reply, as written; the code block alone
    await page.getByTestId("event-assistant-copy").last().click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(reply);
    await last.getByTestId("chat-code-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("npm run build");
    // a quote reads without its ">" marks, and copies as text to paste
    const quote = last.getByTestId("chat-quote");
    await expect(quote).toContainText("Hi Ana,");
    expect(await quote.innerText()).not.toContain(">");
    await quote.getByTestId("chat-quote-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Hi Ana,\n\n1. It was not us. Every version.\n2. One address.");

    // a file's path gets a download, a function's name none
    await expect(last.getByTestId("chat-file-download")).toHaveCount(1);
    const before = plane.sent.length;
    const asked = async () => {
      const out = [];
      for (const b of plane.sent.slice(before)) {
        const c = await opened(b as never);
        if (c.type === "file") out.push(c);
      }
      return out;
    };
    const downloaded = page.waitForEvent("download");
    await last.getByTestId("chat-file-download").click();
    await expect.poll(async () => (await asked()).length).toBe(1);
    const pdf = Buffer.from("%PDF-1.4 a report");
    const [ask] = await asked();
    expect(ask).toMatchObject({ session: "s1", path: "out/report.pdf", offset: 0 });
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: true, error: null, id: ask.id,
      file: { name: "report.pdf", type: "application/pdf", size: pdf.length, data: pdf.toString("base64") } }));
    const got = await downloaded;
    expect(got.suggestedFilename()).toBe("report.pdf");
    expect(readFileSync((await got.path())!)).toEqual(pdf);

    // read up the chat: a button takes it back to the newest
    const chat = page.getByTestId("session-chat");
    await expect(page.getByTestId("session-to-end")).toHaveCount(0);
    await chat.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
    await page.getByTestId("session-to-end").click();
    await expect.poll(() => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(40);
    await expect(page.getByTestId("session-to-end")).toHaveCount(0);

    // the box grows with what is typed, at 16px (iOS does not zoom in on it)
    const input = page.getByTestId("session-input");
    const one = (await input.boundingBox())!.height;
    await input.fill("a\nb\nc\nd");
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThan(one + 30);
    expect(await input.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
  });

  test("a picture pasted on the laptop, and one sent from another device, come from the laptop in sealed pieces", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const before = plane.sent.length;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(600).fill(7)]);
    plane.feed.push(await sealed({ type: "chat", session: "s1", reset: true, cursor: "100:aaaa", id: first!.id,
      events: [
        { id: "u1:0", role: "user", text: "what is wrong here", tool: "", is_error: false, ts: new Date().toISOString() },
        { id: "u1:1", role: "user", text: "", tool: "", is_error: false, ts: new Date().toISOString(),
          image: { type: "image/png", size: png.length } },
        { id: "u2", role: "user", tool: "", is_error: false, ts: new Date().toISOString(),
          text: "and this\n\nAttached files:\n/home/me/.axor/uploads/claude-code_s1/other.png" }] }));
    // each asked for, sealed; the answers come in two pieces
    const asked = async () => {
      const out = [];
      for (const b of plane.sent.slice(before)) {
        const c = await opened(b as never);
        if (c.type === "image") out.push(c);
      }
      return out;
    };
    await expect.poll(async () => (await asked()).length).toBe(2);
    expect(plane.sent.slice(before).every((b) => b.type === "sealed")).toBe(true);
    const [byEvent, byPath] = await asked();
    expect(byEvent).toMatchObject({ session: "s1", event: "u1:1", offset: 0 });
    expect(byPath).toMatchObject({ session: "s1", path: "/home/me/.axor/uploads/claude-code_s1/other.png", offset: 0 });
    await expect(page.getByTestId("event-user-image")).toContainText("picture");
    const piece = (c: { id: unknown }, from: number, to: number, ref: number) => sealed({ type: "result", ref, ok: true,
      error: null, id: c.id, image: { type: "image/png", size: png.length, data: png.subarray(from, to).toString("base64") } });
    plane.feed.push(await piece(byEvent, 0, 300, 1));
    await expect.poll(async () => (await asked()).length).toBe(3);
    const next = (await asked())[2];
    expect(next).toMatchObject({ event: "u1:1", offset: 300 });
    plane.feed.push(await piece(next, 300, png.length, 2));
    await expect(page.getByTestId("event-user-image-image")).toBeVisible();
    // the two pieces, put together, are what the image shows
    const shown = await page.getByTestId("event-user-image-image").evaluate(async (img: HTMLImageElement) =>
      [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
    expect(Buffer.from(shown)).toEqual(png);
    // the other device's file: refused, said, and asked again on a tap
    plane.feed.push(await sealed({ type: "result", ref: 3, ok: false, id: byPath.id,
      error: "that picture is not on this machine any more" }));
    await expect(page.getByTestId("event-user-file-error")).toContainText("not on this machine any more");
  });

  test("files attached to a message go sealed in pieces, and the laptop's paths match the transcript", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);          // the sync
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e1", "on it")],
      reset: true, cursor: "100:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["on it"]);
    const commands = async (from: number, type: string) => {
      const out = [];
      for (const b of plane.sent.slice(from)) {
        const c = await opened(b as never);
        if (c.type === type) out.push(c);
      }
      return out;
    };

    // a photo, a log that takes two pieces, and one too large to go
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const log = Buffer.alloc(400 * 1024, 0x61);
    await page.getByTestId("session-attach-input").setInputFiles([
      { name: "shot.png", mimeType: "image/png", buffer: png },
      { name: "log.txt", mimeType: "text/plain", buffer: log },
      { name: "huge.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(20 * 1024 * 1024 + 1) },
    ]);
    const chips = page.getByTestId("session-attachment");
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0).locator("img")).toHaveCount(1);              // an image shows itself
    await expect(chips.nth(2).getByTestId("session-attachment-error")).toHaveText("too large — 20 MB at most");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-attach-390.png` });

    const before = plane.sent.length;
    await page.getByTestId("session-input").fill("what broke?");
    await page.getByTestId("session-send").click();
    await expect(chips).toHaveCount(0);
    const bubble = page.getByTestId("event-pending");
    // the image shows itself in the bubble, the log by its name
    await expect(bubble.getByTestId("event-pending-file")).toHaveCount(2);
    await expect(bubble.getByTestId("event-pending-file-image")).toHaveAttribute("alt", "shot.png");
    await expect(bubble.getByTestId("event-pending-file").nth(1)).toHaveText(/log\.txt/);
    await expect(bubble.getByTestId("event-pending-state")).toHaveText("sending 2 files · 0%");

    // each piece is answered before the next goes
    for (let i = 1; i <= 3; i++) {
      await expect.poll(async () => (await commands(before, "upload")).length).toBe(i);
      const up = (await commands(before, "upload"))[i - 1];
      plane.feed.push(await sealed({ type: "result", ref: i, ok: true, error: null, id: up.id }));
    }
    const ups = await commands(before, "upload");
    expect(ups.map((u) => [u.name, u.size, u.offset])).toEqual([
      ["shot.png", png.length, 0], ["log.txt", log.length, 0], ["log.txt", log.length, 384 * 1024]]);
    expect(Buffer.from(ups[0].data as string, "base64")).toEqual(png);
    expect(ups[1].upload).toBe(ups[2].upload);
    expect(ups[0].session).toBe("s1");
    // nothing of the files in the clear: the plane saw sealed envelopes only
    expect(plane.sent.slice(before).every((b) => b.type === "sealed")).toBe(true);

    await expect.poll(async () => (await commands(before, "text")).length).toBe(1);
    const [cmd] = await commands(before, "text");
    expect(cmd).toMatchObject({ session: "s1", text: "what broke?", submit: true, files: [ups[0].upload, ups[1].upload] });
    const typed = "what broke?\n\nAttached files:\n/home/me/.axor/uploads/claude-code_s1/shot.png\n"
      + "/home/me/.axor/uploads/claude-code_s1/log.txt";
    plane.feed.push(await sealed({ type: "result", ref: 4, ok: true, error: null, id: cmd.id, typed }));
    await expect(bubble.getByTestId("event-pending-state")).toHaveText("sent · the agent reads it at its next turn");

    // the transcript has what the laptop typed: the real bubble, its files as chips
    plane.feed.push(await sealed({ type: "chat", session: "s1", cursor: "200:bbbb", events: [
      { id: "u1", role: "user", text: typed, tool: "", is_error: false, ts: new Date().toISOString() }] }));
    await expect(page.getByTestId("event-pending")).toHaveCount(0);
    const mine = page.getByTestId("event-user");
    await expect(mine).toHaveCount(1);
    // sent from here: the image stays one to see, not a name
    await expect(mine.getByTestId("event-user-file-image")).toHaveAttribute("alt", "shot.png");
    await expect(mine.getByTestId("event-user-file").nth(1)).toHaveText("log.txt");
    await expect(mine).not.toContainText(".axor/uploads");

    // a picture alone: Claude Code makes the typed path an image of its own and
    // writes "[Image #2]" where it was — still this message, sent, shown once
    const solo = plane.sent.length;
    await page.getByTestId("session-attach-input").setInputFiles([{ name: "alone.png", mimeType: "image/png", buffer: png }]);
    await page.getByTestId("session-send").click();
    await expect.poll(async () => (await commands(solo, "upload")).length).toBe(1);
    const [soloUp] = await commands(solo, "upload");
    plane.feed.push(await sealed({ type: "result", ref: 10, ok: true, error: null, id: soloUp.id }));
    await expect.poll(async () => (await commands(solo, "text")).length).toBe(1);
    const [soloCmd] = await commands(solo, "text");
    plane.feed.push(await sealed({ type: "result", ref: 11, ok: true, error: null, id: soloCmd.id,
      typed: "Attached files:\n/home/me/.axor/uploads/claude-code_s1/alone.png" }));
    const now = new Date().toISOString();
    plane.feed.push(await sealed({ type: "chat", session: "s1", cursor: "300:cccc", events: [
      { id: "u2:0", role: "user", text: "[Image #2]Attached files:", tool: "", is_error: false, ts: now },
      { id: "u2:1", role: "user", text: "", tool: "", is_error: false, ts: now, image: { type: "image/png", size: png.length } }] }));
    await expect(page.getByTestId("event-pending")).toHaveCount(0);
    await expect(page.getByTestId("event-user-image")).toHaveCount(1);
    await expect(mine).toHaveCount(1);                       // no bubble of "[Image #2]Attached files:"
    await expect(page.getByText("[Image #2]", { exact: false })).toHaveCount(0);

    // a screenshot pasted into the box is attached, under a name of its own
    await page.getByTestId("session-input").focus();
    await page.evaluate((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], "image.png", { type: "image/png" }));
      const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      document.querySelector('[data-testid="session-input"]')!.dispatchEvent(ev);
    }, [...png]);
    await expect(chips).toHaveCount(1);
    await expect(chips.nth(0)).toHaveAttribute("title", /^pasted-\d{6}\.png$/);
    await expect(chips.nth(0).locator("img")).toHaveCount(1);
    await chips.nth(0).getByRole("button", { name: /Remove/ }).click();
    await expect(chips).toHaveCount(0);

    // refused on the laptop: said on the file's chip and the bubble
    const again = plane.sent.length;
    await page.getByTestId("session-attach-input").setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: png }]);
    await page.getByTestId("session-send").click();
    await expect.poll(async () => (await commands(again, "upload")).length).toBe(1);
    const [up] = await commands(again, "upload");
    plane.feed.push(await sealed({ type: "result", ref: 5, ok: false, id: up.id,
      error: "the laptop could not save the file: No space left on device" }));
    const refused = page.getByTestId("event-pending");
    await expect(refused.getByTestId("event-pending-file-error"))
      .toHaveText("the laptop could not save the file: No space left on device");
    await expect(refused.getByTestId("event-pending-state")).toContainText("not sent: shot.png:");
    expect(await commands(again, "text")).toHaveLength(0);
  });

  test("forgetting the machine's key takes its cached chats with it", async ({ page }) => {
    await mockPlane(page, { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
      terminals: ["tmux"], sealed: true, devices: [{ ...listed[0], id: "d-someone-else" }], sessions: [] });
    await storeKeys(page);
    await page.evaluate(({ slot, dev }) => new Promise<void>((done) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onsuccess = () => {
        const t = req.result.transaction("keys", "readwrite");
        t.objectStore("keys").put({ deviceId: dev, events: [], cursor: "1:x", session: null }, slot);
        t.oncomplete = () => { req.result.close(); done(); };
      };
    }), { slot: `chat:${M}|s1`, dev: DEV });
    await page.goto("/#/sessions");
    expect(await cachedChat(page)).not.toBeNull();
    await page.getByTestId("forget-key").click();
    await expect(page.getByTestId("host-unpaired")).toBeVisible();
    await expect.poll(() => cachedChat(page)).toBeNull();
  });

  /** A chat cached on this device for s1, as saveChat keeps it (with the session as last listed). */
  const seedChat = (page: Page, events: unknown[], cursor: string) => page.evaluate(({ slot, dev, events, cursor, s }) =>
    new Promise<void>((done) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onsuccess = () => {
        const t = req.result.transaction("keys", "readwrite");
        t.objectStore("keys").put({ deviceId: dev, events, cursor, session: s }, slot);
        t.oncomplete = () => { req.result.close(); done(); };
      };
    }), { slot: `chat:${M}|s1`, dev: DEV, events, cursor, s: session("s1", "working") });
  const sealedHost = () => ({ machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(),
    terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });

  test("a cached chat says it is updating while the laptop is asked; not updated, with retry, when the ask fails", async ({ page }) => {
    const plane = await mockPlane(page, sealedHost());
    await storeKeys(page);
    await seedChat(page, [said("e1", "one"), said("e2", "two")], "100:aaaa");

    // the plane refuses the ask: the cached chat stays, said not updated
    plane.failSends = true;
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(page.getByTestId("event-assistant")).toHaveText(["one", "two"]);
    await expect(page.getByTestId("history-not-updated")).toContainText("not updated");
    await expect(page.getByTestId("history-updating")).toHaveCount(0);
    // at the chat's end, where the next message comes, not at its top
    const below = async (id: string) => (await page.getByTestId(id).boundingBox())!.y
      > (await page.getByTestId("event-assistant").last().boundingBox())!.y;
    await expect(page.getByTestId("session-chat").getByTestId("history-not-updated")).toBeVisible();
    expect(await below("history-not-updated")).toBe(true);

    // retry: "updating…" while the laptop is asked, gone with its answer
    plane.failSends = false;
    const before = plane.sent.length;
    await page.getByTestId("history-not-updated").getByRole("button", { name: "retry" }).click();
    await expect(page.getByTestId("session-chat").getByTestId("history-updating")).toBeVisible();
    expect(await below("history-updating")).toBe(true);
    await expect(page.getByTestId("history-not-updated")).toHaveCount(0);
    const asked = await history(plane, before);
    expect(asked).toMatchObject({ type: "history", session: "s1", after: "100:aaaa" });
    await expect(page.getByTestId("history-updating")).toBeVisible();
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [said("e3", "three")], cursor: "300:cccc",
      id: asked!.id }));
    await expect(page.getByTestId("event-assistant")).toHaveText(["one", "two", "three"]);
    await expect(page.getByTestId("history-updating")).toHaveCount(0);
    await expect(page.getByText("loading…")).toHaveCount(0);
  });

  test("while the agent works: the call with no result spins, and the chat's last line says what it ran and since when", async ({ page }) => {
    const tool = (id: string, role: string, text: string) => ({ id, role, text, tool: "Read", is_error: false, ts: "" });
    const plane = await mockPlane(page, sealedHost());
    await storeKeys(page);
    await seedChat(page, [{ ...said("u1", "fix the test"), role: "user" },
      tool("t1", "tool", "Read: src/a.ts"), tool("r1", "tool_result", "ok"),
      tool("t2", "tool", "Read: src/app.ts")], "100:aaaa");
    await page.goto(`/#/sessions/${M}/s1`);
    const asked = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [], cursor: "100:aaaa", id: asked!.id }));
    const working = (more: Record<string, unknown> = {}) => sealed({ type: "sessions", terminals: ["tmux"],
      sessions: [{ ...session("s1", "working"), last_tool: "Read: src/app.ts",
        updated: new Date(Date.now() - 125_000).toISOString(), ...more }] });
    plane.feed.push(await working());

    // the first call is done, the second runs now
    const run = page.getByTestId("event-tools");
    await expect(run.getByTestId("tool-step-done")).toHaveCount(1);
    await expect(run.getByTestId("tool-step-running")).toHaveCount(1);
    const line = page.getByTestId("session-working");
    await expect(line).toHaveText("working· Read: src/app.ts· 2 min");

    // its result comes: done too; the line stays while the agent works
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [tool("r2", "tool_result", "ok")], cursor: "200:bbbb" }));
    await expect(run.getByTestId("tool-step-done")).toHaveCount(2);
    await expect(run.getByTestId("tool-step-running")).toHaveCount(0);
    await expect(line).toBeVisible();

    // a call with no result while the session is no longer working is not "running"; the line is gone
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [tool("t3", "tool", "Bash: pytest")], cursor: "300:cccc" }));
    await expect(run.getByTestId("tool-step-running")).toHaveCount(1);
    plane.feed.push(await working({ status: "done" }));
    await expect(line).toHaveCount(0);
    await expect(run.getByTestId("tool-step-running")).toHaveCount(0);
  });

  test("history coming in does not take the chat from under the finger, and the chat follows again after", async ({ page }) => {
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    const long = (i: number) => said(`a${i}`, `step ${i}\n${"a long line of the agent's answer ".repeat(12)}`);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: Array.from({ length: 10 }, (_, i) => long(i)),
                                   reset: true, cursor: "10:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant").last()).toContainText("step 9");
    const chat = page.getByTestId("session-chat");
    const atBottom = () => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4);
    await expect.poll(atBottom).toBe(true);
    const touch = (type: string) => chat.evaluate((el, type) => {
      const t = new Touch({ identifier: 1, target: el, clientX: 200, clientY: 400 });
      el.dispatchEvent(new TouchEvent(type, { touches: type === "touchend" ? [] : [t], changedTouches: [t], bubbles: true }));
    }, type);
    // a finger on the chat: the part that comes in now stays below it
    await touch("touchstart");
    const before = await chat.evaluate((el) => el.scrollTop);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [long(10), long(11)], cursor: "12:bbbb" }));
    await expect(page.getByTestId("event-assistant").last()).toContainText("step 11");
    await page.waitForTimeout(300);
    expect(await chat.evaluate((el) => el.scrollTop)).toBe(before);
    // the finger moves a little, not up: the chat still follows once it is let go
    await chat.evaluate((el) => { el.scrollTop += 3; });
    await page.waitForTimeout(100);
    await touch("touchend");
    // the glide over, it catches up with what came in meanwhile, by itself
    await expect.poll(atBottom, { timeout: 3000 }).toBe(true);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [long(12)], cursor: "13:cccc" }));
    await expect(page.getByTestId("event-assistant").last()).toContainText("step 12");
    await expect.poll(atBottom).toBe(true);
    // scrolled up by the reader, it stays where it was read
    await chat.evaluate((el) => { el.scrollTop = 0; });
    await page.waitForTimeout(1400);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: [long(13)], cursor: "14:dddd" }));
    await expect(page.getByTestId("event-assistant").last()).toContainText("step 13");
    await page.waitForTimeout(300);
    expect(await chat.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test("the keyboard comes and goes: the session fits what it leaves, and the page under it never scrolls", async ({ page }) => {
    // iOS's keyboard, as visualViewport says it: shorter, and moved down the page
    await page.addInitScript(() => {
      const vv = Object.assign(new EventTarget(), { height: innerHeight, width: innerWidth, offsetTop: 0, offsetLeft: 0,
        pageTop: 0, pageLeft: 0, scale: 1 });
      Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
    });
    const plane = await mockPlane(page, { machine_id: M, host: "laptop", online: true,
      last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true, devices: listed, sessions: [] });
    await storeKeys(page);
    await page.goto("/#/sessions");
    await expect.poll(() => plane.sent.length).toBeGreaterThan(0);
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const first = await history(plane, 0);
    plane.feed.push(await sealed({ type: "chat", session: "s1", events: Array.from({ length: 20 }, (_, i) =>
      said(`a${i}`, `step ${i}\n${"a long line of the agent's answer ".repeat(12)}`)), reset: true, cursor: "20:aaaa", id: first!.id }));
    await expect(page.getByTestId("event-assistant").last()).toContainText("step 19");

    const screen = page.getByTestId("sessions-fullscreen");
    const chat = page.getByTestId("session-chat");
    expect(await page.evaluate(() => [getComputedStyle(document.documentElement).overflow,
      getComputedStyle(document.body).overflow])).toEqual(["hidden", "hidden"]);
    expect(await chat.evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe("contain");

    const keyboard = (height: number, top: number, left = 0) => page.evaluate(([h, t, l]) => {
      const vv = window.visualViewport as unknown as { height: number; offsetTop: number; offsetLeft: number } & EventTarget;
      vv.height = h; vv.offsetTop = t; vv.offsetLeft = l;
      vv.dispatchEvent(new Event("resize"));
    }, [height, top, left]);
    const box = async () => { const b = (await screen.boundingBox())!; return [b.x, b.y, b.width, b.height]; };
    await keyboard(500, 200);
    await expect.poll(box).toEqual([0, 200, 390, 500]);
    // iOS moved the visible part sideways too: the session follows it, not cut off on the left
    await keyboard(500, 200, 14);
    await expect.poll(box).toEqual([14, 200, 390, 500]);
    // iOS moved the page for the keyboard; gone, it goes back
    await page.evaluate(() => window.scrollTo(0, 300));
    await keyboard(844, 0);
    await expect.poll(box).toEqual([0, 0, 390, 844]);
    expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  });

  test("a long chat opens at once with its newest items; Show earlier adds more above, keeping the place", async ({ page }) => {
    // 1000 events, as many as the phone keeps: messages and runs of tool calls
    const tool = (id: string, role: string, text: string) => ({ id, role, text, tool: "Bash", is_error: false, ts: "" });
    const events: unknown[] = [];
    for (let i = 0; events.length < 999; i++) {
      events.push({ ...said(`u${i}`, `question ${i}`), role: "user" });
      events.push(said(`a${i}`, `answer ${i}\n${"a long line of the agent's answer, with words. ".repeat(12)}`));
      for (let k = 0; k < 3; k++) {
        events.push(tool(`t${i}-${k}`, "tool", `Bash: grep -n thing file${k}`), tool(`r${i}-${k}`, "tool_result", "file:1: thing\n".repeat(10)));
      }
    }
    events.push(said("last", "the newest message"));
    const plane = await mockPlane(page, sealedHost());
    await storeKeys(page);
    await seedChat(page, events, "100:aaaa");

    // under a phone's CPU: the newest message is there within the budget
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const t0 = Date.now();
    await page.goto(`/#/sessions/${M}/s1`);
    await expect(page.getByTestId("event-assistant").last()).toHaveText("the newest message", { timeout: 15_000 });
    expect(Date.now() - t0).toBeLessThan(10_000);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("s1", "working")], terminals: ["tmux"] }));

    // only the newest 40 items are drawn, at the bottom; tool calls folded
    const chat = page.getByTestId("session-chat");
    const items = chat.locator("[data-testid=event-user], [data-testid=event-assistant], [data-testid=event-tools]");
    await expect(items).toHaveCount(40);
    await expect(chat.getByTestId("event-tool")).toHaveCount(0);
    const atBottom = () => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4);
    await expect.poll(atBottom).toBe(true);
    const earlier = page.getByTestId("chat-earlier");
    await expect(earlier).toHaveText(/Show earlier \(\d+\)/);

    // Show earlier: 40 more above; what was first stays where it was on the screen
    await earlier.scrollIntoViewIfNeeded();
    const first = (await items.first().elementHandle())!;
    const y = (await first.boundingBox())!.y;
    await earlier.click();
    await expect(items).toHaveCount(80);
    expect(Math.abs((await first.boundingBox())!.y - y)).toBeLessThan(40);
  });
});

// Resume: an ended session, or one in a terminal Axor cannot type into, goes on
// in a new pane on the laptop (the agent's own resume, the same session id), so
// the screen with its chat turns live. Never offered while its agent runs.
test.describe("remote sessions: resume", () => {
  const hostOf = (more: Record<string, unknown> = {}) => ({ machine_id: M, host: "laptop", online: true,
    last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true,
    devices: [{ ...listed[0], allow_spawn: true }], sessions: [], ...more });
  const SESSIONS = [
    { ...session("running", "done") },
    { ...session("ended", "ended"), controllable: false, terminal: "" },
    { ...session("readonly", "done"), controllable: false, terminal: "" },
    { ...session("busy", "working"), controllable: false, terminal: "" },
    // its WezTerm did not answer, yet its agent still runs there
    { ...session("quiet", "done"), controllable: false, terminal: "", runs_there: true }];
  const open = (page: Page, id: string) => page.evaluate(({ m, id }) => { location.hash = `#/sessions/${m}/${id}`; },
    { m: M, id });

  test("after /clear the chat goes on in the new session, with no Resume and one row", async ({ page }) => {
    const plane = await mockPlane(page, hostOf());
    await storeKeys(page);
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [
      { ...session("before", "ended"), next: "after" }, { ...session("after", "done") }] }));
    await expect(page.getByTestId("session-row-after")).toBeVisible();
    await expect(page.getByTestId("session-row-before")).toHaveCount(0);
    await open(page, "before");
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#/sessions/${M}/after`);
    await expect(page.getByTestId("session-input")).toBeEnabled();
    await expect(page.getByTestId("session-resume")).toHaveCount(0);
  });

  for (const [where, viewport] of [["on a phone", { width: 390, height: 844 }], ["on a desktop", { width: 1280, height: 800 }]] as const) {
    test.describe(where, () => {
      test.use({ viewport });

      test("offered on an ended and a read-only session, not on a running one; it goes sealed and the screen turns live", async ({ page }) => {
        const plane = await mockPlane(page, hostOf());
        await storeKeys(page);
        await page.goto("/#/sessions");
        plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: SESSIONS }));
        await expect(page.getByTestId("session-row-ended")).toBeVisible();

        await open(page, "running");
        await expect(page.getByTestId("session-input")).toBeEnabled();
        await expect(page.getByTestId("session-resume")).toHaveCount(0);
        await open(page, "busy");
        await expect(page.getByTestId("session-readonly")).toHaveText(
          "read only: it runs in a terminal Axor cannot type into — once it is closed there, resume it here");
        await expect(page.getByTestId("session-resume")).toHaveCount(0);
        await open(page, "quiet");
        await expect(page.getByTestId("session-readonly")).toHaveText(
          "read only for now: it is open on the laptop, but its terminal did not answer — type there, or wait a moment");
        await expect(page.getByTestId("session-resume")).toHaveCount(0);
        await open(page, "readonly");
        await expect(page.getByTestId("session-resume")).toBeEnabled();
        await expect(page.getByTestId("session-readonly")).toContainText("then resume it in a new one");

        await open(page, "ended");
        await expect(page.getByTestId("session-readonly")).toHaveText(
          "this session has ended — resume it to go on with the same chat");
        const resume = page.getByTestId("session-resume");
        await expect(resume).toBeEnabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/resume-${viewport.width}.png` });
        const before = plane.sent.length;
        await resume.click();
        await expect.poll(() => plane.sent.length).toBeGreaterThan(before);
        const cmd = await opened(plane.sent[plane.sent.length - 1] as never);
        expect(cmd).toMatchObject({ type: "resume", session: "ended" });
        await expect(resume).toBeDisabled();
        await expect(resume).toHaveText("Resuming…");
        // the laptop refuses: said where it runs, and the button is back
        plane.feed.push(await sealed({ type: "result", ref: 1, ok: false, id: cmd.id,
          error: "it still runs in its tmux pane on this machine — type into it from its screen" }));
        await expect(page.getByTestId("session-resume-refused")).toHaveText(
          "it still runs in its tmux pane on this machine — type into it from its screen");
        await expect(resume).toBeEnabled();
        // an older laptop sends WezTerm's own stderr: said in words instead
        // (the last one sent is a resume already: wait for the next)
        let sentSoFar = plane.sent.length;
        await resume.click();
        await expect.poll(() => plane.sent.length).toBeGreaterThan(sentSoFar);
        await expect.poll(async () => (await opened(plane.sent[plane.sent.length - 1] as never)).type).toBe("resume");
        const again = await opened(plane.sent[plane.sent.length - 1] as never);
        plane.feed.push(await sealed({ type: "result", ref: 2, ok: false, id: again.id,
          error: 'C:\\Program Files\\WezTerm\\wezterm.EXE cli --no-auto-start: 23:06:13.959 ERROR wezterm > '
            + 'failed to connect to Socket("C:\\Users\\a\\sock"): connecting to C:\\Users\\a\\sock; terminating' }));
        await expect(page.getByTestId("session-resume-refused")).toHaveText(
          "WezTerm is not running on this computer — open it, then try again");
        await expect(resume).toBeEnabled();
        // tapped again, it opens: the same row comes back live, with no button
        sentSoFar = plane.sent.length;
        await resume.click();
        await expect.poll(() => plane.sent.length).toBeGreaterThan(sentSoFar);
        await expect.poll(async () => (await opened(plane.sent[plane.sent.length - 1] as never)).type).toBe("resume");
        plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"],
          sessions: SESSIONS.map((s) => (s.id === "ended" ? { ...s, status: "done", controllable: true, terminal: "tmux" } : s)) }));
        await expect(page.getByTestId("session-resume")).toHaveCount(0);
        await expect(page.getByTestId("session-readonly")).toHaveCount(0);
        await expect(page.getByTestId("session-input")).toBeEnabled();
      });

      test("sessions ended over ten minutes ago wait in a collapsed group at the bottom, newest first; one opens with Resume", async ({ page }) => {
        const plane = await mockPlane(page, hostOf());
        await storeKeys(page);
        await page.goto("/#/sessions");
        const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
        const gone = (id: string, min: number, topic: string) => ({ ...session(id, "ended"), controllable: false,
          terminal: "", updated: ago(min), topic, cwd: `/home/me/projects/${id}` });
        plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [
          { ...session("running", "done") },
          { ...gone("just-ended", 2, "a moment ago") },
          gone("morning", 300, "rate limiter for the login endpoint"),
          gone("lunch", 120, "fix the flaky upload test")] }));
        // the live list as before: an ended one stays there ten minutes
        await expect(page.getByTestId("session-row-running")).toBeVisible();
        await expect(page.getByTestId("session-row-just-ended")).toBeVisible();
        await expect(page.getByTestId("session-row-lunch")).toHaveCount(0);
        const toggle = page.getByTestId("sessions-ended-toggle");
        await expect(toggle).toHaveText("Ended — last 24 h (2)");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(page.locator("[data-testid^=ended-row-]")).toHaveCount(0);
        await toggle.click();
        const rows = page.locator("[data-testid^=ended-row-]");
        await expect(rows).toHaveCount(2);
        expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-testid"))))
          .toEqual(["ended-row-lunch", "ended-row-morning"]);
        const lunch = page.getByTestId("ended-row-lunch");
        await expect(lunch).toContainText("fix the flaky upload test");
        await expect(lunch.getByTestId("ended-folder")).toHaveText("/home/me/projects/lunch");
        await expect(lunch.getByTestId("ended-agent")).toHaveText("Claude Code");
        await expect(lunch.getByTestId("ended-when")).toContainText("ended");
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/ended-group-${viewport.width}.png`, fullPage: true });
        await lunch.click();
        await expect(page.getByTestId("session-readonly")).toHaveText(
          "this session has ended — resume it to go on with the same chat");
        await expect(page.getByTestId("session-resume")).toBeEnabled();
        await page.getByTestId("session-resume").click();
        await expect.poll(async () => (await opened(plane.sent[plane.sent.length - 1] as never)))
          .toMatchObject({ type: "resume", session: "lunch" });
      });
    });
  }

  test.describe("on a phone", () => {
    const viewport = { width: 390, height: 844 };
    test.use({ viewport });

    test("a WSL session out of reach says to restart WSL, and once it ended after that, Resume", async ({ page }) => {
      const plane = await mockPlane(page, hostOf());
      await storeKeys(page);
      await page.goto("/#/sessions");
      const wsl = { ...session("wsl", "working"), controllable: false, terminal: "", unreachable: "wsl_interop" };
      plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [wsl] }));
      await expect(page.getByTestId("session-row-wsl")).toBeVisible();
      await open(page, "wsl");
      await expect(page.getByTestId("session-readonly")).toHaveText(
        "WSL can't reach Windows — run wsl --shutdown on the laptop, then Resume");
      await expect(page.getByTestId("session-input")).toBeDisabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/wsl-unreachable-${viewport.width}.png` });
      // after `wsl --shutdown` the laptop ends it (its agent is gone): Resume
      plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"],
        sessions: [{ ...wsl, status: "ended", unreachable: undefined }] }));
      await expect(page.getByTestId("session-readonly")).toHaveText(
        "this session has ended — resume it to go on with the same chat");
      await expect(page.getByTestId("session-resume")).toBeEnabled();
    });

    test("disabled with the reason on a machine offline", async ({ page }) => {
      const plane = await mockPlane(page, hostOf());
      await storeKeys(page);
      await page.goto("/#/sessions");
      plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: SESSIONS }));
      await expect(page.getByTestId("session-row-ended")).toBeVisible();
      // the laptop goes quiet: the plane's list says so the next time it is read
      plane.host = hostOf({ online: false });
      await page.evaluate(() => { location.hash = "#/settings"; });
      await page.evaluate(() => { location.hash = "#/sessions"; });
      await expect(page.getByTestId(`sessions-host-${M}`)).toContainText("offline");
      await open(page, "ended");
      await expect(page.getByTestId("session-resume")).toBeDisabled();
      await expect(page.getByTestId("session-resume-blocked")).toHaveText(
        "the machine is offline — resume it once the laptop is back");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });

    test("disabled with the reason on a device that may not start sessions", async ({ page }) => {
      const plane = await mockPlane(page, hostOf({ devices: listed }));   // control, not the right to start
      await storeKeys(page);
      await page.goto("/#/sessions");
      plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: SESSIONS }));
      await expect(page.getByTestId("session-row-readonly")).toBeVisible();
      await open(page, "readonly");
      await expect(page.getByTestId("session-resume")).toBeDisabled();
      await expect(page.getByTestId("session-resume-blocked")).toContainText("may not start new sessions here");
    });
  });
});

// New session → a folder → its earlier sessions, from the agent's own history on
// the laptop (`folder_sessions`, sealed): one tap goes on with one in a new pane
// there (`resume` by its agent's id) and lands in its live chat.
test.describe("remote sessions: continue in this folder", () => {
  const FOLDER = "/home/me/projects/axor-api";
  const hostOf = (more: Record<string, unknown> = {}) => ({ machine_id: M, host: "laptop", online: true,
    last_seen: new Date().toISOString(), terminals: ["tmux"], sealed: true,
    devices: [{ ...listed[0], allow_spawn: true }], sessions: [], ...more });
  const machinesWith = async (page: Page) => page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{
    machine_id: M, host: "laptop", repo_label: "", agents: ["claude-code", "codex"], yours: true, online: true,
    last_seen: new Date().toISOString(), jobs: [], platform: "linux", capabilities: ["remote_sessions"],
    accounts: ACCOUNTS, repos: [{ path: FOLDER, label: "axor-api", skills: [] }] }] } }));
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const past = (n: number, more: Record<string, unknown> = {}) => ({ session_id: `id-${n}`,
    title: `earlier session number ${n}`, updated: ago(60 * (n + 1)), turns: n + 2, turns_more: false,
    model: "claude-opus-4-1", running: false, session: null, ...more });
  async function commands(plane: Plane, type: string) {
    const out = [];
    for (const b of plane.sent) { const c = await opened(b as never); if (c.type === type) out.push(c); }
    return out;
  }
  /** the `folder_sessions` asked after `before` of them, once the asking settles
   *  (React's strict mode asks twice in development; the last is the one answered) */
  async function lastAsk(page: Page, plane: Plane, before: number) {
    await expect.poll(async () => (await commands(plane, "folder_sessions")).length).toBeGreaterThan(before);
    await page.waitForTimeout(400);
    return (await commands(plane, "folder_sessions")).at(-1)!;
  }
  async function pickFolder(page: Page, plane: Plane) {
    plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [] }));
    await page.getByTestId("new-session-folder").filter({ hasText: "axor-api" }).click();
    return lastAsk(page, plane, 0);
  }

  for (const [where, viewport] of [["on a phone", { width: 390, height: 844 }], ["on a desktop", { width: 1280, height: 800 }]] as const) {
    test.describe(where, () => {
      test.use({ viewport });

      test("the folder's sessions newest first; one Axor never saw resumes with one tap and lands in its chat", async ({ page }) => {
        const plane = await mockPlane(page, hostOf());
        await machinesWith(page);
        await storeKeys(page);
        await page.goto("/#/sessions/new");
        // nothing listed before a folder is picked
        await expect(page.getByTestId("folder-sessions")).toHaveCount(0);
        const ask = await pickFolder(page, plane);
        expect(ask).toMatchObject({ type: "folder_sessions", agent: "claude-code", folder: FOLDER,
          account: "claude-code:.claude" });
        await expect(page.getByTestId("folder-sessions-loading")).toBeVisible();
        plane.feed.push(await sealed({ type: "folder_sessions", id: ask.id, agent: "claude-code", folder: FOLDER,
          ok: true, error: null, sessions: [
            past(0, { title: "runs in its pane", running: true, session: "claude-code:id-0" }),
            past(1, { title: "runs where Axor cannot see", running: true }),
            past(2, { title: "fix the flaky upload test", turns: 14, updated: ago(120) }),
            ...Array.from({ length: 9 }, (_, i) => past(i + 3))] }));
        const items = page.getByTestId("folder-session");
        await expect(items).toHaveCount(10);
        await expect(items.nth(0)).toContainText("running — open it");
        await expect(items.nth(1)).toContainText("running in a terminal on the laptop");
        await expect(items.nth(1)).toBeDisabled();
        await expect(items.nth(2)).toContainText("fix the flaky upload test");
        await expect(items.nth(2).getByTestId("folder-session-meta")).toHaveText("2 h ago · 14 turns · claude-opus-4-1");
        await page.getByTestId("folder-sessions-more").click();
        await expect(items).toHaveCount(12);
        // New session's own start stays
        await expect(page.getByTestId("new-session-submit")).toBeEnabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/folder-sessions-${viewport.width}.png`, fullPage: true });

        // one tap, no confirm: resumed by its agent's id, in this folder, with this account
        await items.nth(2).click();
        await expect.poll(async () => (await commands(plane, "resume")).length).toBe(1);
        const [resume] = await commands(plane, "resume");
        expect(resume).toMatchObject({ type: "resume", agent: "claude-code", session_id: "id-2", folder: FOLDER,
          account: "claude-code:.claude" });
        expect(resume.session).toBeUndefined();
        await expect(items.nth(2)).toContainText("opening a terminal on the laptop");
        for (const b of plane.sent) expect(b.type).toBe("sealed");
        // the laptop lists it, live in its new pane: the phone lands in its chat
        plane.feed.push(await sealed({ type: "result", ref: 2, ok: true, error: null, id: resume.id }));
        plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [
          { ...session("claude-code:id-2", "done"), cwd: FOLDER, topic: "fix the flaky upload test" }] }));
        await expect(page).toHaveURL(/#\/sessions\/[^/]+\/claude-code%3Aid-2$/);
        await expect.poll(async () => (await commands(plane, "history")).length).toBeGreaterThan(0);
        const [history] = await commands(plane, "history");
        expect(history.session).toBe("claude-code:id-2");
        plane.feed.push(await sealed({ type: "chat", session: "claude-code:id-2", id: history.id, reset: true, cursor: "9:x",
          events: [{ id: "u1", role: "user", text: "fix the flaky upload test", tool: "", is_error: false, ts: ago(120) }] }));
        await expect(page.getByTestId("new-session")).toHaveCount(0);
        await expect(page.getByText("fix the flaky upload test").first()).toBeVisible();
        await expect(page.getByTestId("session-input")).toBeEnabled();
      });
    });
  }

  test.describe("on a phone", () => {
    const viewport = { width: 390, height: 844 };
    test.use({ viewport });

    test("a running one Axor lists opens its screen; a refusal is said on the item", async ({ page }) => {
      const plane = await mockPlane(page, hostOf());
      await machinesWith(page);
      await storeKeys(page);
      await page.goto("/#/sessions/new");
      const ask = await pickFolder(page, plane);
      plane.feed.push(await sealed({ type: "folder_sessions", id: ask.id, agent: "claude-code", folder: FOLDER,
        ok: true, error: null, sessions: [past(0, { running: true, session: "claude-code:id-0" }), past(1)] }));
      const items = page.getByTestId("folder-session");
      await items.nth(1).click();
      await expect.poll(async () => (await commands(plane, "resume")).length).toBe(1);
      const [resume] = await commands(plane, "resume");
      plane.feed.push(await sealed({ type: "result", ref: 2, ok: false, id: resume.id,
        error: "it still runs in a terminal on this machine — close it there first, then resume" }));
      await expect(page.getByTestId("folder-session-refused")).toHaveText(
        "it still runs in a terminal on this machine — close it there first, then resume");
      await expect(items.nth(1)).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await items.nth(0).click();
      await expect(page).toHaveURL(/#\/sessions\/[^/]+\/claude-code%3Aid-0$/);
      expect(await commands(plane, "resume")).toHaveLength(1);
    });

    test("another agent or account asks again; none there is said; the laptop's refusal is said", async ({ page }) => {
      const plane = await mockPlane(page, hostOf());
      await machinesWith(page);
      await storeKeys(page);
      await page.goto("/#/sessions/new");
      const ask = await pickFolder(page, plane);
      plane.feed.push(await sealed({ type: "folder_sessions", id: ask.id, agent: "claude-code", folder: FOLDER,
        ok: true, error: null, sessions: [] }));
      await expect(page.getByTestId("folder-sessions-empty")).toHaveText("No earlier sessions here");
      await expect(page.getByTestId("folder-sessions-more")).toHaveCount(0);
      const asked = (await commands(plane, "folder_sessions")).length;
      await page.getByTestId("new-session-account").filter({ hasText: "work" }).click();
      const again = await lastAsk(page, plane, asked);
      expect(again).toMatchObject({ agent: "claude-code", account: "claude-code:.claude-work" });
      plane.feed.push(await sealed({ type: "folder_sessions", id: again.id, agent: "claude-code", folder: FOLDER,
        ok: false, error: "this account's profile is not recognized on this machine, so its sessions are not listed or resumed from here",
        sessions: [] }));
      await expect(page.getByTestId("folder-sessions-error")).toContainText("profile is not recognized");
      const before = (await commands(plane, "folder_sessions")).length;
      await page.getByRole("button", { name: "Codex" }).click();
      expect(await lastAsk(page, plane, before)).toMatchObject({ agent: "codex", account: "codex:.codex" });
    });

    test("hidden with the reason on a device that may not start sessions, and on a machine in the clear", async ({ page }) => {
      const plane = await mockPlane(page, hostOf({ devices: listed }));   // control, not the right to start
      await machinesWith(page);
      await storeKeys(page);
      await page.goto("/#/sessions/new");
      plane.feed.push(await sealed({ type: "sessions", terminals: ["tmux"], sessions: [] }));
      await page.getByTestId("new-session-folder").filter({ hasText: "axor-api" }).click();
      await expect(page.getByTestId("folder-sessions-off")).toContainText("may not start new sessions here");
      expect(await commands(plane, "folder_sessions")).toHaveLength(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });

    test("a machine in the clear lists none: said why", async ({ page }) => {
      const plane = await mockPlane(page, hostOf({ sealed: false, devices: [] }));
      await machinesWith(page);
      await page.goto("/#/sessions/new");
      await page.getByTestId("new-session-folder").filter({ hasText: "axor-api" }).click();
      await expect(page.getByTestId("folder-sessions-off")).toHaveText(
        "earlier sessions are listed for a machine paired end to end only");
      expect(plane.sent.filter((c) => c.type === "folder_sessions")).toHaveLength(0);
    });
  });
});

// a team runner (docs/remote-sessions-e2e-v0.1.md §3.3): whoever may use the
// team's runners chats with it, nothing is paired
test.describe("a team runner", () => {
  const RUNNER = { machine_id: M, host: "ci-box", online: true, terminals: ["tmux"], sealed: true, sessions: [],
    runner: true, host_pub: v.host_pub };

  test("a browser it has not seen joins by itself, and starts a session", async ({ page }) => {
    const plane = await mockPlane(page, { ...RUNNER, last_seen: new Date().toISOString(), devices: [] });
    const now = new Date().toISOString();
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: M, host: "ci-box",
      repo_label: "acme/api", agents: ["claude-code"], last_seen: now, online: true, yours: false, team: true, usable: true,
      jobs: ["tree_run"], platform: "linux", capabilities: ["remote_sessions"],
      repos: [{ path: "/srv/api", label: "acme/api", skills: [] }] }] } }));
    const joined: { id: string; pub: string; label: string }[] = [];
    await page.route("**/v1/runners/device", (r) => {
      expect(r.request().headers()["content-type"]).toBe("application/json");
      joined.push(r.request().postDataJSON());
      return r.fulfill({ json: { ok: true } });
    });
    await page.goto("/#/sessions/new");
    await expect.poll(() => joined.length).toBe(1);
    expect(joined[0].id).toMatch(/^d-[0-9a-f]{16}$/);
    expect(joined[0].pub).toHaveLength(87);
    await expect(page.getByTestId("new-session-blocked")).toContainText("connecting this device to the runner");
    expect(plane.sent).toHaveLength(0);                    // nothing goes to it in the clear meanwhile
    const devices = [{ id: joined[0].id, label: "x", rights: "control", allow_spawn: true }];
    // the runner lists it, on the feed and in the plane's list: the app reads the list
    // again 3 s after joining, and a list still without it put the device back to "connecting"
    plane.host = { ...plane.host, devices };
    plane.feed.push({ type: "devices", sealed: true, devices });
    await expect(page.getByTestId("new-session-blocked")).toHaveCount(0);
    await page.getByTestId("new-session-folder").first().click();
    await page.getByTestId("new-session-prompt").fill("look at the tests");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(() => plane.sent.length).toBeGreaterThan(1);
    for (const b of plane.sent) expect(b).toMatchObject({ type: "sealed", from: joined[0].id });
  });

  test("a teammate's message is signed with their name, not You", async ({ page }) => {
    const plane = await mockPlane(page, { ...RUNNER, last_seen: new Date().toISOString(), devices: listed });
    await storeKeys(page);
    await page.goto("/#/sessions");
    plane.feed.push(await sealed({ type: "sessions", sessions: [session("shared", "done")], terminals: ["tmux"] }));
    await page.getByTestId("session-row-shared").click();
    let asked: { id: string } | undefined;
    await expect.poll(async () => {
      for (const b of plane.sent) {
        const c = await opened(b as never);
        if (c.type === "history") asked = c;
      }
      return !!asked;
    }).toBe(true);
    const at = { tool: "", is_error: false, ts: new Date().toISOString() };
    plane.feed.push(await sealed({ type: "chat", session: "shared", id: asked!.id, reset: true, cursor: "c", events: [
      { id: "1", role: "user", text: "from a teammate", by: "bob@acme.io", ...at },
      { id: "2", role: "user", text: "typed at the runner", ...at }] }));
    plane.feed.push(await sealed({ type: "result", ref: 1, ok: true, error: null, id: asked!.id }));
    await expect(page.getByTestId("speaker-teammate")).toContainText("bob@acme.io");
    await expect(page.getByTestId("speaker-teammate")).toContainText("from a teammate");
    await expect(page.getByTestId("speaker-you")).toContainText("typed at the runner");
  });
});
