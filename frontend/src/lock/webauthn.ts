// App lock with the phone's own biometrics (Face ID / Touch ID / fingerprint),
// through WebAuthn with a platform authenticator — docs/mobile-app-v0.2.md
// phase 1.4.
//
// What this is, honestly: it keeps someone who picks up an unlocked phone left
// on a table out of the console. It is NOT protection against the server that
// serves this page: the plane serves the JavaScript, so a plane that wanted to
// could serve a page without the lock (§8.3: in the web, trust rests on the
// plane). Nothing here is sent to the plane; the credential is checked locally.
//
// Enrolment makes a platform credential (no passkey sync wanted: residentKey
// discouraged) and keeps its id, its public key (SPKI, from getPublicKey()) and
// its algorithm in localStorage. Unlocking asks the authenticator to sign a
// fresh random challenge with user verification, and the assertion is verified
// here with WebCrypto: clientDataJSON's type, challenge and origin, the rpIdHash,
// the UP and UV flags, and the signature over authenticatorData ||
// SHA-256(clientDataJSON) — ES256 (DER → raw r||s) or RS256.

export const ES256 = -7;
export const RS256 = -257;

export interface LockCredential {
  /** credential id, base64url */
  id: string;
  /** SubjectPublicKeyInfo, base64url */
  spki: string;
  alg: number;
  created: string;
}

const KEY = "axor-lock";

export function loadCredential(): LockCredential | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as LockCredential;
    return typeof c.id === "string" && typeof c.spki === "string" && typeof c.alg === "number" ? c : null;
  } catch {
    return null;
  }
}

export function saveCredential(c: LockCredential | null): void {
  try {
    if (c) localStorage.setItem(KEY, JSON.stringify(c));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the lock simply is not kept */
  }
}

// ── bytes ───────────────────────────────────────────────────────────────────

export function b64u(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** An ECDSA signature as WebAuthn gives it (ASN.1 DER SEQUENCE of two
 *  INTEGERs) → the raw r||s WebCrypto verifies, each `size` bytes. */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array<ArrayBuffer> {
  let p = 0;
  const fail = () => { throw new Error("signature is not DER"); };
  const len = (): number => {
    let l = der[p++];
    if (l & 0x80) {
      const n = l & 0x7f;
      if (n < 1 || n > 2) fail();
      l = 0;
      for (let i = 0; i < n; i++) l = (l << 8) | der[p++];
    }
    return l;
  };
  if (der[p++] !== 0x30) fail();
  const total = len();
  if (p + total !== der.length) fail();
  const out = new Uint8Array(size * 2);
  for (let k = 0; k < 2; k++) {
    if (der[p++] !== 0x02) fail();
    const l = len();
    let v = der.subarray(p, p + l);
    p += l;
    while (v.length > size && v[0] === 0) v = v.subarray(1);
    if (v.length > size || v.length === 0) fail();
    out.set(v, k * size + (size - v.length));
  }
  if (p !== der.length) fail();
  return out;
}

// ── availability ────────────────────────────────────────────────────────────

/** null when the lock can be turned on here, else why not (in Russian, shown
 *  under the toggle). */
export async function unavailableReason(): Promise<string | null> {
  if (typeof window === "undefined") return "no browser";
  if (!window.isSecureContext) return "needs HTTPS: WebAuthn works only on a secure address";
  if (!("PublicKeyCredential" in window) || !navigator.credentials?.create) {
    return "this browser does not support WebAuthn";
  }
  try {
    const ok = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    if (!ok) return "this device has no Face ID / fingerprint, or it is not set up";
  } catch {
    return "the browser did not say whether there is Face ID / a fingerprint";
  }
  return null;
}

// ── enrolment ───────────────────────────────────────────────────────────────

interface ClientData { type?: string; challenge?: string; origin?: string; crossOrigin?: boolean }

function parseClientData(buf: ArrayBuffer): { raw: Uint8Array<ArrayBuffer>; data: ClientData } {
  const raw = new Uint8Array(buf);
  return { raw, data: JSON.parse(new TextDecoder().decode(raw)) as ClientData };
}

function checkClientData(d: ClientData, type: string, challenge: Uint8Array): void {
  if (d.type !== type) throw new Error("a response of the wrong type");
  if (d.challenge !== b64u(challenge)) throw new Error("a response to another request");
  if (d.origin !== window.location.origin) throw new Error("a response for another address");
  if (d.crossOrigin) throw new Error("a response from a foreign frame");
}

/** Makes a platform credential for this app on this device; throws with words
 *  if the person cancelled or the device refused. */
export async function enroll(): Promise<LockCredential> {
  const challenge = randomBytes(32);
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "Axor", id: window.location.hostname },
      user: { id: randomBytes(16), name: "axor-app-lock", displayName: "Axor — app lock" },
      pubKeyCredParams: [{ type: "public-key", alg: ES256 }, { type: "public-key", alg: RS256 }],
      authenticatorSelection: {
        authenticatorAttachment: "platform", userVerification: "required",
        residentKey: "discouraged", requireResidentKey: false,
      },
      attestation: "none",
      timeout: 60_000,
    },
  }) as PublicKeyCredential | null;
  if (!cred) throw new Error("the device made no key");
  const resp = cred.response as AuthenticatorAttestationResponse;
  checkClientData(parseClientData(resp.clientDataJSON).data, "webauthn.create", challenge);
  const spki = resp.getPublicKey?.();
  const alg = resp.getPublicKeyAlgorithm?.();
  if (!spki || (alg !== ES256 && alg !== RS256)) {
    throw new Error("the browser gave no public key in a supported form (ES256 or RS256 needed)");
  }
  const c: LockCredential = { id: b64u(cred.rawId), spki: b64u(spki), alg, created: new Date().toISOString() };
  // the key must be importable now, not on the first unlock
  await importKey(c);
  return c;
}

