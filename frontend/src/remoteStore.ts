// Remote sessions (laptop terminals, docs/remote-sessions-protocol-v0.1.md),
// held once for the whole app. The feed loop used to live inside the Sessions
// tab, so nothing else knew which sessions wait for the person; now it runs
// whichever tab is open (mounted once by <RemoteFeed/> in App.tsx), and the
// Sessions tab, the Inbox and the bottom bar's badge read the same state.
//
// What lives here is the host-level picture: the machines and their sessions
// (decrypted ones included), this browser's E2E device and which sealed
// machines it holds a pair key for, which revoked it, whether the feed is up.
// What one open session shows (its chat, its screen) stays in the Sessions tab:
// it subscribes to the frames for that session with `onRemoteFrame`.
//
// The plane never sees a sealed machine's sessions (E2E), so it cannot tell the
// Inbox about them: the Inbox takes them from here.
import { useEffect } from "react";
import { create } from "zustand";
import { api } from "./api";
import type { RemoteFrame, RemoteHost, RemoteInnerCommand, RemoteSession } from "./api";
import * as remoteCrypto from "./remoteCrypto";

/** A pair key made this long ago whose device the machine still does not list
 *  is taken as revoked; a younger one may just not be reported yet. */
const REVOKE_GRACE_MS = 2 * 60 * 1000;
const BACKOFF = [1000, 2000, 5000];
const INNER_FRAMES = new Set(["sessions", "chat", "screen", "result"]);

interface RemoteState {
  hosts: RemoteHost[] | null;
  hostsError: unknown;
  /** this browser's E2E device id (null: none yet, or no WebCrypto/IndexedDB) */
  dev: string | null;
  /** the device id has been read (or there is none to read): the feed waits
   *  for it, since it names this device to the plane */
  devReady: boolean;
  /** sealed machines this browser holds a pair key for (missing: not read yet) */
  keyed: Record<string, boolean>;
  /** sealed machines that stopped listing this device while the app was open */
  revoked: Record<string, boolean>;
  feedDown: boolean;
  /** bumped on the feed's first answer and on each reset: sealed machines are
   *  asked for a fresh `sync` each time */
  syncEpoch: number;
}

export const useRemote = create<RemoteState>(() => ({
  hosts: null, hostsError: null, dev: null, devReady: false, keyed: {}, revoked: {}, feedDown: false, syncEpoch: 0,
}));

// ── frames for whoever shows an open session ────────────────────────────────

type FrameListener = (machineId: string, frame: RemoteFrame) => void;
const frameListeners = new Set<FrameListener>();
const resetListeners = new Set<() => void>();

/** chat / screen / result frames (decrypted ones included), as they arrive. */
export function onRemoteFrame(f: FrameListener): () => void {
  frameListeners.add(f);
  return () => { frameListeners.delete(f); };
}

/** The feed fell behind the relay's buffer: whatever was loaded is stale. */
export function onRemoteReset(f: () => void): () => void {
  resetListeners.add(f);
  return () => { resetListeners.delete(f); };
}

// ── actions ─────────────────────────────────────────────────────────────────

export function loadRemoteHosts(): void {
  api.remoteHosts()
    .then((r) => {
      // the plane cannot read a sealed machine's sessions: keep the ones it
      // sent this device (decrypted from the feed)
      useRemote.setState((st) => ({
        hostsError: null,
        hosts: r.hosts.map((h) => {
          const old = h.sealed ? st.hosts?.find((p) => p.machine_id === h.machine_id) : undefined;
          return old && !h.sessions.length
            ? { ...h, sessions: old.sessions, terminals: h.terminals?.length ? h.terminals : old.terminals }
            : h;
        }),
      }));
    })
    .catch((e) => useRemote.setState({ hostsError: e }));
}

/** Sends one command; to a sealed machine it goes sealed. Throws on refusal;
 *  `false` for a sealed-only command to a plaintext machine. */
export async function sendRemote(machineId: string, cmd: RemoteInnerCommand): Promise<boolean> {
  const h = useRemote.getState().hosts?.find((x) => x.machine_id === machineId);
  if (h?.sealed) {
    // seal() refuses without a pair key (never paired, or revoked)
    await api.remoteSend(machineId, await remoteCrypto.seal(machineId, cmd));
  } else {
    if (cmd.type === "sync" || cmd.type === "history") return false;   // sealed-only
    await api.remoteSend(machineId, cmd);
  }
  return true;
}

/** After pairing: read this browser's device again, and the machine's key. */
export async function refreshRemoteKeys(machineId?: string): Promise<void> {
  const d = remoteCrypto.supported() ? await remoteCrypto.loadDevice() : null;
  useRemote.setState((st) => {
    const keyed = { ...st.keyed };
    const revoked = { ...st.revoked };
    if (machineId) { delete keyed[machineId]; delete revoked[machineId]; }
    return { dev: d?.id ?? null, devReady: true, keyed, revoked };
  });
  loadRemoteHosts();
}

