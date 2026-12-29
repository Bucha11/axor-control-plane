// The web console's adapter onto the shared client (@axor/client,
// packages/axor-client-ts). Everything about WHO is asking stays here: the
// session in the zustand store, refreshing it (one tab at a time), guest
// sessions, the vault tokens, this browser's operator key. From those it builds
// the Transport, the Signer and the ApiEnv, and `api` is the shared client
// over them. Types and the standalone helpers are re-exported, so the rest of
// the console imports from this module exactly as before.
import {
  ApiError, accessExpired, appendToken, composeSigner, createApi, custodySignRequest, guestCannotRead,
  isGuestToken, OPEN_PATHS, pairStreamPath, parseApiError, readFrame, readJson, runStreamPath,
} from "@axor/client";
import type { ApiEnv, ErrorWords, KernelEvent, PairControl, PairNote, PairStep, Signer, Transport } from "@axor/client";
import * as opKey from "./opKey";
import { IDENTITY_BASE, refresh, switchOrg } from "./identity";
import { fetchPlane } from "./planeAway";
import { useApp } from "./store";
import { track } from "./funnel";
import { scopeWords } from "./refusal";

// Backend client. Vite dev-proxies /v1 -> backend :8400 and /axor -> proxy :8401.

// Every request/response type, as before — they live in the shared package now.
export type * from "@axor/client/types";
export { ApiError };

// A refusal said in this app's words: a scope refusal names who can (refusal.ts),
// and a 401 says what happened to THIS tab's session — a guest's ended or moved,
// a guest not offered yet, or signed out.
const errorWords: ErrorWords = {
  scopeWords,
  unauthorized: () => {
    const held = useApp.getState().apiToken;
    return isGuestToken(held) ? (guestMoved ? GUEST_MOVED : GUEST_ENDED)
      : !held && guestRefused ? GUEST_NOT_YET
        : "you are signed out — sign in again";
  },
};

export function apiError(status: number, text: string): ApiError {
  return parseApiError(status, text, errorWords);
}

async function j<T>(resp: Response): Promise<T> {
  return readJson<T>(resp, apiError);
}

// The backend API token (local token or API key) is read from the store at call
// time and sent as the bearer. When auth is off it is empty and omitted.
function apiToken(): string {
  return useApp.getState().apiToken;
}

// Authed fetch: merges the Authorization header into any request. When an
// identity access token has expired, a 401 triggers one transparent refresh
// (using the stored refresh token) and the request is retried; a failed refresh
// clears the session. Operator/API tokens have no refresh token and fall
// through unchanged.
async function af(path: string, init: RequestInit = {}, retried = false): Promise<Response> {
  if (!apiToken() && path !== "/v1/auth/status") await sessionSettled();
  // An access token past its expiry is refreshed once before anything is sent,
  // and every read waits for that one refresh: the first load after it lapsed
  // fired 10–12 reads in parallel, each a 401, before one refreshed (QA-406).
  if (refreshing) await refreshing;
  else if (!retried && useApp.getState().refreshToken && accessExpired(apiToken())) {
    await refreshSession(apiToken());
  }
  const token = apiToken();
  if (!token && signedOutHere && path.startsWith("/v1/") && !OPEN_PATHS.some((p) => path.startsWith(p))) {
    // the plane's answer, without asking it again and again
    return new Response(JSON.stringify({ error: "unauthorized", detail: "this tab is signed out — sign in" }),
      { status: 401, headers: { "content-type": "application/json" } });
  }
  const feature = isGuestToken(token) && (init.method ?? "GET").toUpperCase() === "GET" ? guestCannotRead(path) : null;
  if (feature) {
    // the plane's own answer, without asking it
    return new Response(JSON.stringify({ error: "account_required", feature,
      detail: `${feature} need an account — sign up free; your guest work comes with you` }),
      { status: 403, headers: { "content-type": "application/json" } });
  }
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const resp = await (path.startsWith("/v1/") ? fetchPlane : fetch)(path, { ...init, headers });
  if (resp.status === 401 && !retried && (await refreshSession(token))) {
    return af(path, init, true);
  }
  // A guest session ran out: start a fresh one and carry on (the expired
  // one's work stays claimable at sign-up).
  if (resp.status === 401 && !retried && token.startsWith("gs_") && (await renewGuest(token))) {
    return af(path, init, true);
  }
  // A 403 is never retried: it is the plane's answer for this caller — a
  // scope refusal ({"error": "forbidden", "need", "have"}) or a refusal on the
  // merits. Refreshing and resending sent every refused write twice and showed
  // the bare word "forbidden" (QA-019, QA-195). Only a 401 (the token itself
  // not accepted) refreshes, above.
  // only for something the user DID: a panel's background read that needs an
  // account shows that inline, it does not throw a sign-up in their face
  // The one 403 a fresh token can change: the address was confirmed (maybe on
  // another device) after this access token was issued — it still says "not
  // confirmed" for up to its lifetime. Refresh once and ask again.
  if (resp.status === 403 && !retried && token && !token.startsWith("gs_")
      && /confirm your e-mail address first/.test(await resp.clone().text().catch(() => ""))
      && (await refreshSession(token))) {
    return af(path, init, true);
  }
  if (resp.status === 403 && (init.method ?? "GET").toUpperCase() !== "GET") {
    noteAccountRequired(resp);
  }
  return resp;
}

