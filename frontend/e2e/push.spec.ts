// Web push in the browser (docs/push-v0.1.md, phase 1.5): turning it on in
// Settings → this device, the service worker's `push` handler for a clear and
// a sealed payload, and where a notification click may go.
//
// What is real and what stands in:
//   - the service worker is the real public/sw.js (+ sw-push.js), registered by
//     the app itself: the dev server registers it only with `?sw=1` (src/pwa.ts);
//   - the plane's /v1/notifications/push/* routes are answered by page.route,
//     so the spec does not depend on the backend having them;
//   - pushManager.subscribe is replaced in an init script by a fake
//     subscription: headless Chromium has no push service to subscribe with
//     (a real subscribe needs Google's FCM), so what is checked is what the app
//     does with a subscription — the registration body;
//   - a push is delivered to the real worker with CDP
//     (ServiceWorker.deliverPushMessage), and the notifications it showed are
//     read back with registration.getNotifications();
//   - a click on a notification cannot be made headlessly (CDP has no
//     notificationclick), so the same-origin check the click handler uses
//     (axorPush.sameOriginUrl, also vector-checked in scripts/verify-remote-e2e.mjs)
//     is exercised in the page, and a payload with a foreign url is shown to
//     carry the inbox instead.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { BrowserContext, Page, Route } from "@playwright/test";

// Notifications need the full Chromium: the headless shell Playwright uses by
// default (and a preinstalled one) denies them. `playwright install chromium`
// installs both; AXOR_CHROMIUM still picks a local full build.
test.use(process.env.AXOR_CHROMIUM ? {} : { channel: "chromium", launchOptions: {} });

const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../test-vectors/remote-e2e-v1.json"), "utf8"));

const FAKE_ENDPOINT = "https://push.example.test/send/e2e-subscription";

interface Seen { method: string; path: string; body: unknown }

/** Answer the plane's push routes; record what the app sent. */
async function mockPlane(page: Page, opts: { missing?: boolean; plane?: { key: string; ids: string[] } } = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  let topics = ["sessions", "agents", "prod"];
  await page.route("**/v1/notifications/push/**", async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const body = req.postData() ? JSON.parse(req.postData()!) : null;
    seen.push({ method: req.method(), path, body });
    const json = (status: number, b: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(b) });
    if (opts.missing) return json(404, { detail: "Not Found" });
    if (path.endsWith("/push/key")) return json(200, { vapid_public_key: opts.plane?.key ?? v.host_pub });
    if (path.endsWith("/push/devices") && req.method() === "POST") {
      topics = body.topics;
      const id = opts.plane ? `pd-e2e-${opts.plane.ids.length}` : "pd-e2e";
      opts.plane?.ids.push(id);
      return json(201, { id });
    }
    if (path.endsWith("/push/devices") && req.method() === "GET") {
      return json(200, { devices: (opts.plane?.ids ?? ["pd-e2e"]).map((id) => ({ id, label: "x", topics,
        remote_device: null, created_ts: "2026-11-29T00:00:00Z", last_ok_ts: null })) });
    }
    if (path.endsWith("/test")) return json(200, { sent: true });
    if (req.method() === "PUT") { topics = body.topics; return json(200, { id: "pd-e2e", topics }); }
    if (req.method() === "DELETE") return route.fulfill({ status: 204, body: "" });
    return json(404, { detail: "Not Found" });
  });
  return seen;
}

/** No push service headlessly: subscribe() hands back a fake subscription,
 *  kept across reloads (in localStorage) as a browser keeps a real one. */
