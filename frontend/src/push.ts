// This browser's web push subscription (docs/push-v0.1.md). The service worker
// (public/sw.js) shows what arrives; this module turns it on and off:
// permission → pushManager.subscribe with the plane's VAPID key → register the
// subscription with the plane (label, this browser's remote-session device id,
// topics). The plane's id for it (`pd-…`) is kept in localStorage.
//
// UI strings are Russian, as in Sessions and Inbox.
import { useSyncExternalStore } from "react";
import { api, ApiError } from "./api";
import type { PushTopic } from "./api";
import * as remoteCrypto from "./remoteCrypto";
import { unb64u } from "./remoteCryptoCore";
import { isStandalone, serviceWorkerRegistration, workerEnabled } from "./pwa";
import { defaultDeviceLabel, isIOS } from "./deviceLabel";

export const PUSH_TOPICS: { id: PushTopic; label: string; hint: string }[] = [
  { id: "sessions", label: "Sessions from the laptop", hint: "a session waits for you or asks for permission (encrypted by the laptop)" },
  { id: "agents", label: "Agents' messages and pair", hint: "an agent's message waits to be let through, a pair request" },
  { id: "prod", label: "What went wrong", hint: "a dangerous call let through, a workaround offered after a refusal, an MCP server that changed its tools, a production agent gone quiet — refusals stay in the Inbox" },
];
export const ALL_TOPICS: PushTopic[] = PUSH_TOPICS.map((t) => t.id);
const LABEL_MAX = 60;

// ── what this browser remembers ──────────────────────────────────────────────

const LS = "axor-push";
export interface PushLocal { id: string; endpoint: string; topics: PushTopic[]; label: string }

const listeners = new Set<() => void>();
let cached: PushLocal | null | undefined;

function read(): PushLocal | null {
  if (cached !== undefined) return cached;
  try {
    const v = JSON.parse(localStorage.getItem(LS) ?? "null");
    cached = v && typeof v.id === "string" && typeof v.endpoint === "string"
      ? { id: v.id, endpoint: v.endpoint, label: typeof v.label === "string" ? v.label : defaultDeviceLabel(),
          topics: Array.isArray(v.topics) ? v.topics.filter((t: unknown) => ALL_TOPICS.includes(t as PushTopic)) : ALL_TOPICS }
      : null;
  } catch { cached = null; }
  return cached;
}

function write(v: PushLocal | null): void {
  cached = v;
  try { if (v) localStorage.setItem(LS, JSON.stringify(v)); else localStorage.removeItem(LS); } catch { /* no storage */ }
  listeners.forEach((l) => l());
}

export function pushLocal(): PushLocal | null {
  return read();
}

/** The push device this browser registered, re-rendering when it changes. */
export function usePushLocal(): PushLocal | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, read, () => null);
}

/** The plane no longer has the device (it dropped a subscription the push
 *  service answered 404/410 for): forget it here too. */
export function forgetPushLocal(): void {
  write(null);
}

// ── what this browser can do ─────────────────────────────────────────────────

/** `ok`; `unsupported`: no Push API here; `ios-install`: an iPhone/iPad, where
 *  Safari gives push only to a web app added to the home screen (iOS 16.4+);
 *  `no-worker`: this build registers no service worker (the dev server
 *  without ?sw=1). */
export type PushSupport = "ok" | "unsupported" | "ios-install" | "no-worker";

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  // before the PushManager test: Safari on iOS has none until installed
  if (isIOS() && !isStandalone()) return "ios-install";
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("PushManager" in window)
    || !("Notification" in window)) return "unsupported";
  if (!workerEnabled()) return "no-worker";
  return "ok";
}

export function notificationPermission(): NotificationPermission {
  return typeof Notification === "undefined" ? "default" : Notification.permission;
}

export class PushDenied extends Error {
  constructor() { super("notifications are blocked for this site"); this.name = "PushDenied"; }
}

/** A 404 from the plane: it has no push routes yet (an older plane). */
export function isOldPlane(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await serviceWorkerRegistration();
  if (!reg) throw new Error("the service worker did not start — reload the page and try again");
  return reg;
}

