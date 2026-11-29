// Byte-parity check of the browser's remote-session E2E against the vectors the
// Python implementation generates (docs/remote-sessions-e2e-v0.1.md §6):
// test-vectors/remote-e2e-v1.json. Run: `pnpm run verify:remote-e2e`.
//
// It checks the code the browser runs: packages/axor-client-ts/src/remote/core.ts (the pure
// WebCrypto core remoteCrypto.ts is built on), transpiled with esbuild
// (re-exported by vite) and imported as a data: URL module — as verify-jcs.mjs
// does for jcs.ts. Node 22 provides globalThis.crypto.subtle.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { transformWithEsbuild } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
// the shared client package owns the core (frontend/src/remoteCryptoCore.ts re-exports it)
const corePath = resolve(here, "../../packages/axor-client-ts/src/remote/core.ts");
const vectorsPath = resolve(here, "../../test-vectors/remote-e2e-v1.json");

const { code } = await transformWithEsbuild(readFileSync(corePath, "utf8"), corePath, {
  loader: "ts",
  format: "esm",
});
const core = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

const v = JSON.parse(readFileSync(vectorsPath, "utf8"));
const subtle = globalThis.crypto.subtle;
const EC = { name: "ECDH", namedCurve: "P-256" };

let pass = 0;
let fail = 0;
function check(name, got, want) {
  if (got === want) {
    console.log(`PASS  ${name}`);
    pass++;
  } else {
    console.log(`FAIL  ${name}`);
    console.log(`  expected: ${want}`);
    console.log(`  got:      ${got}`);
    fail++;
  }
}
async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    console.log(`FAIL  ${name}: threw ${e?.message ?? e}`);
    fail++;
  }
}

const importPriv = (jwk) => subtle.importKey("jwk", jwk, EC, false, ["deriveBits"]);
const pubOfJwk = async (jwk) => {
  const { d, ...pub } = jwk;
  return core.exportPub(await subtle.importKey("jwk", pub, EC, true, []));
};

await attempt("vectors", async () => {
  const hostPriv = await importPriv(v.host_private_jwk);
  const devPriv = await importPriv(v.device_private_jwk);

  check("host_pub (raw, b64url) from JWK", await pubOfJwk(v.host_private_jwk), v.host_pub);
  check("device_pub (raw, b64url) from JWK", await pubOfJwk(v.device_private_jwk), v.device_pub);

  check("shared secret, device side", core.b64u(await core.sharedSecret(devPriv, v.host_pub)), v.shared_secret);
  check("shared secret, host side", core.b64u(await core.sharedSecret(hostPriv, v.device_pub)), v.shared_secret);

  check("hkdf salt", core.VERSION, v.hkdf_salt_utf8);
  check("hkdf info", `${v.machine_id}|${v.device_id}`, v.hkdf_info_utf8);

  // the same derivation the browser stores (there NON-extractable); extractable
  // here only so the raw bits can be compared
  const pairKey = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id, true);
  check("pair key (device side)", core.b64u(await subtle.exportKey("raw", pairKey)), v.pair_key);
  const hostKey = await core.derivePairKeyWith(hostPriv, v.device_pub, v.machine_id, v.device_id, true);
  check("pair key (host side)", core.b64u(await subtle.exportKey("raw", hostKey)), v.pair_key);
  const nonExtractable = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id);
  check("browser pair key is non-extractable", nonExtractable.extractable, false);

  for (const [i, f] of v.frames.entries()) {
    const tag = `frame ${i} (${f.direction})`;
    check(`${tag} body = JSON.stringify(message)`, core.frameBody(f.message), f.plaintext_utf8);
    check(`${tag} aad`, core.aad(f.direction, v.machine_id, v.device_id, f.n), f.aad_utf8);
    const sealed = await core.sealWith(pairKey, f.direction, v.machine_id, v.device_id, f.n, f.message,
      core.unb64u(f.nonce));
    check(`${tag} nonce`, sealed.nonce, f.nonce);
    check(`${tag} ct`, sealed.ct, f.ct);
    // decrypt the vector's ciphertext with the non-extractable key, the browser's
    await attempt(`${tag} decrypt`, async () => {
      const pt = await core.decryptRaw(nonExtractable, f.aad_utf8, f.nonce, f.ct);
      check(`${tag} decrypt`, pt, f.plaintext_utf8);
    });
    await attempt(`${tag} open`, async () => {
      const opened = await core.openWith(nonExtractable, f.direction, v.machine_id, v.device_id, f.n, f.nonce, f.ct);
      check(`${tag} open → message`, JSON.stringify(opened), JSON.stringify(f.message));
    });
    // a wrong direction or n must not open
    const other = f.direction === "h2d" ? "d2h" : "h2d";
    for (const [what, dir, n] of [["direction", other, f.n], ["n", f.direction, f.n + 1]]) {
      let opened2 = true;
      try { await core.openWith(nonExtractable, dir, v.machine_id, v.device_id, n, f.nonce, f.ct); }
      catch { opened2 = false; }
      check(`${tag} refuses a wrong ${what}`, opened2, false);
    }
  }

  check("pairing proof message",
    `axor-pair-v1|${v.machine_id}|${v.device_id}|${v.device_pub}`, v.pairing.proof_msg_utf8);
  check("pairing proof", await core.pairProof(v.pairing.code, v.machine_id, v.device_id, v.device_pub),
    v.pairing.proof);
  check("SAS", await core.sas(v.host_pub, v.device_pub), v.pairing.sas);

  check("nextN takes the clock", core.nextN(5, 1000), 1000);
  check("nextN never goes back", core.nextN(1000, 900), 1001);
  check("device id shape", /^d-[0-9a-f]{16}$/.test(core.newDeviceId()), true);
});

console.log(`\n${pass}/${pass + fail} checks PASS` + (fail ? ` — ${fail} FAILED` : ""));
process.exit(fail ? 1 : 0);