// ── hosted guest sessions ─────────────────────────────────────────────────────

// Whose requests these are, known once: with no token yet, the plane is asked
// whether it needs one (auth off, or a session already there: no) and, where
// guests are offered, a guest session is started. Until then a request
// without a token waits — every screen used to fire its reads first and get a
// burst of 401s before the guest token arrived (QA-042). Signing out (the
// token gone) asks again.
let session: Promise<void> | null = null;
// A sign-in ended in this tab (removed, signed out, refused): no guest session
// is started in its place — it used up the shared guest budget for someone
// whose access had just ended (QA-321). A new sign-in, or a reload, clears it.
let accountEnded = false;
useApp.subscribe((s, prev) => {
  if (prev.apiToken && !s.apiToken) session = null;
  if (prev.refreshToken && !s.refreshToken) accountEnded = true;
  if (!prev.refreshToken && s.refreshToken) {
    // signed in here: what this tab was refused while signed out is not the
    // answer any more (QA-481)
    accountEnded = false;
    signedOutHere = false;
    guestRefused = false;
    if (s.policyNotice?.kind === "read_failed") s.reloadPolicy();
  }
});

/** Settles once the session is known: a token is there, or none is needed,
 *  or the plane refused a guest for now (`again` asks once more). */
export function sessionSettled(again = false): Promise<void> {
  if (!session || again) {
    // an installed app opened again holds a refresh token and no access
    // token yet (store.ts RESUME_KEYS): sign back in before asking
    const resume = !apiToken() && useApp.getState().refreshToken ? refreshSession(null) : Promise.resolve(true);
    session = resume.then(() => api.authStatus())
      .then(async (st) => {
        if (st.auth_enabled && st.guest_sessions && !st.authenticated && !apiToken() && !accountEnded) {
          await startGuest();
        }
        signedOutHere = st.auth_enabled && !st.authenticated && !apiToken();
      })
      .catch(() => undefined);
  }
  return session;
}

// The plane needs a sign-in and this tab has none (sign-ins are kept per tab;
// no guest session, or one refused for now). Reads are not sent then: every
// screen polled into a wall of 401s (QA-042, QA-170) — the page says to sign
// in instead (GuestSession).
let signedOutHere = false;

/** Whether this tab is signed out of a plane that needs a sign-in. */
export function tabSignedOut(): boolean {
  return signedOutHere && !apiToken();
}

let renewing: Promise<boolean> | null = null;
// Seconds the plane asked a refused guest to wait (429 Retry-After), or 0.
let guestWait = 0;
// the last guest start was refused (full, too many from here): the tab was
// never signed in, so "signed out — sign in again" is not what it is (QA-460)
let guestRefused = false;

/** How long the plane asked to wait before the next guest session, after the
 *  last attempt was refused for too many from this address; 0 when it was not. */
export function guestRetryAfter(): number {
  return guestWait;
}

