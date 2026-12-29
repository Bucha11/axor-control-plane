// Client for the axor-identity login service.
//
// A human logs in here (email + password) and the returned access token becomes
// the bearer the control-plane backend verifies against the identity JWKS. This
// is separate from the operator master token and scoped API keys — those are
// still pasted in Settings and keep working. The base URL is VITE_IDENTITY_URL
// (default `/identity`, so a reverse proxy can host identity on one origin).

import { PLANE_AWAY_MS } from "./planeAway";

export const IDENTITY_BASE = (import.meta.env.VITE_IDENTITY_URL ?? "/identity").replace(/\/$/, "");

export interface Session {
  access_token: string;
  refresh_token: string;
  user: { user_id: string; email: string };
  org: { org_id: string; role: string; tier: string };
}

// A validator's sentence, in the words of the form it came from.
function plainField(d: { msg?: string; loc?: string[] }): string {
  const field = String(d?.loc?.[d.loc.length - 1] ?? "");
  const msg = d?.msg ?? "invalid input";
  if (field === "email" || /email address/i.test(msg)) return "that is not an e-mail address we can send to";
  if (field === "password" && /at least/i.test(msg)) return `the password is too short (${msg.replace(/^.*at least/i, "at least")})`;
  return msg.replace(/^Value error,\s*/i, "");
}

/** A workspace the person may sign in to, as identity lists it when the
 *  sign-in did not say which (``choose_workspace``). */
export interface WorkspaceChoice { org_id: string; name: string; role: string }