async function fakeSubscribe(page: Page) {
  await page.addInitScript((endpoint) => {
    const SLOT = "__e2e_fake_push_sub";
    const make = (keyB64: string) => {
      const k = Uint8Array.from(atob(keyB64), (c) => c.charCodeAt(0));
      return {
        endpoint,
        options: { userVisibleOnly: true, applicationServerKey: k.buffer },
        toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "BPfakeP256dh", auth: "fakeAuth" } }),
        unsubscribe: async () => { localStorage.removeItem(SLOT); return true; },
      } as unknown as PushSubscription;
    };
    (window as unknown as { __subscribeCalls: unknown[] }).__subscribeCalls = [];
    PushManager.prototype.subscribe = async function (o?: PushSubscriptionOptionsInit) {
      const k = o?.applicationServerKey as Uint8Array;
      (window as unknown as { __subscribeCalls: unknown[] }).__subscribeCalls.push({
        userVisibleOnly: o?.userVisibleOnly, keyLength: k?.byteLength });
      const b64 = btoa(String.fromCharCode(...k));
      localStorage.setItem(SLOT, b64);
      return make(b64);
    };
    PushManager.prototype.getSubscription = async function () {
      const b64 = localStorage.getItem(SLOT);
      return b64 ? make(b64) : null;
    };
  }, FAKE_ENDPOINT);
}

async function openSettings(page: Page) {
  await page.goto("/?sw=1#/settings");
  await page.getByTestId("push-setting").waitFor();
}

/** The registration id of the page's (active) worker, from CDP. */
async function swRegistration(context: BrowserContext, page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const cdp = await context.newCDPSession(page);
  const regs: { registrationId: string; scopeURL: string; isDeleted: boolean }[] = [];
  const versions: { registrationId: string; status: string }[] = [];
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => regs.push(...e.registrations));
  cdp.on("ServiceWorker.workerVersionUpdated", (e) => versions.push(...e.versions));
  await cdp.send("ServiceWorker.enable");
  const origin = new URL(page.url()).origin;
  await expect.poll(() => regs.some((r) => r.scopeURL === origin + "/" && !r.isDeleted)).toBe(true);
  const reg = regs.filter((r) => r.scopeURL === origin + "/" && !r.isDeleted).at(-1)!;
  // a push delivered to a worker still installing is dropped: wait for it to be on
  await expect.poll(() => versions.some((x) => x.registrationId === reg.registrationId && x.status === "activated"))
    .toBe(true);
  return {
    origin,
    push: (payload: unknown) => {
      const send = () => cdp.send("ServiceWorker.deliverPushMessage",
        { origin, registrationId: reg.registrationId, data: JSON.stringify(payload) });
      lastPush = send;
      return send();
    },
  };
}

// On a busy CI runner a push now and then never reaches the worker (the call
// returns, no `push` event runs). The same push again is what the push service
// would do: a notification with the same tag replaces the first, so nothing
// shows twice — and a sealed one that was never handled was never counted.
let lastPush: (() => Promise<unknown>) | null = null;

interface Shown { title: string; body: string; tag: string; renotify: boolean; icon: string; data: { url: string } }

async function notification(page: Page, tag: string): Promise<Shown> {
  let got: Shown | null = null;
  const since = Date.now();
  let resent = false;
  await expect.poll(async () => {
    if (!resent && lastPush && Date.now() - since > 4_000) { resent = true; await lastPush(); }
    got = await page.evaluate(async (t) => {
      const reg = await navigator.serviceWorker.ready;
      const n = (await reg.getNotifications({ tag: t }))[0];
      return n ? { title: n.title, body: n.body, tag: n.tag, renotify: n.renotify, icon: n.icon, data: n.data } : null;
    }, tag);
    return got !== null;
  }, { timeout: 10_000 }).toBe(true);
  return got!;
}

/** Seal `inner` for the vector device, as the laptop does (spec AAD): a push
 *  is `h2p`. */
