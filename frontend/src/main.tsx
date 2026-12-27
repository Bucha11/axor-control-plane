import React from "react";
import "@fontsource-variable/inter";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { AskHost } from "./components/Ask";
import { load as loadOperatorKey } from "./opKey";
import { openInviteLink, openResetLink } from "./identity";
import { registerServiceWorker } from "./pwa";
import { freshenOnReturn } from "./freshApp";
import { AppLock } from "./lock/AppLock";
import { C } from "./theme";
import { useApp } from "./store";

// an e-mailed invitation link opens the invitation, before anything routes
openInviteLink();
// a reset e-mail's link opens the new-password page, before anything routes
openResetLink();

// this browser's operator key, if it has one: read before the first command
void loadOperatorKey();

// installable on a phone's home screen (production builds only)
registerServiceWorker();

// a deployment since this app was loaded: loaded again when it comes back on screen
freshenOnReturn(import.meta.url);

// the theme on <html data-theme> (src/tokens.css), and the browser's own bar
// in the same colour (--axor-canvas, also in index.html's first-paint script);
// "system" follows the device as it changes
const darkQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
function applyTheme(): void {
  const t = useApp.getState().theme;
  const dark = t === "dark" || (t === "system" && !!darkQuery?.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? "#0F1115" : "#F5F3EF");
  // an installed iPhone app reads this once, at launch (index.html sets it
  // first): white clock over the dark page, black over the light one — a
  // theme change shows at the next launch
  document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')
    ?.setAttribute("content", dark ? "black-translucent" : "default");
}
applyTheme();
useApp.subscribe((s, was) => { if (s.theme !== was.theme) applyTheme(); });
darkQuery?.addEventListener?.("change", applyTheme);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

// The clock's height. A home-screen app on an iPhone may lay the page under the
// status bar (it is then as tall as the screen) and still say its inset is 0.
// It may do so only after the launch, or once back on screen: looked at again then.
if ((navigator as { standalone?: boolean }).standalone && /iPhone/.test(navigator.userAgent)) {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;height:env(safe-area-inset-top)";
  const style = document.createElement("style");
  document.body.append(probe);
  document.head.append(style);
  const look = () => {
    const tall = window.screen.height;
    const bar = tall < 780 ? 20 : tall >= 852 && tall !== 896 && tall !== 926 ? 59 : 47;
    const css = window.innerHeight >= tall && !probe.offsetHeight
      ? `@media (orientation: portrait) { :root { --axor-safe-top: ${bar}px; } }` : "";
    if (style.textContent !== css) style.textContent = css;
  };
  look();
  for (const e of ["load", "resize", "pageshow"]) window.addEventListener(e, look);
  document.addEventListener("visibilitychange", look);
  // the page may be laid anew without a word: a scroll is when it would show
  window.addEventListener("scroll", look, { passive: true });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      {/* installed on a phone the page draws under the status bar
          (black-translucent, index.html): what scrolls up goes under this,
          not under the clock */}
      <div data-testid="status-bar-cover" aria-hidden="true" style={{ position: "fixed", top: 0, left: 0, right: 0,
        height: "var(--axor-safe-top, env(safe-area-inset-top))", background: C.bg, zIndex: 100 }} />
      <AskHost />
      {/* Face ID / fingerprint lock, when turned on in Settings (lock/) */}
      <AppLock />
    </QueryClientProvider>
  </React.StrictMode>,
);
