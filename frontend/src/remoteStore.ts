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
import type { RemoteFrame, RemoteHost, RemoteInnerCommand, RemotePrompt, RemoteSession, RemoteStatus } from "./api";
import { defaultDeviceLabel } from "./deviceLabel";
import * as remoteCrypto from "./remoteCrypto";
import { newInviteCode, sealInviteBox } from "./remoteCryptoCore";

/** A pair key made this long ago whose device the machine still does not list
 *  is shown as unlisted; a younger one may just not be reported yet. */
const REVOKE_GRACE_MS = 2 * 60 * 1000;
const BACKOFF = [1000, 2000, 5000];
const INNER_FRAMES = new Set(["sessions", "chat", "screen", "result", "changes", "act", "folder_sessions", "prompt",
  "prompt_gone", "invite"]);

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
  /** sealed machines whose `devices` list (as the plane relays it) no longer
   *  has this device: shown, and the key kept until the person forgets it */
  revoked: Record<string, boolean>;
  /** machines this browser holds a pair key for that the plane says do not
   *  encrypt: they stay sealed here, this is only shown */
  downgraded: Record<string, boolean>;
  feedDown: boolean;
  /** bumped on the feed's first answer and on each reset: sealed machines are
   *  asked for a fresh `sync` each time */
  syncEpoch: number;
  /** messages typed here, per "<machine>/<session>", until the transcript has them */
  pending: Record<string, PendingText[]>;
  /** what each session's pane asks its person now, per "<machine>/<session>" (components/PromptCard.tsx) */
  prompts: Record<string, RemotePrompt>;
  /** per "<machine>/<session>": its `finished` when its chat was last open, on any device */
  opened: Record<string, string>;
}

