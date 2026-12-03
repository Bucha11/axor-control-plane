// The laptop's own Axor, asked from the console page open in the laptop's
// browser: the daemon's loopback API (axor-wrap, axor_wrap/remote/local.py).
//
// Pairing a phone needs this laptop's public key and a one-time code to reach
// the phone without passing through the plane — a plane that swapped the key
// would sit in the middle of every session (docs/remote-sessions-e2e-v0.1.md
// §3). So the page asks the daemon on 127.0.0.1 and draws the QR itself; the
// plane serves the page, never the code.
//
// The daemon answers only this plane's origin, on the first free of a few
// fixed ports — not secret, so nothing has to tell the page which one. A
// computer that is not the laptop (or whose Axor is not running) answers on
// none of them: "open this page on the laptop itself".
import { useEffect, useState } from "react";
import type { RemoteDevice } from "./api";

export const LOCAL_PORTS = [47821, 47822, 47823];
const PROBE_MS = 1500;

export interface LocalHello {
  axor: string;
  version: string;
  machine_id: string;
  host: string;
  plane: string;
  devices: RemoteDevice[];
}

export type LocalDaemon =
  | { kind: "probing" }
  | { kind: "absent" }
  | { kind: "here"; base: string; hello: LocalHello };

export interface LocalPairing { pairing: string; link: string; machine_id: string; expires_in: number }
export type LocalPairState = "waiting" | "confirm" | "paired" | "expired" | "ended";
export interface LocalPairStatus {
  state: LocalPairState; expires_in: number; sas?: string; label?: string; device_id?: string; error?: string;
}

async function call<T>(url: string, init: RequestInit = {}, ms = 10_000): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const resp = await fetch(url, { ...init, mode: "cors", credentials: "omit", cache: "no-store",
      signal: ctl.signal });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) throw Object.assign(new Error(body?.error || `the laptop answered ${resp.status}`),
      { status: resp.status });
    return body as T;
  } finally {
    clearTimeout(t);
  }
}

/** The first port the laptop's Axor answers on, with what it says of itself. */
export async function probeLocal(): Promise<LocalDaemon> {
  for (const port of LOCAL_PORTS) {
    const base = `http://127.0.0.1:${port}`;
    try {
      const hello = await call<LocalHello>(`${base}/v1/local/hello`, {}, PROBE_MS);
      if (hello?.axor === "axor-wrap" && typeof hello.machine_id === "string") return { kind: "here", base, hello };
    } catch {
      /* nothing there, or not for this plane: the next port */
    }
  }
  return { kind: "absent" };
}

// one look per page load, shared by every part of the page that asks
let cached: Promise<LocalDaemon> | null = null;
const listeners = new Set<(d: LocalDaemon) => void>();

/** Look again (after a pairing, for the devices it lists). */
export function reprobeLocal(): Promise<LocalDaemon> {
  cached = probeLocal();
  void cached.then((d) => listeners.forEach((f) => f(d)));
  return cached;
}

/** The laptop's Axor as this browser reaches it; `enabled` false (a phone,
 *  a guest) asks nothing and says absent. */
export function useLocalDaemon(enabled = true): LocalDaemon {
  const [d, setD] = useState<LocalDaemon>(enabled ? { kind: "probing" } : { kind: "absent" });
  useEffect(() => {
    if (!enabled) { setD({ kind: "absent" }); return; }
    let live = true;
    const f = (x: LocalDaemon) => { if (live) setD(x); };
    listeners.add(f);
    void (cached ?? reprobeLocal()).then(f);
    return () => { live = false; listeners.delete(f); };
  }, [enabled]);
  return d;
}

export function startLocalPairing(base: string): Promise<LocalPairing> {
  return call<LocalPairing>(`${base}/v1/local/pair`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
}

export interface LocalSelfPair { machine_id: string; host_pub: string; device: RemoteDevice }

/** This browser, on the laptop itself, paired with it: its device key goes to
 *  the laptop over loopback and the laptop's key comes back the same way —
 *  never through the plane — as a scanned pairing ends, with no code to compare. */
export function selfPairLocal(base: string, device: { device_id: string; device_pub: string; label: string }):
  Promise<LocalSelfPair> {
  return call<LocalSelfPair>(`${base}/v1/local/self-pair`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(device) });
}

export function localPairingStatus(base: string, token: string): Promise<LocalPairStatus> {
  return call<LocalPairStatus>(`${base}/v1/local/pair/${encodeURIComponent(token)}`);
}

export function answerLocalPairing(base: string, token: string, yes: boolean): Promise<LocalPairStatus> {
  return call<LocalPairStatus>(`${base}/v1/local/pair/${encodeURIComponent(token)}/confirm`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ yes }) });
}

/** Whether the laptop this browser runs on reports to this workspace as
 *  yours ("elsewhere": another workspace; "someone-else": this workspace, on
 *  another person's key); "unknown" until both answers are in. */
export function laptopHere(d: LocalDaemon, machines: { machine_id: string; yours: boolean }[] | undefined):
  "unknown" | "not-here" | "yours" | "elsewhere" | "someone-else" {
  if (d.kind === "probing" || (d.kind === "here" && machines === undefined)) return "unknown";
  if (d.kind === "absent") return "not-here";
  const m = machines!.find((x) => x.machine_id === d.hello.machine_id);
  return !m ? "elsewhere" : m.yours ? "yours" : "someone-else";
}
