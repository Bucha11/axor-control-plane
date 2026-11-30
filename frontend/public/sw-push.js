// The service worker's pure half of web push (docs/push-v0.1.md): opening a
// sealed `sessions` push with the pair key, choosing what the notification
// says, and the same-origin check for where a click may go. No IndexedDB, no
// `self.registration`, no imports — a plain classic script that sw.js loads
// with importScripts() and that Node loads too: scripts/verify-remote-e2e.mjs
// checks `openSealed` against test-vectors/remote-e2e-v1.json, byte for byte
// the same open as packages/axor-client-ts/src/remote/core.ts (unb64u, aad,
// AES-256-GCM decrypt with a 128-bit tag, strict UTF-8, JSON.parse).
//
// Everything is put on one global, `axorPush` (`self.axorPush` in the worker).
(function (g) {
  "use strict";
  var VERSION = "axor-remote-v1";

  // base64url (padding tolerated) to bytes; throws on anything else — core.ts's unb64u
  function unb64u(s) {
    if (typeof s !== "string" || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error("bad base64url");
    var t = s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
    var bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // `axor-remote-v1|<dir>|<machine_id>|<device_id>|<n>` — core.ts's aad
  function aad(dir, machineId, deviceId, n) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error("n must be a non-negative safe integer");
    return VERSION + "|" + dir + "|" + machineId + "|" + deviceId + "|" + n;
  }

  /** Open one sealed `h2p` push for this device (`h2p`, not the feed's `h2d`:
   *  a feed frame replayed as a push does not open): AES-256-GCM under `key` (the
   *  machine's pair key, a CryptoKey) with the spec's AAD; the plaintext is
   *  JSON. Throws when anything (key, ids, n, nonce, ciphertext, tag) is off,
   *  or the push is addressed to another device. */
  async function openSealed(key, deviceId, sealed) {
    if (!sealed || typeof sealed !== "object") throw new Error("no sealed object");
    if (typeof sealed.machine_id !== "string" || !sealed.machine_id) throw new Error("no machine_id");
    if (sealed.to !== undefined && sealed.to !== deviceId) throw new Error("sealed for another device");
    var nonce = unb64u(sealed.nonce);
    if (nonce.length !== 12) throw new Error("nonce must be 12 bytes");
    var pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(aad("h2p", sealed.machine_id, deviceId, sealed.n)),
        tagLength: 128 },
      key, unb64u(sealed.ct));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(pt));
  }

  /** Where a click may go: a path on this origin, as an absolute URL; null for
   *  anything else (another origin, javascript:, data:, a protocol-relative
   *  //host, garbage). */
  function sameOriginUrl(raw, origin) {
    if (typeof raw !== "string" || !raw) return null;
    var u;
    try { u = new URL(raw, origin + "/"); } catch (e) { return null; }
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.origin !== origin) return null;
    return u.href;
  }

  function str(x, max) {
    return typeof x === "string" && x ? x.slice(0, max) : "";
  }

  /** What to show for a push: `payload` as received, `inner` the opened sealed
   *  content (or null when there was none, or it would not open). The inner
   *  title/body/url/tag win; the clear ones are the fallback. */
  function notificationFor(payload, inner, origin) {
    var p = payload && typeof payload === "object" ? payload : {};
    var i = inner && typeof inner === "object" ? inner : {};
    var title = str(i.title, 120) || str(p.title, 120) || "Axor";
    var body = str(i.body, 400) || str(p.body, 400);
    var url = sameOriginUrl(str(i.url, 2000), origin) || sameOriginUrl(str(p.url, 2000), origin) || origin + "/#/inbox";
    var tag = str(i.tag, 64) || str(p.tag, 64);
    var options = { body: body, icon: "/icon-192.png", badge: "/icon-192.png", data: { url: url } };
    if (tag) {
      options.tag = tag;
      // a permission prompt rings again even when it replaces one with the same
      // tag (renotify needs a tag)
      if (p.kind === "session_permission") options.renotify = true;
    }
    return { title: title, options: options };
  }

  g.axorPush = { VERSION: VERSION, unb64u: unb64u, aad: aad, openSealed: openSealed,
    sameOriginUrl: sameOriginUrl, notificationFor: notificationFor };
})(typeof self !== "undefined" ? self : globalThis);