export const useRemote = create<RemoteState>(() => ({
  hosts: null, hostsError: null, dev: null, devReady: false, keyed: {}, revoked: {}, downgraded: {}, feedDown: false,
  syncEpoch: 0, pending: {}, prompts: {}, opened: {},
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

/** Whether this browser holds a pair key for the machine. Once it does, the
 *  machine is sealed here for good, whatever the plane says: everything to it
 *  goes sealed, and only what comes out of a sealed frame shows its sessions. */
async function holdsKey(machineId: string): Promise<boolean> {
  if (!remoteCrypto.supported()) return false;
  try { return !!(await remoteCrypto.loadMachine(machineId)); } catch { return false; }
}

/** The plane said a keyed machine is not sealed: kept sealed, shown. */
function noteDowngrade(machineId: string): void {
  useRemote.setState((st) => (st.downgraded[machineId] ? {} : { downgraded: { ...st.downgraded, [machineId]: true } }));
}

export function loadRemoteHosts(): void {
  api.remoteHosts()
    .then(async (r) => {
      const keyed = await Promise.all(r.hosts.map((h) => holdsKey(h.machine_id)));
      r.hosts.forEach((h, i) => { if (keyed[i] && !h.sealed) noteDowngrade(h.machine_id); });
      for (const h of r.hosts) syncSeen(h);   // before the list: nothing seen shows as new
      // the plane cannot read a sealed machine's sessions: keep the ones it
      // sent this device (decrypted from the feed). For a machine this
      // browser holds a key for, the plane's list is never taken.
      useRemote.setState((st) => ({
        hostsError: null,
        hosts: r.hosts.map((h, i) => {
          const old = h.sealed || keyed[i] ? st.hosts?.find((p) => p.machine_id === h.machine_id) : undefined;
          if (keyed[i]) {
            return { ...h, sealed: true, sessions: old?.sessions ?? [],
              terminals: h.terminals?.length ? h.terminals : old?.terminals };
          }
          return old && !h.sessions.length
            ? { ...h, sessions: old.sessions, terminals: h.terminals?.length ? h.terminals : old.terminals }
            : h;
        }),
      }));
    })
    .catch((e) => useRemote.setState({ hostsError: e }));
}

// the ids of sealed commands sent, awaiting their result: a sealed result is
// matched by the id inside it, and one with an id not sent from here is dropped
const pendingIds = new Set<string>();
const PENDING_MAX = 500;

function commandId(): string {
  const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  pendingIds.add(id);
  if (pendingIds.size > PENDING_MAX) pendingIds.delete(pendingIds.values().next().value!);
  return id;
}

/** A command the relay took: its `seq` (a plaintext result's `ref`) and, sent
 *  sealed, the `id` inside it (a sealed result's). */
export interface SentCommand { seq: number; id?: string }

/** Whether a result frame answers this command. */
export function answers(frame: { ref: number; id?: string }, sent: SentCommand): boolean {
  return sent.id ? frame.id === sent.id : frame.ref === sent.seq;
}

/** Sends one command; to a sealed machine it goes sealed. Throws on refusal;
 *  `false` for a sealed-only command to a plaintext machine. */
export async function sendRemote(machineId: string, cmd: RemoteInnerCommand): Promise<SentCommand | false> {
  const h = useRemote.getState().hosts?.find((x) => x.machine_id === machineId);
  // a machine this browser holds a key for gets nothing in the clear, whatever
  // the plane says about it
  if (h?.sealed || await holdsKey(machineId)) {
    // seal() refuses without a pair key (never paired, or forgotten)
    const id = commandId();
    const { seq } = await api.remoteSend(machineId, await remoteCrypto.seal(machineId, { ...cmd, id }));
    return { seq, id };
  }
  if (cmd.type === "sync" || cmd.type === "history" || cmd.type === "rights" || cmd.type === "changes"
    || cmd.type === "folder_sessions" || cmd.type === "invite" || (cmd.type === "resume" && !("session" in cmd))
    || cmd.type === "commit" || cmd.type === "pr" || cmd.type === "git_identity" || cmd.type === "branch"
    || cmd.type === "pull" || cmd.type === "answer" || cmd.type === "upload" || cmd.type === "image" || cmd.type === "file"
    || cmd.type === "allow_once" || cmd.type === "mcp_approve" || cmd.type === "sign_show" || cmd.type === "sign" || cmd.type === "policy_approve" || cmd.type === "hold" || cmd.type === "cap"
    || (cmd.type === "text" && cmd.files?.length)) return false;   // sealed-only
  const { seq } = await api.remoteSend(machineId, cmd);
  return { seq };
}

// ── messages typed here, shown before the transcript has them ───────────────
// The chat shows what the agent's transcript says, and Claude Code writes a
// typed message there only once it takes it — mid-turn, at the turn's end. So
// a message sent is shown at once as the person's bubble, until the
// transcript's own event with its text arrives (Sessions.tsx matches them).
// Kept in memory, per session, for the app's life: closing and reopening the
// chat keeps them; a reload does not, and needs not — the laptop's result is
// matched by ids held in memory too, and what reached the laptop shows from
// the transcript anyway.

/** How long a sent message waits for the transcript before it is said unseen. */
export const PENDING_WINDOW_MS = 30 * 60 * 1000;

/** A file attached to a message typed here. */
export interface PendingFile {
  name: string;
  size: number;
  /** its MIME type ("" when the browser cannot tell) */
  type: string;
  file: Blob;
  /** an image's preview (an object URL) */
  url?: string;
  /** why it was refused (by this browser, or by the laptop) */
  error?: string;
}

/** One file, at most: the phone sends it in pieces of UPLOAD_PIECE, each a
 *  sealed `upload` the laptop answers before the next goes. A piece is sized
 *  for the request that carries it: base64 inside the seal, base64 again
 *  around it — about 700 KB, under the 1 MB the plane's proxy takes (and the
 *  relay's 1.5 M characters for one sealed frame). */
export const UPLOAD_MAX = 20 * 1024 * 1024;
export const UPLOAD_PIECE = 384 * 1024;
/** files one message carries */
export const UPLOAD_FILES = 10;
/** how long a piece waits for the laptop's answer (the plane drops a command
 *  waiting longer than 120 s for its laptop) */
const PIECE_WAIT_MS = 90_000;

export interface PendingText {
  key: string;
  text: string;
  /** files attached to it, shown as chips on its bubble */
  files?: PendingFile[];
  /** bytes of its files sent so far, while they go */
  progress?: { done: number; total: number };
  /** with files: the text the laptop typed (paths and all), what the transcript shows */
  typed?: string;
  /** when it was (last) sent, ms */
  at: number;
  state: "sending" | "sent" | "failed";
  error?: string;
  sent?: SentCommand;
  /** ids of the person's events with this text already in the chat when it was sent */
  before: string[];
}

const chatKey = (machineId: string, session: string) => `${machineId}/${session}`;

function patchPending(k: string, key: string, patch: Partial<PendingText>): void {
  useRemote.setState((st) => {
    const list = st.pending[k];
    if (!list?.some((p) => p.key === key)) return {};
    return { pending: { ...st.pending, [k]: list.map((p) => (p.key === key ? { ...p, ...patch } : p)) } };
  });
}

// a sealed result someone waits for, by the id of the command it answers
type ResultFrame = Extract<RemoteFrame, { type: "result" }>;
const resultWaiters = new Map<string, (frame: ResultFrame) => void>();

function awaitResult(id: string, ms: number): Promise<ResultFrame> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      resultWaiters.delete(id);
      reject(new Error("the laptop did not answer — check that it is on and online"));
    }, ms);
    resultWaiters.set(id, (frame) => { clearTimeout(t); resolve(frame); });
  });
}

