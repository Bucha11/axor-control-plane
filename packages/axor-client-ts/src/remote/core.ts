// Byte-level core of remote-session E2E (docs/remote-sessions-e2e-v0.1.md §1):
// ECDH P-256, HKDF-SHA256, AES-256-GCM with the spec's AAD, the pairing proof
// and the SAS. Pure WebCrypto on `globalThis.crypto.subtle`, no IndexedDB, no
// DOM, no imports — so the very same code runs in the browser (through the
// web's frontend/src/remoteCrypto.ts) and in Node 22, where
// frontend/scripts/verify-remote-e2e.mjs and this package's test/remote.test.ts
// check it against test-vectors/remote-e2e-v1.json.

export const VERSION = "axor-remote-v1";
/** host → device (feed frames), device → host (commands), host → push (the
 *  laptop's notices, sent through the plane's web push) */
export type Direction = "h2d" | "d2h" | "h2p";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

function subtle(): SubtleCrypto {
  return globalThis.crypto.subtle;
}

/** A fresh ArrayBuffer view: WebCrypto's BufferSource typing (and some
 *  engines) want a plain ArrayBuffer-backed Uint8Array. */
function buf(u: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(u.byteLength));
  out.set(u);
  return out;
}

// ── encodings ────────────────────────────────────────────────────────────────

