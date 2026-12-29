// Client/UI state (architecture section 6: Zustand for UI state, TanStack Query
// for server state). This holds the funnel position — which connection the user
// established — and the current session focus (last run). It is deliberately
// small: everything server-derived stays in Query.
import { create } from "zustand";
import { guessKlass } from "./policyConfig";
import { createJSONStorage, persist } from "zustand/middleware";
import { isStandalone } from "./pwa";
import type { ToolClass } from "@axor/client";

// The connection model (spec section 2). Depth determines the availability
// ladder: demo/proxy see the Eval core; adapter additionally unlocks Control,
// value provenance, Probe health, and branch attestation.
export type ConnectionMode = "none" | "demo" | "proxy" | "adapter";

export interface ConnectionState {
  mode: ConnectionMode;
  // Tool inventory the user declared (onboarding step 1), reused by the
  // Config Builder (spec section 5 v0.2 note).
  tools: { name: string; url: string }[];
  // The connection is flagged test-bench (spec decision 5): injection and
  // self-heal are available only here.
  testBench: boolean;
}

interface AppState {
  connection: ConnectionState;
  lastRunId: string | null;
  // Backend API token: the operator master token, a scoped API key, OR a human's
  // axor-identity access token — whichever is set is sent as the bearer.
  apiToken: string;
  // The axor-identity refresh token, held to renew an expired access token. Set
  // only for a human login; empty for a pasted operator/API token.
  refreshToken: string;
  // Who is logged in, for display (identity login only).
  identityEmail: string;
  // The sign-in ran out (its refresh was refused): said, not a silent guest
  // (QA-102). Not kept across a reload. A string is the reason, in words
  // ("you are no longer a member of Acme" — QA-154).
  sessionEnded: boolean | string;
  setSessionEnded: (v: boolean | string) => void;
  // Hosted guest sessions this tab has held (newest first; the live one is
  // also `apiToken`). Kept so signing up can claim every one of them — an
  // expired guest's work is still claimable for a day.
  guestTokens: string[];
  guestExpiresAt: string;
  // Signed command posture (protocol §6). When both are set, operator commands
  // and facts are canonicalized in the browser and signed by the vault signing
  // custody (never the operator key itself — only this token, which authorizes
  // a sign request). Empty => unsigned dev posture (AXOR_ALLOW_UNSIGNED=1).
  signingKeyId: string;
  vaultSigningToken: string;
  // The other half of the wall (spec v2 Ch.5 §3): its own token, in its own
  // header, so being able to dispense a credential never grants the ability to
  // request a signature. Kept apart in the store for the same reason it is kept
  // apart on the wire.
  vaultCredsToken: string;
  // Adoption (spec: quiet-until-wrong, so learning is opt-in). Learn mode reveals
  // per-surface coach notes; `learnSeen` gates the one-time first-visit nudge;
  // `coachDismissed` remembers which notes the user closed.
  learnMode: boolean;
  learnSeen: boolean;
  coachDismissed: string[];
  // The paid-plan notices (a locked session's card, a mixed tree's banner)
  // folded to one line — the user has read them and wants the room back.
  planNoticesFolded: boolean;
  setPlanNoticesFolded: (v: boolean) => void;
  // Opened a section before connecting anything: from then on Home keeps the
  // menu too — someone looking around should not lose the way back in.
  lookedAround: boolean;
  setLookedAround: (v: boolean) => void;
  // which way in the person took (Home's tab, Connect, an example, the tour):
  // the menu shows that journey's sections; null = not chosen, show them all
  journey: "coding" | "production" | "both" | null;
  setJourney: (j: "coding" | "production" | "both") => void;
  // "show everything" from a journey's menu
  menuAll: boolean;
  setMenuAll: (v: boolean) => void;
  // light, dark, or as the device is set (src/tokens.css)
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  // the example fleet, hidden from Agents by "hide the example" (QA-082);
  // loading it again shows it again
  fleetExampleHidden: boolean;
  /** this person asked for an example (Show an example, a live demo): its map may show */
  examplesAsked: boolean;
  setExamplesAsked: (v: boolean) => void;
  setFleetExampleHidden: (v: boolean) => void;
  // What each of the agent's tools does — one record, written wherever it is
  // decided (the wrap's and the proxy's onboarding, Policy) and read by all of
  // them and by a test run, so nobody classifies the same tools twice.
  toolPolicy: Record<string, ToolClass>;
  setToolClass: (name: string, patch: Partial<ToolClass>) => void;
  // a tool taken out of the policy (Policy's × or its config text): saved like
  // any other change, so a removed tool is not left allowed (QA-420)
  removeTool: (name: string) => void;
  // whether toolPolicy is the workspace's as this tab last read it: false
  // until the read lands, after a failed read or a refused save. Edits are not
  // offered then (QA-421). Not kept across a reload.
  policyRead: boolean;
  // bumped each time the workspace's policy is put in toolPolicy, so a screen
  // holding its own list of the tools starts again from it (QA-422)
  policyApplied: number;
  // the workspace's copy of it could not be read, or was saved by someone
  // else since this tab read it: nothing here is saved until it is read again
  // (QA-212, QA-231). Not kept across a reload.
  policyNotice: { kind: "read_failed" | "stale" | "not_saved"; words: string } | null;
  setPolicyNotice: (n: { kind: "read_failed" | "stale" | "not_saved"; words: string } | null) => void;
  // bumped to read the workspace's policy again
  policyLoads: number;
  // the last save of the policy to the plane: "saving" while it is sent, the
  // time it landed after. A page that edits it says so (there is no Save button)
  policySave: { state: "saving" } | { state: "saved"; at: number } | null;
  reloadPolicy: () => void;
  // Guided tour position: index into TOUR (components/Tour.tsx), null = not
  // running. Persisted, so a mid-tour reload resumes where the user was.
  tourStep: number | null;
  // the connection before the tour switched it to the example data: put back
  // when the tour ends, so real views do not stay on the example (QA-215)
  tourRestore: ConnectionState | null;
  // which tour: the kind of agent the visitor was looking at on Home
  tourSide: "coding" | "production";
  connect: (mode: ConnectionMode, tools?: { name: string; url: string }[]) => void;
  disconnect: () => void;
  setTestBench: (v: boolean) => void;
  setLastRun: (runId: string) => void;
  setApiToken: (token: string) => void;
  // establish an identity session (access + refresh + email); clear it on logout
  setSession: (access: string, refresh: string, email: string) => void;
  clearSession: () => void;
  // start (or renew) a guest session: it becomes the bearer
  setGuest: (token: string, expiresAt: string) => void;
  clearGuests: () => void;
  setSigningKeyId: (id: string) => void;
  setVaultSigningToken: (token: string) => void;
  setVaultCredsToken: (token: string) => void;
  setLearnMode: (v: boolean) => void;
  markLearnSeen: () => void;
  dismissCoach: (id: string) => void;
  resetCoach: () => void;
  setTourStep: (step: number | null) => void;
  setTourSide: (side: "coding" | "production") => void;
}