async function register(sub: PushSubscription, topics: PushTopic[], label: string): Promise<PushLocal> {
  const j = sub.toJSON();
  if (!j.endpoint || !j.keys?.p256dh || !j.keys?.auth) throw new Error("the browser returned an incomplete subscription");
  const dev = remoteCrypto.supported() ? await remoteCrypto.loadDevice() : null;
  const { id } = await api.pushRegister({
    endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth }, label,
    remote_device: dev?.id ?? null, topics,
  });
  const local: PushLocal = { id, endpoint: j.endpoint, topics, label };
  write(local);
  return local;
}

// ── on, topics, test, off ────────────────────────────────────────────────────

/** Ask for permission (must run from a click), subscribe, register. */
export async function enablePush(topics: PushTopic[] = ALL_TOPICS): Promise<PushLocal> {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new PushDenied();
  const { vapid_public_key } = await api.pushKey();
  const appKey = unb64u(vapid_public_key);
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // a subscription made for another key (the plane's VAPID key changed) is useless
  if (sub && !sameKey(sub.options?.applicationServerKey, appKey)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
  return register(sub, topics, defaultDeviceLabel().slice(0, LABEL_MAX));
}

export async function setPushTopics(topics: PushTopic[]): Promise<void> {
  const local = read();
  if (!local) return;
  await api.pushUpdate(local.id, { topics });
  write({ ...local, topics });
}

export async function testPush(): Promise<void> {
  const local = read();
  if (!local) throw new Error("notifications are not on");
  await api.pushTest(local.id);
}

/** Unsubscribe here and remove the device on the plane (gone already is fine). */
export async function disablePush(): Promise<void> {
  const local = read();
  try {
    const reg = await serviceWorkerRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await sub.unsubscribe();
  } catch { /* nothing to unsubscribe */ }
  if (local) {
    try { await api.pushRemove(local.id); }
    catch (e) { if (!isOldPlane(e)) { write(null); throw e; } }
  }
  write(null);
}

/** After this browser pairs with a laptop: register the same subscription
 *  again (same endpoint = an update), now with the browser's device id, so
 *  the laptop's `sessions` pushes reach it. Quiet: nothing to do, or a
 *  failure, changes nothing. */
export async function syncPushRemoteDevice(): Promise<void> {
  const local = read();
  if (!local || pushSupport() !== "ok" || notificationPermission() !== "granted") return;
  try {
    const reg = await serviceWorkerRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await register(sub, local.topics, local.label);
  } catch { /* the next enable or pairing tries again */ }
}

// ── keeping it alive ─────────────────────────────────────────────────────────
// "On" here is only what this browser remembers. The subscription under it can
// die without a word: the browser rotates it, the push service expires it (the
// plane then drops the device on 404/410), or the plane's VAPID key changes (a
// fresh database, a new deploy) and every push is refused with 403. Each time
// the app opens or comes back to the front, the subscription is checked
// against the plane's key — made again when missing or made for another key —
// and registered again (the same endpoint is an update on the plane).

const HEAL_EVERY_MS = 10 * 60_000;
let healing: Promise<boolean> | null = null;
let healedAt = 0;

/** True when this browser's subscription is registered with the plane now. */
export function healPush(force = false): Promise<boolean> {
  if (healing) return healing;
  if (!force && Date.now() - healedAt < HEAL_EVERY_MS) return Promise.resolve(true);
  healing = (async () => {
    const local = read();
    if (!local || pushSupport() !== "ok" || notificationPermission() !== "granted") return false;
    try {
      const reg = await serviceWorkerRegistration();
      if (!reg) return false;
      const appKey = unb64u((await api.pushKey()).vapid_public_key);
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameKey(sub.options?.applicationServerKey, appKey)) {
        await sub.unsubscribe().catch(() => false);
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
      await register(sub, local.topics, local.label);
      healedAt = Date.now();
      return true;
    } catch (e) {
      // the subscription is someone else's on the plane (another person signed
      // in on this browser): it is not ours to keep
      if (e instanceof ApiError && e.status === 409) write(null);
      return false;
    } finally {
      healing = null;
    }
  })();
  return healing;
}

/** For tests: the next healPush checks again. */
export function resetPushHeal(): void {
  healedAt = 0;
}