const INVITE_WAIT_MS = 8_000;

/** The code for a new machine's install command and the box the plane keeps for
 *  it: this device, and those paired with the person's laptops that are on —
 *  which tell them the code. null: this browser cannot keep keys. */
export async function inviteDevices(): Promise<{ code: string; box: string; devices: number } | null> {
  if (!remoteCrypto.supported()) return null;
  const me = await remoteCrypto.ensureDevice();
  // made just now, perhaps: the feed and the machine's answer are for this id
  useRemote.setState({ dev: me.id, devReady: true });
  const code = newInviteCode();
  await remoteCrypto.keepInvite(code);
  const found = new Map([[me.id, { id: me.id, pub: me.pub, label: defaultDeviceLabel().slice(0, 60) }]]);
  const { hosts } = useRemote.getState();
  await Promise.all((hosts ?? []).filter((h) => h.online
    && h.devices?.some((d) => d.id === me.id && d.rights === "control" && d.allow_spawn)).map(async (h) => {
    try {
      if (!await holdsKey(h.machine_id)) return;
      const sent = await sendRemote(h.machine_id, { type: "invite", code });
      if (!sent || !sent.id) return;
      const r = await awaitResult(sent.id, INVITE_WAIT_MS);
      for (const d of r.ok ? r.devices ?? [] : []) if (!found.has(d.id)) found.set(d.id, d);
    } catch { /* that laptop is not answering: its other devices pair by its code later */ }
  }));
  const devices = [...found.values()];
  return { code, box: await sealInviteBox(code, devices), devices: devices.length };
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// pictures of the chat already taken from the laptop, as object URLs, for as long as the app is open
const laptopImages = new Map<string, Promise<string>>();

/** A picture of a session's chat, from the laptop a piece at a time (sealed
 *  like the rest of the chat): an object URL. Asked once while the app is open. */
export function laptopImage(machineId: string, session: string,
  of: { event: string } | { path: string }): Promise<string> {
  const key = `${machineId}|${session}|${"event" in of ? of.event : of.path}`;
  let got = laptopImages.get(key);
  if (!got) {
    got = (async () => {
      const parts: Uint8Array[] = [];
      let offset = 0, size = 0, type = "image/png";
      do {
        const sent = await sendRemote(machineId, { type: "image", session, offset, ...of });
        if (!sent || !sent.id) throw new Error("pictures come only from a laptop this device is paired with");
        const r = await awaitResult(sent.id, PIECE_WAIT_MS);
        if (!r.ok || !r.image) throw new Error(r.error || "the laptop did not send the picture");
        const bin = atob(r.image.data);
        const piece = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) piece[i] = bin.charCodeAt(i);
        if (!piece.length) break;
        parts.push(piece);
        offset += piece.length;
        size = r.image.size;
        type = r.image.type;
      } while (offset < size);
      return URL.createObjectURL(new Blob(parts as BlobPart[], { type }));
    })();
    got.catch(() => laptopImages.delete(key));        // asked again next time
    laptopImages.set(key, got);
  }
  return got;
}