export const isAdapter = (mode: ConnectionMode): boolean => mode === "adapter";
export const isConnected = (mode: ConnectionMode): boolean => mode !== "none";

// A tool's class in the policy: shared with every client (@axor/client).
export type { Consequence, ToolClass, ToolKlass } from "@axor/client";

export const MODE_LABEL: Record<ConnectionMode, string> = {
  none: "not connected",
  demo: "demo-mode · mock tools",
  proxy: "proxy · your tools",
  adapter: "connected · your agents",
};

// Keys whose values are credentials; everything else is UI preference.
// `identityEmail` goes with them: it says "signed in", and kept in local storage
// beside a token that is not, a new tab showed "signed in as …" while every
// request was refused (QA-004). Who is signed in lives where the sign-in does.
const SECRET_KEYS = [
  "apiToken", "refreshToken", "vaultSigningToken", "vaultCredsToken", "guestTokens",
  "identityEmail",
] as const;

// One Storage face over two backing stores: session for the secret half of the
// persisted blob, local for the rest. zustand/persist writes a single JSON
// string, so the split happens on the way in and is reassembled on the way out.
// Every access is guarded: storage throws outright in some privacy modes, and
// a half-written or hand-edited entry must degrade to "not signed in" rather
// than break rehydration and with it the whole app.
function safeGet(store: Storage, name: string): string | null {
  try {
    return store.getItem(name);
  } catch {
    return null;
  }
}

