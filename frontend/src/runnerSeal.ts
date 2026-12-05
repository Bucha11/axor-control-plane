// A team runner's secret, sealed in this browser to the runner's own key, so
// the plane keeps only what it cannot open (routers/runners_api; axor-wrap's
// axor_wrap.issued opens it on the runner, in memory, for one job).
//
// axor-runner-secret-v1: an ephemeral P-256 key, ECDH with the runner's key
// (its `seal_key`, base64url of the uncompressed point), HKDF-SHA256 (salt
// "axor-runner-secret-v1", info "axor-runner-secret-v1|<machine id>|<name>")
// to an AES-256-GCM key; that info is the AAD too, so it opens for this
// machine and this name only. Out: standard base64 of
// ephemeral public key (65) | nonce (12) | ciphertext and tag.
const VERSION = "axor-runner-secret-v1";

function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export async function sealForRunner(sealKey: string, machineId: string, name: string, value: string): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const enc = new TextEncoder();
  const info = enc.encode(`${VERSION}|${machineId}|${name}`);
  const runner = await subtle.importKey("raw", fromB64url(sealKey), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const eph = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const shared = await subtle.deriveBits({ name: "ECDH", public: runner }, eph.privateKey, 256);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(VERSION), info }, hkdf,
    { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: info }, key, enc.encode(value)));
  const pub = new Uint8Array(await subtle.exportKey("raw", eph.publicKey));
  const out = new Uint8Array(pub.length + nonce.length + ct.length);
  out.set(pub, 0); out.set(nonce, pub.length); out.set(ct, pub.length + nonce.length);
  return toB64(out);
}