export class IdentityError extends Error {
  constructor(
    readonly status: number,
    message: string,
    // a reason the service named (``sso_required``: the workspace signs in
    // with single sign-on; ``choose_workspace``: the account is in several)
    readonly code?: string,
    // with ``choose_workspace``: the ones to choose from
    readonly workspaces?: WorkspaceChoice[],
  ) {
    super(message);
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`${IDENTITY_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new IdentityError(0, "cannot reach the identity service");
  }
  const text = await resp.text();
  let payload: any = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    // An HTML page here means nothing is proxying the identity service, or it
    // restarts (a new version going out).
    throw new IdentityError(resp.status, [502, 503, 504].includes(resp.status)
      ? "Axor is updating — try again in a minute" : "cannot reach the identity service");
  }
  if (!resp.ok) {
    // FastAPI validation errors carry a list of {loc, msg}; show the messages.
    const detail =
      typeof payload?.detail === "string"
        ? payload.detail
        : typeof payload?.detail?.detail === "string"
          ? payload.detail.detail
          : Array.isArray(payload?.detail) && payload.detail.length
            ? payload.detail.map((d: { msg?: string; loc?: string[] }) => plainField(d)).join("; ")
            : `login failed (${resp.status})`;
    throw new IdentityError(resp.status, detail,
      typeof payload?.detail?.code === "string" ? payload.detail.code : undefined,
      Array.isArray(payload?.detail?.workspaces) ? payload.detail.workspaces : undefined);
  }
  return payload as T;
}

export function login(email: string, password: string, orgId?: string): Promise<Session> {
  const body: Record<string, string> = { email, password };
  if (orgId) body.org_id = orgId;
  return post<Session>("/v1/login", body);
}

/** The same sign-in moved to another workspace the person is in — no
 *  password again. The session the refresh token belonged to ends. */
export function switchOrg(refreshToken: string, orgId: string): Promise<Session> {
  return post<Session>("/v1/switch", { refresh_token: refreshToken, org_id: orgId });
}

export function signup(email: string, password: string, orgName: string): Promise<Session> {
  // the verification link it mails opens this page
  return post<Session>("/v1/signup", { email, password, org_name: orgName, return_to: here() });
}

/** A new account that joins the organization an invitation is for. */
export function signupInvited(email: string, password: string, invite: string): Promise<Session> {
  return post<Session>("/v1/signup", { email, password, invite, return_to: here() });
}

export interface InviteInfo { org_name: string; role: string; for_email: string | null; expires_ts: string }

/** What an invitation link is for — before anyone signs up. */
export async function inviteInfo(token: string): Promise<InviteInfo> {
  let resp: Response;
  try {
    resp = await fetch(`${IDENTITY_BASE}/v1/invites/${encodeURIComponent(token)}`);
  } catch {
    throw new IdentityError(0, "cannot reach the identity service");
  }
  const body = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new IdentityError(resp.status, String(body?.detail ?? "this invitation cannot be opened"));
  return body as InviteInfo;
}

/** This page, as a way back for an e-mailed link or a provider sign-in. */
export function here(): string {
  const params = new URLSearchParams(window.location.search);
  for (const k of ["axor_login", "axor_login_error", "axor_verify", "axor_reset", "axor_org", "axor_invite"]) params.delete(k);
  const query = params.toString();
  return window.location.pathname + (query ? `?${query}` : "") + window.location.hash;
}

/** Whether this install sends mail (reset links, verification). */
export async function emailAvailable(): Promise<boolean> {
  try {
    const resp = await fetch(`${IDENTITY_BASE}/v1/email`);
    if (!resp.ok) return false;
    return Boolean(((await resp.json()) as { available?: boolean }).available);
  } catch {
    return false;
  }
}

export function forgotPassword(email: string): Promise<{ detail: string }> {
  return post<{ detail: string }>("/v1/password/forgot", { email, return_to: here() });
}

export function resetPassword(token: string, password: string): Promise<unknown> {
  return post<unknown>("/v1/password/reset", { token, password });
}

export function verifyEmail(token: string): Promise<{ email: string }> {
  return post<{ email: string }>("/v1/email/verify", { token });
}

/** Exchange a refresh token for a new access token, rotating it. Returns the
 * new session, or null if the refresh token is no longer valid. */
export async function refresh(refreshToken: string, refused?: (why: string) => void): Promise<Session | null> {
  const until = Date.now() + PLANE_AWAY_MS;
  for (;;) {
    try {
      return await post<Session>("/v1/refresh", { refresh_token: refreshToken });
    } catch (e) {
      // the login service restarting (a new version going out) or out of reach
      // refused nothing: taken for a refusal, it signed the person out
      if (e instanceof IdentityError && [0, 502, 503, 504].includes(e.status) && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      // the service's reason, when it gave one ("you are no longer a member of
      // Acme" — QA-154); not for a network failure
      if (refused && e instanceof IdentityError && e.status === 401) refused(e.message);
      return null;
    }
  }
}

/** Revoke the refresh token server-side. Best effort: the local session is
 * cleared either way, but without this the token stays usable until expiry. */
export async function logout(refreshToken: string): Promise<void> {
  if (!refreshToken) return;
  try {
    await post<unknown>("/v1/logout", { refresh_token: refreshToken });
  } catch {
    /* already revoked or unreachable — nothing more to do */
  }
}

/** Whether this install still takes new accounts. A self-hosted install in
 * `first-only` mode stops after its owner, so offering "create a workspace"
 * there is offering a form that can only 403. Null when unknown (an older
 * identity service without the route): the form then stays, as before. */
export async function signupAvailable(): Promise<boolean | null> {
  try {
    const resp = await fetch(`${IDENTITY_BASE}/v1/signup-mode`);
    if (!resp.ok) return null;
    const body = (await resp.json()) as { available?: boolean };
    return typeof body.available === "boolean" ? body.available : null;
  } catch {
    return null;
  }
}

// ── sign in with GitHub / Google ─────────────────────────────────────────────
export interface OAuthProvider {
  name: string;
  label: string;
}

/** The providers the identity service has set up; empty when none (or an
 * older service without the route). */
export async function oauthProviders(): Promise<OAuthProvider[]> {
  try {
    const resp = await fetch(`${IDENTITY_BASE}/v1/oauth/providers`);
    if (!resp.ok) return [];
    const body = (await resp.json()) as { providers?: OAuthProvider[] };
    return Array.isArray(body.providers) ? body.providers : [];
  } catch {
    return [];
  }
}

/** Where to send the browser to sign in with `provider`. It comes back to this
 * page with `?axor_login=<code>` (or `?axor_login_error=`). */
export function oauthStartUrl(provider: string): string {
  const back = here();
  return `${IDENTITY_BASE}/v1/oauth/${encodeURIComponent(provider)}/start?return_to=${encodeURIComponent(back)}`;
}

/** Trade the one-time code from the redirect for a session. `created` is true
 * when the sign-in made a new account. */
export function oauthExchange(code: string, orgId?: string): Promise<Session & { created: boolean }> {
  return post<Session & { created: boolean }>("/v1/oauth/exchange", orgId ? { code, org_id: orgId } : { code });
}

/** Whether a work address signs in with its workspace's single sign-on. */
export async function ssoDiscover(email: string): Promise<{ sso: boolean; workspace?: string; enforce?: boolean }> {
  try {
    const resp = await fetch(`${IDENTITY_BASE}/v1/sso/discover?email=${encodeURIComponent(email)}`);
    if (!resp.ok) return { sso: false };
    return (await resp.json()) as { sso: boolean; workspace?: string; enforce?: boolean };
  } catch {
    return { sso: false };
  }
}

/** Where to send the browser to sign in through the workspace's provider; it
 * comes back here with `?axor_login=<code>&axor_org=<workspace>`. */
export function ssoStartUrl(email: string): string {
  return `${IDENTITY_BASE}/v1/sso/start?email=${encodeURIComponent(email)}&return_to=${encodeURIComponent(here())}`;
}

/** What a provider sign-in or an e-mailed link left in the address bar,
 * removed from it so a reload or a copied link does not carry it. */
export function takeAuthReturn(): { code?: string; org?: string; error?: string; verify?: string } | null {
  const params = new URLSearchParams(window.location.search);
  const got = {
    code: params.get("axor_login") ?? undefined,
    org: params.get("axor_org") ?? undefined,
    error: params.get("axor_login_error") ?? undefined,
    verify: params.get("axor_verify") ?? undefined,
  };
  if (!got.code && !got.error && !got.verify) return null;
  window.history.replaceState(null, "", here());
  return got;
}

/** The invitation link identity e-mails is `/?axor_invite=<token>`. Turned
 * into `#/invite/<token>` before the app first renders (QA-150): run from an
 * effect it lost to the "no route → Home" redirect, and an anonymous visitor
 * landed on Home with the token still in the address bar. */
export function openInviteLink(): void {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("axor_invite");
  if (!token) return;
  params.delete("axor_invite");
  const query = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : "")
    + `#/invite/${encodeURIComponent(token)}`);
}

