// The service worker (public/sw.js): what makes the console installable on a
// phone's home screen, and — from phase 1.5 — what receives web push. It caches
// none of the plane's answers (see sw.js).
//
// Registered only in a production build (the dev server's module graph and a
// worker do not mix) and only where the browser allows one at all: a secure
// origin, which localhost counts as.
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (typeof window === "undefined" || !window.isSecureContext || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      /* no worker: the console works the same, only not installable */
    });
  });
}