/** Start a guest session (hosted plane, AXOR_GUEST_SESSIONS). False when the
 * deployment offers none or is full. One at a time. */
// why the last guest start failed, in words the page can show ("" when it did not)
let guestFailure = "";
export function guestStartFailure(): string {
  return guestFailure;
}

export async function startGuest(stale?: string): Promise<boolean> {
  if (stale && apiToken() !== stale) return true;   // someone else renewed it
  if (!renewing) {
    guestFailure = "";
    // Safari drops a POST on a kept-alive connection the server just closed
    // ("Load failed") — the plane may have answered; one more ask is harmless:
    // a second guest session costs nothing but a row
    const ask = () => fetch("/v1/auth/guest", { method: "POST" });
    renewing = ask().catch(() => ask())
      .then(async (r) => {
        guestWait = r.status === 429 ? Number(r.headers.get("retry-after")) || 60 : 0;
        guestRefused = !r.ok;
        if (!r.ok) { guestFailure = `the plane answered ${r.status}`; return false; }
        const g = (await r.json()) as { token: string; expires_at: string };
        useApp.getState().setGuest(g.token, g.expires_at);
        try { track("guest_started"); } catch { /* a count, never the session's fault */ }
        return true;
      })
      .catch((e: unknown) => {
        // a session the plane gave and this app kept is a session, whatever
        // threw after it: an error after the 201 read as "could not start"
        if (apiToken().startsWith("gs_")) return true;
        guestFailure = e instanceof Error ? e.message : String(e);
        console.error("axor: the guest session did not start", e);
        return false;
      })
      .finally(() => {
        renewing = null;
      });
  }
  return renewing;
}

// QA-236: when an expired guest's new session could not start, every refused
// read asked again — 16 POSTs in 7 s. Renewing after a 401 is now one attempt
// at a time with a growing pause between failures (or the plane's Retry-After),
// and the page says the guest session ended instead of the plane's raw 401.
let guestNextTry = 0;
let guestBackoff = 0;

async function renewGuest(stale: string): Promise<boolean> {
  if (apiToken() !== stale) return true;   // someone else renewed it
  if (await guestWasClaimed(stale)) {
    // QA-467: another tab signed in and took this guest's work with it — said,
    // and no new guest started over it
    guestMoved = true;
    useApp.getState().setSessionEnded(GUEST_MOVED);
    return false;
  }
  if (Date.now() < guestNextTry) return false;
  const ok = await startGuest(stale);
  if (ok) {
    guestBackoff = 0;
    guestNextTry = 0;
    return true;
  }
  if (Date.now() >= guestNextTry) {
    guestBackoff = Math.min(guestBackoff ? guestBackoff * 2 : 5, 120);
    guestNextTry = Date.now() + Math.max(guestBackoff, guestRetryAfter()) * 1000;
  }
  useApp.getState().setSessionEnded(GUEST_ENDED);
  return false;
}

export const GUEST_ENDED = "your guest session ended — sign up to keep your work, or reload the page for a new one";
export const GUEST_NOT_YET = "the guest session is not available yet — the examples open by themselves in a moment, or sign in";
export const GUEST_MOVED = "your guest work moved into your account (you signed in in another tab) — sign in here to see it";

// Which guest sessions this browser claimed into an account, by fingerprint:
// local storage, so a duplicated tab still holding the same guest token knows
// (QA-467). Not a credential: the token itself is spent once claimed.
const CLAIMED_KEY = "axor-guests-claimed";
let guestMoved = false;

function claimedFingerprints(): string[] {
  try {
    const got = JSON.parse(window.localStorage.getItem(CLAIMED_KEY) ?? "[]") as unknown;
    return Array.isArray(got) ? got.map(String) : [];
  } catch {
    return [];
  }
}

function writeClaimed(fps: string[]): void {
  try {
    window.localStorage.setItem(CLAIMED_KEY, JSON.stringify(fps.slice(0, 20)));
  } catch { /* storage unavailable: the tab says its guest session ended instead */ }
}

