// Pure facts about the plane's credentials that every client's Transport needs.
// Keeping and refreshing a session is the platform's (see http.ts); these only
// read a token or a path.

/** A hosted guest session's token. */
export const isGuestToken = (token: string): boolean => token.startsWith("gs_");

/** What the plane serves without a credential (backend auth._OPEN_ROUTES). */
export const OPEN_PATHS = ["/v1/auth/status", "/v1/auth/guest", "/v1/share/", "/v1/healthz", "/v1/funnel"];

// What the plane answers a guest only with 403 account_required
// (backend guests.ACCOUNT_ONLY). Not asked for: every screen that read one
// put a 403 in the console, Settings most of all (QA-049). A write still
// goes, so the plane's answer can offer the sign-up.
export const GUEST_CANNOT_READ: [string, string][] = [
  ["/v1/notifications", "notifications"], ["/v1/regression", "the regression corpus"],
  ["/v1/lab/", "Lab deploys"], ["/v1/vault", "the vault"], ["/v1/keys", "API and node keys"],
  ["/v1/license", "licences"], ["/v1/pair", "pair sessions"], ["/v1/machine", "machines"],
];

/** The feature a guest's read of `path` needs an account for, or null. */
export function guestCannotRead(path: string): string | null {
  const p = path.split("?")[0];
  if (p === "/v1/license/entitlements") return null;
  return GUEST_CANNOT_READ.find(([x]) => p.startsWith(x))?.[1] ?? null;
}

/** Whether an identity access token (a JWT) says it has expired. Anything
 *  else — an API key, a guest token, an unreadable one — is not known to be. */
export function accessExpired(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    return typeof claims.exp === "number" && claims.exp * 1000 <= Date.now();
  } catch {
    return false;
  }
}