/** A file of the session's folder, as the chat names it, from the laptop a
 *  piece at a time (sealed): to keep on this device. */
export async function laptopFile(machineId: string, session: string, path: string): Promise<File> {
  const parts: Uint8Array[] = [];
  let offset = 0, size = 0, name = path.split(/[\\/]/).pop() || "file", type = "application/octet-stream";
  do {
    const sent = await sendRemote(machineId, { type: "file", session, path, offset });
    if (!sent || !sent.id) throw new Error("files come only from a laptop this device is paired with");
    const r = await awaitResult(sent.id, PIECE_WAIT_MS);
    if (!r.ok || !r.file) throw new Error(r.error || "the laptop did not send the file");
    const bin = atob(r.file.data);
    const piece = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) piece[i] = bin.charCodeAt(i);
    ({ name, type, size } = r.file);
    if (!piece.length) break;
    parts.push(piece);
    offset += piece.length;
  } while (offset < size);
  return new File(parts as BlobPart[], name, { type });
}

/** Sends a message's files, piece by piece, each answered before the next;
 *  their upload ids, for the message. Throws, the refused file marked. */
async function uploadFiles(machineId: string, session: string, k: string, key: string,
  files: PendingFile[]): Promise<string[]> {
  const total = files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  const ids: string[] = [];
  patchPending(k, key, { progress: { done, total } });
  for (const [i, f] of files.entries()) {
    const upload = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    let offset = 0;
    do {
      const piece = new Uint8Array(await f.file.slice(offset, offset + UPLOAD_PIECE).arrayBuffer());
      const sent = await sendRemote(machineId, { type: "upload", session, upload, name: f.name, size: f.size,
        offset, data: base64(piece) });
      if (!sent || !sent.id) throw new Error("files go only to a laptop this device is paired with");
      const r = await awaitResult(sent.id, PIECE_WAIT_MS);
      if (!r.ok) {
        const why = r.error || "the laptop refused it";
        patchPending(k, key, { files: files.map((x, j) => (j === i ? { ...x, error: why } : x)) });
        throw new Error(`${f.name}: ${why}`);
      }
      offset += piece.length;
      done += piece.length;
      patchPending(k, key, { progress: { done, total } });
    } while (offset < f.size);
    ids.push(upload);
  }
  return ids;
}

// the plane restarting (a deploy: its proxy says 502 for half a minute) or the
// phone between networks — not a refusal: said again, quietly, for a while
const PLANE_AWAY = /\b50[234]\b|bad gateway|service unavailable|gateway time-?out|failed to fetch|networkerror|load failed|network connection was lost/i;
export const PLANE_AWAY_MS = 90_000;

/** ``send()`` again while the plane is away, for up to PLANE_AWAY_MS — safe
 *  for a message: the laptop types its id (`mid`) once. */
export async function untilThePlaneAnswers<T>(send: () => Promise<T>, waitMs = PLANE_AWAY_MS): Promise<T> {
  const until = Date.now() + waitMs;
  for (let pause = 1_000; ; pause = Math.min(pause * 2, 8_000)) {
    try {
      return await send();
    } catch (e) {
      const status = (e as { status?: unknown } | null)?.status;
      const away = typeof status === "number" ? [502, 503, 504].includes(status)
        : PLANE_AWAY.test(String((e as Error | null)?.message ?? e));
      if (!away || Date.now() + pause > until) throw e;
      await new Promise((r) => setTimeout(r, pause));
    }
  }
}

