// This browser's side of remote-session E2E (docs/remote-sessions-e2e-v0.1.md).
//
// Device identity: an ECDH P-256 pair made by WebCrypto with the private half
// NON-EXTRACTABLE, kept in IndexedDB `axor-remote` (like opKey.ts keeps the
// operator key). Per machine: the host's public key (from the pairing QR, never
// from the plane) and the AES-256-GCM pair key derived from it, also
// NON-EXTRACTABLE. The plane sees only device_id, device_pub, label, proof and
// opaque sealed frames.
//
// All byte-level work is in remoteCryptoCore.ts, the module the vector check
// (scripts/verify-remote-e2e.mjs) runs against test-vectors/remote-e2e-v1.json.
import * as core from "./remoteCryptoCore";
import type { RemoteDevice } from "./api";

export { pairProof, sas, rawPub } from "./remoteCryptoCore";

const DB = "axor-remote";
const STORE = "keys";
const DEVICE_SLOT = "device";
const machineSlot = (machineId: string) => `machine:${machineId}`;
const nKey = (machineId: string) => `axor-remote-n:${machineId}`;
// the highest n of an h2d frame opened from the machine, kept so that a reload
// does not take an old frame again (the worker keeps its own, `push-n:<id>`)
const seenSlot = (machineId: string) => `seen-n:${machineId}`;

export interface Device { id: string; pair: CryptoKeyPair; pub: string }
export interface MachineKey {
  machineId: string; deviceId: string; hostPub: string; key: CryptoKey;
  /** when the pair key was made (ms) */
  created: number;
  /** the machine's `devices` list has been seen to contain this device */
  confirmed: boolean;
}

