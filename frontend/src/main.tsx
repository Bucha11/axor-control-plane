import React from "react";
import "@fontsource-variable/inter";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { AskHost } from "./components/Ask";
import { load as loadOperatorKey } from "./opKey";
import { openInviteLink } from "./identity";
import { registerServiceWorker } from "./pwa";
import { freshenOnReturn } from "./freshApp";
import { AppLock } from "./lock/AppLock";
import { C } from "./theme";

// an e-mailed invitation link opens the invitation, before anything routes
openInviteLink();

// this browser's operator key, if it has one: read before the first command
void loadOperatorKey();

// installable on a phone's home screen (production builds only)
registerServiceWorker();

// a deployment since this app was loaded: loaded again when it comes back on screen
freshenOnReturn(import.meta.url);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      {/* installed on a phone the page draws under the status bar
          (black-translucent, index.html): what scrolls up goes under this,
          not under the clock */}
      <div data-testid="status-bar-cover" aria-hidden="true" style={{ position: "fixed", top: 0, left: 0, right: 0,
        height: "env(safe-area-inset-top)", background: C.bg, zIndex: 100 }} />
      <AskHost />
      {/* Face ID / fingerprint lock, when turned on in Settings (lock/) */}
      <AppLock />
    </QueryClientProvider>
  </React.StrictMode>,
);
