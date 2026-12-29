// The plane out of reach for a moment: a new version going out (its proxy
// answers 502 meanwhile), or the network between here and there. Every screen
// used to say so in its own red words. Now a read waits and is asked again
// when the plane answers, the page stays as it was, and one line says why
// (App's PlaneAway).
import { create } from "zustand";

/** How long a read (and a typed message, remoteStore) waits before it fails. */
export const PLANE_AWAY_MS = 90_000;
const LOOK_MS = 2_000;

interface Away {
  /** null: it answers. "updating": something in front of it does, it does not.
   *  "unreachable": nothing answers. */
  away: "updating" | "unreachable" | null;
  since: number;
}
export const usePlaneAway = create<Away>(() => ({ away: null, since: 0 }));

/** When the plane last came back: it keeps who is online in memory, so for a
 *  moment after that it knows of no laptop yet (remoteStore.loadRemoteHosts). */
let backAt = -Infinity;
export function planeJustBack(withinMs: number): boolean {
  return performance.now() - backAt < withinMs;
}

/** An answer that is not the plane's own: a proxy saying it is not there. The
 *  plane's own 503 is JSON, and is an answer. */
export function notThePlane(r: Response): boolean {
  return [502, 503, 504].includes(r.status) && !/json/i.test(r.headers.get("content-type") ?? "");
}

async function look(): Promise<Away["away"]> {
  try {
    const r = await fetch("/v1/healthz", { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    return notThePlane(r) ? "updating" : null;
  } catch {
    return "unreachable";
  }
}

let looking: Promise<void> | null = null;

/** Settles when the plane answers; one look at a time, however many wait. */
function planeAnswers(): Promise<void> {
  looking ??= (async () => {
    for (;;) {
      const away = await look();
      if (!away) break;
      usePlaneAway.setState((s) => ({ away, since: s.away ? s.since : Date.now() }));
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
    if (usePlaneAway.getState().away) backAt = performance.now();
    usePlaneAway.setState({ away: null });
  })().finally(() => { looking = null; });
  return looking;
}

/** `fetch`, where a read that finds the plane away waits for it (up to
 *  PLANE_AWAY_MS) and is asked once more. A write is not sent twice: it fails
 *  as it did, and its caller says so. */
export async function fetchPlane(path: string, init: RequestInit = {}): Promise<Response> {
  let refused: Response | null = null;
  let failed: unknown;
  try {
    const r = await fetch(path, init);
    if (!notThePlane(r)) return r;
    refused = r;
  } catch (e) {
    if (init.signal?.aborted) throw e;
    // a page being left or reloaded fails its requests too: it is gone in a
    // moment, and must not ask about the plane on its way out
    await new Promise((r) => setTimeout(r, 300));
    failed = e;
  }
  const back = planeAnswers();
  if ((init.method ?? "GET").toUpperCase() === "GET") {
    const came = await Promise.race([
      back.then(() => true),
      new Promise<boolean>((r) => {
        setTimeout(() => r(false), PLANE_AWAY_MS);
        init.signal?.addEventListener("abort", () => r(false), { once: true });
      }),
    ]);
    init.signal?.throwIfAborted();
    if (came) return fetch(path, init);
  }
  if (refused) return refused;
  throw failed;
}