/** Types a message into the session and shows it as pending; `retry` sends a
 *  failed one again. With files, they go first, then the message names them.
 *  Never throws: a refusal is said on the bubble. */
export async function sendText(machineId: string, session: string, text: string, before: string[],
  retry?: string, files?: PendingFile[]): Promise<void> {
  const k = chatKey(machineId, session);
  const key = retry ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let attached = files;
  if (retry) {
    attached = useRemote.getState().pending[k]?.find((p) => p.key === retry)?.files;
    patchPending(k, key, { state: "sending", error: undefined, sent: undefined, at: Date.now(), typed: undefined,
      progress: undefined, files: attached?.map((f) => ({ ...f, error: undefined })) });
  } else {
    const p: PendingText = { key, text, at: Date.now(), state: "sending", before,
      ...(files?.length ? { files } : {}) };
    useRemote.setState((st) => ({ pending: { ...st.pending, [k]: [...(st.pending[k] ?? []), p] } }));
  }
  try {
    const ids = attached?.length ? await uploadFiles(machineId, session, k, key, attached) : undefined;
    // the bubble's key as the message's id: a retry carries the same one
    const cmd: RemoteInnerCommand = { type: "text", session, text, submit: true, mid: key,
      ...(ids ? { files: ids } : {}) };
    const sent = await untilThePlaneAnswers(() => sendRemote(machineId, cmd));
    // the laptop's result comes through the feed, after the relay took it
    patchPending(k, key, sent ? { sent } : { state: "failed", error: "not sent" });
  } catch (e) {
    patchPending(k, key, { state: "failed", error: (e as Error | null)?.message || "the request failed" });
  }
}

/** Drops pending messages: dismissed, or matched by the transcript — the
 *  events they matched (`taken`) are never matched by those left. */
export function dropPending(machineId: string, session: string, keys: string[], taken: string[] = []): void {
  const k = chatKey(machineId, session);
  useRemote.setState((st) => {
    const list = st.pending[k];
    if (!list) return {};
    const left = list.filter((p) => !keys.includes(p.key))
      .map((p) => (taken.length ? { ...p, before: [...p.before, ...taken] } : p));
    if (left.length === list.length) return {};
    const pending = { ...st.pending };
    if (left.length) pending[k] = left; else delete pending[k];
    return { pending };
  });
}

/** A result that answers a typed message: settles its bubble. */
function settleText(machineId: string, frame: Extract<RemoteFrame, { type: "result" }>): boolean {
  for (const [k, list] of Object.entries(useRemote.getState().pending)) {
    if (!k.startsWith(`${machineId}/`)) continue;
    const p = list.find((x) => x.state === "sending" && x.sent && answers(frame, x.sent));
    if (p) {
      patchPending(k, p.key, frame.ok ? { state: "sent", progress: undefined, ...(frame.typed ? { typed: frame.typed } : {}) }
        : { state: "failed", error: frame.error || "error on the machine" });
      return true;
    }
  }
  return false;
}

/** After pairing: read this browser's device again, and the machine's key. */
export async function refreshRemoteKeys(machineId?: string): Promise<void> {
  const d = remoteCrypto.supported() ? await remoteCrypto.loadDevice() : null;
  useRemote.setState((st) => {
    const keyed = { ...st.keyed };
    const revoked = { ...st.revoked };
    const downgraded = { ...st.downgraded };
    if (machineId) { delete keyed[machineId]; delete revoked[machineId]; delete downgraded[machineId]; }
    return { dev: d?.id ?? null, devReady: true, keyed, revoked, downgraded };
  });
  loadRemoteHosts();
}