async function sealForDevice(inner: unknown, n: number, dir = "h2p") {
  const subtle = globalThis.crypto.subtle;
  const b64u = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");
  const key = await subtle.importKey("raw", Buffer.from(v.pair_key, "base64url"), "AES-GCM", false, ["encrypt"]);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aad = `axor-remote-v1|${dir}|${v.machine_id}|${v.device_id}|${n}`;
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(aad), tagLength: 128 },
    key, new TextEncoder().encode(JSON.stringify(inner)));
  return { machine_id: v.machine_id, to: v.device_id, n, nonce: b64u(nonce), ct: b64u(ct) };
}

test.describe("web push", () => {
  test.use({ permissions: ["notifications"] });

  test("enabling: permission, subscribe with the plane's key, register; topics, test, off", async ({ page }) => {
    const seen = await mockPlane(page);
    await fakeSubscribe(page);
    await openSettings(page);

    await page.getByTestId("push-enable").click();
    await expect(page.getByTestId("push-on")).toBeVisible();
    const calls = await page.evaluate(() => (window as unknown as { __subscribeCalls: unknown[] }).__subscribeCalls);
    expect(calls).toEqual([{ userVisibleOnly: true, keyLength: 65 }]);
    const reg = seen.find((s) => s.method === "POST" && s.path === "/v1/notifications/push/devices")!;
    expect(reg.body).toEqual({
      endpoint: FAKE_ENDPOINT, keys: { p256dh: "BPfakeP256dh", auth: "fakeAuth" },
      label: "Windows · Chrome",   // the Desktop Chrome device's user agent: platform · browser
      remote_device: null, topics: ["sessions", "agents", "prod"],
    });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("axor-push")!).id)).toBe("pd-e2e");

    // a topic off → PUT with the rest
    await page.getByTestId("push-topic-prod").click();
    await expect(page.getByTestId("push-topic-prod")).not.toBeChecked();
    expect(seen.filter((s) => s.method === "PUT").at(-1)).toEqual({
      method: "PUT", path: "/v1/notifications/push/devices/pd-e2e", body: { topics: ["sessions", "agents"] } });

    await page.getByTestId("push-test").click();
    await expect(page.getByTestId("push-test-sent")).toBeVisible();
    expect(seen.some((s) => s.method === "POST" && s.path === "/v1/notifications/push/devices/pd-e2e/test")).toBe(true);

    // the state survives a reload
    await page.reload();
    await expect(page.getByTestId("push-on")).toBeVisible();
    await expect(page.getByTestId("push-topic-sessions")).toBeChecked();

    // a pairing afterwards: the same endpoint registered again, now with this
    // browser's device id (what PairScreen calls once the pair key is made)
    const dev = await page.evaluate(async () => {
      const rc = await import("/src/remoteCrypto.ts" as string);
      const push = await import("/src/push.ts" as string);
      const d = await rc.ensureDevice();
      await push.syncPushRemoteDevice();
      return d.id as string;
    });
    const again = seen.filter((s) => s.method === "POST" && s.path === "/v1/notifications/push/devices").at(-1)!;
    expect(again.body).toMatchObject({ endpoint: FAKE_ENDPOINT, remote_device: dev, topics: ["sessions", "agents"] });

    await page.getByTestId("push-disable").click();
    await expect(page.getByTestId("push-enable")).toBeVisible();
    expect(seen.some((s) => s.method === "DELETE" && s.path === "/v1/notifications/push/devices/pd-e2e")).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("axor-push"))).toBeNull();
  });

  test("notifications that are on stay on: a lost subscription, a new plane key, a dropped device", async ({ page }) => {
    const plane = { key: v.host_pub as string, ids: [] as string[] };
    const seen = await mockPlane(page, { plane });
    await fakeSubscribe(page);
    await openSettings(page);
    await page.getByTestId("push-enable").click();
    await expect(page.getByTestId("push-on")).toBeVisible();
    const posts = () => seen.filter((s) => s.method === "POST" && s.path === "/v1/notifications/push/devices").length;
    const subscribes = () => page.evaluate(() => (window as unknown as { __subscribeCalls: unknown[] }).__subscribeCalls.length);

    // the browser lost its subscription: opening the app makes and registers a new one
    await page.evaluate(() => localStorage.removeItem("__e2e_fake_push_sub"));
    let before = posts();
    await page.reload();
    await expect.poll(posts).toBeGreaterThan(before);
    expect(await subscribes()).toBe(1);   // a fresh page: its own count
    await expect(page.getByTestId("push-on")).toBeVisible();

    // the plane's VAPID key changed (a new deploy): the old subscription is
    // useless — subscribed again with the new key, registered again
    plane.key = v.device_pub as string;
    before = posts();
    await page.reload();
    await expect.poll(posts).toBeGreaterThan(before);
    expect(await subscribes()).toBe(1);
    expect(await page.evaluate(() => localStorage.getItem("__e2e_fake_push_sub")))
      .toBe(Buffer.from(plane.key, "base64url").toString("base64"));

    // the plane dropped the device (its push service said 410): Settings
    // registers it again instead of quietly showing notifications off
    plane.ids.length = 0;
    before = posts();
    await page.reload();
    await expect.poll(posts).toBeGreaterThan(before);
    await expect(page.getByTestId("push-on")).toBeVisible();
    const id = await page.evaluate(() => JSON.parse(localStorage.getItem("axor-push")!).id as string);
    expect(plane.ids).toContain(id);
  });

  test("a plane without push (404) is said so, and the Inbox does not offer it", async ({ page }) => {
    await mockPlane(page, { missing: true });
    await openSettings(page);
    await expect(page.getByTestId("push-old-plane")).toBeVisible();
    await expect(page.getByTestId("push-enable")).toHaveCount(0);
    await page.goto("/?sw=1#/inbox");
    await page.getByTestId("inbox").waitFor();
    await expect(page.getByTestId("push-prompt")).toHaveCount(0);
  });

  test("the Inbox offers it, and turns it on in one click", async ({ page }) => {
    const seen = await mockPlane(page);
    await fakeSubscribe(page);
    await page.goto("/?sw=1#/inbox");
    await page.getByTestId("push-prompt-enable").click();
    await expect(page.getByTestId("push-prompt")).toHaveCount(0);
    expect(seen.some((s) => s.method === "POST" && s.path === "/v1/notifications/push/devices")).toBe(true);
  });

  test("the worker shows a clear push, and opens a sealed one with the pair key", async ({ page, context }) => {
    await mockPlane(page);
    await openSettings(page);
    const sw = await swRegistration(context, page);

    // clear (an `agents` push from the plane)
    await sw.push({ v: 1, kind: "agent_held", title: "An agent wants to write to your agent", body: "billing-agent → ops",
      url: "/#/inbox", tag: "held:1" });
    const clear = await notification(page, "held:1");
    expect(clear).toMatchObject({ title: "An agent wants to write to your agent", body: "billing-agent → ops", tag: "held:1",
      renotify: false, data: { url: `${sw.origin}/#/inbox` } });
    expect(clear.icon).toBe(`${sw.origin}/icon-192.png`);

    // the page's pair key for the vector machine, stored as remoteCrypto stores
    // it: non-extractable, in IndexedDB axor-remote/keys, machine:<id> (and
    // this browser's device, `device`, whose id the key was made for)
    const storeKey = (device: string) => page.evaluate(async ({ machineId, deviceId, device, hostPub, raw }) => {
      const bytes = Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
      const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
      await new Promise<void>((done, fail) => {
        const req = indexedDB.open("axor-remote", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("keys");
        req.onerror = () => fail(req.error);
        req.onsuccess = () => {
          const t = req.result.transaction("keys", "readwrite");
          t.objectStore("keys").put({ id: device }, "device");
          t.objectStore("keys").put({ machineId, deviceId, hostPub, key, created: Date.now(), confirmed: true },
            `machine:${machineId}`);
          t.oncomplete = () => { req.result.close(); done(); };
          t.onerror = () => fail(t.error);
        };
      });
    }, { machineId: v.machine_id, deviceId: v.device_id, device, hostPub: v.host_pub, raw: v.pair_key });
    await storeKey(v.device_id);

    // sealed (a `sessions` push from the laptop): the inner words win
    const inner = { title: "claude-code asks for permission", body: "Bash: rm -rf build/ · ~/src/app",
      url: "/#/sessions", tag: "s:ab12" };
    await sw.push({ v: 1, kind: "session_permission", title: "A session asks for permission", body: "machine ann-mbp",
      url: "/#/sessions", tag: "s:clear", sealed: await sealForDevice(inner, 1732870000000500) });
    const opened = await notification(page, "s:ab12");
    expect(opened).toMatchObject({ title: inner.title, body: inner.body, tag: "s:ab12", renotify: true,
      data: { url: `${sw.origin}/#/sessions` } });

    // the same push again (the plane can resend what it holds): the clear text,
    // and so is an older one
    await sw.push({ v: 1, kind: "session_permission", title: "A session asks for permission", body: "machine again",
      url: "/#/sessions", tag: "s:again", sealed: await sealForDevice({ ...inner, tag: "s:never" }, 1732870000000500) });
    expect((await notification(page, "s:again")).body).toBe("machine again");
    await sw.push({ v: 1, kind: "session_permission", title: "A session asks for permission", body: "machine older",
      url: "/#/sessions", tag: "s:older", sealed: await sealForDevice({ ...inner, tag: "s:never" }, 1732870000000400) });
    expect((await notification(page, "s:older")).body).toBe("machine older");

    // one that does not open (wrong n in the clear part → the AAD differs):
    // the clear title/body are shown
    const bad = await sealForDevice({ ...inner, tag: "s:never" }, 1732870000000600);
    await sw.push({ v: 1, kind: "session_waiting", title: "A session waits for you", body: "machine ann-mbp",
      url: "/#/sessions", tag: "s:fallback", sealed: { ...bad, n: bad.n + 1 } });
    const fallback = await notification(page, "s:fallback");
    expect(fallback).toMatchObject({ title: "A session waits for you", body: "machine ann-mbp", renotify: false });

    // a feed frame (h2d) replayed as a push does not open: the clear text
    await sw.push({ v: 1, kind: "session_waiting", title: "A session waits for you", body: "machine feed",
      tag: "s:feed", sealed: await sealForDevice({ ...inner, tag: "s:never" }, 1732870000000700, "h2d") });
    expect((await notification(page, "s:feed")).body).toBe("machine feed");

    // a machine this browser holds no key for: the clear text too
    await sw.push({ v: 1, kind: "session_waiting", title: "A session waits for you", body: "machine other",
      tag: "s:nokey", sealed: { ...bad, machine_id: "h-unknown" } });
    expect((await notification(page, "s:nokey")).body).toBe("machine other");

    // a pair key made for another device identity than this browser's now: not used
    await storeKey("d-another-identity");
    await sw.push({ v: 1, kind: "session_waiting", title: "A session waits for you", body: "machine stale",
      tag: "s:stale", sealed: await sealForDevice({ ...inner, tag: "s:never" }, 1732870000000900) });
    expect((await notification(page, "s:stale")).body).toBe("machine stale");
  });

  test("a click may only go to this app: a foreign url is refused", async ({ page, context }) => {
    await mockPlane(page);
    await openSettings(page);
    const sw = await swRegistration(context, page);
    // the payload's url is another origin: the notification carries the inbox
    await sw.push({ v: 1, kind: "test", title: "t", body: "b", url: "https://evil.example/#/inbox", tag: "x:foreign" });
    expect((await notification(page, "x:foreign")).data.url).toBe(`${sw.origin}/#/inbox`);
    // and the very check notificationclick runs, in this browser
    const got = await page.evaluate(async (origin) => {
      await new Promise<void>((done, fail) => {
        const s = document.createElement("script");
        s.src = "/sw-push.js";
        s.onload = () => done();
        s.onerror = () => fail(new Error("no sw-push.js"));
        document.head.appendChild(s);
      });
      const check = (window as unknown as { axorPush: { sameOriginUrl(u: unknown, o: string): string | null } }).axorPush;
      return ["/#/sessions", `${origin}/#/inbox`, "https://evil.example/", "//evil.example/x", "javascript:alert(1)",
        "data:text/html,x"].map((u) => check.sameOriginUrl(u, origin));
    }, sw.origin);
    expect(got).toEqual([`${sw.origin}/#/sessions`, `${sw.origin}/#/inbox`, null, null, null, null]);
  });
});