// `viaSeal`: the frame came out of a sealed one, so its machine encrypts
function applyFrame(machineId: string, frame: RemoteFrame, viaSeal = false): void {
  switch (frame.type) {
    case "sessions":
      useRemote.setState((st) => {
        const list = st.hosts ?? [];
        const i = list.findIndex((h) => h.machine_id === machineId);
        if (i < 0) {
          return { hosts: [...list, { machine_id: machineId, host: machineId, online: true,
            last_seen: new Date().toISOString(), sessions: frame.sessions,
            terminals: frame.terminals ?? [], ...(viaSeal ? { sealed: true } : {}) }] };
        }
        const next = [...list];
        // a frame from the host means it is up right now
        next[i] = { ...next[i], online: true, sessions: frame.sessions,
          terminals: frame.terminals ?? next[i].terminals, ...(viaSeal ? { sealed: true } : {}) };
        return { hosts: next };
      });
      break;
    case "chat":
    case "screen":
    case "result":
      for (const f of frameListeners) f(machineId, frame);
      break;
    case "devices": {
      // open metadata: who is paired, with what rights
      const known = useRemote.getState().hosts?.find((h) => h.machine_id === machineId);
      useRemote.setState((st) => {
        const list = st.hosts ?? [];
        const i = list.findIndex((h) => h.machine_id === machineId);
        if (i < 0) return {};
        const next = [...list];
        const sealed = typeof frame.sealed === "boolean" ? frame.sealed : next[i].sealed;
        // turning sealed drops what was shown in the clear (as the plane does)
        const dropClear = sealed && !next[i].sealed;
        next[i] = { ...next[i], devices: frame.devices, sealed, ...(dropClear ? { sessions: [] } : {}) };
        return { hosts: next };
      });
      // the frame did not say whether the machine encrypts, or the machine
      // is new to this app: reread the list
      if (!known || (typeof frame.sealed !== "boolean" && !known.sealed)) loadRemoteHosts();
      break;
    }
    case "sealed":
      break;    // opened in the feed loop
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

// ── the loop, mounted once ──────────────────────────────────────────────────

/** Keeps the remote state live: the host list, the E2E keys, one long-poll
 *  loop on /v1/remote/feed, and a `sync` to each paired sealed machine.
 *  `enabled`: whether this person uses remote sessions at all (their menu has
 *  Sessions, or a Sessions/Inbox route is open). Off, nothing is asked.
 *  `sessionsOpen`: the Sessions tab is on screen — the loop runs even before
 *  any machine exists, so the first one shows up live, as it always did. */
export function useRemoteFeed(enabled: boolean, sessionsOpen = false): void {
  const hosts = useRemote((s) => s.hosts);
  const dev = useRemote((s) => s.dev);
  const devReady = useRemote((s) => s.devReady);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  const syncEpoch = useRemote((s) => s.syncEpoch);
  // the loop runs once a machine exists (or the Sessions tab asked for it)
  const live = enabled && devReady && (sessionsOpen || (hosts?.length ?? 0) > 0);

  useEffect(() => {
    if (!enabled) return;
    loadRemoteHosts();
    if (remoteCrypto.supported()) {
      void remoteCrypto.loadDevice().then((d) => useRemote.setState({ dev: d?.id ?? null, devReady: true }),
        () => useRemote.setState({ devReady: true }));
    } else {
      useRemote.setState({ devReady: true });
    }
    // a person with no machine yet: look again now and then, so a host started
    // later shows up without a reload
    const t = window.setInterval(() => {
      if (!(useRemote.getState().hosts?.length)) loadRemoteHosts();
    }, 60_000);
    return () => window.clearInterval(t);
  }, [enabled]);

  // ── E2E: pair keys per sealed machine; a machine that stopped listing this
  // device revoked it ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || !hosts || !remoteCrypto.supported()) return;
    let alive = true;
    void (async () => {
      const d = await remoteCrypto.loadDevice();
      for (const h of hosts) {
        if (!h.sealed) continue;
        const m = h.machine_id;
        const rec = d ? await remoteCrypto.loadMachine(m) : null;
        if (rec && h.devices) {
          if (h.devices.some((x) => x.id === rec.deviceId)) {
            await remoteCrypto.confirmMachine(m);
          } else if (rec.confirmed || Date.now() - rec.created > REVOKE_GRACE_MS) {
            await remoteCrypto.forgetMachine(m);
            if (alive) useRemote.setState((st) => ({ revoked: { ...st.revoked, [m]: true }, keyed: { ...st.keyed, [m]: false } }));
            continue;
          }
        }
        if (alive) useRemote.setState((st) => (st.keyed[m] === !!rec ? {} : { keyed: { ...st.keyed, [m]: !!rec } }));
      }
    })();
    return () => { alive = false; };
    // `keyed` is in the deps so that a key cleared by refreshRemoteKeys is read again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, hosts, Object.keys(keyed).length]);

  // ── live updates: one long-poll loop for the app ─────────────────────────
  useEffect(() => {
    if (!live) return;
    const ctl = new AbortController();
    const { signal } = ctl;
    void (async () => {
      let after = 0;
      let first = true;
      let fails = 0;
      // the device id goes with every feed request, so sealed frames to it come too
      const device = dev;
      while (!signal.aborted) {
        const started = Date.now();
        try {
          const r = await api.remoteFeed(after, 25, signal, device);
          if (signal.aborted) return;
          fails = 0;
          useRemote.setState({ feedDown: false });
          if (r.reset) {
            // we fell behind the relay's buffer: reread everything
            loadRemoteHosts();
            for (const f of resetListeners) f();
            useRemote.setState((st) => ({ syncEpoch: st.syncEpoch + 1 }));
          } else if (first) {
            // the first answer (after=0) only says where the feed is now;
            // reread the list so nothing between the two reads is missed
            loadRemoteHosts();
            useRemote.setState((st) => ({ syncEpoch: st.syncEpoch + 1 }));
          }
          first = false;
          for (const it of r.items) {
            if (it.frame.type !== "sealed") { applyFrame(it.machine_id, it.frame); continue; }
            if (!device || it.frame.to !== device) continue;
            let inner: unknown;
            try {
              inner = await remoteCrypto.open(it.machine_id, it.frame);
            } catch {
              continue;   // not ours, a replay, or did not authenticate: dropped
            }
            if (signal.aborted) return;
            const t = (inner as { type?: unknown } | null)?.type;
            if (typeof t === "string" && INNER_FRAMES.has(t)) applyFrame(it.machine_id, inner as RemoteFrame, true);
          }
          after = r.next;
          // after=0 is "the first request" to the plane, which answers at once:
          // never spin on an empty, instant answer
          if (!r.items.length && Date.now() - started < 500) await sleep(1000, signal);
        } catch {
          if (signal.aborted) return;
          useRemote.setState({ feedDown: fails >= 1 });
          await sleep(BACKOFF[Math.min(fails, BACKOFF.length - 1)], signal);
          fails += 1;
        }
      }
    })();
    return () => ctl.abort();
  }, [live, dev]);

  // ── E2E: after the feed's first answer (and each reset) ask every sealed
  // machine this device is paired with for its sessions ─────────────────────
  useEffect(() => { synced.clear(); }, [syncEpoch]);
  useEffect(() => {
    if (!syncEpoch || !hosts) return;
    for (const h of hosts) {
      const m = h.machine_id;
      if (!h.sealed || !keyed[m] || revoked[m] || synced.has(m)) continue;
      // the plane takes a sealed command only from a device the laptop has
      // listed: right after pairing that list may not have arrived yet, and
      // asking sooner is refused (found end to end) — wait for it
      if (!(h.devices ?? []).some((d) => d.id === dev)) continue;
      synced.add(m);
      void sendRemote(m, { type: "sync" }).then((ok) => { if (!ok) synced.delete(m); },
        () => { synced.delete(m); });
    }
  }, [syncEpoch, hosts, keyed, revoked, dev]);
}

const synced = new Set<string>();

// ── what waits for the person ───────────────────────────────────────────────

export interface WaitingSession { machineId: string; host: string; session: RemoteSession }

/** Sessions on the person's machines that wait for them: a permission dialog
 *  first, then the ones that stopped and wait for an answer. Sessions of a
 *  machine this browser cannot read (unpaired, revoked) are not known here. */
export function waitingSessions(hosts: RemoteHost[] | null, revoked: Record<string, boolean>): WaitingSession[] {
  const out: WaitingSession[] = [];
  for (const h of hosts ?? []) {
    if (revoked[h.machine_id]) continue;
    for (const s of h.sessions) {
      if (s.status === "permission" || s.status === "waiting") {
        out.push({ machineId: h.machine_id, host: h.host || h.machine_id, session: s });
      }
    }
  }
  const rank = (s: RemoteSession) => (s.status === "permission" ? 0 : 1);
  return out.sort((a, b) => rank(a.session) - rank(b.session)
    || (b.session.updated ?? "").localeCompare(a.session.updated ?? ""));
}

export function useWaitingSessions(): WaitingSession[] {
  const hosts = useRemote((s) => s.hosts);
  const revoked = useRemote((s) => s.revoked);
  return waitingSessions(hosts, revoked);
}