export interface SealedDown { type: "sealed"; from: string; n: number; nonce: string; ct: string }
export interface SealedUp { type: "sealed"; to: string; n: number; nonce: string; ct: string }

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = run(d.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// ── device identity ──────────────────────────────────────────────────────────

let device: Device | null | undefined;
let creating: Promise<Device> | null = null;

/** Whether this browser can hold the keys at all. */
export function supported(): boolean {
  return typeof indexedDB !== "undefined" && !!globalThis.crypto?.subtle;
}

export async function loadDevice(): Promise<Device | null> {
  if (device !== undefined) return device;
  try {
    device = (await tx<Device | undefined>("readonly", (s) => s.get(DEVICE_SLOT))) ?? null;
  } catch { device = null; }
  return device;
}

/** Sync, after loadDevice(): this browser's device id, if it has one. */
export function deviceId(): string | null {
  return device ? device.id : null;
}

/** This browser's device identity, made on first use. */
export async function ensureDevice(): Promise<Device> {
  const have = await loadDevice();
  if (have) return have;
  creating ??= (async () => {
    const pair = await core.generateDeviceKeys(false);
    const made: Device = { id: core.newDeviceId(), pair, pub: await core.exportPub(pair.publicKey) };
    await tx("readwrite", (s) => s.put(made, DEVICE_SLOT));
    device = made;
    return made;
  })().finally(() => { creating = null; });
  return creating;
}

// ── per-machine pair keys ────────────────────────────────────────────────────

const machines = new Map<string, MachineKey | null>();

export async function loadMachine(machineId: string): Promise<MachineKey | null> {
  if (machines.has(machineId)) return machines.get(machineId)!;
  let got: MachineKey | null = null;
  try {
    got = (await tx<MachineKey | undefined>("readonly", (s) => s.get(machineSlot(machineId)))) ?? null;
  } catch { got = null; }
  // a key made for another device identity is useless here
  const dev = await loadDevice();
  if (got && (!dev || got.deviceId !== dev.id)) got = null;
  machines.set(machineId, got);
  return got;
}

/** Sync, after loadMachine(): whether a pair key for the machine is held. */
export function hasPairKey(machineId: string): boolean {
  return !!machines.get(machineId);
}

/** ECDH with the host's key (from the QR) → HKDF → AES-GCM pair key, kept
 *  NON-extractable in IndexedDB for the machine. */
export async function derivePairKey(hostPubB64: string, machineId: string): Promise<MachineKey> {
  const dev = await ensureDevice();
  const key = await core.derivePairKeyWith(dev.pair.privateKey, hostPubB64, machineId, dev.id, false);
  const rec: MachineKey = { machineId, deviceId: dev.id, hostPub: hostPubB64, key, created: Date.now(), confirmed: false };
  await tx("readwrite", (s) => s.put(rec, machineSlot(machineId)));
  machines.set(machineId, rec);
  await forgetSeen(machineId);
  return rec;
}

// ── machines that know this device from their install command (§3.3) ──────────
const INVITES = "invites";
const INVITE_KEEP_MS = 7 * 24 * 3600 * 1000;
interface Invite { code: string; ts: number }

async function invites(): Promise<Invite[]> {
  try {
    return ((await tx<Invite[] | undefined>("readonly", (s) => s.get(INVITES))) ?? [])
      .filter((i) => Date.now() - i.ts < INVITE_KEEP_MS);
  } catch { return []; }
}

/** Keep a command's code until its machine answers; false: it is kept already. */
export async function keepInvite(code: string): Promise<boolean> {
  if (!core.INVITE_CODE.test(code)) return false;
  const kept = await invites();
  if (kept.some((i) => i.code === code)) return false;
  await tx("readwrite", (s) => s.put([...kept, { code, ts: Date.now() }], INVITES));
  return true;
}

/** The pair key with a machine that welcomes this device, when one of the codes
 *  kept here proves its key; null otherwise. A code lets in one machine. */
export async function acceptWelcome(machineId: string, devices: RemoteDevice[]): Promise<MachineKey | null> {
  const dev = await loadDevice();
  const welcome = dev && devices.find((d) => d.id === dev.id)?.welcome;
  if (!dev || !welcome) return null;
  const kept = await invites();
  for (const i of kept) {
    if (!await core.welcomeHolds(i.code, machineId, dev.id, dev.pub, welcome)) continue;
    const rec = await derivePairKey(welcome.host_pub, machineId);
    await tx("readwrite", (s) => s.put(kept.filter((x) => x.code !== i.code), INVITES));
    return rec;
  }
  return null;
}

/** Note that the machine lists this device (so a later absence is a revocation). */
export async function confirmMachine(machineId: string): Promise<void> {
  const rec = await loadMachine(machineId);
  if (!rec || rec.confirmed) return;
  const next = { ...rec, confirmed: true };
  await tx("readwrite", (s) => s.put(next, machineSlot(machineId)));
  machines.set(machineId, next);
}

export async function forgetMachine(machineId: string): Promise<void> {
  try { await tx("readwrite", (s) => s.delete(machineSlot(machineId))); } catch { /* gone already */ }
  await forgetChats(machineId);
  machines.set(machineId, null);
  await forgetSeen(machineId);
}

/** Every key this browser holds for remote sessions: its device and all pair
 *  keys, and the chats cached with them (on sign-out). */
export async function forgetAll(): Promise<void> {
  try { await tx("readwrite", (s) => s.clear()); } catch { /* no store */ }
  device = null;
  machines.clear();
  lastSeen.clear();
}

// ── cached chats ─────────────────────────────────────────────────────────────
// A sealed session's chat, kept with the keys (so sign-out and forgetting the
// machine take it too): opening it again shows it at once, and the machine is
// asked only for what came after `cursor`. Bounded: the last CHAT_EVENTS
// events of the CHAT_SESSIONS sessions written most recently.

export const CHAT_EVENTS = 1000;
export const CHAT_SESSIONS = 20;
const chatSlot = (machineId: string, session: string) => `chat:${machineId}|${session}`;
const CHAT_INDEX = "chat-index";      // chat slots, the most recently written first

/** `session`: the session as last listed, to show before the machine lists it again */
export interface CachedChat<E, S> { events: E[]; cursor: string; session: S | null }
interface ChatRecord<E, S> extends CachedChat<E, S> { deviceId: string }

/** The chat cached for the session, if it was cached for this device. */
export async function loadChat<E, S>(machineId: string, session: string): Promise<CachedChat<E, S> | null> {
  try {
    const got = await tx<ChatRecord<E, S> | undefined>("readonly", (s) => s.get(chatSlot(machineId, session)));
    const dev = await loadDevice();
    return got && dev && got.deviceId === dev.id
      ? { events: got.events, cursor: got.cursor, session: got.session ?? null } : null;
  } catch { return null; }
}

export async function saveChat<E, S>(machineId: string, session: string, chat: CachedChat<E, S>): Promise<void> {
  const dev = await loadDevice();
  if (!dev) return;
  const slot = chatSlot(machineId, session);
  try {
    const index = ((await tx<string[] | undefined>("readonly", (s) => s.get(CHAT_INDEX))) ?? []).filter((k) => k !== slot);
    index.unshift(slot);
    const record: ChatRecord<E, S> = { ...chat, deviceId: dev.id, events: chat.events.slice(-CHAT_EVENTS) };
    await tx("readwrite", (s) => s.put(record, slot));
    for (const old of index.splice(CHAT_SESSIONS)) await tx("readwrite", (s) => s.delete(old));
    await tx("readwrite", (s) => s.put(index, CHAT_INDEX));
  } catch { /* not kept: the next open asks for it all */ }
}

async function forgetChats(machineId: string): Promise<void> {
  const prefix = `chat:${machineId}|`;
  try {
    await tx("readwrite", (s) => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
    const index = (await tx<string[] | undefined>("readonly", (s) => s.get(CHAT_INDEX))) ?? [];
    await tx("readwrite", (s) => s.put(index.filter((k) => !k.startsWith(prefix)), CHAT_INDEX));
  } catch { /* nothing kept */ }
}

// ── frames ───────────────────────────────────────────────────────────────────

const lastSent = new Map<string, number>();
const lastSeen = new Map<string, number>();

function nextSendN(machineId: string): number {
  let last = lastSent.get(machineId) ?? 0;
  try { last = Math.max(last, Number(localStorage.getItem(nKey(machineId))) || 0); } catch { /* no storage */ }
  const n = core.nextN(last, Date.now() * 1000);
  lastSent.set(machineId, n);
  try { localStorage.setItem(nKey(machineId), String(n)); } catch { /* no storage */ }
  return n;
}

/** One command for the machine, sealed `d2h` under the pair key. */
export async function seal(machineId: string, message: unknown): Promise<SealedDown> {
  const rec = await loadMachine(machineId);
  if (!rec) throw new Error("this device is not paired with the machine");
  const n = nextSendN(machineId);
  const { nonce, ct } = await core.sealWith(rec.key, "d2h", machineId, rec.deviceId, n, message);
  return { type: "sealed", from: rec.deviceId, n, nonce, ct };
}

async function seenN(machineId: string): Promise<number> {
  if (!lastSeen.has(machineId)) {
    let n = 0;
    try { n = Number(await tx<unknown>("readonly", (s) => s.get(seenSlot(machineId)))) || 0; } catch { /* none */ }
    lastSeen.set(machineId, Math.max(n, lastSeen.get(machineId) ?? 0));
  }
  return lastSeen.get(machineId)!;
}

async function forgetSeen(machineId: string): Promise<void> {
  lastSeen.delete(machineId);
  try { await tx("readwrite", (s) => s.delete(seenSlot(machineId))); } catch { /* none */ }
}

/** Open an `h2d` frame addressed to this device: the inner protocol frame.
 *  Throws when it is not for us, is a replay (n ≤ last seen, across reloads),
 *  or does not authenticate. */
export async function open(machineId: string, frame: SealedUp): Promise<unknown> {
  const rec = await loadMachine(machineId);
  if (!rec) throw new Error("no pair key for this machine");
  if (frame.to !== rec.deviceId) throw new Error("sealed frame for another device");
  if (!Number.isSafeInteger(frame.n)) throw new Error("bad n");
  if (frame.n <= await seenN(machineId)) throw new Error("replayed or stale frame");
  const inner = await core.openWith(rec.key, "h2d", machineId, rec.deviceId, frame.n, frame.nonce, frame.ct);
  lastSeen.set(machineId, frame.n);
  try { await tx("readwrite", (s) => s.put(frame.n, seenSlot(machineId))); } catch { /* kept in memory */ }
  return inner;
}

// ── test helpers: explicit keys and ids, no IndexedDB ─────────────────────────

export const withKeys = {
  derivePairKey: core.derivePairKeyWith,
  seal: (key: CryptoKey, machineId: string, deviceId: string, n: number, message: unknown, nonce?: Uint8Array) =>
    core.sealWith(key, "d2h", machineId, deviceId, n, message, nonce),
  open: (key: CryptoKey, machineId: string, deviceId: string, n: number, nonce: string, ct: string) =>
    core.openWith(key, "h2d", machineId, deviceId, n, nonce, ct),
};