/** The person's own decision (never the plane's): forget the pair key for the
 *  machine, e.g. after it revoked this device. */
export async function forgetRemoteKey(machineId: string): Promise<void> {
  await remoteCrypto.forgetMachine(machineId);
  await refreshRemoteKeys(machineId);
}

/** Sign-out: no device, no keys (remoteCrypto.forgetAll), nothing shown. */
export function resetRemote(): void {
  pendingIds.clear();
  useRemote.setState({ hosts: null, dev: null, keyed: {}, revoked: {}, downgraded: {}, pending: {}, prompts: {}, opened: {} });
}

/** A topic as it reads: markup a client wraps around a paste
 *  ("<pasted_content …>…</pasted_content>") left out, its text kept. An older
 *  laptop still sends it in; a newer one leaves it out itself. */
export function untagged(topic: string): string {
  return topic.replace(/<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/g, " ")
    // a file named with Claude Code's `@`: its name, not the folder it was uploaded to
    .replace(/@"?[^"\s]*\/([^"/\s]+)"?/g, "$1").replace(/\s+/g, " ").trim();
}

// `viaSeal`: the frame came out of a sealed one, so its machine encrypts
function applyFrame(machineId: string, frame: RemoteFrame, viaSeal = false): void {
  switch (frame.type) {
    case "sessions": {
      const sessions = frame.sessions.map((x) => (x.topic ? { ...x, topic: untagged(x.topic) } : x));
      useRemote.setState((st) => {
        const list = st.hosts ?? [];
        const i = list.findIndex((h) => h.machine_id === machineId);
        if (i < 0) {
          return { hosts: [...list, { machine_id: machineId, host: machineId, online: true,
            last_seen: new Date().toISOString(), sessions,
            terminals: frame.terminals ?? [], ...(viaSeal ? { sealed: true } : {}) }] };
        }
        const next = [...list];
        // a frame from the host means it is up right now
        next[i] = { ...next[i], online: true, sessions,
          terminals: frame.terminals ?? next[i].terminals, ...(viaSeal ? { sealed: true } : {}) };
        return { hosts: next };
      });
      dropGonePrompts(machineId, frame.sessions);
      break;
    }
    case "prompt": {
      const { type: _, ...prompt } = frame;
      useRemote.setState((st) => ({ prompts: { ...st.prompts, [chatKey(machineId, prompt.session)]: prompt } }));
      break;
    }
    case "prompt_gone":
      useRemote.setState((st) => {
        const k = chatKey(machineId, frame.session);
        if (st.prompts[k]?.id !== frame.id) return {};
        const prompts = { ...st.prompts };
        delete prompts[k];
        return { prompts };
      });
      break;
    case "result":
      // a sealed result answers a sealed command sent from here, by its id
      if (viaSeal && !(typeof frame.id === "string" && pendingIds.delete(frame.id))) break;
      // a piece of a file: whoever sent it waits for this
      if (typeof frame.id === "string" && resultWaiters.has(frame.id)) {
        const w = resultWaiters.get(frame.id)!;
        resultWaiters.delete(frame.id);
        w(frame);
        break;
      }
      // a typed message's result is said on its bubble, not in a toast
      if (settleText(machineId, frame)) break;
      for (const f of frameListeners) f(machineId, frame);
      break;
    case "changes":
    case "act":
    case "folder_sessions":
      // the answer to a sealed command sent from here, by its id; nothing else
      if (!viaSeal || !(typeof frame.id === "string" && pendingIds.delete(frame.id))) break;
      for (const f of frameListeners) f(machineId, frame);
      break;
    case "chat":
    case "screen":
      for (const f of frameListeners) f(machineId, frame);
      break;
    case "devices": {
      // open metadata: who is paired, with what rights
      const known = useRemote.getState().hosts?.find((h) => h.machine_id === machineId);
      // the plane relays it in the clear: for a machine this browser holds a
      // key for, `sealed: false` is only shown, never taken
      const keyed = remoteCrypto.hasPairKey(machineId);
      if (keyed && frame.sealed === false) noteDowngrade(machineId);
      useRemote.setState((st) => {
        const list = st.hosts ?? [];
        const i = list.findIndex((h) => h.machine_id === machineId);
        if (i < 0) return {};
        const next = [...list];
        const sealed = keyed || (typeof frame.sealed === "boolean" ? frame.sealed : next[i].sealed);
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
    case "invite":
      // from a laptop this device is paired with; its machine may have answered already
      if (viaSeal) void remoteCrypto.keepInvite(frame.code).then((fresh) => { if (fresh) loadRemoteHosts(); }, () => {});
      break;
    case "seen":
      takeSeen(machineId, { [frame.session]: frame.finished });
      break;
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

/** The machine's session list names each session's open dialog: a card whose
 *  `prompt_gone` was missed (a feed reset, a phone asleep) goes too. */
function dropGonePrompts(machineId: string, sessions: RemoteSession[]): void {
  useRemote.setState((st) => {
    const prompts = { ...st.prompts };
    let changed = false;
    for (const [k, p] of Object.entries(st.prompts)) {
      if (!k.startsWith(`${machineId}/`)) continue;
      if (sessions.find((s) => s.id === p.session)?.prompt !== p.id) { delete prompts[k]; changed = true; }
    }
    return changed ? { prompts } : {};
  });
}

/** What the session's pane asks its person now, if anything. */
export function usePrompt(machineId: string, session: string | undefined): RemotePrompt | undefined {
  return useRemote((s) => (session ? s.prompts[chatKey(machineId, session)] : undefined));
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

  // ── E2E: pair keys per machine; a machine whose list no longer has this
  // device is shown so — the key is the person's to forget, not the plane's ──
  useEffect(() => {
    if (!enabled || !hosts || !remoteCrypto.supported()) return;
    let alive = true;
    void (async () => {
      const d = await remoteCrypto.loadDevice();
      for (const h of hosts) {
        const m = h.machine_id;
        let rec = d ? await remoteCrypto.loadMachine(m) : null;
        // set up with a command that names this device: no code to scan
        if (d && !rec && h.devices) rec = await remoteCrypto.acceptWelcome(m, h.devices).catch(() => null);
        if (!h.sealed && !rec) continue;
        let gone = false;
        if (rec && h.devices) {
          if (h.devices.some((x) => x.id === rec.deviceId)) {
            await remoteCrypto.confirmMachine(m);
          } else {
            gone = rec.confirmed || Date.now() - rec.created > REVOKE_GRACE_MS;
          }
        }
        if (alive) {
          useRemote.setState((st) => ({
            ...(st.keyed[m] === !!rec ? {} : { keyed: { ...st.keyed, [m]: !!rec } }),
            ...(!!st.revoked[m] === gone ? {} : { revoked: { ...st.revoked, [m]: gone } }),
          }));
        }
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
          // the page's frames are opened first (in order: the counter check
          // is per frame) and applied together after: one render for the
          // page, not one per frame — a phone back from sleep gets hundreds
          const opened: [string, RemoteFrame, boolean][] = [];
          for (const it of r.items) {
            if (it.frame.type !== "sealed") {
              // a machine that encrypts (or that this browser holds a key for)
              // shows only what came out of a sealed frame: the plane's clear
              // sessions/chat/screen/result for it would be its own words
              const keyedHere = await holdsKey(it.machine_id);
              if (signal.aborted) return;
              const sealedHere = keyedHere
                || !!useRemote.getState().hosts?.find((h) => h.machine_id === it.machine_id)?.sealed;
              if (!sealedHere || it.frame.type === "devices" || it.frame.type === "seen") opened.push([it.machine_id, it.frame, false]);
              continue;
            }
            if (!device || it.frame.to !== device) continue;
            let inner: unknown;
            try {
              inner = await remoteCrypto.open(it.machine_id, it.frame);
            } catch {
              continue;   // not ours, a replay, or did not authenticate: dropped
            }
            if (signal.aborted) return;
            const t = (inner as { type?: unknown } | null)?.type;
            if (typeof t === "string" && INNER_FRAMES.has(t)) opened.push([it.machine_id, inner as RemoteFrame, true]);
          }
          for (const [m, f, viaSeal] of opened) applyFrame(m, f, viaSeal);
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

/** Whether the agent asks its person something: a question or a permission. */
export function asksPerson(status: RemoteStatus): boolean {
  return status === "asks" || status === "permission";
}

export interface WaitingSession { machineId: string; host: string; session: RemoteSession }

/** Sessions on the person's machines that ask them something: a permission
 *  dialog first, then a question (a session that only finished its turn is
 *  not one). Sessions of a machine this browser cannot read (unpaired,
 *  revoked) are not known here. */
export function waitingSessions(hosts: RemoteHost[] | null, revoked: Record<string, boolean>): WaitingSession[] {
  const out: WaitingSession[] = [];
  for (const h of hosts ?? []) {
    if (revoked[h.machine_id]) continue;
    for (const s of h.sessions) {
      if (asksPerson(s.status)) {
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

// ── what finished since the person last looked ──────────────────────────────

// The plane keeps it for the person, not this browser: read on one device,
// read on all of them. The session's own `finished` (the laptop's clock, so a
// phone whose clock is off does not matter) as it was when its chat was open;
// the newest of two is the true one.

/** The session's chat is open here: what it finished so far is seen. */
export function markOpened(machineId: string, session: string, finished: string | undefined): void {
  if (!finished || !takeSeen(machineId, { [session]: finished })) return;
  // not taken (offline): said again with the next host list (loadRemoteHosts)
  api.remoteSeen(machineId, session, finished).catch(() => undefined);
}

/** Whether any of it was news here. */
function takeSeen(machineId: string, seen: Record<string, string>): boolean {
  const now = useRemote.getState().opened;
  const news = Object.entries(seen).filter(([s, at]) => at > (now[chatKey(machineId, s)] ?? ""))
    .map(([s, at]) => [chatKey(machineId, s), at]);
  if (news.length) useRemote.setState({ opened: { ...now, ...Object.fromEntries(news) } });
  return news.length > 0;
}

/** The plane's list, and to the plane what it has not heard from here. */
function syncSeen(h: RemoteHost): void {
  const seen = h.seen ?? {};
  takeSeen(h.machine_id, seen);
  const mine = `${h.machine_id}/`;
  for (const [k, at] of Object.entries(useRemote.getState().opened)) {
    const session = k.slice(mine.length);
    if (k.startsWith(mine) && at > (seen[session] ?? "")) {
      api.remoteSeen(h.machine_id, session, at).catch(() => undefined);
    }
  }
}

/** Sessions that finished a task since their chat was last opened on any of the
 *  person's devices (or never): to look at, nobody waits. Newest first. */
export function finishedSessions(hosts: RemoteHost[] | null, revoked: Record<string, boolean>,
  opened: Record<string, string>): WaitingSession[] {
  const out: WaitingSession[] = [];
  for (const h of hosts ?? []) {
    if (revoked[h.machine_id]) continue;
    for (const s of h.sessions) {
      if (s.status !== "done" || !s.finished) continue;
      const seen = opened[`${h.machine_id}/${s.id}`];
      if (seen && s.finished <= seen) continue;
      out.push({ machineId: h.machine_id, host: h.host || h.machine_id, session: s });
    }
  }
  return out.sort((a, b) => (b.session.finished ?? "").localeCompare(a.session.finished ?? ""));
}

export function useFinishedSessions(): WaitingSession[] {
  const hosts = useRemote((s) => s.hosts);
  const revoked = useRemote((s) => s.revoked);
  const opened = useRemote((s) => s.opened);
  return finishedSessions(hosts, revoked, opened);
}