// The plane refuses a guest token the moment it claims it; the tab that signed
// in hears so a round trip later, and another tab sees its note in local
// storage later still. A duplicate tab refused in between found no note, took
// the refusal for an expired guest and started a new one (QA-467). So a claim
// is made holding this lock, noted before it is asked for, and a refused
// guest waits for the lock before it reads the notes.
const CLAIM_LOCK = "axor-guest-claim";

/** Claim guest sessions into the account just signed in, each noted as
 *  claimed first; a claim the plane refused takes its note back. */
export function claimGuests(tokens: string[]): Promise<({ claimed: boolean; moved: Record<string, number> } | null)[]> {
  return oneTabAtATime(async () => {
    const before = claimedFingerprints();
    const fps = await Promise.all(tokens.map(fingerprint));
    writeClaimed([...new Set([...fps.filter(Boolean), ...before])]);
    const results = await Promise.all(tokens.map((t) => api.claimGuest(t).catch(() => null)));
    const refused = fps.filter((fp, i) => results[i] && !results[i].claimed && !before.includes(fp));
    if (refused.length) writeClaimed(claimedFingerprints().filter((fp) => !refused.includes(fp)));
    return results;
  }, CLAIM_LOCK);
}

async function guestWasClaimed(token: string): Promise<boolean> {
  const fp = await fingerprint(token);
  return Boolean(fp) && oneTabAtATime(async () => claimedFingerprints().includes(fp), CLAIM_LOCK);
}

/** A guest reached a feature that needs an account: tell the app, which asks
 * for a sign-up right there, naming what it unlocks. */
function noteAccountRequired(resp: Response): void {
  void resp.clone().json().then((body: { error?: string; feature?: string }) => {
    if (body?.error === "account_required") {
      window.dispatchEvent(new CustomEvent("axor:account-required", { detail: body }));
    }
  }).catch(() => undefined);
}

// One refresh at a time. The refresh token is single-use (identity rotates it),
// so N requests that 401 together must share one exchange — otherwise the first
// wins, the rest are rejected, and their failure clears the winner's session.
let refreshing: Promise<boolean> | null = null;

/** Swap the access token for a fresh one now — after something the token
 * carries changed (a confirmed address). */
export function renewSession(): Promise<boolean> {
  return refreshSession(null);
}

// QA-480: a duplicated tab carries a copy of this tab's session storage, so two
// tabs hold one refresh token. Both refreshing it ended the sign-in in both
// (identity reads a second use as theft). Across tabs, one refreshes at a time
// (a Web Lock) and tells the others what it got (a BroadcastChannel): a tab
// holding the token that was just exchanged takes the result instead of
// presenting it again. Identity's short grace for the same token is the net
// under this, for a tab that misses the message.
type Rotation = { from: string; access: string; refresh: string; email: string };
// A tab that got the lock may not have run the message yet that names what it
// holds as exchanged, so before presenting a token it asks the others once.
type Ask = { ask: string };
const rotations = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("axor-refresh") : null;
const rotated = new Map<string, Rotation>();

/** A refresh token's fingerprint, so tabs name it without passing it around. */
async function fingerprint(token: string): Promise<string> {
  try {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`axor-refresh:${token}`));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";  // no WebCrypto (not a secure context): no sharing, identity's grace still holds
  }
}

function remember(r: Rotation): void {
  rotated.set(r.from, r);
  if (rotated.size > 8) rotated.delete(rotated.keys().next().value as string);
}

const ASK_MS = 250;

/** What another tab exchanged this token for, if one did — asked over the
 *  channel, answered by a tab that remembers it, or nothing after ASK_MS. */
function askOthers(fp: string): Promise<Rotation | undefined> {
  if (!rotations) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const done = (r: Rotation | undefined) => {
      clearTimeout(timer);
      rotations.removeEventListener("message", onAnswer);
      resolve(r);
    };
    const onAnswer = (e: MessageEvent<Rotation | Ask>) => {
      if ("from" in e.data && e.data.from === fp) done(e.data);
    };
    const timer = setTimeout(() => done(rotated.get(fp)), ASK_MS);
    rotations.addEventListener("message", onAnswer);
    rotations.postMessage({ ask: fp } satisfies Ask);
  });
}

