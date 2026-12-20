// Byte-parity check of the browser's remote-session E2E against the vectors the
// Python implementation generates (docs/remote-sessions-e2e-v0.1.md §6):
// test-vectors/remote-e2e-v1.json. Run: `pnpm run verify:remote-e2e`.
//
// It also checks the service worker's own open of a sealed push
// (public/sw-push.js, loaded by sw.js with importScripts — docs/push-v0.1.md)
// against the same vectors, and its same-origin check for notification clicks.
//
// It checks the code the browser runs: packages/axor-client-ts/src/remote/core.ts (the pure
// WebCrypto core remoteCrypto.ts is built on), transpiled with esbuild
// (re-exported by vite) and imported as a data: URL module — as verify-jcs.mjs
// does for jcs.ts. Node 22 provides globalThis.crypto.subtle.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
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

// every direction a frame can be sealed for (core.ts's Direction)
const DIRECTIONS = ["h2d", "d2h", "h2p"];
check("the vectors' directions are known", v.frames.every((f) => DIRECTIONS.includes(f.direction)), true);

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
    // a wrong direction (any other) or n must not open
    const others = DIRECTIONS.filter((d) => d !== f.direction).map((d) => [`direction (${d})`, d, f.n]);
    for (const [what, dir, n] of [...others, ["n", f.direction, f.n + 1]]) {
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

// ── the service worker's open (public/sw-push.js) ──────────────────────────
// a classic script that puts `axorPush` on the global; Node runs it as is
await import(pathToFileURL(resolve(here, "../public/sw-push.js")).href);
const sw = globalThis.axorPush;

await attempt("service worker open", async () => {
  const devPriv = await importPriv(v.device_private_jwk);
  // the page stores the pair key NON-extractable; the worker reads that CryptoKey
  const key = await core.derivePairKeyWith(devPriv, v.host_pub, v.machine_id, v.device_id);
  check("sw VERSION", sw.VERSION, core.VERSION);
  for (const [i, f] of v.frames.entries()) {
    const tag = `sw frame ${i} (${f.direction})`;
    check(`${tag} aad`, sw.aad(f.direction, v.machine_id, v.device_id, f.n), f.aad_utf8);
    check(`${tag} unb64u(nonce)`, core.b64u(sw.unb64u(f.nonce)), core.b64u(core.unb64u(f.nonce)));
    const sealed = { machine_id: v.machine_id, to: v.device_id, n: f.n, nonce: f.nonce, ct: f.ct };
    let opened = null;
    try { opened = await sw.openSealed(key, v.device_id, sealed); } catch { opened = null; }
    // a push is always h2p: the h2p vector opens to its message, an h2d or d2h one must not open
    check(`${tag} ${f.direction === "h2p" ? "opens to the message" : "refused (pushes are h2p only)"}`,
      JSON.stringify(opened), f.direction === "h2p" ? JSON.stringify(f.message) : "null");
    if (f.direction !== "h2p") continue;
    for (const [what, bad] of [
      ["n", { ...sealed, n: f.n + 1 }],
      ["machine", { ...sealed, machine_id: v.machine_id + "x" }],
      ["recipient", { ...sealed, to: "d-someone-else" }],
      ["ciphertext", { ...sealed, ct: f.ct.slice(0, -2) + (f.ct.endsWith("A") ? "BB" : "AA") }],
      ["nonce", { ...sealed, nonce: "AAAAAAAAAAAAAAAA" }],
    ]) {
      let ok = true;
      try { await sw.openSealed(key, v.device_id, bad); } catch { ok = false; }
      check(`${tag} refuses a wrong ${what}`, ok, false);
    }
    let other = true;
    try { await sw.openSealed(key, "d-other", { ...sealed, to: undefined }); } catch { other = false; }
    check(`${tag} refuses another device's AAD`, other, false);
  }

  // a push the laptop would send: sealed by the shared core, opened by the worker
  const inner = { title: "Сессия ждёт разрешения", body: "claude-code · ~/src/app", url: "/#/sessions", tag: "s:ab12" };
  const n = 1732870000000123;
  const hostKey = await core.derivePairKeyWith(await importPriv(v.host_private_jwk), v.device_pub,
    v.machine_id, v.device_id);
  const s2 = await core.sealWith(hostKey, "h2p", v.machine_id, v.device_id, n, inner);
  const got = await sw.openSealed(key, v.device_id, { machine_id: v.machine_id, to: v.device_id, n, ...s2 });
  check("sw opens a push sealed host-side", JSON.stringify(got), JSON.stringify(inner));
  // the same notice sealed as a feed frame (h2d) is not a push
  const asFeed = await core.sealWith(hostKey, "h2d", v.machine_id, v.device_id, n, inner);
  let feedOpened = true;
  try { await sw.openSealed(key, v.device_id, { machine_id: v.machine_id, to: v.device_id, n, ...asFeed }); }
  catch { feedOpened = false; }
  check("sw refuses an h2d frame as a push", feedOpened, false);
  const shown = sw.notificationFor({ v: 1, kind: "session_permission", title: "clear", body: "машина", tag: "s:x" },
    got, "https://axor.example");
  check("sw notification: inner title", shown.title, inner.title);
  check("sw notification: inner url, absolute on this origin", shown.options.data.url, "https://axor.example/#/sessions");
  check("sw notification: inner tag, renotify on a permission prompt",
    `${shown.options.tag}|${shown.options.renotify}`, "s:ab12|true");
  const fallback = sw.notificationFor({ v: 1, kind: "session_waiting", title: "Сессия ждёт вас", body: "машина ann-mbp",
    url: "https://evil.example/x", tag: "s:y" }, null, "https://axor.example");
  check("sw notification: clear fallback", `${fallback.title}|${fallback.options.body}`, "Сессия ждёт вас|машина ann-mbp");
  check("sw notification: a foreign url becomes the inbox", fallback.options.data.url, "https://axor.example/#/inbox");
  check("sw notification: no renotify for a waiting session", fallback.options.renotify, undefined);

  const O = "https://axor.example";
  for (const [raw, want] of [
    ["/#/sessions", O + "/#/sessions"],
    ["https://axor.example/#/inbox", O + "/#/inbox"],
    ["#/inbox", O + "/#/inbox"],
    ["https://evil.example/#/inbox", null],
    ["//evil.example/x", null],
    ["javascript:alert(1)", null],
    ["data:text/html,hi", null],
    ["http://axor.example/#/inbox", null],
    ["https://axor.example.evil.example/", null],
    ["", null],
    [42, null],
  ]) check(`sw click url ${JSON.stringify(raw)}`, sw.sameOriginUrl(raw, O), want);
});

// an install command's code (§3.3): the same file axor-wrap is checked against
await attempt("an install command's code", async () => {
  const i = JSON.parse(readFileSync(resolve(here, "../../test-vectors/invite-v1.json"), "utf8"));
  check("invite: the box", await core.sealInviteBox(i.code, i.devices, core.unb64u(i.nonce)), i.box);
  const [d] = i.devices;
  const holds = (code, machine, host_pub, proof) =>
    core.welcomeHolds(code, machine, d.id, d.pub, { host_pub, proof });
  check("invite: a welcome", await holds(i.code, i.machine_id, i.host_pub, i.proof), true);
  check("invite: another key is no welcome", await holds(i.code, i.machine_id, d.pub, i.proof), false);
  check("invite: another machine is no welcome", await holds(i.code, "h-other", i.host_pub, i.proof), false);
  check("invite: another code is no welcome", await holds(core.newInviteCode(), i.machine_id, i.host_pub, i.proof), false);
  check("invite: a code is a code", core.INVITE_CODE.test(core.newInviteCode()), true);
});

console.log(`\n${pass}/${pass + fail} checks PASS` + (fail ? ` — ${fail} FAILED` : ""));
process.exit(fail ? 1 : 0);
