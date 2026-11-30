// The service worker (public/sw.js): what makes the console installable on a
// phone's home screen, and — from phase 1.5 — what receives web push
// (docs/push-v0.1.md). It caches none of the plane's answers (see sw.js).
//
// Registered in a production build, and only where the browser allows one at
// all: a secure origin, which localhost counts as. The dev server does not
// register it (its module graph and a worker do not mix well) unless the page
// is opened with `?sw=1` (e.g. http://localhost:5173/?sw=1#/settings) — the
// e2e suite does that to test push (e2e/push.spec.ts). A production build
// ignores the flag: it registers either way.
function devWantsWorker(): boolean {
  try { return new URLSearchParams(window.location.search).has("sw"); } catch { return false; }
}

function canHaveWorker(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && "serviceWorker" in navigator;
}

/** Whether this page registers the worker (a production build, or dev with ?sw=1). */
export function workerEnabled(): boolean {
  return canHaveWorker() && (import.meta.env.PROD || devWantsWorker());
}

/** Running as an installed app (added to the home screen), not in a browser tab. */
export function isStandalone(): boolean {
  try {
    return (navigator as Navigator & { standalone?: boolean }).standalone === true
      || window.matchMedia("(display-mode: standalone)").matches;
  } catch { return false; }
}

export function registerServiceWorker(): void {
  if (!workerEnabled()) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* no worker: the console works the same, only not installable */
    });
  });
}

/** The active registration, registering the worker now if the page load has
 *  not yet; null where there can be none (see above). Waits up to 10 s. */
export async function serviceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!canHaveWorker()) return null;
  const have = await navigator.serviceWorker.getRegistration("/");
  if (!have) {
    if (!workerEnabled()) return null;
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  }
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
  ]);
}
