// Axor's service worker. It exists for two things only:
//   1. installability (a home-screen app needs one), and
//   2. web push, from phase 1.5 (docs/mobile-app-v0.2.md §10) — see the marked
//      place at the end.
//
// It caches NOTHING the plane answers: no /v1/*, /axor/*, /identity/* response,
// nothing authenticated, not even the app shell. The cached files are two
// static pages: "нет сети", shown when a page load finds no network, and
// "updating", when it finds a new version going out (a 502). Every other
// request goes to the network as if there were no worker at all.
const VERSION = "axor-sw-v3";
const OFFLINE = "/offline.html";
const UPDATING = "/updating.html";
const NAVIGATE_WAIT_MS = 8000;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) =>
    c.addAll([OFFLINE, UPDATING].map((page) => new Request(page, { cache: "reload" })))));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // the plane's answers are never touched
  if (/^\/(v1|axor|identity)(\/|$)/.test(url.pathname)) return;
  // a page load: the network first; with none, the offline page. A phone on a
  // signal with no internet behind it does not fail the request, it hangs: a
  // page that has not answered in NAVIGATE_WAIT_MS is the offline page too
  if (req.mode === "navigate") {
    const offline = async () =>
      (await caches.match(OFFLINE)) ?? new Response("no network", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (self.navigator && self.navigator.onLine === false) { event.respondWith(offline()); return; }
    event.respondWith(Promise.race([
      fetch(req).then(async (r) => ([502, 503, 504].includes(r.status) && (await caches.match(UPDATING))) || r),
      new Promise((_, reject) => setTimeout(() => reject(new Error("no answer")), NAVIGATE_WAIT_MS)),
    ]).catch(offline));
  }
  // anything else: not intercepted, the browser fetches it as usual
});

// ── phase 1.5: web push (docs/push-v0.1.md) ─────────────────────────────────
// `push` shows the notification ("ждёт вас", "ждёт разрешения", a held agent
// message, a prod trigger); `notificationclick` focuses or opens the app at the
// notification's route. A `sessions` push comes sealed with the pair key of
// the machine (laptop sessions are end to end encrypted: the plane only knows
// that one waits): the worker opens it with the key the page keeps in
// IndexedDB, and shows the clear title/body when it cannot. Nothing is cached.
// The pure half (open, choose, same-origin check) is sw-push.js, which the
// vector check runs in Node too.
importScripts("/sw-push.js");

// The page's store (frontend/src/remoteCrypto.ts): db `axor-remote` v1, store
// `keys`, entries `device` = { id, … } and `machine:<id>` = { machineId,
// deviceId, key: CryptoKey, … }. Opened at the same version, creating the
// store the same way, so a worker that opens it first leaves exactly what the
// page expects. The worker adds `push-n:<id>`: the highest n of a sealed push
// it has shown for the machine.
function keysDb() {
  return new Promise((resolve) => {
    let req;
    try { req = indexedDB.open("axor-remote", 1); } catch { resolve(null); return; }
    req.onupgradeneeded = () => req.result.createObjectStore("keys");
    req.onerror = () => resolve(null);
    req.onsuccess = () => resolve(req.result);
  });
}

function keysOp(db, mode, run) {
  return new Promise((resolve) => {
    try {
      const r = run(db.transaction("keys", mode).objectStore("keys"));
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function openPush(payload) {
  const sealed = payload && payload.sealed;
  if (!sealed || typeof sealed !== "object" || typeof sealed.machine_id !== "string") return null;
  const db = await keysDb();
  if (!db) return null;
  try {
    const dev = await keysOp(db, "readonly", (s) => s.get("device"));
    const rec = await keysOp(db, "readonly", (s) => s.get("machine:" + sealed.machine_id));
    // a key made for another device identity is useless here (as the page's loadMachine)
    if (!dev || !rec || !rec.key || typeof rec.deviceId !== "string" || rec.deviceId !== dev.id) return null;
    const inner = await self.axorPush.openSealed(rec.key, rec.deviceId, sealed);
    // the plane sending an old push again: not shown as the laptop's words twice
    const slot = "push-n:" + sealed.machine_id;
    const last = await keysOp(db, "readonly", (s) => s.get(slot));
    if (typeof last === "number" && sealed.n <= last) return null;
    await keysOp(db, "readwrite", (s) => s.put(sealed.n, slot));
    return inner;
  } catch {
    return null;   // no key, revoked, re-paired, tampered: the clear text it is
  } finally {
    db.close();
  }
}

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try { payload = event.data ? event.data.json() : {}; } catch {
      payload = { title: "Axor", body: event.data ? String(event.data.text()).slice(0, 400) : "" };
    }
    const inner = await openPush(payload);
    const { title, options } = self.axorPush.notificationFor(payload, inner, self.location.origin);
    await self.registration.showNotification(title, options);
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // only a page of this app: anything else (another origin, javascript:) is refused
  const url = self.axorPush.sameOriginUrl(event.notification.data && event.notification.data.url, self.location.origin)
    ?? self.location.origin + "/#/inbox";
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const mine = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (mine) {
      try {
        const focused = await mine.focus();
        // navigate() works on a page this worker controls; one it does not (the
        // very first load) gets a new window at the route instead
        if (focused.url !== url) await focused.navigate(url);
        return;
      } catch { /* not focusable or not ours to navigate: a new window then */ }
    }
    await self.clients.openWindow(url);
  })());
});