rotations?.addEventListener("message", (e: MessageEvent<Rotation | Ask>) => {
  if ("ask" in e.data) {
    const known = rotated.get(e.data.ask);
    if (known) rotations.postMessage(known);
    return;
  }
  const r = e.data;
  if (!r?.from) return;
  remember(r);
  const held = useApp.getState().refreshToken;
  if (held) void fingerprint(held).then((fp) => {
    if (fp === r.from && useApp.getState().refreshToken === held) {
      useApp.getState().setSession(r.access, r.refresh, r.email);
    }
  });
});

function oneTabAtATime<T>(run: () => Promise<T>, name = "axor-refresh"): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return locks ? (locks.request(name, run) as Promise<T>) : run();
}

/** Move this sign-in to another workspace the person is in. The refresh
 *  token it was is spent, so a duplicated tab still holding it is told what it
 *  became (the same channel as a rotation) and follows, instead of finding its
 *  sign-in ended. */
export function switchWorkspace(orgId: string): Promise<void> {
  return oneTabAtATime(async () => {
    const held = useApp.getState().refreshToken;
    if (!held) throw new Error("sign in first");
    const next = await switchOrg(held, orgId);
    const fp = await fingerprint(held);
    if (fp) {
      const r = { from: fp, access: next.access_token, refresh: next.refresh_token, email: next.user.email };
      remember(r);
      rotations?.postMessage(r);
    }
    useApp.getState().setSession(next.access_token, next.refresh_token, next.user.email);
  });
}

