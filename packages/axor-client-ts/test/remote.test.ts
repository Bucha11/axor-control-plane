// Remote-session E2E core against the Python implementation's vectors
// (test-vectors/remote-e2e-v1.json, docs/remote-sessions-e2e-v0.1.md §6).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "../src/remote/core.ts";
import { vectors } from "./helpers.ts";

const v = vectors("remote-e2e-v1.json");
const subtle = globalThis.crypto.subtle;
const EC = { name: "ECDH", namedCurve: "P-256" };
const importPriv = (jwk: JsonWebKey) => subtle.importKey("jwk", jwk, EC, false, ["deriveBits"]);
const pubOfJwk = async (jwk: JsonWebKey) => {
  const { d: _d, ...pub } = jwk;
  return core.exportPub(await subtle.importKey("jwk", pub, EC, true, []));
};

test("remote: public keys and the shared secret, both sides", async () => {
  assert.equal(await pubOfJwk(v.host_private_jwk), v.host_pub);
  assert.equal(await pubOfJwk(v.device_private_jwk), v.device_pub);
  const hostPriv = await importPriv(v.host_private_jwk);
  const devPriv = await importPriv(v.device_private_jwk);
  assert.equal(core.b64u(await core.sharedSecret(devPriv, v.host_pub)), v.shared_secret);
  assert.equal(core.b64u(await core.sharedSecret(hostPriv, v.device_pub)), v.shared_secret);
  assert.equal(core.VERSION, v.hkdf_salt_utf8);
});

test("remote: the pair key, and the browser's is non-extractable", async () => {
  const devPriv = await importPriv(v.device_private_jwk);
  const hostPriv = await importPriv(v.host_private_jwk);
  const dk = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id, true);
  const hk = await core.derivePairKeyWith(hostPriv, v.device_pub, v.machine_id, v.device_id, true);
  assert.equal(core.b64u(await subtle.exportKey("raw", dk)), v.pair_key);
  assert.equal(core.b64u(await subtle.exportKey("raw", hk)), v.pair_key);
  const ne = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id);
  assert.equal(ne.extractable, false);
});

test("remote: every frame seals to the vector bytes and opens back", async () => {
  const devPriv = await importPriv(v.device_private_jwk);
  const key = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id, true);
  const ne = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id);
  for (const [i, f] of (v.frames as any[]).entries()) {
    const tag = `frame ${i} (${f.direction})`;
    assert.equal(core.frameBody(f.message), f.plaintext_utf8, tag);
    assert.equal(core.aad(f.direction, v.machine_id, v.device_id, f.n), f.aad_utf8, tag);
    const sealed = await core.sealWith(key, f.direction, v.machine_id, v.device_id, f.n, f.message, core.unb64u(f.nonce));
    assert.equal(sealed.nonce, f.nonce, tag);
    assert.equal(sealed.ct, f.ct, tag);
    assert.equal(await core.decryptRaw(ne, f.aad_utf8, f.nonce, f.ct), f.plaintext_utf8, tag);
    const opened = await core.openWith(ne, f.direction, v.machine_id, v.device_id, f.n, f.nonce, f.ct);
    assert.equal(JSON.stringify(opened), JSON.stringify(f.message), tag);
    for (const other of (["h2d", "d2h", "h2p"] as const).filter((d) => d !== f.direction)) {
      await assert.rejects(core.openWith(ne, other, v.machine_id, v.device_id, f.n, f.nonce, f.ct), `${tag} as ${other}`);
    }
    await assert.rejects(core.openWith(ne, f.direction, v.machine_id, v.device_id, f.n + 1, f.nonce, f.ct), `${tag} wrong n`);
  }
});

test("remote: pairing proof, SAS, counters, device ids", async () => {
  assert.equal(await core.pairProof(v.pairing.code, v.machine_id, v.device_id, v.device_pub), v.pairing.proof);
  assert.equal(await core.sas(v.host_pub, v.device_pub), v.pairing.sas);
  assert.equal(core.nextN(5, 1000), 1000);
  assert.equal(core.nextN(1000, 900), 1001);
  assert.match(core.newDeviceId(), /^d-[0-9a-f]{16}$/);
});
