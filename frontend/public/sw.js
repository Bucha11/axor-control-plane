// Axor's service worker. It exists for two things only:
//   1. installability (a home-screen app needs one), and
//   2. web push, from phase 1.5 (docs/mobile-app-v0.2.md §10) — see the marked
//      place at the end.
//
// It caches NOTHING the plane answers: no /v1/*, /axor/*, /identity/* response,
// nothing authenticated, not even the app shell. The one cached file is the
// static "нет сети" page, shown when a page load finds no network. Every other
// request goes to the network as if there were no worker at all.
const VERSION = "axor-sw-v1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.add(new Request(OFFLINE, { cache: "reload" }))));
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
  // a page load: the network first; with none, the offline page
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(async () =>
      (await caches.match(OFFLINE)) ?? new Response("нет сети", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } })));
  }
  // anything else: not intercepted, the browser fetches it as usual
});

// ── phase 1.5: web push ─────────────────────────────────────────────────────
// `push` (show the notification: "ждёт вас", "ждёт разрешения", held message,
// machine offline) and `notificationclick` (focus or open the app at the
// notification's route, e.g. /#/inbox or /#/sessions/<machine>/<session>)
// handlers go here. A notification must not carry session content: laptop
// sessions are end to end encrypted, the plane only knows that one waits.
// self.addEventListener("push", (event) => { … });
// self.addEventListener("notificationclick", (event) => { … });