async function refreshSession(staleToken: string | null): Promise<boolean> {
  const state = useApp.getState();
  // Another request already refreshed while this one was in flight.
  if (staleToken && apiToken() && apiToken() !== staleToken) return true;
  if (!state.refreshToken) return false;
  if (!refreshing) {
    const held = state.refreshToken;
    let why = "";
    refreshing = oneTabAtATime(async () => {
      // another tab may have exchanged this very token while this one waited
      const presented = useApp.getState().refreshToken;
      if (presented !== held) return { taken: true as const };
      const fp = await fingerprint(presented);
      const known = fp ? rotated.get(fp) ?? await askOthers(fp) : undefined;
      if (known) return { taken: false as const, next: { access_token: known.access, refresh_token: known.refresh,
                                                          user: { email: known.email } } };
      const next = await refresh(presented, (w) => { why = w; });
      if (next && fp) {
        const r = { from: fp, access: next.access_token, refresh: next.refresh_token, email: next.user.email };
        remember(r);
        rotations?.postMessage(r);
      }
      return { taken: false as const, next };
    })
      .then((got) => {
        if (got.taken) return true;
        const next = got.next;
        if (next) {
          useApp.getState().setSession(next.access_token, next.refresh_token, next.user.email);
          return true;
        }
        useApp.getState().clearSession();
        // identity's reason, when it is one of the sentences that end a
        // session for a reason the person should know (QA-154)
        useApp.getState().setSessionEnded(/^you are no longer a member of /.test(why)
          ? `${why} — your access to it ended` : true);
        return false;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

// Append the token as a query param for URLs the browser opens directly (SSE
// via EventSource, export links in <a>) — those cannot carry a header.
function withToken(url: string): string {
  return appendToken(url, apiToken());
}

// Seal a credential to the deployment's sealing key, in the operator's browser.
// libsodium's own sealed box (X25519 + XSalsa20-Poly1305), byte-identical to
// what the node opens with pynacl — no primitive is reimplemented here, and the
// wasm is loaded only when someone actually enrols something.
async function sealSecret(publicKeyHex: string, secret: string): Promise<string> {
  const sodium = (await import("libsodium-wrappers")).default;
  await sodium.ready;
  return sodium.to_base64(
    sodium.crypto_box_seal(sodium.from_string(secret), sodium.from_hex(publicKeyHex)),
    sodium.base64_variants.ORIGINAL,
  );
}

// Signed command posture (protocol §6): the browser canonicalizes the payload
// itself (byte-identical to the adapter's kernel), then asks the vault signing
// custody to sign exactly those bytes. The operator key never enters the
// browser — only the vault signing-token, which authorizes an audited sign
// request. Returns the signature hex to attach to the command/fact.
async function vaultSign(payloadObj: unknown): Promise<string> {
  const { signingKeyId, vaultSigningToken } = useApp.getState();
  const body = custodySignRequest(payloadObj, signingKeyId);
  const r = await af("/v1/vault/signing/sign", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Vault-Signing-Token": vaultSigningToken,
    },
    body: JSON.stringify(body),
  });
  const { signature_hex } = await j<{ signature_hex: string; key_id: string }>(r);
  return signature_hex;
}

// ── the shared client, over this browser ─────────────────────────────────────

// Who is asking: the authed fetch above (refresh, guest sessions, signed-out
// tabs), its error words, and the token in the query for EventSource.
const transport: Transport = {
  fetch: (path, init) => af(path, init),
  json: j,
  urlWithToken: withToken,
};

// A plane command, from this browser: its own operator key first, else the
// deployment's signing custody (the vault) as before; null when neither.
// Everything newer — notes, the coding policy, vouches — is signed by this
// browser's key alone (opKey.sign).
const signer: Signer = composeSigner(opKey, {
  keyId: () => useApp.getState().signingKeyId,
  sign: vaultSign,
});

const env: ApiEnv = {
  identityBase: IDENTITY_BASE,
  apiToken,
  sessionSettled: () => sessionSettled(),
  vaultCredsToken: () => useApp.getState().vaultCredsToken,
  vaultSigningToken: () => useApp.getState().vaultSigningToken,
  signingKeyId: () => useApp.getState().signingKeyId,
  sealSecret,
  track: (event, detail) => track(event, detail),
  blobUrl: (blob) => URL.createObjectURL(blob),
};

export const api = createApi(transport, signer, env);

// A pair session's feed, live: steps as the agent works, the notes when they
// change, the session held or let go. Returns an unsubscribe fn.
export function streamPair(
  token: string,
  after: number,
  on: { step: (s: PairStep) => void; notes: (n: PairNote[]) => void;
        pair: (p: { paused: boolean; stopped: boolean; desired_version: number; confirmed: boolean }) => void;
        control: (c: PairControl) => void;
        ended: () => void },
): () => void {
  const es = new EventSource(withToken(pairStreamPath(token, after)));
  const read = <T,>(e: Event, f: (v: T) => void) => readFrame<T>((e as MessageEvent).data, f);
  es.addEventListener("step", (e) => read<PairStep>(e, on.step));
  es.addEventListener("notes", (e) => read<PairNote[]>(e, on.notes));
  es.addEventListener("pair", (e) => read(e, on.pair));
  es.addEventListener("control", (e) => read<PairControl>(e, on.control));
  es.addEventListener("ended", () => { es.close(); on.ended(); });
  return () => es.close();
}

// Live audit stream (spec 8): SSE of colour-coded events for a run. Returns an
// unsubscribe fn. Uses fetch-based EventSource polyfill semantics via the
// browser EventSource (backend serves text/event-stream at /v1/runs/{id}/stream).
export function streamRun(
  runId: string,
  onEvent: (event: KernelEvent) => void,
): () => void {
  // The token rides in the URL, so it is frozen when the stream opens. When
  // the server refuses a reconnect (EventSource then CLOSES for good — a 401
  // after the access token expired), refresh the session and reopen with the
  // new token, a bounded number of times.
  let source: EventSource | null = null;
  let closed = false;
  let reopens = 0;
  const open = (): void => {
    const token = apiToken();
    const es = new EventSource(withToken(runStreamPath(runId)));
    source = es;
    es.addEventListener("open", () => {
      reopens = 0;
    });
    es.addEventListener("event", (e) => readFrame<KernelEvent>((e as MessageEvent).data, onEvent));
    es.addEventListener("error", () => {
      if (closed || es.readyState !== EventSource.CLOSED || reopens >= 3) return;
      reopens += 1;
      void refreshSession(token).then(() => {
        if (!closed) open();
      });
    });
  };
  open();
  return () => {
    closed = true;
    source?.close();
  };
}