function importKey(c: LockCredential): Promise<CryptoKey> {
  const spki = unb64u(c.spki);
  return c.alg === ES256
    ? crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
    : crypto.subtle.importKey("spki", spki, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

// ── unlocking ───────────────────────────────────────────────────────────────

export interface Assertion {
  authenticatorData: Uint8Array<ArrayBuffer>;
  clientDataJSON: Uint8Array<ArrayBuffer>;
  signature: Uint8Array<ArrayBuffer>;
}

/** Verifies an assertion against the stored key; throws with what failed.
 *  Exported for tests: `rpId` and `origin` default to this page's. */
export async function verifyAssertion(c: LockCredential, a: Assertion, challenge: Uint8Array,
  rpId = window.location.hostname): Promise<void> {
  const data = JSON.parse(new TextDecoder().decode(a.clientDataJSON)) as ClientData;
  checkClientData(data, "webauthn.get", challenge);
  const ad = a.authenticatorData;
  if (ad.length < 37) throw new Error("authenticator data too short");
  if (!equal(ad.subarray(0, 32), await sha256(new TextEncoder().encode(rpId)))) {
    throw new Error("a response for another site");
  }
  const flags = ad[32];
  if (!(flags & 0x01)) throw new Error("the device did not confirm presence");
  if (!(flags & 0x04)) throw new Error("the device did not check Face ID / fingerprint");
  const signed = concat(ad, await sha256(a.clientDataJSON));
  const key = await importKey(c);
  const ok = c.alg === ES256
    ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(a.signature), signed)
    : await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key, a.signature, signed);
  if (!ok) throw new Error("the signature does not match");
}

/** Asks for Face ID / the fingerprint and verifies the answer here. */
export async function unlock(c: LockCredential): Promise<void> {
  const challenge = randomBytes(32);
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: window.location.hostname,
      allowCredentials: [{ type: "public-key", id: unb64u(c.id), transports: ["internal"] }],
      userVerification: "required",
      timeout: 60_000,
    },
  }) as PublicKeyCredential | null;
  if (!cred) throw new Error("the device did not answer");
  if (b64u(cred.rawId) !== c.id) throw new Error("another key answered");
  const r = cred.response as AuthenticatorAssertionResponse;
  await verifyAssertion(c, {
    authenticatorData: new Uint8Array(r.authenticatorData),
    clientDataJSON: new Uint8Array(r.clientDataJSON),
    signature: new Uint8Array(r.signature),
  }, challenge);
}

/** A WebAuthn failure in words: a cancel is not an error worth shouting. */
export function failureWords(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError") return "cancelled or timed out";
  if (name === "InvalidStateError") return "this device already has a key";
  if (name === "SecurityError") return "this address cannot use WebAuthn";
  return (e as Error | null)?.message || "it did not work";
}