/** A reset e-mail's link, `/?axor_reset=<token>`, kept here and opened as the
 * page #/reset before the app first renders: the token leaves the address (a
 * reload or a copied link does not carry it), and no screen drawn again can
 * lose it. `back`: where the person was when they asked for the link. */
let resetLink: { token: string; back: string } | null = null;

export function openResetLink(): void {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("axor_reset");
  if (!token) return;
  params.delete("axor_reset");
  const back = window.location.hash.replace(/^#\/?/, "");
  resetLink = { token, back: back.startsWith("reset") ? "" : back };
  const query = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : "") + "#/reset");
}

export function heldResetLink(): { token: string; back: string } | null {
  return resetLink;
}

export function dropResetLink(): void {
  resetLink = null;
}

// What a failed provider or SSO sign-in is said with (QA-235). The reason
// arrives in the address (`?axor_login_error=`), so anyone can write one into a
// link: it is never shown as it came. A reason this app knows is shown in its
// own fixed words; anything else is the generic sentence.
const LOGIN_ERRORS: [RegExp, string][] = [
  [/cancel|access_denied/i, "sign-in was cancelled"],
  [/could not be reached|unreachable|temporarily_unavailable/i, "the sign-in provider could not be reached — try again"],
  [/not verified|no verified|has not verified/i, "the provider has not verified that e-mail address"],
  [/does not take new ones|signup is closed/i, "this installation does not take new accounts"],
  [/single sign-on — use|sso_required/i, "your workspace signs in with single sign-on — use “Sign in with SSO”"],
  [/no single sign-on/i, "no single sign-on for that address — sign in with your password"],
  [/single sign-on was (changed|turned off)/i, "single sign-on was changed for this workspace — start again"],
  [/not at a domain/i, "that address is not one this workspace signs in with single sign-on"],
  [/no organization membership|no workspace/i, "this account has no workspace yet — sign up with the same address and password to create one"],
];
const LOGIN_ERROR_GENERIC = "sign-in did not complete — try again";

export function loginErrorWords(reason: string): string {
  return LOGIN_ERRORS.find(([pattern]) => pattern.test(reason))?.[1] ?? LOGIN_ERROR_GENERIC;
}