function safeSet(store: Storage, name: string, value: string): void {
  try {
    store.setItem(name, value);
  } catch {
    /* storage unavailable — the session simply does not persist */
  }
}

// What an installed app keeps on disk to sign back in when it is opened again:
// the refresh token and who it is for. The access token is not kept; the
// first request exchanges the refresh token for one (api.ts sessionSettled).
const RESUME_KEYS = ["refreshToken", "identityEmail"] as const;
const resumeName = (name: string) => `${name}-resume`;

const splitStorage: Storage = {
  get length() {
    return window.localStorage.length;
  },
  key: (i) => window.localStorage.key(i),
  clear: () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  },
  removeItem: (name) => {
    window.localStorage.removeItem(name);
    window.localStorage.removeItem(resumeName(name));
    window.sessionStorage.removeItem(name);
  },
  getItem: (name) => {
    const durable = safeGet(window.localStorage, name);
    if (durable === null) return null;
    try {
      const parsed = JSON.parse(durable);
      const secret = safeGet(window.sessionStorage, name);
      if (secret !== null) {
        parsed.state = { ...parsed.state, ...JSON.parse(secret).state };
      } else if (isStandalone()) {
        // an installed app opened again: its session storage starts empty
        const resume = safeGet(window.localStorage, resumeName(name));
        if (resume !== null) parsed.state = { ...parsed.state, ...JSON.parse(resume) };
      }
      return JSON.stringify(parsed);
    } catch {
      // Unparseable persisted state: start clean instead of throwing out of
      // rehydration, which would take the app down on load.
      return null;
    }
  },
  setItem: (name, value) => {
    let parsed: { state: Record<string, unknown> };
    try {
      parsed = JSON.parse(value);
    } catch {
      return;
    }
    const secretState: Record<string, unknown> = {};
    const durableState: Record<string, unknown> = { ...parsed.state };
    for (const key of SECRET_KEYS) {
      secretState[key] = parsed.state[key];
      // keep the shape stable for readers that run before rehydration, and
      // overwrite any token an older build left on disk; a list stays a list,
      // or a tab with no session of its own reads "" where it calls .filter
      durableState[key] = Array.isArray(parsed.state[key]) ? [] : "";
    }
    safeSet(window.sessionStorage, name,
            JSON.stringify({ ...parsed, state: secretState }));
    safeSet(window.localStorage, name,
            JSON.stringify({ ...parsed, state: durableState }));
    if (isStandalone()) {
      // signed out (or never signed in): nothing is kept to resume
      if (parsed.state.refreshToken) {
        const resume: Record<string, unknown> = {};
        for (const key of RESUME_KEYS) resume[key] = parsed.state[key];
        safeSet(window.localStorage, resumeName(name), JSON.stringify(resume));
      } else {
        try { window.localStorage.removeItem(resumeName(name)); } catch { /* storage unavailable */ }
      }
    }
  },
};

/** The theme a person chose (src/tokens.css): "system" follows the device. */
export type ThemeMode = "light" | "dark" | "system";