test.describe("signing out", () => {
  test.use({ permissions: ["notifications"] });

  test("log out turns push off (here and on the plane) and removes the remote-session keys", async ({ page }) => {
    const seen = await mockPlane(page);
    await fakeSubscribe(page);
    // signed in: the credentials live in this tab's session storage
    await page.addInitScript(() => {
      if (sessionStorage.getItem("__e2e_seeded")) return;
      sessionStorage.setItem("__e2e_seeded", "1");
      if (!localStorage.getItem("axor-app")) localStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {} }));
      sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
        apiToken: "acc-1", refreshToken: "ref-1", identityEmail: "ada@acme.io",
        vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
    });
    await page.route("**/identity/v1/logout", (r) => r.fulfill({ json: {} }));
    await page.route("**/identity/v1/orgs/org_1/members", (r) => r.fulfill({ json: { members: [] } }));
    await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
      user: { user_id: "u1", email: "ada@acme.io" }, active_org: "org_1", role: "owner",
      memberships: [{ org_id: "org_1", role: "owner", name: "Acme", tier: "free" }] } }));
    await openSettings(page);
    await page.getByTestId("push-enable").click();
    await expect(page.getByTestId("push-on")).toBeVisible();
    // a remote-session device and a pair key, as pairing leaves them
    await page.evaluate(async () => {
      const rc = await import("/src/remoteCrypto.ts" as string);
      const d = await rc.ensureDevice();
      await rc.derivePairKey(d.pub, "m-laptop");
    });

    await page.getByRole("button", { name: "log out" }).first().click();
    await expect.poll(() => seen.some((s) => s.method === "DELETE" && s.path === "/v1/notifications/push/devices/pd-e2e"))
      .toBe(true);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("axor-push"))).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("__e2e_fake_push_sub"))).toBeNull();   // unsubscribed
    const left = await page.evaluate(() => new Promise<number>((done) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onsuccess = () => {
        const c = req.result.transaction("keys").objectStore("keys").count();
        c.onsuccess = () => { req.result.close(); done(c.result); };
      };
    }));
    expect(left).toBe(0);
  });
});

test.describe("web push: where it cannot be turned on, it says why", () => {
  test("notifications denied for the site: how to allow them, no button", async ({ page }) => {
    await mockPlane(page);
    await page.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "denied" }));
    await openSettings(page);
    await expect(page.getByTestId("push-denied")).toContainText("Allow them for this site");
    await expect(page.getByTestId("push-enable")).toHaveCount(0);
  });

  test.describe("an iPhone, in Safari (not on the home screen)", () => {
    test.use({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 "
      + "(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 844 } });
    test("asks to add it to the home screen first", async ({ page }) => {
      await mockPlane(page);
      await openSettings(page);
      await expect(page.getByTestId("push-ios")).toContainText("Add to Home Screen");
      await expect(page.getByTestId("push-enable")).toHaveCount(0);
    });
  });

  test("a browser without the Push API", async ({ page }) => {
    await page.addInitScript(() => { delete (window as unknown as { PushManager?: unknown }).PushManager; });
    await openSettings(page);
    await expect(page.getByTestId("push-unsupported")).toBeVisible();
  });
});