/** base64url without `=` padding. */
export function b64u(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url (padding tolerated) to bytes; throws on anything else. */
export function unb64u(s: string): Uint8Array<ArrayBuffer> {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error("bad base64url");
  const t = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hex(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function utf8(s: string): Uint8Array<ArrayBuffer> {
  return buf(enc.encode(s));
}

// ── keys ─────────────────────────────────────────────────────────────────────

const EC = { name: "ECDH", namedCurve: "P-256" } as const;

/** Raw uncompressed P-256 point (65 bytes, 0x04‖X‖Y) from base64url. */
export function rawPub(pubB64: string): Uint8Array<ArrayBuffer> {
  const raw = unb64u(pubB64);
  if (raw.length !== 65 || raw[0] !== 0x04) throw new Error("public key is not an uncompressed P-256 point");
  return raw;
}

export async function importPub(pubB64: string): Promise<CryptoKey> {
  return subtle().importKey("raw", rawPub(pubB64), EC, true, []);
}

export async function exportPub(pub: CryptoKey): Promise<string> {
  return b64u(await subtle().exportKey("raw", pub));
}

/** A new ECDH P-256 pair; the private half is NON-extractable unless asked. */
export async function generateDeviceKeys(extractable = false): Promise<CryptoKeyPair> {
  return subtle().generateKey(EC, extractable, ["deriveBits"]) as Promise<CryptoKeyPair>;
}

/** ECDH: the 32-byte X coordinate of priv·peer. */
export async function sharedSecret(priv: CryptoKey, peerPubB64: string): Promise<ArrayBuffer> {
  return subtle().deriveBits({ name: "ECDH", public: await importPub(peerPubB64) }, priv, 256);
}

function hkdfParams(machineId: string, deviceId: string): HkdfParams {
  return { name: "HKDF", hash: "SHA-256", salt: utf8(VERSION), info: utf8(`${machineId}|${deviceId}`) };
}

/** HKDF-SHA256(secret, salt "axor-remote-v1", info "<machine>|<device>") as an
 *  AES-256-GCM key — NON-extractable unless asked (the vector check asks). */
export async function pairKeyFromSecret(
  secret: ArrayBuffer, machineId: string, deviceId: string, extractable = false,
): Promise<CryptoKey> {
  const ikm = await subtle().importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(hkdfParams(machineId, deviceId), ikm,
    { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"]);
}

/** The pair key for (my private key, the peer's public key). */
export async function derivePairKeyWith(
  myPriv: CryptoKey, peerPubB64: string, machineId: string, deviceId: string, extractable = false,
): Promise<CryptoKey> {
  return pairKeyFromSecret(await sharedSecret(myPriv, peerPubB64), machineId, deviceId, extractable);
}

// ── frames ───────────────────────────────────────────────────────────────────

/** `axor-remote-v1|<dir>|<machine_id>|<device_id>|<n>` */
export function aad(dir: Direction, machineId: string, deviceId: string, n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("n must be a non-negative safe integer");
  return `${VERSION}|${dir}|${machineId}|${deviceId}|${n}`;
}

/** The JSON body of a sealed frame: compact JSON.stringify, which for these
 *  objects matches Python's json.dumps(separators=(",", ":"), ensure_ascii=False). */
export function frameBody(message: unknown): string {
  return JSON.stringify(message);
}

export interface Sealed { nonce: string; ct: string }

export async function encryptRaw(
  key: CryptoKey, plaintext: Uint8Array, aadStr: string, nonce: Uint8Array,
): Promise<Sealed> {
  if (nonce.length !== 12) throw new Error("nonce must be 12 bytes");
  const ct = await subtle().encrypt(
    { name: "AES-GCM", iv: buf(nonce), additionalData: utf8(aadStr), tagLength: 128 }, key, buf(plaintext));
  return { nonce: b64u(nonce), ct: b64u(ct) };
}

/** Encrypt one message for `dir`; `nonce` is random unless given (tests). */
export async function sealWith(
  key: CryptoKey, dir: Direction, machineId: string, deviceId: string, n: number, message: unknown,
  nonce?: Uint8Array,
): Promise<Sealed> {
  const iv = nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  return encryptRaw(key, utf8(frameBody(message)), aad(dir, machineId, deviceId, n), iv);
}

/** Decrypt and authenticate; returns the UTF-8 plaintext. Throws if anything
 *  (key, direction, ids, n, nonce, ciphertext, tag) does not match. */
export async function decryptRaw(key: CryptoKey, aadStr: string, nonceB64: string, ctB64: string): Promise<string> {
  const nonce = unb64u(nonceB64);
  if (nonce.length !== 12) throw new Error("nonce must be 12 bytes");
  const pt = await subtle().decrypt(
    { name: "AES-GCM", iv: nonce, additionalData: utf8(aadStr), tagLength: 128 }, key, unb64u(ctB64));
  return dec.decode(pt);
}

export async function openWith(
  key: CryptoKey, dir: Direction, machineId: string, deviceId: string, n: number, nonceB64: string, ctB64: string,
): Promise<unknown> {
  return JSON.parse(await decryptRaw(key, aad(dir, machineId, deviceId, n), nonceB64, ctB64));
}

/** Sender counter: microseconds from the clock, raised to last + 1. */
export function nextN(last: number, nowMicros: number): number {
  return Math.max(Math.floor(nowMicros), last + 1);
}

// ── pairing ──────────────────────────────────────────────────────────────────

/** HMAC-SHA256(key = code, msg = "axor-pair-v1|<machine>|<device>|<device_pub>"), hex. */
export async function pairProof(code: string, machineId: string, deviceId: string, devicePubB64: string): Promise<string> {
  const k = await subtle().importKey("raw", utf8(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await subtle().sign("HMAC", k, utf8(`axor-pair-v1|${machineId}|${deviceId}|${devicePubB64}`)));
}

/** First 8 hex of SHA-256(host_pub_raw ‖ device_pub_raw), as XXXX-XXXX. */
export async function sas(hostPubB64: string, devicePubB64: string): Promise<string> {
  const h = rawPub(hostPubB64);
  const d = rawPub(devicePubB64);
  const both = new Uint8Array(h.length + d.length);
  both.set(h, 0);
  both.set(d, h.length);
  const x = hex(await subtle().digest("SHA-256", both)).slice(0, 8).toUpperCase();
  return `${x.slice(0, 4)}-${x.slice(4)}`;
}

// ── a code to type (docs/remote-sessions-e2e-v0.1.md §3.2) ───────────────────
// For a phone without a camera: the laptop's page makes an 8-character code,
// derives from it (PBKDF2, slow on purpose) a lookup id and a key, and leaves
// on the plane only {lookup, box}: the QR's link (machine, host key, pairing
// code) sealed with that key. The phone types the code, derives the same two,
// fetches the box by its lookup and opens it — then pairs exactly as from the
// QR, SAS and all. The plane never holds the code, and finding it from the
// lookup costs 2^40 PBKDF2 runs within the code's five minutes.

/** 32 letters and digits a person tells apart: no I, O, 0 or 1. */
export const PAIR_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIR_CODE_LENGTH = 8;
export const PAIR_CODE_ITERATIONS = 200_000;
const PAIR_CODE_INFO = "axor-pair-code-v1";

/** A fresh code, "ABCD-EFGH". */
export function newPairCode(): string {
  const r = globalThis.crypto.getRandomValues(new Uint8Array(PAIR_CODE_LENGTH));
  const s = [...r].map((b) => PAIR_CODE_ALPHABET[b & 31]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** The code as typed, made canonical ("abcd efgh" → "ABCDEFGH"); null when
 *  it is not one. */
export function normalPairCode(typed: string): string | null {
  const s = typed.toUpperCase().replace(/[\s-]+/g, "");
  if (s.length !== PAIR_CODE_LENGTH) return null;
  return [...s].every((c) => PAIR_CODE_ALPHABET.includes(c)) ? s : null;
}

export interface PairCodeKeys { lookup: string; key: CryptoKey }

/** PBKDF2-SHA256(code, salt "axor-pair-code-v1") → 48 bytes: the first 16 are
 *  the lookup (hex), the last 32 the AES-256-GCM key of the box. */
export async function pairCodeKeys(code: string, iterations = PAIR_CODE_ITERATIONS): Promise<PairCodeKeys> {
  const norm = normalPairCode(code);
  if (!norm) throw new Error("a code is 8 letters and digits");
  const base = await subtle().importKey("raw", utf8(norm), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await subtle().deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: utf8(PAIR_CODE_INFO), iterations }, base, 48 * 8));
  const key = await subtle().importKey("raw", buf(bits.slice(16)), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  return { lookup: hex(bits.slice(0, 16)), key };
}

export interface PairLink { m: string; k: string; c: string }

/** The link's three, sealed for the plane to hold: base64url(nonce ‖ ct). */
export async function sealPairLink(key: CryptoKey, link: PairLink, nonce?: Uint8Array): Promise<string> {
  const iv = nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt(
    { name: "AES-GCM", iv: buf(iv), additionalData: utf8(PAIR_CODE_INFO), tagLength: 128 }, key,
    utf8(JSON.stringify({ m: link.m, k: link.k, c: link.c }))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return b64u(out);
}

/** Opens a box: throws when the key is not its code's, or it was changed. */
export async function openPairLink(key: CryptoKey, box: string): Promise<PairLink> {
  const raw = unb64u(box);
  if (raw.length < 12 + 16) throw new Error("the box is too short");
  const pt = await subtle().decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(PAIR_CODE_INFO), tagLength: 128 }, key,
    raw.slice(12));
  const v = JSON.parse(dec.decode(pt)) as Record<string, unknown>;
  if (typeof v.m !== "string" || typeof v.k !== "string" || typeof v.c !== "string") {
    throw new Error("the box holds no pairing link");
  }
  return { m: v.m, k: v.k, c: v.c };
}

// ── an install command's code (docs/remote-sessions-e2e-v0.1.md §3.3) ────────
// A new machine knows the person's devices from the command that sets it up:
// the browser makes a code, puts it in the command and leaves on the plane only
// a box — the devices' public keys, sealed with it. The machine answers each
// device with its own key and an HMAC of it under the code: checked here, so
// the plane can put no key of its own in between. axor-wrap:
// axor_wrap/remote/invite.py; test-vectors/invite-v1.json checks both.

const INVITE = "axor-invite-v1";
export const INVITE_CODE = /^[A-HJ-NP-Z2-9]{26}$/;

/** 130 random bits: nothing that holds the box can find it. */
export function newInviteCode(): string {
  const r = globalThis.crypto.getRandomValues(new Uint8Array(26));
  return [...r].map((b) => PAIR_CODE_ALPHABET[b & 31]).join("");
}

export interface InvitedDevice { id: string; pub: string; label: string }

/** The devices, sealed with the code: base64url(nonce ‖ ct). */
export async function sealInviteBox(code: string, devices: InvitedDevice[], nonce?: Uint8Array): Promise<string> {
  const ikm = await subtle().importKey("raw", utf8(code), "HKDF", false, ["deriveKey"]);
  const key = await subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: utf8(INVITE), info: utf8("box") }, ikm,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = nonce ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt(
    { name: "AES-GCM", iv: buf(iv), additionalData: utf8(INVITE), tagLength: 128 }, key,
    utf8(JSON.stringify({ devices: devices.map((d) => ({ id: d.id, pub: d.pub, label: d.label })) }))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return b64u(out);
}

/** Whether the machine's key comes from who holds the code. */
export async function welcomeHolds(code: string, machineId: string, deviceId: string, devicePub: string,
  welcome: { host_pub: string; proof: string }): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(welcome.proof)) return false;
  const k = await subtle().importKey("raw", utf8(code), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const mac = new Uint8Array(new ArrayBuffer(32));
  for (let i = 0; i < 32; i++) mac[i] = parseInt(welcome.proof.slice(2 * i, 2 * i + 2), 16);
  return subtle().verify("HMAC", k, mac,
    utf8(`${INVITE}|${machineId}|${deviceId}|${devicePub}|${welcome.host_pub}`));
}

/** `d-` + 16 random hex. */
export function newDeviceId(): string {
  return "d-" + hex(globalThis.crypto.getRandomValues(new Uint8Array(8)));
}