export const useApp = create<AppState>()(
  persist(
    (set) => ({
      connection: { mode: "none", tools: [], testBench: false },
      lastRunId: null,
      apiToken: "",
      refreshToken: "",
      identityEmail: "",
      sessionEnded: false,
      setSessionEnded: (v) => set({ sessionEnded: v }),
      guestTokens: [],
      guestExpiresAt: "",
      signingKeyId: "",
      vaultSigningToken: "",
      vaultCredsToken: "",
      learnMode: false,
      learnSeen: false,
      coachDismissed: [],
      planNoticesFolded: false,
      setPlanNoticesFolded: (v) => set({ planNoticesFolded: v }),
      lookedAround: false,
      setLookedAround: (v) => set({ lookedAround: v }),
      journey: null,
      setJourney: (j) => set({ journey: j }),
      menuAll: false,
      setMenuAll: (v) => set({ menuAll: v }),
      theme: "light",
      setTheme: (t) => set({ theme: t }),
      fleetExampleHidden: false,
      examplesAsked: false,
      setExamplesAsked: (v) => set({ examplesAsked: v }),
      setFleetExampleHidden: (v) => set({ fleetExampleHidden: v }),
      toolPolicy: {},
      setToolClass: (name, patch) =>
        set((s) => ({ toolPolicy: { ...s.toolPolicy,
          [name]: { ...({ klass: guessKlass(name), outside: false } as ToolClass), ...s.toolPolicy[name], ...patch } } })),
      removeTool: (name) => set((s) => {
        if (!(name in s.toolPolicy)) return {};
        const { [name]: _gone, ...rest } = s.toolPolicy;
        return { toolPolicy: rest };
      }),
      policyRead: false,
      policyApplied: 0,
      tourStep: null,
      tourRestore: null,
      tourSide: "production",
      policyNotice: null,
      policySave: null,
      setPolicyNotice: (n) => set({ policyNotice: n }),
      policyLoads: 0,
      reloadPolicy: () => set((s) => ({ policyNotice: null, policyRead: false, policyLoads: s.policyLoads + 1 })),
      connect: (mode, tools) =>
        set((s) => ({
          connection: {
            mode,
            tools: tools ?? s.connection.tools,
            // demo is inherently a test-bench; real connections opt in.
            testBench: mode === "demo" ? true : s.connection.testBench,
          },
        })),
      disconnect: () =>
        set({ connection: { mode: "none", tools: [], testBench: false }, lastRunId: null }),
      setTestBench: (v) => set((s) => ({ connection: { ...s.connection, testBench: v } })),
      setLastRun: (runId) => set({ lastRunId: runId }),
      setApiToken: (token) => set({ apiToken: token }),
      setSession: (access, refresh, email) =>
        set({ apiToken: access, refreshToken: refresh, identityEmail: email, sessionEnded: false }),
      clearSession: () => set({ apiToken: "", refreshToken: "", identityEmail: "" }),
      setGuest: (token, expiresAt) =>
        set((s) => ({
          apiToken: token,
          guestTokens: [token, ...s.guestTokens.filter((t) => t !== token)].slice(0, 5),
          guestExpiresAt: expiresAt,
        })),
      clearGuests: () => set({ guestTokens: [], guestExpiresAt: "" }),
      setSigningKeyId: (id) => set({ signingKeyId: id }),
      setVaultSigningToken: (token) => set({ vaultSigningToken: token }),
      setVaultCredsToken: (token) => set({ vaultCredsToken: token }),
      setLearnMode: (v) => set({ learnMode: v, learnSeen: true }),
      markLearnSeen: () => set({ learnSeen: true }),
      dismissCoach: (id) =>
        set((s) => ({
          coachDismissed: s.coachDismissed.includes(id)
            ? s.coachDismissed
            : [...s.coachDismissed, id],
        })),
      resetCoach: () => set({ coachDismissed: [] }),
      setTourStep: (step) => set((s) => (step === null && s.tourRestore
        ? { tourStep: null, connection: s.tourRestore, tourRestore: null }
        : { tourStep: step })),
      setTourSide: (side) => set({ tourSide: side }),
    }),
    {
      name: "axor-app",
      // Credentials live in sessionStorage, everything else in localStorage.
      //
      // The bearer token, the identity refresh token and the vault signing
      // token were all persisted to localStorage, which means an XSS on this
      // origin walks away with API access AND the ability to ask the signing
      // custody for signatures over arbitrary payloads. sessionStorage does
      // not make XSS harmless, but it scopes the credential to the tab that
      // obtained it and drops it when that tab closes, instead of leaving it
      // on disk indefinitely.
      //
      // The trade: opening the app in a new tab asks you to sign in again.
      // For a governance console that is the right side of the trade.
      //
      // An installed app (added to the home screen) is the exception: each
      // launch gets fresh session storage, so it asked for a sign-in every
      // time. There the refresh token and the email are also kept in
      // localStorage (RESUME_KEYS) and the next launch signs back in with
      // them. An installed app is one app, not a tab among many, and the app
      // lock is what protects it; signing out or the lock's wipe removes the
      // copy (setItem, with no refresh token left).
      storage: createJSONStorage(() => splitStorage),
      partialize: ({ sessionEnded, policyNotice, policyLoads, policyRead, policyApplied, ...s }) => s,
    },
  ),
);

/** A hosted guest session's bearer (no account yet). */
export { isGuestToken } from "@axor/client";
