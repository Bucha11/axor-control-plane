// Sessions — watch and drive coding-agent sessions (Claude Code / Codex) that
// run in terminals on the owner's machines, through the plane's relay.
// Phase 1.0 prototype of docs/mobile-app-v0.2.md (§3, §8.3); the wire contract
// is docs/remote-sessions-protocol-v0.1.md (long-poll JSON, no SSE).
//
// Data flow: the host list comes from GET /v1/remote/hosts, an open session's
// history from GET …/sessions/{id}; after that one long-poll loop on
// /v1/remote/feed keeps both live. Input goes out as POST …/send commands; their
// outcome comes back in the feed as `result` frames.
//
// Machines with `sealed: true` encrypt end to end (docs/remote-sessions-e2e-v0.1.md):
// this browser pairs with one through the QR the laptop's own Sessions page
// shows (Pair a phone, components/PairPhone.tsx; #/sessions/pair?m=&k=&c=),
// then reads its frames from `sealed` feed items
// addressed to this device and sends every command sealed. History comes from the
// machine itself (`history`), the session list on `sync`; the plane sees neither.
// Machines with `sealed` false keep the plaintext path of protocol v0.1.
//
// UI strings are Russian: this feature's audience reads Russian.
import { workerState } from "../components/MachinePicker";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, Download, ChevronLeft, ChevronRight, FileText, Loader2, Lock, Paperclip, Pencil, Plus, Smartphone,
  Trash2, X,
  ShieldX, Activity, ArrowRight, Search, FileDiff, MessageSquare, SquareTerminal,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import {
  api, type Machine, type TreeNodeSpec, type TreeRecipe, type TreeSummary, RemoteAgent, RemoteEvent, RemoteHost, RemoteInnerCommand, RemotePairingStatus,
  RemoteDevice, RemoteFolderSession, RemoteFrame, RemoteKey, RemoteRights, RemoteSession, RemoteStatus,
} from "../api";
import { MODELS } from "../agentModels";
import * as remoteCrypto from "../remoteCrypto";
import { defaultDeviceLabel } from "../deviceLabel";
import { useDraft } from "../draft";
import { syncPushRemoteDevice } from "../push";
import {
  answers, asksPerson, type SentCommand, type PendingFile, type PendingText, PENDING_WINDOW_MS, UPLOAD_FILES, UPLOAD_MAX,
  dropPending, forgetRemoteKey,
  laptopFile, laptopImage, loadRemoteHosts, markOpened, onRemoteFrame, onRemoteReset, refreshRemoteKeys, sendRemote, sendText, untilThePlaneAnswers, useFinishedSessions, usePrompt, useRemote,
} from "../remoteStore";
import { currentRoute, navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { ProviderCosts, costWords, useSessionCosts } from "../components/Residency";
import SetupOnLaptop, { useOnPhone } from "../components/SetupOnLaptop";
import PairPhone, { LaptopElsewhere, WrongLaptop, useLaptopHere } from "../components/PairPhone";
import { AppHasOwnKeys, PairScanButton } from "../components/PairScanner";
import SessionChanges, { type ChangesRead } from "../components/SessionChanges";
import PromptCard from "../components/PromptCard";
import { localFor, reprobeLocal, selfPairLocal } from "../localDaemon";
import { errorWords } from "../refusal";
import { folderNameProblem, newFolderWhere } from "../newFolder";
import { type Account, accountFor, accountsOf, folderKey, knownFolders, sessionAccount } from "../accounts";
import { C, MONO, btn, btnPrimary, SANS } from "../theme";
import { swipeBack } from "../swipeBack";
import ControlTab, { BrakeOn, HoldButton } from "./ControlTab";
import { treeProgress } from "../treeLabels";
import { useHasTeam } from "../team";
import { MachineCommand } from "../components/MachineCommand";
import LaunchRules from "../components/LaunchRules";
import { TypePairCode } from "../components/PairByCode";
import type { PairLink } from "../remoteCryptoCore";
import ChatMarkdown, { CopyButton } from "../components/ChatMarkdown";
import { PausedBadge, SessionActivity, SessionMoreMenu, SessionPauseButton, isPaused, nodeOf, useNodes } from "../components/SessionPause";
import { needWords, useNeedsYou } from "../needsYou";
import { useScopes } from "../team";
import { machineName } from "../machineName";
import { AgentAvatar, Dot, Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { fromNodes, toSpec } from "../components/TreeBuilder";
import SharedWithMe, { useSharedWithMe } from "../components/SharedWithMe";
import SessionInfo from "../components/SessionInfo";
import Recipes from "../components/Recipes";

// ── helpers ──────────────────────────────────────────────────────────────────

export const STATUS: Record<RemoteStatus, { label: string; color: string }> = {
  working: { label: "working", color: C.steel },
  done: { label: "done", color: C.mut },
  asks: { label: "waits for you", color: C.amber },
  permission: { label: "asks for permission", color: C.red },
  ended: { label: "ended", color: C.dim },
  unknown: { label: "unknown", color: C.dim },
};

export const AGENT_LABEL: Record<RemoteAgent, string> = {
  "claude-code": "Claude Code", codex: "Codex", "qwen-code": "Qwen Code",
};
// what Axor holds a Qwen Code session to, and what it does not, in one line
export const QWEN_RULES = "Qwen Code: Axor rules are checked by its PreToolUse hooks (same as Claude Code). " +
  "Not covered: Qwen Code's own sandbox and approval modes; a session started in YOLO mode skips Qwen's prompts " +
  "but not Axor's rules.";

/** What a session really talks to: "DeepSeek · deepseek-flash" for Claude Code on
 *  another provider (axor-wrap's presets), else the agent ("Claude Code"). */
export function agentWords(s: Pick<RemoteSession, "agent" | "provider" | "model">): string {
  if (s.provider) return s.model ? `${s.provider} · ${s.model}` : s.provider;
  return AGENT_LABEL[s.agent] ?? s.agent;
}

/** How long an ended session stays in the main list; after that it is under
 *  "Ended — last 24 h" (the laptop keeps it a day, to resume it). */
const ENDED_LISTED_MS = 10 * 60 * 1000;

function endedLongAgo(s: RemoteSession, now = Date.now()): boolean {
  const at = s.updated ? new Date(s.updated).getTime() : NaN;
  return s.status === "ended" && !isNaN(at) && now - at > ENDED_LISTED_MS;
}

/** The last one active first: whatever its state, by when it last moved. */
function sortSessions(list: RemoteSession[]): RemoteSession[] {
  return [...list].sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
}

/** after the finger leaves, how long a flick may still glide */
const HELD_MS = 1200;


function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function sessionTitle(s: RemoteSession): string {
  return s.title || basename(s.cwd) || s.session_id;
}

/** "started 14:02 · active 3m ago": when, for two sessions in one folder. */
function sessionWhen(s: RemoteSession): string {
  const parts: string[] = [];
  const started = s.started ? new Date(s.started) : null;
  if (started && !isNaN(started.getTime())) {
    const time = started.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    const today = started.toDateString() === new Date().toDateString();
    parts.push(`started ${today ? "" : started.toLocaleDateString([], { month: "short", day: "numeric" }) + " "}${time}`);
  }
  const updated = s.updated ? new Date(s.updated).getTime() : NaN;
  if (!isNaN(updated)) {
    const sec = Math.max(0, (Date.now() - updated) / 1000);
    const ago = sec < 60 ? "just now" : sec < 3600 ? `${Math.floor(sec / 60)}m ago`
      : sec < 86400 ? `${Math.floor(sec / 3600)}h ago` : `${Math.floor(sec / 86400)}d ago`;
    parts.push(`${s.status === "ended" ? "ended" : "active"} ${ago}`);
  }
  return parts.join(" · ");
}

/** Append events not seen yet (by id), keeping arrival order. */
/** A reset's events: the transcript's tail, read again (a resume, the
 *  laptop's daemon restarted). Where the tail begins inside what is shown,
 *  what came before it stays — the tail is only the newest that fit in one
 *  frame; where it does not (the file was rewritten, or a gap), it replaces. */
function resetEvents(prev: RemoteEvent[], incoming: RemoteEvent[]): RemoteEvent[] {
  const at = incoming.length ? prev.findIndex((e) => e.id === incoming[0].id) : -1;
  return mergeEvents(at >= 0 ? prev.slice(0, at) : [], incoming);
}

function mergeEvents(prev: RemoteEvent[], incoming: RemoteEvent[]): RemoteEvent[] {
  if (!incoming.length) return prev;
  const seen = new Set(prev.map((e) => e.id));
  const add = incoming.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
  return add.length ? [...prev, ...add] : prev;
}

/** Whether a transcript's text is the message typed: trimmed, and the
 *  laptop cuts a long one (axor_wrap.remote.transcript MAX_TEXT) with "…". */
function sameText(said: string, typed: string): boolean {
  const a = said.trim();
  // a "!" command (Claude Code's bash mode): the laptop says it "! cmd",
  // however many spaces were typed after the "!"
  const bang = (t: string) => t.trim().replace(/^!\s*/, "! ");
  if (a.startsWith("!") && typed.trim().startsWith("!")) return bang(a) === bang(typed);
  return a === typed || (a.length >= 4000 && a.endsWith("…") && typed.startsWith(a.slice(0, -1)));
}

/** Which pending message each of the person's transcript events is: the
 *  first unmatched one with its text, sent within the window. */
function matchPending(pending: PendingText[], events: RemoteEvent[], now: number): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const p of pending) {
    if (now - p.at > PENDING_WINDOW_MS) continue;
    // with files, the laptop says what it typed (their paths after the text)
    const typed = p.files?.length ? p.typed : p.text;
    if (typed === undefined) continue;
    const e = events.find((x) => x.role === "user" && !taken.has(x.id) && !p.before.includes(x.id)
      && (sameText(x.text, typed) || (!!p.files?.length && madeImages(x, p.text)))
      && !(Date.parse(x.ts) < p.at - PENDING_WINDOW_MS));
    if (e) { taken.add(e.id); out.set(p.key, e.id); }
  }
  // one the laptop typed (it said so) whose words the transcript never shows
  // as typed — two sends in one, messages queued while the agent worked and
  // taken as one: once a later message of the person's is there, the agent
  // has read it. It stayed a "sent" bubble for good
  for (const p of pending) {
    if (out.has(p.key) || p.state !== "sent") continue;
    const later = events.some((x) => x.role === "user" && !p.before.includes(x.id)
      && Date.parse(x.ts) >= p.at - CLOCK_SKEW_MS);
    if (later) out.set(p.key, "");
  }
  return out;
}
// the phone's clock and the laptop's, apart
const CLOCK_SKEW_MS = 5_000;

// what the laptop types after a message's text: the files' paths, one a line
// (axor_wrap.remote.uploads.typed), all under its ~/.axor/uploads
const ATTACHED = "Attached files:\n";
const UPLOADED = /[\\/]\.axor[\\/]uploads[\\/]/;

/** Images sent from this device, by the name the laptop keeps them under
 *  (axor_wrap.remote.uploads.safe_name): the sent message shows them, not
 *  only their names. For as long as the app stays open. */
const sentImages = new Map<string, string>();
export function safeName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? "").replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^[._]+|[._]+$/g, "");
  return base || "file";
}

/** A pasted image has no name of its own ("image.png" every time): one that
 *  its message, and the laptop's folder, tell apart. */
function pastedName(f: File, i: number): string {
  const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "");
  const d = new Date();
  const at = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
  return `pasted-${at}${i ? `-${i + 1}` : ""}.${ext}`;
}

// Claude Code turns an image's path in a typed message into an image of its
// own: the transcript then says "[Image #2]" where the path was (the picture
// itself is the event after it), and no longer reads as what the laptop typed
const IMAGE_REF = /\[Image #\d+\]/g;

/** The text without Claude Code's "[Image #N]", and without the "Attached
 *  files:" header when no path is left under it. */
function dropImageRefs(text: string): string {
  if (text.search(IMAGE_REF) < 0) return text;
  const t = text.replace(IMAGE_REF, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return t.replace(/(?:^|\n+)Attached files:\n*$/, "").trim();
}

/** A sent message with files, as Claude Code wrote it down after making its
 *  images: "[Image #N]" in the text, or only the picture. */
function madeImages(e: RemoteEvent, text: string): boolean {
  if (e.image) return !text.trim();
  if (e.text.search(IMAGE_REF) < 0) return false;
  return splitAttached(dropImageRefs(e.text)).text.trim() === text.trim();
}

/** A message as the person typed it and the names of the files it carried. */
function splitAttached(text: string): { text: string; files: { name: string; path: string }[] } {
  const at = text.startsWith(ATTACHED) ? 0 : text.lastIndexOf(`\n\n${ATTACHED}`);
  if (at < 0) return { text, files: [] };
  const lines = text.slice(at === 0 ? ATTACHED.length : at + 2 + ATTACHED.length).split("\n")
    .map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !lines.every((l) => UPLOADED.test(l))) return { text, files: [] };
  return { text: text.slice(0, at), files: lines.map((l) => ({ name: l.split(/[\\/]/).pop() || l, path: l })) };
}

function sizeWords(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Files on a message: an image's thumbnail, else a file's icon; its name,
 *  and why it was refused. `remove`: a chip of the message being written. */
function AttachmentChips({ files, remove, testId, big = false }: {
  files: { name: string; size?: number; url?: string; error?: string }[];
  remove?: (i: number) => void; testId: string;
  /** a message's images at a size to see them */
  big?: boolean;
}) {
  return (
    <div className="flex flex-wrap" style={{ gap: 6 }}>
      {files.map((f, i) => big && f.url && !f.error ? (
        // a sent image is shown as itself, a tap opens it whole
        <a key={`${i}-${f.name}`} href={f.url} target="_blank" rel="noreferrer" data-testid={testId} title={f.name}
          style={{ display: "block", borderRadius: 10, overflow: "hidden", lineHeight: 0 }}>
          <img data-testid={`${testId}-image`} src={f.url} alt={f.name}
            style={{ maxWidth: 220, maxHeight: 260, objectFit: "cover", display: "block" }} />
        </a>
      ) : (
        <div key={`${i}-${f.name}`} data-testid={testId} title={f.error ? `${f.name}: ${f.error}` : f.name}
          style={{ display: "flex", alignItems: "center", gap: 6, maxWidth: 240, minWidth: 0,
            background: C.bg, border: `1px solid ${f.error ? C.red : C.line}`, borderRadius: 10, padding: "4px 6px",
            fontFamily: SANS, fontSize: 13, color: C.text }}>
          {f.url
            ? <img src={f.url} alt="" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 6, flex: "none" }} />
            : <FileText size={18} style={{ flex: "none", color: C.mut }} />}
          <div style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
            {f.error
              ? <span data-testid={`${testId}-error`} style={{ color: C.red, whiteSpace: "normal" }}>{f.error}</span>
              : f.size !== undefined && <span style={{ color: C.dim }}>{sizeWords(f.size)}</span>}
          </div>
          {remove && (
            <button onClick={() => remove(i)} aria-label={`Remove ${f.name}`} title="Remove"
              style={{ background: "none", border: "none", padding: 2, cursor: "pointer", color: C.mut, flex: "none",
                display: "flex" }}>
              <X size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function errText(e: unknown): string {
  return errorWords((e as Error | null)?.message ?? "the request failed");
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return on;
}

/** The part of a phone's screen the keyboard leaves (`visualViewport`): an
 *  open session fits it, rather than iOS moving the page up under it. With
 *  the keyboard gone, the page iOS moved goes back: left moved, a swipe on the
 *  chat scrolled the page under it and the chat seemed stuck. iOS moves it
 *  sideways too, and the page under a session can't be swiped back: the
 *  session follows that as well, or it sat cut off on the left. */
type Area = { height: number; width: number; top: number; left: number };
function useVisibleArea(on: boolean): Area | null {
  const [area, setArea] = useState<Area | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!on || !vv) return;
    const fit = () => {
      setArea({ height: vv.height, width: vv.width, top: vv.offsetTop, left: vv.offsetLeft });
      if (vv.height >= window.innerHeight - 1 && (window.scrollY !== 0 || window.scrollX !== 0
        || vv.offsetTop !== 0 || vv.offsetLeft !== 0)) window.scrollTo(0, 0);
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
      setArea(null);
    };
  }, [on]);
  return area;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

const BACKOFF = [1000, 2000, 5000];

/** Sends one command; to a sealed machine it goes sealed. `quiet`: no toast. */
type SendFn = (machineId: string, cmd: RemoteInnerCommand, quiet?: boolean, patient?: boolean) => Promise<SentCommand | false>;

/** What this browser may do on a machine. */
type Access =
  | { kind: "plain" }                 // the machine does not encrypt (protocol v0.1)
  | { kind: "loading" }               // the stored pair key is still being read
  | { kind: "unpaired" }
  | { kind: "revoked" }
  | { kind: "paired"; deviceId: string; rights: RemoteRights; allowSpawn: boolean };

// a computer that is not the laptop: the laptop's own browser pairs itself
// there with one click (Unpaired), or pairs a phone
const NOT_PAIRED = "this browser is not paired with the machine — open this page on the laptop itself";
// Windows: connecting the laptop put claude / codex behind the shim, so any
// terminal will do (WezTerm too)
const START_WINDOWS = "start one with New session, or run claude (or codex) on the laptop";
// a phone has no terminal: the laptop's Sessions page pairs it
const NOT_PAIRED_PHONE = "this device is not paired with the machine — on the laptop open Sessions → Pair a phone, then scan its code from here";
const REVOKED = "the laptop no longer lists this device — if its access was revoked there, pair again";
const DOWNGRADED = "the plane says the machine does not encrypt; this device holds its key and encrypts as before. "
  + "If encryption was turned off on the laptop, forget the key";
// rights only go down from here (the laptop takes nothing else); pairing
// again is what gives a device full rights
const VIEW_ONLY = "view only — this device may watch, not type. Pair it again for full rights";
const NO_SPAWN = "this device may not start new sessions here. Pair it again for full rights";

function accessOf(h: RemoteHost | undefined, dev: string | null, keyed: Record<string, boolean>,
  revoked: Record<string, boolean>): Access {
  // a team runner knows this browser by itself, in a few seconds
  if (h?.runner && (!keyed[h.machine_id] || !dev)) return { kind: remoteCrypto.supported() ? "loading" : "unpaired" };
  // a machine this browser holds a key for is sealed here, whatever the plane says
  if (!h || (!h.sealed && !keyed[h.machine_id])) return { kind: "plain" };
  const m = h.machine_id;
  if (revoked[m]) return { kind: "revoked" };
  if (!remoteCrypto.supported()) return { kind: "unpaired" };
  if (keyed[m] === undefined) return { kind: "loading" };
  if (!keyed[m] || !dev) return { kind: "unpaired" };
  const me = h.devices?.find((d) => d.id === dev);
  // until the machine reports this device, it has what pairing gives: everything
  return { kind: "paired", deviceId: dev, rights: me?.rights ?? "control", allowSpawn: me ? !!me.allow_spawn : true };
}

/** The devices paired with a machine, each a step down away: watch only, or
 *  gone. Sent sealed; the laptop takes a `rights` command only when it lowers. */
function HostDevices({ machineId, devices, me, send }: {
  machineId: string; devices: RemoteDevice[]; me: string; send: SendFn;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<{ id: string; to: "view" | "none" } | null>(null);
  const [sent, setSent] = useState<Record<string, "view" | "none">>({});
  const [sending, setSending] = useState(false);
  const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 };
  const lower = async (d: RemoteDevice, to: "view" | "none") => {
    setSending(true);
    const ok = await send(machineId, { type: "rights", device: d.id, rights: to, allow_spawn: false });
    setSending(false);
    setAsking(null);
    if (ok) setSent((m) => ({ ...m, [d.id]: to }));
  };
  return (
    <div data-testid="host-devices" style={{ paddingLeft: 15, marginBottom: 6 }}>
      <button onClick={() => setOpen(!open)} data-testid="host-devices-toggle"
        style={{ ...small, background: "none", border: "none", padding: 0, cursor: "pointer" }}>
        {open ? "▾" : "▸"} paired devices ({devices.length})
      </button>
      {open && devices.map((d) => {
        const name = d.label || d.id;
        const ask = asking?.id === d.id ? asking.to : null;
        return (
          <div key={d.id} data-testid={`host-device-${d.id}`} className="flex items-center gap-2 flex-wrap"
            style={{ ...small, marginTop: 4 }}>
            <span style={{ color: C.text, overflowWrap: "anywhere" }}>{name}{d.id === me ? " (this device)" : ""}</span>
            <span>{d.rights === "control" ? (d.allow_spawn ? "control + start" : "control") : "view"}</span>
            {sent[d.id] ? (
              <span style={{ color: C.green }}>
                {sent[d.id] === "view" ? "set to view only" : "removed"} — the laptop applies it
              </span>
            ) : ask ? (
              <span data-testid={`host-device-confirm-${d.id}`} className="flex items-center gap-2 flex-wrap">
                <span style={{ color: C.amber }}>
                  {ask === "view"
                    ? `${name} will only watch: no typing, no new sessions.`
                    : `${name} will no longer see or steer this machine.`}
                </span>
                <button data-testid={`host-device-yes-${d.id}`} onClick={() => void lower(d, ask)} disabled={sending}
                  style={btn({ padding: "1px 8px", fontSize: 12, color: C.red, borderColor: C.red })}>
                  {sending && <Loader2 size={11} className="animate-spin" />}
                  {ask === "view" ? "view only" : "remove"}
                </button>
                <button onClick={() => setAsking(null)} style={btn({ padding: "1px 8px", fontSize: 12 })}>cancel</button>
              </span>
            ) : (
              <>
                {d.rights === "control" && (
                  <button data-testid={`host-device-view-${d.id}`} onClick={() => setAsking({ id: d.id, to: "view" })}
                    style={btn({ padding: "1px 8px", fontSize: 12 })}>view only</button>
                )}
                <button data-testid={`host-device-remove-${d.id}`} onClick={() => setAsking({ id: d.id, to: "none" })}
                  style={btn({ padding: "1px 8px", fontSize: 12 })}>remove this device</button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Why this browser sees nothing of a sealed machine — and, on that laptop
 *  itself, the one click that pairs it: the laptop's Axor learns this
 *  browser's key and hands back its own, both over loopback (localDaemon.ts). */
function Unpaired({ machineId, testId, style }: { machineId: string; testId: string; style: React.CSSProperties }) {
  const phone = useOnPhone();
  const { local } = useLaptopHere(!phone);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // this machine's own Axor, on whichever port it answers (Windows and WSL each run one)
  const mineHere = phone ? undefined : localFor(local, machineId);
  const here = !!mineHere;
  const pair = async () => {
    if (!mineHere || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (!remoteCrypto.supported()) throw new Error("this browser cannot keep keys (no IndexedDB or WebCrypto)");
      const d = await remoteCrypto.ensureDevice();
      const got = await selfPairLocal(mineHere.base, {
        device_id: d.id, device_pub: d.pub, label: defaultDeviceLabel().slice(0, PAIR_LABEL_MAX) });
      if (got.machine_id !== machineId) throw new Error("the laptop answered for another machine");
      await remoteCrypto.derivePairKey(got.host_pub, machineId);
      await refreshRemoteKeys(machineId);
      void syncPushRemoteDevice();
      void reprobeLocal();
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid={testId} style={style}>
      {phone ? (
        <div className="flex items-center gap-2 flex-wrap">
          <span>{NOT_PAIRED_PHONE}</span>
          <PairScanButton testId={`${testId}-scan`} />
        </div>
      ) : !here ? NOT_PAIRED : (
        <div className="flex items-center gap-2 flex-wrap">
          <span>This browser is on this laptop but cannot see its sessions yet.</span>
          <button data-testid="use-this-browser" disabled={busy} onClick={() => void pair()}
            style={btn({ color: C.text, borderColor: C.steel, padding: "4px 12px" })}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : null} Use this browser
          </button>
        </div>
      )}
      {problem && <div role="alert" style={{ color: C.red, marginTop: 4 }}>The laptop did not pair this browser: {problem}</div>}
    </div>
  );
}

/** Whether the phone's header offers "Scan the laptop's code": with no
 *  machine yet, or one that no longer lists this device — never when every
 *  machine is paired here, and not twice when an unpaired one shows its own. */
function needsScan(hosts: RemoteHost[] | null, error: unknown, access: (h: RemoteHost) => Access): boolean {
  if (hosts == null) return error != null;
  const kinds = hosts.map((h) => access(h).kind);
  return !kinds.includes("unpaired") && (kinds.length === 0 || kinds.includes("revoked"));
}

/** Forget the pair key: the person's call, never the plane's. */
function ForgetKey({ machineId }: { machineId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button data-testid="forget-key" disabled={busy} style={btn({ padding: "2px 9px", fontSize: 12, marginLeft: 8 })}
      onClick={() => { setBusy(true); void forgetRemoteKey(machineId).finally(() => setBusy(false)); }}>
      forget key
    </button>
  );
}

const RUNNER_JOINING = "connecting this device to the runner — a few seconds. If it stays here, "
  + "update axor-wrap on the runner";

/** Why spawning on the machine is not allowed, or null. */
function spawnBlocked(a: Access, phone = false): string | null {
  switch (a.kind) {
    case "plain": return null;
    case "loading": return "checking this device's key…";
    case "unpaired": return phone ? NOT_PAIRED_PHONE : NOT_PAIRED;
    case "revoked": return REVOKED;
    case "paired": return a.rights !== "control" ? VIEW_ONLY : !a.allowSpawn ? NO_SPAWN : null;
  }
}

/** How long to wait for the machine's answer to `history`. */
const HISTORY_WAIT_MS = 20000;
// the open chat kept on the phone: written at most this often (and on leaving it)
const CHAT_SAVE_EVERY_MS = 15_000;
/** How many chat items (a message, or a run of tool calls) a chat opens with;
 *  "Show earlier" adds as many again. A long chat drawn whole froze a phone. */
export const CHAT_SHOWN = 40;

/** Asking for a shown chat's newer part: "updating" while it is asked,
 *  "failed" (with why) when the answer did not come. */
type Refresh = { kind: "idle" } | { kind: "updating" } | { kind: "failed"; error: unknown };

const label: React.CSSProperties = {
  fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em",
};

const field: React.CSSProperties = {
  width: "100%", background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 10, color: C.text,
  fontFamily: SANS, fontSize: 14, padding: "8px 10px", outline: "none",
};

/** a tab of the session's screen, underlined when on */
function tab(on: boolean): React.CSSProperties {
  return { display: "inline-flex", alignItems: "center", gap: 6, background: "none", border: "none",
    borderBottom: `2px solid ${on ? "var(--axor-primary)" : "transparent"}`,
    marginBottom: -1, padding: "8px 0 10px", minHeight: 44, cursor: "pointer", fontFamily: SANS, fontSize: 14,
    fontWeight: on ? 600 : 500, color: on ? C.text : C.mut, whiteSpace: "nowrap" };
}

/** a filter pill, as the design kit draws them: the one on is filled */
function chip(on: boolean, color?: string): React.CSSProperties {
  return {
    background: on ? "var(--axor-primary)" : C.panel, border: `1px solid ${on ? color ?? "var(--axor-primary)" : C.line}`,
    color: on ? "var(--axor-on-primary)" : C.text, borderRadius: 999, padding: "6px 14px", fontFamily: SANS, fontSize: 14,
    fontWeight: on ? 600 : 500, cursor: "pointer", whiteSpace: "nowrap", minHeight: 36,
  };
}

/** All · My work · Shared · Team: whose sessions, as one row of pills. Team is
 *  the team's coding sessions and runs (its own page). */
function ScopePills({ on, pick, shared, team }: {
  on: "all" | "mine" | "shared" | "team"; pick?: (k: "all" | "mine" | "shared") => void; shared: boolean; team: boolean;
}) {
  const go = (k: "all" | "mine" | "shared") => (pick ? pick(k) : navigate("sessions", k === "all" ? undefined : { scope: k }));
  const keys = ([["all", "All"], ["mine", "My work"], ["shared", "Shared"]] as const).filter(([k]) => k !== "shared" || shared);
  return (
    <div className="flex gap-2 mb-3 scroll-x" role="group" aria-label="whose sessions" data-testid="sessions-scope"
      style={{ overflowX: "auto", paddingBottom: 2 }}>
      {keys.map(([k, label]) => (
        <button key={k} data-testid={`sessions-scope-${k}`} onClick={() => go(k)} aria-pressed={on === k}
          style={chip(on === k)}>{label}</button>
      ))}
      {team && (
        <button data-testid="sessions-team" aria-pressed={on === "team"} onClick={() => navigate("sessions/team")}
          style={chip(on === "team")}>Team</button>
      )}
    </div>
  );
}

/** The page's title as drawn: the name, and what is on it under it. */
function SessionsTitle({ children }: { children?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2" style={{ flexWrap: "wrap", marginBottom: 14 }}>
      <div style={{ minWidth: 0 }}>
        <h1 style={{ fontSize: 28, lineHeight: "34px", fontWeight: 650, letterSpacing: "-0.01em", margin: 0 }}>Sessions</h1>
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 2 }}>Your sessions, shared sessions and runs.</div>
      </div>
      <div className="flex items-center gap-2" style={{ flexWrap: "wrap" }}>{children}</div>
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────

interface Toast { id: number; text: string }

/** `machine` + `session` (from #/sessions/<machine>/<session>) open a session;
 *  `machine === "new"` with no session opens the new-session form;
 *  `machine === "tree-new"` (an old address) lands on the new-session form;
 *  `machine === "pair-phone"` with no session shows the laptop's QR (Pair a phone);
 *  `machine === "pair"` with no session is the phone's side (the QR scanned);
 *  `machine === "pair-code"`, the same with the laptop's code typed. */
export default function Sessions({ machine, session, query }: {
  machine?: string; session?: string; query?: Record<string, string>;
}) {
  if (machine === "pair" && !session) return <PairScreen query={query ?? {}} />;
  if (machine === "team" && !session) return <TeamSessions />;
  if (machine === "pair-code" && !session) return <PairCodeRoute />;
  return <SessionsPage machine={machine} session={session} from={query?.from} runner={query?.runner} />;
}

function TeamSessions() {
  const shared = useSharedWithMe(true);
  return (
    <div data-testid="sessions-team">
      <SessionsTitle>
        <button data-testid="sessions-new" aria-label="New session" onClick={() => navigate("sessions/new")}
          style={btnPrimary({ padding: "6px 16px", fontSize: 14, whiteSpace: "nowrap" })}>
          <Plus size={16} /> New<span className="hide-narrow"> session</span>
        </button>
      </SessionsTitle>
      <div data-testid="sessions-mine-team"><ScopePills on="team" shared={shared.length > 0} team /></div>
      <ControlTab only="coding" />
    </div>
  );
}

/** #/sessions/pair-code: the laptop's code typed, then the same pairing as
 *  from its QR — the link kept in this page, not put in the address. */
function PairCodeRoute() {
  const [link, setLink] = useState<PairLink | null>(null);
  return link ? <PairScreen query={{ m: link.m, k: link.k, c: link.c }} /> : <TypePairCode onFound={setLink} />;
}

/** ``from``: "inbox" when the session was opened from the Inbox — back leads there. */
function SessionsPage({ machine, session, from, runner }: { machine?: string; session?: string; from?: string; runner?: string }) {
  const narrow = useMedia("(max-width: 767px)");
  // the host-level picture (machines, E2E keys, the feed) is the app's: one
  // loop in remoteStore.ts, mounted in App.tsx, runs whichever tab is open
  const hosts = useRemote((s) => s.hosts);
  const hostsError = useRemote((s) => s.hostsError);
  const feedDown = useRemote((s) => s.feedDown);
  // E2E: this browser's device id, which sealed machines it holds a pair key
  // for, and which revoked it while the app was open
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  const [events, setEvents] = useState<RemoteEvent[]>([]);
  const [screen, setScreen] = useState<string | null>(null);
  const [detailSession, setDetailSession] = useState<RemoteSession | null>(null);
  const [detailState, setDetailState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [detailError, setDetailError] = useState<unknown>(null);
  const [refresh, setRefresh] = useState<Refresh>({ kind: "idle" });
  const [reloadTick, setReloadTick] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const hostsRef = useRef<RemoteHost[] | null>(null);
  hostsRef.current = hosts;
  // "<machine>/<session>" while a sealed machine's answer to `history` is awaited
  const historyWait = useRef<string | null>(null);
  // the id of that `history` command, once sent: its answer names it; chat
  // frames of the session that come before it are held, then applied after it
  const historyId = useRef<string | null>(null);
  const heldChat = useRef<Extract<RemoteFrame, { type: "chat" }>[]>([]);
  // the open sealed session's cursor ("<machine>/<session>" it belongs to):
  // what its cached chat reaches, for the next `history` to ask what came after
  const chatCursor = useRef<{ key: string; cursor: string | null }>({ key: "", cursor: null });
  // ...and as state, set with the events it goes with: what is cached is the two at once
  const [cursor, setCursor] = useState<string | null>(null);
  const feedUp = useRemote((s) => s.syncEpoch > 0);

  // a tree run is started from New session, by its recipe: the old address
  // of a form of its own (it asked the same task, recipe and folder) lands there
  const isNew = (machine === "new" || machine === "tree-new") && !session;
  useEffect(() => {
    if (machine === "tree-new" && !session) window.location.replace("#/sessions/new");
  }, [machine, session]);
  const isPairPhone = machine === "pair-phone" && !session;
  const isRecipes = machine === "recipes" && !session;
  // #/sessions/<machine>: that machine — where "went quiet" lands
  const machineOnly = machine && !session && !isNew && !isPairPhone && !isRecipes ? machine : null;
  const openKey = machine && session ? { machine, session } : null;
  // the frame listener reads the open session through a ref: it outlives renders
  const openRef = useRef(openKey);
  openRef.current = openKey;

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 8000);
  }, []);

  const send: SendFn = useCallback(async (machineId, cmd, quiet = false, patient = false) => {
    try {
      // patient: through a plane that restarts (a deploy), as a typed message goes
      return await (patient ? untilThePlaneAnswers(() => sendRemote(machineId, cmd)) : sendRemote(machineId, cmd));
    } catch (e) {
      if (!quiet) toast(errText(e));
      return false;
    }
  }, [toast]);

  const loadHosts = loadRemoteHosts;
  // opening the tab reads the list afresh, as it did when the tab held it
  useEffect(() => { loadRemoteHosts(); }, []);

  // ── the open session's history ────────────────────────────────────────────
  // a different session (or none) starts from nothing
  useEffect(() => {
    setEvents([]); setScreen(null); setDetailSession(null); setDetailState("idle"); setDetailError(null);
    setRefresh({ kind: "idle" });
    setCursor(null); chatCursor.current = { key: "", cursor: null };
  }, [machine, session]);
  // whether the open session's machine encrypts: undefined until the host list
  // says (with no list at all, the plaintext path as before)
  const openSealed = !machine ? undefined
    : hosts == null ? (hostsError != null ? false : undefined)
    : !!hosts.find((h) => h.machine_id === machine)?.sealed;
  const openKeyed = machine ? keyed[machine] : undefined;
  const openRevoked = machine ? !!revoked[machine] : false;
  // a chat frame of the open session: a reset replaces, others add; the cursor
  // is the last frame's (one sealed earlier may be behind: asked again, merged)
  const applyChat = useCallback((key: string, frame: Extract<RemoteFrame, { type: "chat" }>) => {
    setEvents((prev) => (frame.reset ? resetEvents(prev, frame.events) : mergeEvents(prev, frame.events)));
    if (chatCursor.current.key === key && frame.cursor !== undefined) {
      chatCursor.current.cursor = frame.cursor;
      setCursor(frame.cursor);
    }
  }, []);
  const flushHeld = useCallback(() => {
    const held = heldChat.current;
    heldChat.current = [];
    for (const f of held) applyChat(chatCursor.current.key, f);
  }, [applyChat]);
  // (re)load the history: on open, and on a feed reset or a retry
  useEffect(() => {
    if (!machine || !session || openSealed === undefined) return;
    if (openSealed) {
      // a sealed machine: show the chat cached here at once, then ask it (the
      // plane has nothing) for what came after the cache's cursor; the answer
      // arrives in the feed as a `chat` frame naming the command
      if (!openKeyed || openRevoked) { setDetailState("idle"); setRefresh({ kind: "idle" }); return; }
      const want = `${machine}/${session}`;
      if (chatCursor.current.key !== want) chatCursor.current = { key: want, cursor: null };
      // from here until the answer, the session's chat frames are held: what
      // shows is the cache, then the answer, then they — with no gap between
      historyWait.current = want;
      historyId.current = null;
      heldChat.current = [];
      let live = true;
      let t: ReturnType<typeof setTimeout> | undefined;
      void (async () => {
        const cached = await remoteCrypto.loadChat<RemoteEvent, RemoteSession>(machine, session);
        if (!live) return;
        if (cached?.events.length) {
          setEvents((prev) => mergeEvents(cached.events, prev));
          if (!chatCursor.current.cursor) {
            chatCursor.current.cursor = cached.cursor;
            setCursor(cached.cursor);
          }
          // shown before the machine lists its sessions again (a cold start)
          setDetailSession((d) => d ?? cached.session);
          setDetailState("ready");
        } else if (!chatCursor.current.cursor) {
          setDetailState("loading");
        }
        setDetailError(null);
        // what shows is being brought up to date (once the feed is up, it is asked)
        setRefresh({ kind: "updating" });
        // asked once the feed is up: an answer posted before its first
        // request would be skipped (the feed starts at "now")
        if (!feedUp) return;
        const after = chatCursor.current.cursor;
        const sent = await send(machine, { type: "history", session, ...(after ? { after } : {}) }, true);
        if (!live || historyWait.current !== want) return;
        if (!sent) {
          historyWait.current = null;
          flushHeld();
          if (after) {            // the cached chat stays, said not updated
            setRefresh({ kind: "failed", error: new Error("could not ask the machine") });
            return;
          }
          setRefresh({ kind: "idle" });
          setDetailError(new Error("could not ask the machine for the history"));
          setDetailState("error");
          return;
        }
        historyId.current = sent.id ?? null;
        t = setTimeout(() => {
          if (!live || historyWait.current !== want) return;
          historyWait.current = null;
          flushHeld();
          const h = hostsRef.current?.find((x) => x.machine_id === machine);
          const why = new Error(h && !h.online ? "the machine is offline" : "the machine sent no history");
          if (after) {            // the cached chat stays, said not updated
            setRefresh({ kind: "failed", error: why });
            return;
          }
          setRefresh({ kind: "idle" });
          const s = h?.sessions.find((x) => x.id === session);
          // a session of an unrecognised profile has no chat to send
          if (s && !s.profile) { setDetailState("ready"); return; }
          setDetailError(why);
          setDetailState("error");
        }, HISTORY_WAIT_MS);
      })();
      return () => {
        live = false;
        if (t) clearTimeout(t);
        // held frames are dropped: the next `history` asks after the cursor they did not move
        if (historyWait.current === want) { historyWait.current = null; heldChat.current = []; }
      };
    }
    let live = true;
    setDetailState("loading");
    setRefresh({ kind: "updating" });
    api.remoteSession(machine, session)
      .then((d) => {
        if (!live) return;
        // frames that arrived while the history loaded are kept after it
        setEvents((prev) => mergeEvents(d.events, prev));
        setScreen((s) => d.screen ?? s);
        setDetailSession(d.session);
        setDetailState("ready");
        setDetailError(null);
        setRefresh({ kind: "idle" });
      })
      .catch((e) => {
        if (!live) return;
        setRefresh({ kind: "idle" });
        setDetailError(e);
        setDetailState("error");
      });
    return () => { live = false; };
  }, [machine, session, reloadTick, openSealed, openKeyed, openRevoked, feedUp, send, flushHeld]);

  // ── live updates for the open session, from the app's feed ────────────────
  useEffect(() => onRemoteFrame((machineId, frame) => {
    const open = openRef.current;
    switch (frame.type) {
      case "chat":
        if (open && open.machine === machineId && open.session === frame.session) {
          const key = `${machineId}/${frame.session}`;
          if (historyWait.current === key) {
            if (!historyId.current || frame.id !== historyId.current) {
              heldChat.current.push(frame);       // after the answer, in order
              break;
            }
            historyWait.current = null;
            applyChat(key, frame);
            flushHeld();
            setDetailState("ready");
            setDetailError(null);
            setRefresh({ kind: "idle" });
          } else {
            applyChat(key, frame);
          }
        }
        break;
      case "screen":
        if (open && open.machine === machineId && open.session === frame.session) setScreen(frame.text);
        break;
      case "result":
        if (!frame.ok) toast(`command #${frame.ref} failed: ${frame.error || "error on the machine"}`);
        break;
    }
  }), [toast, applyChat, flushHeld]);
  // the open sealed session's chat, kept on this device with its cursor
  const openListed = openKey ? hosts?.find((h) => h.machine_id === openKey.machine)
    ?.sessions.find((x) => x.id === openKey.session) : undefined;
  // Written at most every CHAT_SAVE_EVERY_MS, and when the chat is left or the
  // app hidden: a phone's store copies the whole chat on each write, and a
  // write per laptop round froze the open chat now and then.
  const toSave = useRef<{ machine: string; session: string; chat: remoteCrypto.CachedChat<RemoteEvent, unknown> } | null>(null);
  const saveTimer = useRef<{ t: ReturnType<typeof setTimeout> | null; at: number }>({ t: null, at: 0 });
  const saveNow = useCallback(() => {
    const s = saveTimer.current;
    if (s.t) clearTimeout(s.t);
    s.t = null;
    const w = toSave.current;
    toSave.current = null;
    if (!w) return;
    s.at = Date.now();
    void remoteCrypto.saveChat(w.machine, w.session, w.chat);
  }, []);
  useEffect(() => {
    if (!machine || !session || !cursor || !events.length
      || chatCursor.current.key !== `${machine}/${session}`) return;
    toSave.current = { machine, session, chat: { events, cursor, session: openListed ?? detailSession } };
    const s = saveTimer.current;
    if (!s.t) s.t = setTimeout(saveNow, Math.max(300, s.at + CHAT_SAVE_EVERY_MS - Date.now()));
  }, [machine, session, events, cursor, openListed, detailSession, saveNow]);
  useEffect(() => saveNow, [machine, session, saveNow]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === "hidden") saveNow(); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, [saveNow]);
  // we fell behind the relay's buffer: reread the open session
  useEffect(() => onRemoteReset(() => setReloadTick((t) => t + 1)), []);

  // ── derived ───────────────────────────────────────────────────────────────
  const openHost = openKey ? hosts?.find((h) => h.machine_id === openKey.machine) : undefined;
  const openSession = (openKey && openHost?.sessions.find((s) => s.id === openKey.session)) || detailSession;

  const access = useCallback((h: RemoteHost | undefined) => accessOf(h, dev, keyed, revoked), [dev, keyed, revoked]);
  const openAccess: Access = openKey
    ? accessOf(openHost, dev, keyed, revoked)
    : { kind: "plain" };

  // ── layout ────────────────────────────────────────────────────────────────
  const list = (
    <SessionList hosts={hosts} error={hostsError} retry={loadHosts} openKey={openKey}
      feedDown={feedDown} access={access} send={send} head={narrow} />
  );
  // the machines are not known yet: "no machine" would be said too soon
  const hostsLoading = hosts == null && hostsError == null;
  const right = (isNew || machineOnly) && hostsLoading ? (
    <Waiting words="looking for your machines…" testId="sessions-hosts-loading" />
  ) : isNew ? (
    <NewSession hosts={hosts ?? []} send={send} access={access} runner={runner} />
  ) : isPairPhone ? (
    <PairPhone />
  ) : isRecipes ? (
    <div className="axor-scroll" style={{ overflowY: "auto", minHeight: 0 }}>
      <Recipes back={!narrow} />
    </div>
  ) : machineOnly ? (
    <MachinePane machineId={machineOnly} hosts={hosts ?? []} />
  ) : openKey ? (
    <SessionView key={`${openKey.machine}/${openKey.session}`} machineId={openKey.machine} openId={openKey.session}
      host={openHost} session={openSession ?? null} events={events} screen={screen}
      state={detailState} error={detailError} refresh={refresh} retry={() => setReloadTick((t) => t + 1)}
      send={send} narrow={narrow} access={openAccess}
      onBack={narrow ? () => navigate(from === "inbox" ? "inbox" : "sessions") : undefined} />
  ) : null;
  // the open session's header has its own way back (SessionView): not a second one
  const backInHeader = !!openKey && !isNew && !isPairPhone && !isRecipes && !machineOnly && !!openSession
    && openAccess.kind !== "unpaired" && openAccess.kind !== "revoked";

  const paneHeight = "calc(100vh - 230px)";
  const area = useVisibleArea(narrow && !!right);
  const keyboardUp = !!area && area.height < window.innerHeight - 120;

  return (
    <div data-testid="sessions" style={{ maxWidth: 1800, margin: "0 auto", position: "relative" }}>
      {narrow ? (
        right ? (
          // a phone: the open session takes the whole screen, like an app —
          // under the site's header the composer fell below the fold
          <div data-testid="sessions-fullscreen" className="push-in" style={{ position: "fixed",
            ...(area ? { left: area.left, width: area.width } : { left: 0, right: 0 }), top: area?.top ?? 0, zIndex: 50, background: C.bg, height: area ? area.height : "100dvh",
            display: "flex", flexDirection: "column",
            // the keyboard up, the screen's rounded bottom is under it: no room kept
            // for it, or the composer sat a thumb above the keyboard
            padding: `calc(12px + env(safe-area-inset-top)) 12px ${keyboardUp ? "6px"
              : "calc(12px + env(safe-area-inset-bottom))"}` }}
            {...(!backInHeader ? swipeBack(() => navigate(isRecipes ? "sessions/new" : "sessions")) : {})}>
            {!backInHeader && (
              <button onClick={() => navigate(isRecipes ? "sessions/new" : "sessions")} data-testid="sessions-back"
                style={{ alignSelf: "flex-start", marginBottom: 12, display: "flex", alignItems: "center", gap: 4,
                  background: "none", border: "none", padding: "4px 0", cursor: "pointer", fontFamily: SANS,
                  fontSize: 15, color: C.mut }}>
                <ChevronLeft size={20} /> {isRecipes ? "New session" : "Sessions"}
              </button>
            )}
            <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{right}</div>
          </div>
        ) : list
      ) : (
        <>
        <SessionsHead />
        <div style={{ display: "flex", gap: 16, height: paneHeight, minHeight: 480 }}>
          <div className="axor-scroll sessions-col" style={{ width: 320, flexShrink: 0, overflowY: "auto", paddingRight: 4 }}>
            {list}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column",
            border: `1px solid ${C.line}`, borderRadius: 12, background: C.panel2, padding: 12 }}>
            {right ?? (
              <div style={{ margin: "auto", fontFamily: SANS, fontSize: 14, color: C.dim, textAlign: "center" }}>
                pick a session on the left or start a new one
              </div>
            )}
          </div>
        </div>
        </>
      )}
      {toasts.length > 0 && (
        <div role="alert" className="fade-in" style={{ position: "fixed", left: "50%", transform: "translateX(-50%)",
          // on a phone's list the bottom tab bar is there: above it
          bottom: narrow && !right ? "calc(74px + env(safe-area-inset-bottom))" : 16,
          zIndex: 60, display: "flex", flexDirection: "column", gap: 6, width: "min(520px, calc(100vw - 24px))" }}>
          {toasts.map((t) => (
            <div key={t.id} data-testid="sessions-toast" className="flex items-start gap-2"
              style={{ background: C.panel, border: `1px solid ${C.red}`, borderRadius: 12, padding: "8px 10px",
                fontFamily: SANS, fontSize: 14, color: C.text, lineHeight: 1.5,
                boxShadow: "0 8px 24px var(--axor-shadow)" }}>
              <span style={{ flex: 1 }}>{t.text}</span>
              <button aria-label="close" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}
                style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", padding: 0 }}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── list ─────────────────────────────────────────────────────────────────────

/** The page's title and its actions; at a desk over both of its columns. */
function SessionsHead() {
  // a coding menu's hold sits beside New (CodingActions says it while it is on)
  const coding = useApp((s) => s.journey) === "coding";
  const phone = useOnPhone();
  return (
    <>
      <SessionsTitle>
        {!phone && (
          <button data-testid="sessions-pair-phone" onClick={() => navigate("sessions/pair-phone")}
            style={btn({ padding: "6px 12px", whiteSpace: "nowrap" })}>
            <Smartphone size={15} /> Pair a phone
          </button>
        )}
        {coding && <HoldButton big />}
        <button data-testid="sessions-new" aria-label="New session" onClick={() => navigate("sessions/new")}
          style={btnPrimary({ padding: "8px 18px", fontSize: 14, whiteSpace: "nowrap" })}>
          <Plus size={16} /> New<span className="hide-narrow"> session</span>
        </button>
      </SessionsTitle>
      <CodingActions />
    </>
  );
}

function SessionList({ hosts, error, retry, openKey, feedDown, access, send, head = true }: {
  hosts: RemoteHost[] | null; error: unknown; retry: () => void; head?: boolean;
  openKey: { machine: string; session: string } | null; feedDown: boolean;
  access: (h: RemoteHost) => Access; send: SendFn;
}) {
  // the Team switch only once the members say there is a team: not flashed in
  const hasTeam = useHasTeam(false);
  // pairs a teammate let you into: under your own, or alone with the Shared pill
  const shared = useSharedWithMe(hasTeam);
  const [scope, setScope] = useState<"all" | "mine" | "shared">(
    () => (["mine", "shared"].includes(currentRoute().query.scope ?? "") ? currentRoute().query.scope as "mine" | "shared" : "all"));
  const [find, setFind] = useState("");
  const found = (s: RemoteSession) => !find.trim() || [s.topic, s.title, s.cwd, agentWords(s)]
    .some((t) => (t ?? "").toLowerCase().includes(find.trim().toLowerCase()));
  const [accountPick, setAccountPick] = useState<string | null>(null);
  const downgraded = useRemote((s) => s.downgraded);
  const phone = useOnPhone();
  const noRemote = useNoRemote(hosts);
  const onWindows = useWindowsMachines();
  const mine = useMyMachines();
  const nodes = useNodes();
  const finished = useFinishedSessions();
  const needs = useNeedsYou();
  // the laptop this browser runs on, when it is one: its Axor answers here
  const { where, wrong } = useLaptopHere(!phone);
  // the accounts the listed sessions run under: a filter only when there are two or more
  const seen = new Map<string, Account>();
  for (const h of hosts ?? []) {
    const machine = mine.find((m) => m.machine_id === h.machine_id);
    for (const s of h.sessions) {
      const a = sessionAccount(machine, s);
      if (a && !seen.has(a.id)) seen.set(a.id, a);
    }
  }
  const accounts = [...seen.values()];
  const account = accounts.some((a) => a.id === accountPick) ? accountPick : null;
  const ofAccount = (h: RemoteHost, s: RemoteSession) => account === null
    || sessionAccount(mine.find((m) => m.machine_id === h.machine_id), s)?.id === account;
  // ended over ten minutes ago: apart, at the bottom, newest first (to resume)
  const now = Date.now();
  const ended = (hosts ?? []).flatMap((h) => {
    const a = access(h);
    return a.kind === "unpaired" || a.kind === "revoked" ? []
      : h.sessions.filter((s) => endedLongAgo(s, now) && ofAccount(h, s)).map((s) => ({ h, s }));
  }).sort((x, y) => (y.s.updated ?? "").localeCompare(x.s.updated ?? ""));

  return (
    <div data-testid="sessions-list">
      {head && <SessionsHead />}
      {/* search, as drawn: what a session works on, its folder or agent */}
      {(hosts?.length ?? 0) > 0 && (
        <label className="flex items-center gap-2" style={{ border: `1px solid ${C.line}`, borderRadius: 12,
          background: C.panel, padding: "0 12px", minHeight: 44, marginBottom: 12, cursor: "text" }}>
          <Search size={18} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />
          <input data-testid="sessions-search" value={find} onChange={(e) => setFind(e.target.value)}
            placeholder="Search sessions…" aria-label="search sessions"
            style={{ flex: 1, minWidth: 0, border: "none", outline: "none", background: "none", fontFamily: SANS,
              fontSize: 15, color: C.text, padding: "10px 0" }} />
        </label>
      )}
      {(hasTeam || shared.length > 0) && (
        <div data-testid="sessions-mine-team">
          <ScopePills on={scope} pick={setScope} shared={shared.length > 0} team={hasTeam} />
        </div>
      )}
      {/* the count Agents, the Inbox and the menu's badge say (needsYou.ts) */}
      {needs.total > 0 && (
        <button data-testid="needs-you" onClick={() => navigate("inbox")}
          className="flex items-center gap-2"
          style={{ width: "100%", textAlign: "left", cursor: "pointer", background: C.panel, borderRadius: 12,
            border: `1px solid ${C.amber}`, padding: "8px 11px", marginBottom: 10, fontFamily: SANS, fontSize: 14 }}>
          <span data-testid="needs-you-count" style={{ color: C.amber, flex: 1 }}>{needWords(needs.total)}</span>
          <span style={{ color: C.steel }}>Inbox →</span>
        </button>
      )}
      {phone && needsScan(hosts, error, access) && (
        <div style={{ marginBottom: 10 }}><PairScanButton testId="sessions-scan" /></div>
      )}
      {wrong && (
        <div style={{ marginBottom: 10 }}>
          <WrongLaptop where={wrong.where} host={wrong.host} />
        </div>
      )}
      {feedDown && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 8 }}>
          no connection to the plane, reconnecting…
        </div>
      )}
      {accounts.length > 1 && (
        <div className="flex flex-wrap gap-1.5 mb-3" role="group" aria-label="account filter">
          <button onClick={() => setAccountPick(null)} aria-pressed={account === null} style={chip(account === null)}>
            All
          </button>
          {accounts.map((a) => (
            <button key={a.id} onClick={() => setAccountPick(a.id)} aria-pressed={account === a.id}
              style={chip(account === a.id, a.color)}>
              <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 10, marginRight: 6,
                background: a.color }} />
              {a.label}
            </button>
          ))}
        </div>
      )}
      {error != null && hosts == null && (
        <div role="alert" className="flex items-center gap-2 flex-wrap"
          style={{ fontFamily: SANS, fontSize: 14, color: C.text, border: `1px solid ${C.red}`, borderRadius: 12,
            padding: "8px 10px", marginBottom: 10 }}>
          <span style={{ flex: 1 }}>could not load the machines: {errText(error)}</span>
          <button onClick={retry} style={btn({ padding: "3px 10px" })}>retry</button>
        </div>
      )}
      {hosts == null && error == null && (
        <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
          <Loader2 size={13} className="animate-spin" /> loading…
        </div>
      )}
      {hosts != null && hosts.length === 0 && noRemote.length === 0 && (
        <div data-testid="sessions-empty" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
          <div style={{ marginBottom: 8 }}>No laptop is connected to this workspace yet. Once yours is set up, its
            sessions show up here.</div>
          {where === "not-here" && (
            <div data-testid="sessions-empty-elsewhere" style={{ marginBottom: 8, color: C.dim }}>
              Set one up already? It reports to another workspace (connected with a key from there) — reconnect it
              to this one, from the laptop:
            </div>
          )}
          <SetupOnLaptop for="coding" testId="sessions-setup" />
        </div>
      )}
      {scope !== "shared" && (hosts ?? []).map((h) => {
        const a = access(h);
        const machine = mine.find((m) => m.machine_id === h.machine_id);
        const shown = sortSessions(h.sessions.filter((s) => ofAccount(h, s) && !endedLongAgo(s, now) && found(s)));
        const endedHere = ended.some((e) => e.h === h);
        const windows = onWindows.has(h.machine_id);
        const blocked = a.kind === "unpaired" || a.kind === "revoked";
        return (
          <div key={h.machine_id} style={{ marginBottom: 16 }} data-testid={`sessions-host-${h.machine_id}`}>
            <SectionHead style={{ margin: "4px 0 8px" }} rightColor={h.online ? C.green : C.dim}
              right={<><Dot color={h.online ? C.green : C.dim} size={7} />{h.online ? "online" : "offline"}
                {h.online && backLately(machine) && (
                  <span style={{ color: C.dim }}>· <span data-testid="host-back">back</span></span>
                )}</>}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{machineName(h.machine_id, h.host, mine)}</span>
              {h.sealed && (
                <span title="end-to-end encrypted: the plane cannot see the content" data-testid="host-sealed"
                  style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400 }}>· encrypted</span>
              )}
            </SectionHead>
            {a.kind === "paired" && (
              <div data-testid="host-rights" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, paddingLeft: 15,
                marginBottom: 6, lineHeight: 1.5 }}>
                this device's rights: {a.rights === "control" ? "control" : "view"}
                {a.rights === "control" && a.allowSpawn ? " + start" : ""}
              </div>
            )}
            {a.kind === "paired" && (h.devices?.length ?? 0) > 0 && (
              <HostDevices machineId={h.machine_id} devices={h.devices!} me={a.deviceId} send={send} />
            )}
            {a.kind === "unpaired" && (
              <Unpaired machineId={h.machine_id} testId="host-unpaired"
                style={{ fontFamily: MONO, fontSize: 13, color: C.amber, paddingLeft: 15, lineHeight: 1.6 }} />
            )}
            {a.kind === "revoked" && (
              <div data-testid="host-revoked"
                style={{ fontFamily: SANS, fontSize: 13, color: C.amber, paddingLeft: 15, lineHeight: 1.6 }}>
                {REVOKED}
                <ForgetKey machineId={h.machine_id} />
              </div>
            )}
            {downgraded[h.machine_id] && a.kind !== "plain" && (
              <div data-testid="host-downgraded"
                style={{ fontFamily: SANS, fontSize: 13, color: C.amber, paddingLeft: 15, lineHeight: 1.6 }}>
                {DOWNGRADED}
                <ForgetKey machineId={h.machine_id} />
              </div>
            )}
            {a.kind === "loading" && (
              <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, paddingLeft: 15 }}>
                <Loader2 size={12} className="animate-spin" /> {h.runner ? "connecting this device to the runner…" : "device key…"}
              </div>
            )}
            {!blocked && a.kind !== "loading" && shown.length === 0 && (
              <div data-testid="host-no-sessions" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, paddingLeft: 15 }}>
                {endedHere ? "no live sessions — the ended ones are below"
                  : h.sessions.length ? "no sessions of this account" : windows ? `no sessions — ${START_WINDOWS}` : "no sessions"}
              </div>
            )}
            {!blocked && shown.length > 0 && <div style={rowsCard}>
              {shown.map((s, i) => (<div key={s.id} style={i ? { borderTop: rowLine } : undefined}>
                <SessionRow s={s} offline={!h.online} account={sessionAccount(machine, s)}
                  paused={isPaused(nodeOf(nodes, s, h.host))}
                  unread={finished.some((f) => f.machineId === h.machine_id && f.session.id === s.id)}
                  active={openKey?.machine === h.machine_id && openKey.session === s.id}
                  onOpen={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)} />
              </div>))}
            </div>}
          </div>
        );
      })}
      {scope !== "mine" && <SharedWithMe pairs={shared} />}
      {scope !== "shared" && noRemote.map((m) => (
        <div key={m.machine_id} style={{ marginBottom: 16 }} data-testid={`sessions-no-remote-${m.machine_id}`}>
          <div className="flex items-center gap-2" style={{ marginBottom: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: 10, background: m.online ? C.green : C.dim }} />
            <span style={{ fontFamily: MONO, fontSize: 14, color: C.text, fontWeight: 700 }}>{machineName(m.machine_id, m.host, mine)}</span>
            {!m.online && <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>offline</span>}
          </div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, paddingLeft: 15, lineHeight: 1.6 }}>
            {noRemoteWords(m)} — its agents are governed and report, and jobs from here run on it
          </div>
        </div>
      ))}
      <TreeRuns />
      {ended.length > 0 && (
        <EndedSessions ended={ended} many={(hosts ?? []).length > 1} openKey={openKey} />
      )}
      <ProviderCosts />
    </div>
  );
}

/** A coding menu has no Agents: what only it offered is under Sessions'
 *  header — a new tree run and the brake, small beside New (one obvious
 *  action) — and the brake, while it is on, said under it. (Sessions → Team
 *  has both in its list's own row.) */
function CodingActions() {
  const journey = useApp((s) => s.journey);
  if (journey !== "coding") return null;
  return (
    <>
      <BrakeOn />
    </>
  );
}

/** The tree runs at work and of the last day, each opening its own page —
 *  Agents listed them, and a coding menu has no Agents. */
function TreeRuns() {
  const journey = useApp((s) => s.journey);
  const trees = useQuery({ queryKey: ["trees"], queryFn: api.trees, refetchInterval: 10_000,
                           enabled: journey === "coding" });
  if (journey !== "coding") return null;
  const now = Date.now();
  const live = (t: TreeSummary) => (t.status === "running" || t.status === "paused") && !t.quiet;
  const shown = (trees.data?.trees ?? [])
    .filter((t) => !t.demo && !t.tree_run.startsWith("tree-example")
      && (live(t) || now - Date.parse(t.updated_ts) < 86_400_000))
    .sort((a, b) => Number(live(b)) - Number(live(a)) || b.updated_ts.localeCompare(a.updated_ts))
    .slice(0, 5);
  if (!shown.length) return null;
  return (
    <div data-testid="sessions-trees" style={{ marginBottom: 16 }}>
      <SectionHead style={{ margin: "4px 0 8px" }}>Tree runs</SectionHead>
      <div style={rowsCard}>
        {shown.map((t, i) => (
          <button key={t.tree_run} data-testid={`sessions-tree-${t.tree_run}`}
            onClick={() => navigate(`govern/tree/${encodeURIComponent(t.tree_run)}`)}
            style={{ display: "block", width: "100%", textAlign: "left", cursor: "pointer", background: "none",
              border: "none", borderTop: i ? rowLine : "none", padding: "9px 12px", minWidth: 0 }}>
            <div className="flex items-baseline gap-2" style={{ minWidth: 0 }}>
              <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 600, overflow: "hidden",
                textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{t.task || t.tree_run}</span>
              <span style={{ fontFamily: SANS, fontSize: 12, whiteSpace: "nowrap", flexShrink: 0,
                color: live(t) ? C.green : t.status === "failed" ? C.red : C.dim }}>
                {t.quiet ? "quiet" : t.status}
              </span>
            </div>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 2, overflow: "hidden",
              textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {[`${t.agents} agent${t.agents === 1 ? "" : "s"}`, treeProgress(t), live(t) ? "" : seenAgo(t.updated_ts, now)]
                .filter(Boolean).join(" · ")}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Sessions that ended over ten minutes ago and in the last day, collapsed:
 *  each opens its screen, where Resume goes on with it. */
function EndedSessions({ ended, many, openKey }: {
  ended: { h: RemoteHost; s: RemoteSession }[]; many: boolean;
  openKey: { machine: string; session: string } | null;
}) {
  const mine = useMyMachines();
  const holdsOpen = ended.some(({ h, s }) => openKey?.machine === h.machine_id && openKey.session === s.id);
  const [open, setOpen] = useState(holdsOpen);
  useEffect(() => { if (holdsOpen) setOpen(true); }, [holdsOpen]);
  return (
    <div data-testid="sessions-ended" style={{ marginBottom: 16 }}>
      <button data-testid="sessions-ended-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5"
        style={{ background: "none", border: "none", padding: "2px 0", cursor: "pointer", ...label, fontSize: 13 }}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        Ended — last 24 h ({ended.length})
      </button>
      {open && (
        <div className="flex flex-col" style={{ gap: 4, marginTop: 6 }}>
          {ended.map(({ h, s }) => {
            const active = openKey?.machine === h.machine_id && openKey.session === s.id;
            return (
              <button key={`${h.machine_id}/${s.id}`} data-testid={`ended-row-${s.id}`}
                aria-current={active ? "page" : undefined}
                onClick={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)}
                style={{ display: "block", width: "100%", textAlign: "left", cursor: "pointer", borderRadius: 12,
                  padding: "8px 11px", background: active ? "color-mix(in srgb, var(--axor-info) 10%, transparent)" : C.panel,
                  border: `1px solid ${active ? C.steel : C.line}`, minWidth: 0 }}>
                <div className="flex items-baseline gap-2" style={{ minWidth: 0 }}>
                  <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700, overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
                    {s.topic || sessionTitle(s)}
                  </span>
                  <span data-testid="ended-when" style={{ fontFamily: SANS, fontSize: 12, color: C.dim,
                    whiteSpace: "nowrap", flexShrink: 0 }}>{endedWhen(s)}</span>
                </div>
                <div className="flex items-baseline gap-2" style={{ marginTop: 3, minWidth: 0 }}>
                  <span data-testid="ended-folder" title={s.cwd} style={{ fontFamily: MONO, fontSize: 13, color: C.mut,
                    overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
                    {s.cwd || sessionTitle(s)}
                  </span>
                  <span data-testid="ended-agent" style={{ fontFamily: MONO, fontSize: 13, color: C.dim,
                    whiteSpace: "nowrap", flexShrink: 0 }}>{agentWords(s)}{many ? ` · ${machineName(h.machine_id, h.host, mine)}` : ""}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** "ended 14:02", "ended yesterday 18:40": when, at a glance. */
function endedWhen(s: RemoteSession): string {
  const at = s.updated ? new Date(s.updated) : null;
  if (!at || isNaN(at.getTime())) return "ended";
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const yesterday = new Date(Date.now() - 86_400_000).toDateString() === at.toDateString();
  return `ended ${at.toDateString() === new Date().toDateString() ? "" : yesterday ? "yesterday " : ""}${time}`;
}

/** What a session did last, and when: "finished 13:41", "working". */
function lastWords(s: RemoteSession): string {
  const at = s.finished ? new Date(s.finished) : null;
  if (s.status !== "done" || !at || isNaN(at.getTime())) return s.status;
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return `finished ${at.toDateString() === new Date().toDateString() ? "" : `${at.toLocaleDateString()} `}${time}`;
}

/** It came back from going quiet in the last quarter of an hour: said once,
 *  quietly, on its row (the "went quiet" was a push; this is not). */
function backLately(m: Machine | undefined): boolean {
  const t = m?.back_ts ? Date.parse(m.back_ts) : NaN;
  return !Number.isNaN(t) && Date.now() - t < 15 * 60_000;
}

/** Your machines as their heartbeats say them (system, what they offer). */
function useMyMachines(): Machine[] {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  return (machines.data?.machines ?? []).filter((m) => m.yours || (m.team && m.usable));
}

/** The team's runners this person may queue a recipe on: online, and running tree runs. */
function useTeamRunners(): Machine[] {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  return (machines.data?.machines ?? []).filter((m) => m.team && m.usable && !m.yours
    && workerState(m, "tree_run") === "ready");
}

/** The machines list is still on its way (the same query as useMyMachines). */
function useMachinesLoading(): boolean {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  return !guest && machines.isPending;
}

/** A wait said as one line: a spinner and what is waited for. */
function Waiting({ words, testId }: { words: string; testId?: string }) {
  return (
    <span data-testid={testId} className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
      <Loader2 size={13} className="animate-spin" /> {words}
    </span>
  );
}

/** Your machines that run no sessions host: the first axor-wrap builds for
 * Windows say they offer no remote sessions. Shown as they are, not offered
 * for pairing; one that offers them is a host like any other. */
function useNoRemote(hosts: RemoteHost[] | null): Machine[] {
  return useMyMachines().filter((m) => m.capabilities != null
    && !m.capabilities.includes("remote_sessions") && !(hosts ?? []).some((h) => h.machine_id === m.machine_id));
}

/** The ids of your Windows machines: what to type there is said for PowerShell. */
function useWindowsMachines(): Set<string> {
  return new Set(useMyMachines().filter((m) => m.platform === "windows").map((m) => m.machine_id));
}

export function noRemoteWords(m: Pick<Machine, "platform">): string {
  return m.platform === "windows" ? "sessions from the phone: not on Windows yet"
    : "sessions from the phone: not on this machine";
}

const TERMINAL_LABEL: Record<string, string> = {
  wezterm: "WezTerm", tmux: "tmux", kitty: "kitty", iterm2: "iTerm2",
  terminal_app: "Terminal.app", ghostty: "Ghostty", alacritty: "Alacritty", custom: "custom command",
  console: "console window",
};

export function ProfileChip({ s }: { s: Pick<RemoteSession, "profile" | "profile_color"> }) {
  const color = s.profile ? s.profile_color ?? C.steel : C.dim;
  return (
    <span style={{ border: `1px solid ${color}`, color: s.profile ? color : C.mut, borderRadius: 999,
      padding: "0 7px", fontFamily: SANS, fontSize: 12, whiteSpace: "nowrap" }}>
      {s.profile ?? "unknown profile"}
    </span>
  );
}

/** Which of the machine's accounts a session runs under (2+ of its agent's only). */
export function AccountBadge({ account }: { account: Pick<Account, "label" | "color"> }) {
  return (
    <span data-testid="session-account" style={{ background: account.color, color: "#1A2129", borderRadius: 999,
      padding: "0 7px", fontFamily: SANS, fontSize: 12, whiteSpace: "nowrap", fontWeight: 700 }}>
      {account.label}
    </span>
  );
}

/** The session's state as the drawn screens show it: a soft pill. */
export function StatusBadge({ status }: { status: RemoteStatus }) {
  const st = STATUS[status] ?? STATUS.unknown;
  const tone: Tone = status === "working" ? "green" : status === "permission" ? "red"
    : asksPerson(status) ? "amber" : "gray";
  // done / ended stay quiet: a plain grey word, no weight; working has the kit's dot
  return (
    <Pill tone={tone} testId="session-status" style={{ display: "inline-flex", alignItems: "center", gap: 6,
      ...(tone === "gray" ? { fontWeight: 400 } : {}) }}>
      {status === "working" && <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 999, background: "currentColor" }} />}
      {st.label}
    </Pill>
  );
}

/** One session in its machine's card, as the design kit draws it: a terminal
 *  tile, what it works on, the agent · folder · when under it, and its state —
 *  on the right at a desk, under the line on a phone. */
function SessionRow({ s, offline, active, onOpen, account, paused, unread }: {
  s: RemoteSession; offline: boolean; active: boolean; onOpen: () => void; account?: Account; paused?: boolean;
  /** it finished a task and its chat was not opened here since */
  unread?: boolean;
}) {
  const cost = useSessionCosts().get(s.session_id);
  const meta: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.mut, whiteSpace: "nowrap" };
  const dot = <span style={{ color: C.dim }}>·</span>;
  const profile = s.profile !== IMPLICIT_PROFILE;
  return (
    <button onClick={onOpen} aria-current={active ? "page" : undefined} data-testid={`session-row-${s.id}`}
      className="session-row kit-row"
      style={{
        width: "100%", textAlign: "left", cursor: "pointer",
        background: active ? "var(--axor-selection)" : "none", border: "none", padding: "12px 14px",
        opacity: offline ? 0.6 : 1, color: C.text,
      }}>
      <span className="kit-row-icon" style={{ position: "relative", width: 40, height: 40, borderRadius: 10, display: "flex",
        alignItems: "center", justifyContent: "center", background: "var(--axor-selection)", color: "var(--axor-primary)" }}>
        <SquareTerminal size={20} aria-hidden="true" />
        {unread && <span role="img" aria-label="finished, not opened yet" title="finished, not opened yet" data-testid="session-unread"
          style={{ position: "absolute", top: -6, right: -6, width: 17, height: 17, borderRadius: 999,
            background: "var(--axor-primary)", border: "2px solid var(--axor-surface)" }} />}
      </span>
      <span className="kit-row-text">
        <span style={{ display: "block", fontFamily: SANS, fontSize: 15, fontWeight: unread ? 700 : 600, lineHeight: 1.35,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          color: s.status === "ended" ? C.mut : C.text }}>
          {s.topic ? <span data-testid="session-topic">{s.topic}</span> : sessionTitle(s)}
        </span>
        <span className="flex items-center flex-wrap" style={{ gap: "0 6px", marginTop: 2, minWidth: 0 }}>
          <span data-testid="session-backend" style={meta}>{agentWords(s)}</span>
          {s.topic && <>{dot}<span style={{ ...meta, overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{sessionTitle(s)}</span></>}
          {dot}
          <span data-testid="session-when" style={{ ...meta, color: C.dim, fontSize: 13 }}>{sessionWhen(s)}</span>
          {cost && <>{dot}<span data-testid="session-cost" style={{ ...meta,
            color: cost.usd === null ? C.amber : C.mut }}>{costWords(cost)}</span></>}
          {offline && <>{dot}<span style={{ ...meta, color: C.dim }}>offline</span></>}
        </span>
      </span>
      <span className="kit-row-right">
        {paused && <PausedBadge />}
        <StatusBadge status={s.status} />
        {account && <AccountBadge account={account} />}
        {profile && <ProfileChip s={s} />}
      </span>
      <ChevronRight size={18} aria-hidden="true" className="kit-row-go" style={{ color: C.dim }} />
    </button>
  );
}

// ── session view ─────────────────────────────────────────────────────────────

/** How long a session asks with no card before the chat says so. */
const UNSEEN_ASK_MS = 4000;

/** The laptop's screen only: what answers a dialog the chat has no card for. */
const SCREEN_KEYS: { label: string; key: RemoteKey; title: string }[] = [
  { label: "Esc", key: "esc", title: "Esc" },
  { label: "Enter", key: "enter", title: "Enter" },
  { label: "Tab", key: "tab", title: "Tab" },
  { label: "⇧Tab", key: "shift_tab", title: "Shift+Tab: the agent's mode" },
  { label: "↑", key: "up", title: "arrow up" },
  { label: "↓", key: "down", title: "arrow down" },
  { label: "1", key: "1", title: "1" },
  { label: "2", key: "2", title: "2" },
  { label: "3", key: "3", title: "3" },
  { label: "Ctrl‑C", key: "ctrl_c", title: "Ctrl-C" },
];

function SessionCost({ id }: { id: string }) {
  const cost = useSessionCosts().get(id);
  if (!cost) return null;
  return (
    <span data-testid="session-cost" title={`${cost.tokens.toLocaleString()} tokens`}
      style={{ fontFamily: SANS, fontSize: 13, color: cost.usd === null ? C.amber : C.mut }}>
      {costWords(cost)}
    </span>
  );
}

function SessionView({ machineId, openId, host, session, events, screen, state, error, refresh, retry, send, narrow, access, onBack }: {
  /** the session the address names: `session` is null until the laptop lists it */
  machineId: string; openId: string; host: RemoteHost | undefined; session: RemoteSession | null;
  events: RemoteEvent[]; screen: string | null; state: "idle" | "loading" | "ready" | "error";
  error: unknown; refresh: Refresh; retry: () => void; send: SendFn; narrow: boolean; access: Access;
  /** a phone's full screen: the way back sits in the header, as drawn */
  onBack?: () => void;
}) {
  // "changes": the phone's third tab; on a desktop Changes opens beside the chat (`side`)
  // ?tab=activity: opened from an agent's push (App.tsx)
  const [mode, setMode] = useState<"chat" | "terminal" | "changes" | "activity">(
    () => (currentRoute().query.tab === "activity" ? "activity" : "chat"));
  // the Changes tab's number: once the laptop answered for them
  const [changesRead, setChangesRead] = useState<ChangesRead | null>(null);
  const changedFiles = changesRead?.files ?? null;
  const [side, setSide] = useState(false);
  const phone = useOnPhone();
  const machine = useMyMachines().find((m) => m.machine_id === machineId);
  const account = session ? sessionAccount(machine, session) : undefined;
  const hasCost = useSessionCosts().has(session?.session_id ?? "");
  const nodes = useNodes();
  const sessionPaused = isPaused(session ? nodeOf(nodes, session, host?.host ?? "") : undefined);
  const [text, setText] = useDraft(`${machineId}/${openId}`);
  // the box grows with what is typed, to 40% of what the keyboard leaves; then it scrolls
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    const most = Math.max(120, Math.round((window.visualViewport?.height ?? window.innerHeight) * 0.4));
    el.style.height = `${Math.min(el.scrollHeight + 2, most)}px`;
    el.style.overflowY = el.scrollHeight + 2 > most ? "auto" : "hidden";
  }, [text]);
  // files to go with the next message; a refused one says why on its chip
  const [files, setFiles] = useState<PendingFile[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const sendable = files.filter((f) => !f.error);
  const desktop = useMedia("(hover: hover) and (pointer: fine)");
  // a wide screen keeps a column beside the chat, as drawn: Changes in short, then Session info
  const wide = useMedia("(min-width: 1200px)");

  const sessionId = session?.id;
  // messages typed here that the transcript does not have yet (remoteStore.ts)
  const pending = useRemote((s) => (sessionId ? s.pending[`${machineId}/${sessionId}`] : undefined));
  const [now, setNow] = useState(() => Date.now());
  const matched = useMemo(() => matchPending(pending ?? [], events, now), [pending, events, now]);
  const shown = (pending ?? []).filter((p) => !matched.has(p.key));
  // the transcript has them: the real bubble replaces the pending one
  useEffect(() => {
    if (sessionId && matched.size) dropPending(machineId, sessionId, [...matched.keys()], [...matched.values()].filter(Boolean));
  }, [matched, machineId, sessionId]);
  // one still waiting is said unseen once the window passes
  const waiting = shown.some((p) => p.state !== "failed" && now - p.at <= PENDING_WINDOW_MS);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, [waiting]);
  // one the laptop has not taken: the machine list read again each minute, so
  // the note says "offline" as soon as the plane does (no frame says it live)
  const silent = shown.filter((p) => p.state === "sending" && now - p.at >= SILENT_MS).length;
  const minute = Math.floor(now / 60_000);
  useEffect(() => { if (silent) loadRemoteHosts(); }, [silent, minute]);
  // its chat is open: what it finished so far is seen (the Inbox's Finished)
  const finished = session?.finished;
  const readable = access.kind === "plain" || access.kind === "paired";
  useEffect(() => {
    if (sessionId && readable) markOpened(machineId, sessionId, finished);
  }, [machineId, sessionId, finished, readable]);
  // its turn is over: said at the end of the chat, and how long ago kept current
  const doneLine = session?.status === "done" && events.length > 0;
  useEffect(() => {
    if (!doneLine) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [doneLine]);
  const controllable = !!session?.controllable;
  const known = !!session?.profile;
  // watching the screen needs `view`; typing and keys need `control` (E2E §4)
  const ended = session?.status === "ended";
  const canWatch = !!session && !ended && controllable && known && (access.kind === "plain" || access.kind === "paired");
  const rightsOk = access.kind === "plain" || (access.kind === "paired" && access.rights === "control");
  const canDrive = canWatch && rightsOk;
  // an ended session, or one in a terminal Axor cannot type into whose turn is
  // over, goes on in a new pane on the laptop: the agent's own resume, same chat
  const busyThere = session?.status === "working" || session?.status === "asks" || session?.status === "permission";
  // ...never while its agent still runs in a terminal that did not answer: a
  // second agent would write the same chat
  const runsThere = !ended && !controllable && !!session?.runs_there;
  const resumable = !!session && known && (ended || (!controllable && !busyThere && !runsThere));
  const readOnlyWhy = !session ? null
    : ended ? "this session has ended — resume it to go on with the same chat"
    : !known ? "read only: the session's profile is not recognized, so no input or content is passed"
    : !controllable && session.unreachable === "wsl_interop"
      ? "WSL can't reach Windows — run wsl --shutdown on the laptop, then Resume"
    : runsThere
      ? "read only for now: it is open on the laptop, but its terminal did not answer — type there, or wait a moment"
    : !controllable && busyThere
      ? "read only: it runs in a terminal Axor cannot type into — once it is closed there, resume it here"
    : !controllable
      ? "read only: it runs in a terminal Axor cannot type into — close it there, then resume it in a new one"
    : access.kind === "paired" && !rightsOk ? VIEW_ONLY
    : null;

  // a session's changes come sealed from the laptop: a paired device with view
  // rights reads them, one with control commits and opens a pull request
  const canChanges = access.kind === "paired" && known;
  const changesHere = canChanges && (narrow ? mode === "changes" : side);
  // the terminal keeps the whole width: its lines wrap to it
  const infoSide = wide && !narrow && !changesHere && mode !== "terminal" && session != null;

  // while the agent works, the chat's last line says so: what it ran last, and
  // since when once that is a while — read again each 30 s
  const working = session?.status === "working";
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [working]);

  // the laptop's screen is the fallback for what the chat does not show: opened
  // from ⋯, from a card it alone can finish, or from the note below
  const showScreen = canWatch && mode !== "terminal" ? () => setMode("terminal") : undefined;
  // It asks, and no card says what: its dialog was not recognized. Not once a
  // card was there — an allowed command keeps the status until it is done —
  // and not at once: the card comes a moment after the status.
  const prompt = usePrompt(machineId, sessionId);
  const asking = !!session && asksPerson(session.status);
  const carded = !!prompt || !!session?.prompt;
  const [unseenAsk, setUnseenAsk] = useState(false);
  const hadCard = useRef(false);
  useEffect(() => { hadCard.current = false; }, [sessionId, asking]);
  useEffect(() => {
    if (carded) hadCard.current = true;
    setUnseenAsk(false);
    if (!asking || hadCard.current) return;
    const t = setTimeout(() => setUnseenAsk(true), UNSEEN_ASK_MS);
    return () => clearTimeout(t);
  }, [sessionId, asking, carded]);

  // the screen is streamed only while the terminal view is open
  const watching = mode === "terminal" && canWatch && !!sessionId;
  useEffect(() => {
    if (!watching || !sessionId) return;
    void send(machineId, { type: "screen", session: sessionId, watch: true });
    return () => { void send(machineId, { type: "screen", session: sessionId, watch: false }, true); };
  }, [watching, machineId, sessionId, send]);

  // ── auto-scroll: stick to the bottom unless the reader scrolled up ────────
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Only the reader scrolling up lets go of the bottom, and reaching it takes
  // it again. Its distance alone said "scrolled up" when the chat grew under a
  // held finger, and the chat stopped following for good.
  const lastTop = useRef(0);
  // read up the chat, far from its end: a button takes it back down
  const [away, setAway] = useState(false);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const up = el.scrollTop < lastTop.current - 2;
    lastTop.current = el.scrollTop;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (below < 40) stick.current = true;
    else if (up) stick.current = false;
    setAway(below > 300);
  };
  const downToEnd = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = true;
    held.current = { down: false, at: 0 };
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  // A finger on the chat, or its flick still gliding, is the reader's: the
  // history coming in (10–30 s on opening) set the bottom under it on every
  // part and the chat would not scroll until it was all in.
  const held = useRef({ down: false, at: 0 });
  const toBottom = useCallback((el: HTMLDivElement | null) => {
    const h = held.current;
    if (el && stick.current && !h.down && Date.now() - h.at > HELD_MS) el.scrollTop = el.scrollHeight;
  }, []);
  // let go, and the glide over: what came in meanwhile is caught up with
  const release = () => {
    held.current = { down: false, at: Date.now() };
    window.setTimeout(() => toBottom(scroller.current), HELD_MS + 50);
  };
  const hold = {
    onTouchStart: () => { held.current = { down: true, at: Date.now() }; },
    onTouchEnd: release,
    onTouchCancel: release,
    onWheel: () => { held.current = { ...held.current, at: Date.now() }; },
  };
  useLayoutEffect(() => {
    toBottom(scroller.current);
  }, [events, screen, mode, shown.length, toBottom]);

  // ── the chat's newest items only; "Show earlier" adds more ───────────────
  const items = useMemo(() => chatItems(events), [events]);
  const [showing, setShowing] = useState(CHAT_SHOWN);
  // what is read up the chat stays in view as new items come: the window grows by them
  const lastCount = useRef(0);
  useLayoutEffect(() => {
    const grew = items.length - lastCount.current;
    lastCount.current = items.length;
    if (grew > 0 && !stick.current) setShowing((n) => n + grew);
  }, [items.length]);
  // the earlier items open above what is read: it keeps its place on the screen
  const fromBottom = useRef<number | null>(null);
  const showEarlier = () => {
    const el = scroller.current;
    fromBottom.current = el ? el.scrollHeight - el.scrollTop : null;
    setShowing((n) => n + CHAT_SHOWN);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && fromBottom.current != null) el.scrollTop = el.scrollHeight - fromBottom.current;
    fromBottom.current = null;
  }, [showing]);
  const earlier = Math.max(0, items.length - showing);
  // and whenever what it holds grows, or its box shrinks, on its own — a font
  // loaded late, a group opened, a prompt card under it: on a phone the chat
  // opened mid-way without it
  const follow = useRef<ResizeObserver | null>(null);
  const content = useCallback((el: HTMLDivElement | null) => {
    follow.current?.disconnect();
    follow.current = null;
    if (!el) return;
    follow.current = new ResizeObserver(() => toBottom(scroller.current));
    follow.current.observe(el);
    if (el.parentElement) follow.current.observe(el.parentElement);
  }, [toBottom]);

  // shown at once as the person's bubble; the laptop's result is said on it
  const submit = () => {
    const t = text.trim();
    if ((!t && !sendable.length) || !sessionId || !canDrive) return;
    setText("");
    for (const f of files) if (f.error && f.url) URL.revokeObjectURL(f.url);
    setFiles([]);
    stick.current = true;
    setNow(Date.now());
    if (sendable.length) {
      // the laptop's paths make the message its own: no earlier one can be it
      void sendText(machineId, sessionId, t, [], undefined, sendable);
      return;
    }
    void sendText(machineId, sessionId, t,
      events.filter((e) => e.role === "user" && sameText(e.text, t)).map((e) => e.id));
  };

  const pick = (list: FileList | null) => {
    const next = [...files];
    for (const f of Array.from(list ?? [])) {
      const error = f.size > UPLOAD_MAX ? `too large — ${UPLOAD_MAX / 1024 / 1024} MB at most`
        : next.filter((x) => !x.error).length >= UPLOAD_FILES ? `${UPLOAD_FILES} files a message at most` : undefined;
      const url = !error && f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined;
      if (url) sentImages.set(safeName(f.name || "file"), url);
      next.push({ name: f.name || "file", size: f.size, type: f.type, file: f, error, url });
    }
    setFiles(next);
  };
  // an image pasted into the box (a screenshot): attached as a picked one is
  const paste = (e: React.ClipboardEvent) => {
    const images = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    e.preventDefault();
    const dt = new DataTransfer();
    images.forEach((f, i) => dt.items.add(new File([f], pastedName(f, i), { type: f.type })));
    pick(dt.files);
  };
  const unpick = (i: number) => {
    const url = files[i]?.url;
    if (url) { URL.revokeObjectURL(url); sentImages.delete(safeName(files[i].name)); }
    setFiles(files.filter((_, j) => j !== i));
  };

  // whose chat a picture in it is asked of (LaptopImage): before any return, a hook
  const agentName = session ? agentWords(session) : "";
  const chatOf = useMemo(() => (sessionId ? { machineId, session: sessionId, files: canDrive, agent: agentName } : null),
    [machineId, sessionId, canDrive, agentName]);
  if (access.kind === "unpaired") {
    return <Unpaired machineId={machineId} testId="session-unpaired"
      style={{ fontFamily: SANS, fontSize: 14, color: C.amber, padding: 8, lineHeight: 1.6 }} />;
  }
  if (access.kind === "revoked") {
    return (
      <div data-testid="session-revoked"
        style={{ fontFamily: SANS, fontSize: 14, color: C.amber, padding: 8, lineHeight: 1.6 }}>
        {REVOKED}
        <ForgetKey machineId={machineId} />
      </div>
    );
  }

  if (!session) {
    return (
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, padding: 8 }}>
        {state === "error" ? (
          <div role="alert" className="flex items-center gap-2 flex-wrap">
            <span style={{ flex: 1, color: C.text }}>could not open the session: {errText(error)}</span>
            <button onClick={retry} style={btn({ padding: "3px 10px" })}>retry</button>
          </div>
        ) : (
          <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> loading…</span>
        )}
      </div>
    );
  }

  const view = (
    <div data-testid="session-view" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, minWidth: 0 }}
      {...(onBack ? swipeBack(onBack) : {})}>
      {/* header, as drawn — a phone: back, the session centred with its state
          under it, ⋯; a desk: its tile, the session, the agent · machine · state,
          Pause and ⋯ */}
      {narrow ? (
        <div className="flex items-center" style={{ gap: 8, paddingBottom: 10, minWidth: 0 }}>
          {onBack ? (
            <button onClick={onBack} data-testid="sessions-back" aria-label="back to the list" title="Back to the list"
              style={{ background: "none", border: "none", padding: 4, marginLeft: -6, cursor: "pointer",
                color: C.text, display: "flex", flex: "none", width: 40 }}>
              <ChevronLeft size={24} />
            </button>
          ) : <span style={{ width: 40 }} />}
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
            <div className="flex items-center" style={{ gap: 4, minWidth: 0, maxWidth: "100%" }}>
              <span data-testid="session-title" style={{ fontFamily: SANS, fontSize: 17, color: C.text, fontWeight: 650,
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                {sessionTitle(session)}</span>
              {rightsOk && <SessionManage machineId={machineId} session={session} send={send} />}
            </div>
            <div className="flex items-center" style={{ gap: 6, minWidth: 0, maxWidth: "100%" }}>
              {sessionPaused && <PausedBadge />}
              <StatusBadge status={session.status} />
              <span data-testid="session-backend" style={{ fontFamily: SANS, fontSize: 13, color: C.mut,
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{agentWords(session)}</span>
            </div>
          </div>
          <div className="flex items-center justify-end" style={{ gap: 4, flex: "none", minWidth: 40 }}>
            <SessionPauseButton session={session} host={host?.host ?? ""} />
            <SessionMoreMenu session={session} host={host?.host ?? ""} title={sessionTitle(session)} machineId={machineId} canDrive={canDrive}
              onScreen={showScreen} />
          </div>
        </div>
      ) : (
        <div className="flex items-center" style={{ gap: 12, paddingBottom: 12, minWidth: 0 }}>
          {onBack && (
            <button onClick={onBack} data-testid="sessions-back" aria-label="back to the list" title="Back to the list"
              style={{ background: "none", border: "none", padding: "4px 2px", marginLeft: -4, cursor: "pointer",
                color: C.mut, display: "flex", flex: "none" }}>
              <ChevronLeft size={22} />
            </button>
          )}
          <span aria-hidden="true" style={{ width: 44, height: 44, borderRadius: 10, flex: "none", display: "flex",
            alignItems: "center", justifyContent: "center", background: "var(--axor-selection)", color: "var(--axor-primary)" }}>
            <SquareTerminal size={22} />
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="flex items-center" style={{ gap: 6, minWidth: 0 }}>
              <span data-testid="session-title" style={{ fontFamily: SANS, fontSize: 18, color: C.text, fontWeight: 650,
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                {sessionTitle(session)}</span>
              {rightsOk && <SessionManage machineId={machineId} session={session} send={send} />}
            </div>
            {/* clipped: run on, it went under Pause */}
            <div data-testid="session-where" className="flex items-center" style={{ gap: 6, marginTop: 3, fontFamily: SANS,
              fontSize: 13, color: C.mut, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden" }}>
              <span data-testid="session-backend" style={{ flex: "none" }}>{agentWords(session)}</span>
              <span style={{ color: C.dim }}>·</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                {host?.host ?? machineId}{host && !host.online ? " · offline" : ""}</span>
              <span style={{ color: C.dim }}>·</span>
              <span title={session.cwd} style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
                {session.topic ? `${session.topic} · ` : ""}{session.cwd}</span>
              {sessionPaused && <PausedBadge />}
              <StatusBadge status={session.status} />
            </div>
          </div>
          <SessionPauseButton session={session} host={host?.host ?? ""} />
          <SessionMoreMenu session={session} host={host?.host ?? ""} title={sessionTitle(session)} machineId={machineId} canDrive={canDrive}
              onScreen={showScreen} />
        </div>
      )}
      {/* what only some sessions have: a cost, an account, a profile */}
      {(hasCost || account || session.profile !== IMPLICIT_PROFILE) && (
        <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 8 }}>
          <SessionCost id={session.session_id} />
          {account && <AccountBadge account={account} />}
          {!(account && session.profile === IMPLICIT_PROFILE) && <ProfileChip s={session} />}
        </div>
      )}
      <div role="group" aria-label="view mode" className={`flex${narrow ? " session-tabs-phone" : ""}`}
        style={{ gap: narrow ? 4 : 22, borderBottom: `1px solid ${C.line}`, marginBottom: 12,
          marginLeft: narrow ? -12 : 0, marginRight: narrow ? -12 : 0, padding: narrow ? "0 8px 8px" : 0 }}>
        <button onClick={() => setMode("chat")} aria-pressed={mode === "chat"} style={tab(mode === "chat")}>
          <MessageSquare size={15} aria-hidden="true" />Chat</button>
        {canChanges && (
          <button data-testid="session-changes-tab" aria-pressed={changesHere} style={tab(changesHere)}
            onClick={() => (narrow ? setMode(changesHere ? "chat" : "changes") : setSide(!side))}>
            <FileDiff size={15} aria-hidden="true" />Changes
            {/* known once the laptop answered for them */}
            {changedFiles != null && changedFiles > 0 && (
              <span data-testid="session-changes-count" style={{ fontSize: 12, fontWeight: 600, borderRadius: 999,
                padding: "0 6px", background: "var(--axor-surface-subtle)", color: C.mut }}>{changedFiles}</span>
            )}
          </button>
        )}
        <button data-testid="session-activity-tab" onClick={() => setMode("activity")} aria-pressed={mode === "activity"}
          style={tab(mode === "activity")}><Activity size={15} aria-hidden="true" />Activity</button>
      </div>

      {mode === "activity" ? (<>
        {!infoSide && <SessionInfo machineId={machineId} session={session} agent={agentWords(session)} read={changesRead} />}
        <SessionActivity session={session} host={host?.host ?? ""} />
      </>
      ) : narrow && changesHere ? (
        <SessionChanges machineId={machineId} session={session} send={send} onRead={setChangesRead}
          canCommit={access.kind === "paired" && access.rights === "control"} />
      ) : (<>
      {mode === "terminal" && (
        <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 8 }}>
          <span style={{ flex: 1 }}>The laptop's screen</span>
          <button data-testid="screen-close" onClick={() => setMode("chat")} style={btn({ padding: "3px 10px" })}>
            Back to chat</button>
        </div>
      )}
      {/* body */}
      <div ref={scroller} onScroll={onScroll} {...hold} data-testid={mode === "chat" ? "session-chat" : "session-screen"}
        className="axor-scroll"
        // on a desktop the screen's long lines wrap: no sideways scrolling; a phone scrolls as before
        // a fling to its end stays in it: never carried on to the page under it
        style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: mode === "terminal" && narrow ? "auto" : "hidden",
          overscrollBehavior: "contain", paddingRight: 2 }}>
        <div ref={content}>
        {state === "error" && (
          <div role="alert" className="flex items-center gap-2 flex-wrap"
            style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 8 }}>
            <span style={{ flex: 1 }}>could not load the history: {errText(error)}</span>
            <button onClick={retry} style={btn({ padding: "3px 10px" })}>retry</button>
          </div>
        )}
        {mode === "chat" ? (
          <>
            {state === "loading" && events.length === 0 && (
              <span className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
                <Loader2 size={13} className="animate-spin" /> loading…
              </span>
            )}
            {state !== "loading" && events.length === 0 && shown.length === 0 && (
              <div style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>
                {known ? "no messages yet" : "a session of an unrecognized profile passes no content"}
              </div>
            )}
            {earlier > 0 && (
              <button data-testid="chat-earlier" onClick={showEarlier}
                style={btn({ margin: "0 auto 8px", padding: "4px 12px" })}>
                Show earlier ({earlier})
              </button>
            )}
            <ChatOf.Provider value={chatOf}>
            <div className="flex flex-col" style={{ gap: 12 }}>
              {(earlier ? items.slice(earlier) : items).map((it, i, all) => Array.isArray(it)
                ? <ToolRun key={it[0].id} events={it} running={working && i === all.length - 1} />
                : <EventRow key={it.id} e={it} />)}
              {sessionId && shown.map((p) => (
                <PendingRow key={p.key} p={p} expired={now - p.at > PENDING_WINDOW_MS}
                  working={session.status === "working"} silentFor={now - p.at}
                  offline={!!host && !host.online}
                  retry={() => { setNow(Date.now()); void sendText(machineId, sessionId, p.text, p.before, p.key); }}
                  dismiss={() => dropPending(machineId, sessionId, [p.key])} />
              ))}
              {/* a message on its way says the agent's state on its own row */}
              {working && shown.length === 0 && <WorkingLine session={session} now={now} />}
              {doneLine && shown.length === 0 && (
                <div data-testid="session-done" style={{ fontFamily: SANS, fontSize: 13, color: C.dim,
                  textAlign: "center", padding: "6px 0 2px" }}>
                  <span style={{ color: C.green }}>✓</span> Done · {seenAgo(session.finished || session.updated, now)}
                </div>
              )}
              {/* where the next message comes: the eye is there, not at the top */}
              {refresh.kind === "updating" && events.length > 0 && (
                <span data-testid="history-updating" className="flex items-center justify-center gap-1"
                  style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
                  <Loader2 size={12} className="animate-spin" /> updating…
                </span>
              )}
              {refresh.kind === "failed" && (
                <span data-testid="history-not-updated" role="alert" className="flex items-center justify-center gap-1 flex-wrap"
                  style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
                  not updated: {errText(refresh.error)}
                  <button onClick={retry} style={btn({ padding: "1px 8px" })}>retry</button>
                </span>
              )}
            </div>
            </ChatOf.Provider>
          </>
        ) : (
          <>
            {!canWatch && screen == null && (
              <div style={{ fontFamily: SANS, fontSize: 14, color: C.dim, marginBottom: 8 }}>
                no screen for this session
              </div>
            )}
            {canWatch && screen == null && (
              <span className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
                <Loader2 size={13} className="animate-spin" /> waiting for the screen…
              </span>
            )}
            {screen != null && (
              <pre data-testid="session-terminal" style={{ fontFamily: MONO, fontSize: narrow ? 12.5 : 13.5, lineHeight: 1.35,
                color: "var(--axor-terminal-ink)", background: "var(--axor-terminal)", border: "none", borderRadius: 10, padding: 10,
                margin: 0, ...(narrow ? { whiteSpace: "pre", width: "max-content", minWidth: "100%" }
                  : { whiteSpace: "pre-wrap", overflowWrap: "anywhere" }) }}>{screen}</pre>
            )}
          </>
        )}
        </div>
      </div>
      {away && mode === "chat" && (
        <div style={{ position: "relative", height: 0 }}>
          <button type="button" data-testid="session-to-end" onClick={downToEnd} aria-label="To the newest" title="To the newest"
            style={{ position: "absolute", right: 6, bottom: 10, width: 40, height: 40, borderRadius: "50%",
              border: `1px solid ${C.line}`, background: C.panel, color: C.text, cursor: "pointer", zIndex: 2,
              display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 2px 10px rgba(0,0,0,.4)" }}>
            <ArrowDown size={18} />
          </button>
        </div>
      )}

      {/* Claude Code draws on the terminal's alternate screen: no scrollback
          comes with it, so reading up pages the agent itself */}
      {mode === "terminal" && canDrive && screen != null && sessionId && (
        <div style={{ position: "relative", height: 0 }}>
          <div style={{ position: "absolute", right: 6, bottom: 10, display: "flex", flexDirection: "column", gap: 6, zIndex: 2 }}>
            {(["page_up", "page_down"] as const).map((k) => (
              <button key={k} type="button" data-testid={`screen-${k.replace("_", "-")}`}
                onClick={() => { void send(machineId, { type: "keys", session: sessionId, keys: [k] }, true); }}
                aria-label={k === "page_up" ? "Page up" : "Page down"} title={k === "page_up" ? "Page up" : "Page down"}
                style={{ width: 40, height: 40, borderRadius: "50%", border: `1px solid ${C.line}`, background: C.panel,
                  color: C.text, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
                  boxShadow: "0 2px 10px rgba(0,0,0,.4)" }}>
                {k === "page_up" ? <ArrowUp size={18} /> : <ArrowDown size={18} />}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* what the pane asks now, as buttons */}
      {sessionId && <PromptCard machineId={machineId} session={sessionId} canAnswer={canDrive} send={send}
        onScreen={showScreen} />}
      {unseenAsk && showScreen && (
        <div data-testid="session-unseen-ask" className="flex items-center gap-2 flex-wrap"
          style={{ fontFamily: SANS, fontSize: 14, color: C.text, border: `1px solid ${C.line}`, borderRadius: 12,
            background: C.panel, padding: 10, marginTop: 8 }}>
          <span style={{ flex: "1 1 200px" }}>The agent may be waiting for an answer the chat cannot show.</span>
          <button data-testid="session-unseen-ask-open" onClick={showScreen} style={btn({ padding: "5px 10px" })}>
            Open the screen</button>
        </div>
      )}
      {mode === "terminal" && canDrive && screen != null && sessionId && (
        <div role="group" aria-label="keys" data-testid="screen-keys" className="flex flex-wrap" style={{ gap: 4, marginTop: 8 }}>
          {SCREEN_KEYS.map((k) => (
            <button key={k.key} type="button" title={k.title}
              onClick={() => { void send(machineId, { type: "keys", session: sessionId, keys: [k.key] }, true); }}
              style={btn({ padding: "6px 10px", color: k.key === "ctrl_c" ? C.red : C.text })}>{k.label}</button>
          ))}
        </div>
      )}

      {/* input */}
      <div style={{ paddingTop: narrow ? 6 : 10, marginTop: 4 }}>
        {readOnlyWhy && (
          <div data-testid="session-readonly" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 6 }}>
            {readOnlyWhy}
          </div>
        )}
        {resumable && sessionId && (
          <ResumeSession machineId={machineId} session={sessionId}
            blocked={host && !host.online ? "the machine is offline — resume it once the laptop is back"
              : spawnBlocked(access, phone)} />
        )}
        {files.length > 0 && (
          <div style={{ marginBottom: 8 }}>
            <AttachmentChips files={files} remove={unpick} testId="session-attachment" />
          </div>
        )}
        <div className="flex items-end" style={{ gap: narrow ? 6 : 8 }}>
          <input ref={picker} type="file" multiple hidden data-testid="session-attach-input"
            onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
          <button data-testid="session-attach" onClick={() => picker.current?.click()} disabled={!canDrive}
            aria-label="Attach files" title="Attach files"
            style={{ width: narrow ? 40 : 46, height: narrow ? 40 : 46, flex: "none", borderRadius: "50%", border: `1px solid ${C.line}`,
              cursor: "pointer", background: "none", color: C.mut, display: "flex", alignItems: "center",
              justifyContent: "center", marginBottom: 1, opacity: canDrive ? 1 : 0.4 }}>
            <Paperclip size={19} />
          </button>
          <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} disabled={!canDrive}
            data-testid="session-input" onPaste={paste}
            placeholder={canDrive ? (desktop ? "Message the agent (Enter — send, Shift+Enter — new line)"
              : "Message the agent") : "input unavailable"}
            rows={1} maxLength={8000}
            onKeyDown={(e) => {
              if (desktop && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            style={{ ...field, resize: "none", flex: 1, opacity: canDrive ? 1 : 0.5, borderRadius: 24,
              padding: narrow ? "11px 14px" : "13px 18px", fontSize: 16, minHeight: narrow ? 44 : 48, lineHeight: 1.4 }} />
          <button data-testid="session-send" onClick={submit} aria-label="Send" title="Send"
            disabled={!canDrive || (!text.trim() && !sendable.length)}
            style={{ width: narrow ? 40 : 46, height: narrow ? 40 : 46, flex: "none", borderRadius: "50%", border: "none", cursor: "pointer",
              background: C.accent, color: C.bg, display: "flex", alignItems: "center", justifyContent: "center",
              marginBottom: 1, opacity: !canDrive || (!text.trim() && !sendable.length) ? 0.4 : 1 }}>
            <ArrowUp size={20} strokeWidth={2.4} />
          </button>
        </div>
      </div>
      </>)}
    </div>
  );
  return changesHere && !narrow ? (
    <div style={{ display: "flex", gap: 12, flex: 1, minHeight: 0 }}>
      {view}
      <aside style={{ width: "45%", minWidth: 0, display: "flex", flexDirection: "column",
        borderLeft: `1px solid ${C.line}`, paddingLeft: 12 }}>
        <SessionChanges machineId={machineId} session={session} send={send} onRead={setChangesRead}
          canCommit={access.kind === "paired" && access.rights === "control"} />
      </aside>
    </div>
  ) : infoSide && session ? (
    <div style={{ display: "flex", gap: 16, flex: 1, minHeight: 0 }}>
      {view}
      <aside data-testid="session-side" className="axor-scroll" style={{ width: 280, flex: "none", overflowY: "auto",
        display: "flex", flexDirection: "column", gap: 12, fontFamily: SANS }}>
        {canChanges && (
          <section data-testid="session-side-changes" style={{ border: `1px solid ${C.line}`, borderRadius: 12,
            background: C.panel, padding: "12px 14px" }}>
            <h2 style={{ fontSize: 14, fontWeight: 600, margin: "0 0 4px", color: C.text }}>
              Changes{changedFiles != null ? ` (${changedFiles})` : ""}</h2>
            <div style={{ fontSize: 13, color: C.mut, marginBottom: 8 }}>
              {changedFiles == null ? "The laptop sends them when asked." : changedFiles === 0 ? "Nothing changed yet."
                : `${changedFiles === 1 ? "1 file differs" : `${changedFiles} files differ`}${changesRead?.branch ? ` on ${changesRead.branch}` : ""}.`}
            </div>
            <button data-testid="session-side-open-changes" onClick={() => setSide(true)} className="flex items-center gap-1"
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 14,
                fontWeight: 600, color: C.accent }}>
              {changedFiles == null ? "Show changes" : "View full diff"} <ArrowRight size={14} aria-hidden="true" />
            </button>
          </section>
        )}
        <section>
          <h2 style={{ fontSize: 14, fontWeight: 600, margin: "0 0 6px", color: C.text }}>Session info</h2>
          <SessionInfo machineId={machineId} session={session} agent={agentWords(session)} read={changesRead} />
        </section>
      </aside>
    </div>
  ) : view;
}

/** Rename a session (the laptop keeps the name in its record), or take an
 *  ended one off the list (its agent's transcript stays on the laptop). */
function SessionManage({ machineId, session, send }: { machineId: string; session: RemoteSession; send: SendFn }) {
  const [editing, setEditing] = useState<string | null>(null);   // null: not renaming
  const [asking, setAsking] = useState(false);                   // "delete?" asked
  const [sent, setSent] = useState<{ kind: "rename" | "delete"; cmd: SentCommand } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // from the click until the plane takes it; then `sent` waits for the laptop
  const [sending, setSending] = useState(false);
  const busy = sending || !!sent;
  useEffect(() => onRemoteFrame((machine, frame) => {
    if (!sent || machine !== machineId || frame.type !== "result" || !answers(frame, sent.cmd)) return;
    setSent(null);
    if (!frame.ok) setProblem(frame.error || "the machine did not say why");
    else if (sent.kind === "delete") navigate("sessions");
    else setEditing(null);
  }), [sent, machineId]);
  const go = async (cmd: { type: "rename"; session: string; name: string } | { type: "delete"; session: string }) => {
    setProblem(null);
    setSending(true);
    const ok = await send(machineId, cmd);
    setSending(false);
    if (ok) setSent({ kind: cmd.type, cmd: ok });
  };
  const icon: React.CSSProperties = { background: "none", border: "none", padding: 2, cursor: "pointer", color: C.dim,
    display: "inline-flex" };
  const said = problem && (
    <span data-testid="session-manage-problem" role="alert"
      style={{ fontFamily: SANS, fontSize: 13, color: C.red, flexBasis: "100%" }}>{problem}</span>);
  if (editing !== null) {
    return (
      <form className="flex items-center gap-1.5 flex-wrap" style={{ flexBasis: "100%" }}
        onSubmit={(e) => { e.preventDefault(); void go({ type: "rename", session: session.id, name: editing.trim() }); }}>
        <input autoFocus value={editing} maxLength={80} onChange={(e) => setEditing(e.target.value)}
          aria-label="session name" data-testid="session-rename-input" style={{ ...field, flex: "1 1 160px" }} />
        <button type="submit" data-testid="session-rename-save" disabled={busy} style={btn({ padding: "4px 10px" })}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : "Save"}</button>
        <button type="button" onClick={() => { setEditing(null); setProblem(null); }} style={btn({ padding: "4px 10px" })}>
          Cancel</button>
        {said}
      </form>
    );
  }
  return (
    <>
      <button aria-label="rename" title="Rename" data-testid="session-rename" style={icon}
        onClick={() => { setAsking(false); setProblem(null); setEditing(sessionTitle(session)); }}>
        <Pencil size={12} />
      </button>
      {session.status === "ended" && (asking ? (
        <span className="flex items-center gap-1.5" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          delete from the list?
          <button data-testid="session-delete-confirm" disabled={busy}
            onClick={() => void go({ type: "delete", session: session.id })}
            style={btn({ padding: "2px 8px", color: C.red, borderColor: C.red })}>
            {busy ? <Loader2 size={11} className="animate-spin" /> : "Delete"}</button>
          <button onClick={() => setAsking(false)} style={btn({ padding: "2px 8px" })}>Keep</button>
        </span>
      ) : (
        <button aria-label="delete" title="Delete from the list" data-testid="session-delete" style={icon}
          onClick={() => { setProblem(null); setAsking(true); }}>
          <Trash2 size={12} />
        </button>
      ))}
      {said}
    </>
  );
}

/** What the laptop answered, in words: a terminal's raw stderr (an older
 *  laptop sends `wezterm cli`'s own) says what to do instead. */
export function refusalWords(text: string): string {
  if (/wezterm/i.test(text) && /failed to connect to|no running wezterm/i.test(text)) {
    return "WezTerm is not running on this computer — open it, then try again";
  }
  return text;
}

/** Resume: the laptop opens a new pane in the session's folder, with its
 *  account, and runs the agent's own resume — the same session id, so this
 *  screen turns live with its chat. Refused there while its agent still runs. */
function ResumeSession({ machineId, session, blocked }: {
  machineId: string; session: string; blocked: string | null;
}) {
  const [sent, setSent] = useState<SentCommand | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onRemoteFrame((machine, frame) => {
    if (frame.type === "result" && !frame.ok && sent && machine === machineId && answers(frame, sent)) {
      setRefused(refusalWords(frame.error || "the machine did not say why"));
      setSent(null);
    }
  }), [sent, machineId]);
  const resume = async () => {
    if (blocked || busy || sent) return;
    setBusy(true);
    setRefused(null);
    try {
      const ok = await sendRemote(machineId, { type: "resume", session });
      if (ok) setSent(ok);
    } catch (e) {
      setRefused(errText(e));       // the plane's refusal: it still runs, a provider turned off
    } finally {
      setBusy(false);
    }
  };
  const waiting = busy || !!sent;
  return (
    <div className="flex items-center flex-wrap" style={{ gap: 8, marginBottom: 8 }}>
      <button data-testid="session-resume" onClick={() => void resume()} disabled={!!blocked || waiting}
        title={blocked ?? undefined}
        style={btn({ color: C.text, borderColor: C.steel, padding: "7px 16px",
          opacity: blocked || waiting ? 0.5 : 1, cursor: blocked || waiting ? "not-allowed" : "pointer" })}>
        {waiting ? <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> Resuming…</span>
          : "Resume"}
      </button>
      {blocked ? (
        <span data-testid="session-resume-blocked" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>{blocked}</span>
      ) : refused ? (
        <span data-testid="session-resume-refused" role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
          {refused}
        </span>
      ) : sent ? (
        <span style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>opening a new terminal on the laptop…</span>
      ) : null}
    </div>
  );
}

/** A message typed here, before the transcript has it: the person's bubble,
 *  with a quiet line saying how far it got. */
// a message the laptop has not taken this long after it was sent: said why
const SILENT_MS = 20_000;

function PendingRow({ p, expired, working, retry, dismiss, silentFor = 0, offline = false }: {
  p: PendingText; expired: boolean; working: boolean; retry: () => void; dismiss: () => void;
  /** how long ago it was sent */ silentFor?: number;
  /** the plane says the laptop is offline */ offline?: boolean;
}) {
  const failed = p.state === "failed";
  const silent = p.state === "sending" && silentFor >= SILENT_MS;
  const note = failed ? `not sent: ${errText(new Error(p.error))}`
    : expired ? "not seen in the chat yet"
    : silent && offline ? "the laptop is offline — it gets this once it is back"
    : silent ? `the laptop has not answered for ${silentFor < 60_000 ? `${Math.round(silentFor / 1000)} s`
      : `${Math.round(silentFor / 60_000)} min`} — it may be off the network`
    : p.state === "sending" && p.progress && p.progress.done < p.progress.total
      ? `sending ${p.files?.length === 1 ? "the file" : `${p.files?.length} files`} · ${
        Math.floor((100 * p.progress.done) / p.progress.total)}%`
    : p.state === "sending" ? "sending…"
    : working ? "sent · the agent reads it at its next turn" : "sent";
  const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
    fontSize: 13, textDecoration: "underline" } as const;
  return (
    <div data-testid="event-pending" style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
      <div data-testid="event-pending-text" style={{
        maxWidth: "82%", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.45, fontSize: 15,
        background: "var(--axor-selection)", color: C.text, opacity: failed ? 1 : 0.7,
        border: `1px ${failed ? "solid" : "dashed"} ${failed ? C.red : "color-mix(in srgb, var(--axor-accent) 35%, transparent)"}`,
        borderRadius: "16px 16px 4px 16px", padding: "10px 14px",
        display: "flex", flexDirection: "column", gap: 8,
      }}>
        {p.text && <span>{p.text}</span>}
        {p.files?.length ? <AttachmentChips files={p.files} testId="event-pending-file" big /> : null}
      </div>
      <div className="flex items-center" style={{ gap: 8, fontFamily: SANS, fontSize: 13, maxWidth: "85%" }}>
        {p.state === "sending" && !silent && <Loader2 size={12} className="animate-spin" style={{ color: C.dim }} />}
        <span data-testid="event-pending-state" style={{ color: failed ? C.red : silent ? C.amber : C.dim }}>{note}</span>
        {failed && <button data-testid="event-pending-retry" onClick={retry} style={{ ...link, color: C.text }}>retry</button>}
        {(failed || expired) && <button onClick={dismiss} style={{ ...link, color: C.mut }}>dismiss</button>}
      </div>
    </div>
  );
}

/** The chat as it is read: each message on its own, each run of tool calls
 *  and their results between two messages as one group. */
function chatItems(events: RemoteEvent[]): (RemoteEvent | RemoteEvent[])[] {
  const out: (RemoteEvent | RemoteEvent[])[] = [];
  for (const e of events) {
    const said = e.role === "user" || e.role === "assistant";
    const last = out[out.length - 1];
    if (said) out.push(e);
    else if (Array.isArray(last)) last.push(e);
    else out.push([e]);
  }
  return out;
}

/** A run of tool calls, as drawn: a line with a check per step (its last
 *  three; the count of the rest above them); each call and its result on a click. */
const ToolRun = memo(function ToolRun({ events, running = false }: {
  events: RemoteEvent[];
  /** the chat's last run while the session works: its calls with no result yet run now */
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const calls = events.filter((e) => e.role === "tool");
  // a call a rule refused is not one that failed: the rule held, amber
  const ruled = (e: RemoteEvent) => e.role === "tool_result" && e.is_error && axorRefusal(e.text) !== null;
  const refused = events.filter(ruled).length;
  const failed = events.filter((e) => e.is_error).length - refused;
  const n = calls.length || events.length;
  // each call and whether its result came back as an error
  const steps = (calls.length ? calls : events).map((c) => {
    const at = events.indexOf(c);
    const result = events.slice(at + 1).find((e) => e.role === "tool_result" || e.role === "tool");
    return { id: c.id, line: c.text.split("\n", 1)[0] || (c.is_error ? "error" : "result"),
      bad: c.is_error || (result?.role === "tool_result" && result.is_error),
      ruled: !!result && ruled(result) };
  });
  // calls with no result yet are the last ones (results follow their calls in order)
  const results = events.filter((e) => e.role === "tool_result").length;
  const runningFrom = running && calls.length ? Math.min(calls.length, results) : steps.length;
  const shown = steps.map((st, i) => ({ ...st, now: i >= runningFrom })).slice(-3);
  const line: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, minWidth: 0,
    fontFamily: SANS, fontSize: 14, lineHeight: 1.6, color: C.mut };
  return (
    <div data-testid="event-tools">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} title={open ? "Hide the calls" : "Show each call"}
        style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
          padding: "0 2px", cursor: "pointer", minWidth: 0 }}>
        <span style={{ ...line, color: C.dim, fontSize: 13 }}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {n} tool call{n === 1 ? "" : "s"}{failed > 0 && <span style={{ color: C.red }}>· {failed} failed</span>}
          {refused > 0 && <span data-testid="tools-refused" style={{ color: C.amber }}>· {refused} refused by a rule</span>}
        </span>
        {!open && shown.map((st) => (
          <span key={st.id} style={line}>
            {st.now ? <Loader2 data-testid="tool-step-running" size={13} className="animate-spin" style={{ color: C.mut, flex: "none" }} />
              : st.ruled ? <ShieldX data-testid="tool-step-refused" size={13} style={{ color: C.amber, flex: "none" }} />
              : st.bad ? <X size={13} style={{ color: C.red, flex: "none" }} />
              : <Check data-testid="tool-step-done" size={13} style={{ color: C.green, flex: "none" }} />}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{st.line}</span>
          </span>
        ))}
      </button>
      {open && (
        <div className="flex flex-col" style={{ gap: 2, marginLeft: 8, borderLeft: `1px solid ${C.line}`, paddingLeft: 4 }}>
          {events.map((e) => <EventRow key={e.id} e={e} />)}
        </div>
      )}
    </div>
  );
// a new frame makes new groups: one holding the same events is drawn again only if they changed
}, (a, b) => a.running === b.running && a.events.length === b.events.length
  && a.events.every((e, i) => e === b.events[i]));

/** The chat's last line while the agent works: a spinner, what it ran last,
 *  and how long ago the session last moved once that is over 30 s. */
function WorkingLine({ session, now }: { session: RemoteSession; now: number }) {
  const at = session.updated ? Date.parse(session.updated) : NaN;
  const sec = isNaN(at) ? 0 : Math.max(0, (now - at) / 1000);
  const since = sec < 30 ? "" : sec < 60 ? `${Math.round(sec)} s` : sec < 3600 ? `${Math.floor(sec / 60)} min`
    : `${Math.floor(sec / 3600)} h`;
  return (
    <div data-testid="session-working" className="flex items-center" style={{ gap: 6, minWidth: 0,
      fontFamily: SANS, fontSize: 14, color: C.mut, padding: "0 2px" }}>
      <Loader2 size={13} className="animate-spin" style={{ flex: "none" }} />
      <span style={{ flex: "none" }}>working</span>
      {session.last_tool && (
        <span style={{ color: C.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
          · {session.last_tool}</span>
      )}
      {since && <span style={{ flex: "none", color: C.dim }}>· {since}</span>}
    </div>
  );
}

/** The chat on screen: whose session a picture in it is asked of. */
const ChatOf = createContext<{ machineId: string; session: string; files: boolean; agent?: string } | null>(null);
const PICTURE = /\.(png|jpe?g|gif|webp|heic)$/i;

/** A file the reply names, kept on this device: a tap takes it from the
 *  laptop, then offers it to save (the share sheet on a phone; iOS wants a
 *  second tap when the taking took long). */
function FileDownload({ path }: { path: string }) {
  const chat = useContext(ChatOf);
  const [state, setState] = useState<{ busy?: boolean; file?: File; error?: string }>({});
  if (!chat?.files) return null;
  const give = async (file: File) => {
    try {
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; }
    } catch (e) {
      if ((e as Error).name === "AbortError") return;     // the person closed the sheet
      if ((e as Error).name === "NotAllowedError") return; // too long after the tap: tap again
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  };
  const tap = () => {
    if (state.busy) return;
    if (state.file) { void give(state.file); return; }
    setState({ busy: true });
    laptopFile(chat.machineId, chat.session, path).then(
      (file) => { setState({ file }); void give(file); },
      (e: Error) => setState({ error: e.message }));
  };
  const what = state.error ? `${state.error} — tap to try again` : state.file ? `Save ${state.file.name}` : `Download ${path}`;
  return (
    <button type="button" data-testid="chat-file-download" onClick={tap} aria-label={what} title={what}
      style={{ display: "inline-flex", alignItems: "center", gap: 3, verticalAlign: "middle", background: "none",
        border: "none", padding: "0 4px", cursor: "pointer", fontFamily: SANS, fontSize: 12,
        color: state.error ? C.red : state.file ? C.green : C.steel }}>
      {state.busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
      {state.error ? "failed" : state.file ? "save" : null}
    </button>
  );
}
const fileLink = (path: string) => <FileDownload path={path} />;

/** A picture of the chat that is on the laptop: asked for when shown, then
 *  itself, a tap opens it whole. */
function LaptopImage({ of, name, testId }: { of: { event: string } | { path: string }; name: string; testId: string }) {
  const chat = useContext(ChatOf);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const key = "event" in of ? of.event : of.path;
  useEffect(() => {
    if (!chat) return;
    let live = true;
    setError(null);
    laptopImage(chat.machineId, chat.session, of).then((u) => { if (live) setUrl(u); },
      (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat?.machineId, chat?.session, key, tick]);
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" data-testid={testId} title={name}
        style={{ display: "block", borderRadius: 10, overflow: "hidden", lineHeight: 0 }}>
        <img data-testid={`${testId}-image`} src={url} alt={name}
          style={{ maxWidth: 220, maxHeight: 260, objectFit: "cover", display: "block" }} />
      </a>
    );
  }
  return (
    <button data-testid={testId} disabled={!error} onClick={() => setTick((t) => t + 1)}
      style={{ width: 160, height: 110, borderRadius: 10, border: `1px solid ${error ? C.red : C.line}`,
        background: C.bg, color: error ? C.red : C.dim, fontFamily: SANS, fontSize: 12, padding: 8,
        display: "flex", alignItems: "center", justifyContent: "center", gap: 6, textAlign: "center",
        cursor: error ? "pointer" : "default", whiteSpace: "normal" }}>
      {error ? <span data-testid={`${testId}-error`}>{error} — tap to try again</span>
        : <><Loader2 size={14} className="animate-spin" /> picture</>}
    </button>
  );
}

/** Who said it, as the design kit draws a chat: a round mark, the name, the time. */
function Speaker({ mine, ts, by, children }: { mine: boolean; ts?: string; by?: string; children: React.ReactNode }) {
  const chat = useContext(ChatOf);
  const email = useApp((s) => s.identityEmail);
  const t = ts ? new Date(ts) : null;
  const time = t && !Number.isNaN(t.getTime()) ? t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    // yours on the right, as a chat reads; the agent's on the left
    <div className="flex" data-testid={mine ? "speaker-you" : by ? "speaker-teammate" : "speaker-agent"}
      style={{ gap: 10, alignItems: "flex-start", minWidth: 0, flexDirection: mine ? "row-reverse" : "row" }}>
      <span aria-hidden="true" style={{ width: 30, height: 30, borderRadius: 999, flex: "none", display: "flex",
        alignItems: "center", justifyContent: "center", fontFamily: SANS, fontSize: 13, fontWeight: 600,
        background: "var(--axor-surface-subtle)", border: `1px solid ${C.line}`, color: C.text }}>
        {mine || by ? (by || email || "Y").charAt(0).toUpperCase() : (
          <svg viewBox="240 300 774 646" style={{ width: 16, height: 14 }}>
            <path style={{ fill: C.text }} d="M627 300 L240 946 H419 L627 548 Z" />
            <path style={{ fill: "var(--axor-mark)" }} d="M627 300 L1014 946 H835 L627 548 Z" />
          </svg>
        )}
      </span>
      <div style={mine ? { minWidth: 0, maxWidth: "85%", display: "flex", flexDirection: "column", alignItems: "flex-end" }
        : { flex: 1, minWidth: 0 }}>
        <div className="flex items-baseline" style={{ gap: 8, fontFamily: SANS, marginBottom: 2,
          flexDirection: mine ? "row-reverse" : "row" }}>
          <span style={{ fontSize: 14, fontWeight: 650, color: C.text }}>
            {mine ? "You" : by ? by : chat?.agent ? `Agent (${chat.agent})` : "Agent"}</span>
          {time && <span style={{ fontSize: 12, color: C.dim }}>{time}</span>}
        </div>
        {children}
      </div>
    </div>
  );
}

const EventRow = memo(function EventRow({ e }: { e: RemoteEvent }) {
  const email = useApp((st) => st.identityEmail);
  const [open, setOpen] = useState(false);
  if (e.role === "user" && e.image) {
    return (
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <LaptopImage of={{ event: e.id }} name="picture" testId="event-user-image" />
      </div>
    );
  }
  if (e.role === "user" || e.role === "assistant") {
    const mine = e.role === "user";
    // a teammate's, on a team runner: a message, but not yours
    const other = mine && e.by && e.by !== email?.toLowerCase() ? e.by : undefined;
    const said = mine ? splitAttached(dropImageRefs(e.text)) : { text: e.text, files: [] };
    // only "[Image #N]" and the header: the picture is the next event
    if (mine && !said.text.trim() && !said.files.length) return null;
    return (
      // as drawn: each message under who said it and when
      <Speaker mine={mine && !other} by={other} ts={e.ts}>
        <div data-testid={`event-${e.role}`} style={mine ? {
          whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5, fontSize: 15,
          color: e.is_error ? C.red : C.text, minWidth: 0, maxWidth: "100%",
          background: "var(--axor-selection)", borderRadius: "16px 16px 4px 16px", padding: "10px 14px",
          ...(e.is_error ? { border: `1px solid ${C.red}`, borderRadius: 12, padding: "8px 12px" } : {}),
        } : {
          whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5, fontSize: 15,
          color: e.is_error ? C.red : C.text, padding: "0 2px", minWidth: 0, maxWidth: "100%",
          ...(e.is_error ? { border: `1px solid ${C.red}`, borderRadius: 12, padding: "8px 12px" } : {}),
        }}>
          {said.files.length ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {said.text && <span>{said.text}</span>}
              {/* a picture sent from here shows from here; another, from the laptop */}
              {said.files.filter((f) => !sentImages.has(f.name) && PICTURE.test(f.name)).map((f) => (
                <LaptopImage key={f.path} of={{ path: f.path }} name={f.name} testId="event-user-file" />
              ))}
              <AttachmentChips files={said.files.filter((f) => sentImages.has(f.name) || !PICTURE.test(f.name))
                .map((f) => ({ name: f.name, url: sentImages.get(f.name) }))} testId="event-user-file" big />
            </div>
          ) : mine ? said.text : <ChatMarkdown text={e.text} file={fileLink} />}
        </div>
        {!mine && e.text.trim() && (
          <div style={{ marginTop: 2, marginLeft: -4 }}>
            <CopyButton text={e.text} testId="event-assistant-copy" />
          </div>
        )}
      </Speaker>
    );
  }
  // a call Axor's rules refused: not an error of the agent's — one quiet line
  // that says what the rule said; the agent went on (one stopped on it asks
  // in the Inbox: "allow once")
  const ruled = e.role === "tool_result" && e.is_error ? axorRefusal(e.text) : null;
  if (ruled !== null) {
    return (
      <div data-testid="event-refused" className="flex items-start" style={{ gap: 6, fontFamily: SANS, fontSize: 13,
        color: C.amber, padding: "2px 6px", lineHeight: 1.45 }}>
        <ShieldX size={14} style={{ flexShrink: 0, marginTop: 2 }} />
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          Axor's rule refused this{ruled ? <span style={{ color: C.mut }}>: {ruled}</span> : null}
        </span>
      </div>
    );
  }
  // tool calls and their results: one collapsed line, opened on demand
  const color = e.is_error ? C.red : e.role === "tool" ? C.mut : C.dim;
  const firstLine = e.text.split("\n", 1)[0];
  const more = e.text.length > firstLine.length;
  return (
    <div data-testid={`event-${e.role}`} style={{ fontFamily: SANS, fontSize: 13, color,
      border: `1px solid ${e.is_error ? C.red : "transparent"}`, borderRadius: 10, padding: "2px 6px" }}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open}
        style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", textAlign: "left", background: "none",
          border: "none", padding: 0, cursor: "pointer", color, fontFamily: SANS, fontSize: 13, minWidth: 0 }}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {e.role === "tool_result" && <span style={{ flexShrink: 0 }}>↳</span>}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
          {e.role === "tool_result" && !firstLine ? (e.is_error ? "error" : "result") : firstLine}
          {!open && more ? " …" : ""}
        </span>
      </button>
      {open && (
        <pre style={{ margin: "4px 0 2px 16px", whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: MONO,
          fontSize: 13, color: e.is_error ? C.red : C.mut, lineHeight: 1.45 }}>{e.text}</pre>
      )}
    </div>
  );
});

/** What Axor's hook said when it refused a call, as the agent's transcript
 *  carries it ("PreToolUse:Bash hook … axor: <why>"): the why; null when the
 *  error is the tool's own. */
export function axorRefusal(text: string): string | null {
  const m = /(?:^|[\s:\]"'])axor: ([^\n]*)/.exec(text);
  return m ? m[1].trim().replace(/["'\]]+$/, "") : null;
}

// ── new session ──────────────────────────────────────────────────────────────

// the one profile of a machine with no profiles file (axor_wrap.remote.profiles.DEFAULT)
const IMPLICIT_PROFILE = "default";
const NEW_FOLDER = "\u0000new";
// a tree recipe of one agent is what New session starts anyway
const ONE_AGENT_RECIPE = "quick";

/** What New session picked for a recipe's step; unpicked: as the recipe says. */
interface StepPick { agent?: RemoteAgent; model?: string; account?: string }
interface Step { name: string; node: TreeNodeSpec; agent: RemoteAgent; model: string;
                 accounts: Account[]; account: Account | undefined }

/** A recipe's steps as they will run: the recipe's node with the agent and
 *  model picked here (another agent: its default model, and the fallback the
 *  recipe's own agent when it was the one picked), and the account it runs on. */
export function recipeSteps(recipe: TreeRecipe, picks: Record<string, StepPick>, machine: Machine | undefined,
                            folder: string | null): Step[] {
  return Object.entries(recipe.nodes).map(([name, n]) => {
    const p = picks[name] ?? {};
    const agent = (p.agent ?? n.agent) as RemoteAgent;
    const model = p.model ?? (agent === n.agent ? n.model ?? "" : "");
    const node: TreeNodeSpec = { ...n, agent };
    if (model) node.model = model; else delete node.model;
    if (agent !== n.agent) {
      delete node.fallback_model;
      delete node.fallback_account;
      if (node.fallback === agent) node.fallback = n.agent;
      if (node.fallback === agent) delete node.fallback;
    }
    const accounts = accountsOf(machine, agent, true);
    const account = accounts.find((a) => a.id === p.account) ?? accountFor(machine, agent, folder, true).account;
    return { name, node, agent, model, accounts, account };
  });
}

/** Claude Code, Codex or Qwen Code, side by side. */
function AgentPick({ value, onChange }: { value: RemoteAgent; onChange: (a: RemoteAgent) => void }) {
  return (
    <div className="flex" role="group" aria-label="agent" style={{ gap: 3, padding: 3, background: C.panel,
      border: `1px solid ${C.line}`, borderRadius: 12 }}>
      {(["claude-code", "codex", "qwen-code"] as RemoteAgent[]).map((a) => (
        <button key={a} onClick={() => onChange(a)} aria-pressed={value === a}
          style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 7,
            border: "none", borderRadius: 9, padding: "6px 0", cursor: "pointer", fontFamily: SANS, fontSize: 14,
            background: value === a ? "var(--axor-selection)" : "none", color: value === a ? C.text : C.mut,
            fontWeight: value === a ? 600 : 400 }}>
          <AgentAvatar agent={a} size={22} />{AGENT_LABEL[a]}
        </button>
      ))}
    </div>
  );
}

/** One step of the picked recipe: its name, and who does it — agent (when the
 *  plan mixes them), model, account. */
function RecipeStep({ step, first, accounts, agents, pick }: {
  step: Step; first: boolean; accounts: boolean; agents: boolean; pick: (p: StepPick) => void;
}) {
  const sel: React.CSSProperties = { ...field, borderRadius: 10, padding: "7px 8px", fontSize: 14,
                                     flex: "1 1 110px", minWidth: 0 };
  const models = MODELS[step.agent];
  return (
    <div data-testid={`new-session-step-${step.name}`}
      style={{ padding: "10px 14px", borderTop: first ? "none" : rowLine, display: "flex", flexDirection: "column", gap: 6 }}>
      <span className="cap-first" style={{ fontFamily: SANS, fontSize: 14, fontWeight: 600, color: C.text }}>
        {step.name}{(step.node.count ?? 1) > 1 ? ` ×${step.node.count}` : ""}
      </span>
      <div className="flex flex-wrap" style={{ gap: 6 }}>
        {agents && (
          <select aria-label={`${step.name}: agent`} data-testid={`new-session-step-agent-${step.name}`} value={step.agent}
            onChange={(e) => pick({ agent: e.target.value as RemoteAgent, model: undefined, account: undefined })} style={sel}>
            {(["claude-code", "codex", "qwen-code"] as RemoteAgent[]).map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
          </select>
        )}
        <select aria-label={`${step.name}: model`} data-testid={`new-session-step-model-${step.name}`}
          value={step.model} onChange={(e) => pick({ model: e.target.value })} style={sel}>
          {(models.includes(step.model) ? models : [...models, step.model]).map((m) => (
            <option key={m} value={m}>{m || "default model"}</option>
          ))}
        </select>
        {accounts && step.accounts.length > 1 && step.account && (
          <select aria-label={`${step.name}: account`} data-testid={`new-session-step-account-${step.name}`}
            value={step.account.id} onChange={(e) => pick({ account: e.target.value })} style={sel}>
            {step.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        )}
      </div>
    </div>
  );
}

function NewSession({ hosts, send, access, runner }: {
  hosts: RemoteHost[]; send: SendFn; access: (h: RemoteHost) => Access;
  /** Run on a runner: the team's runner to start with */
  runner?: string;
}) {
  // the team's runners this person may use, online and running recipes: a
  // recipe is queued on the plane, no pairing needed — one agent to chat with is not
  const runners = useTeamRunners();
  const online = [...hosts.filter((h) => h.online),
    ...runners.filter((m) => !hosts.some((h) => h.machine_id === m.machine_id)).map((m): RemoteHost => ({ machine_id: m.machine_id, host: m.host, online: true, last_seen: m.last_seen,
                                         sessions: [] }))];
  const isRunner = (id: string | undefined) => runners.some((m) => m.machine_id === id);
  const [machineId, setMachineId] = useState(runner ?? "");
  useEffect(() => { if (runner) setMachineId(runner); }, [runner]);
  const phone = useOnPhone();
  const [agent, setAgent] = useState<RemoteAgent>("claude-code");
  const [folder, setFolder] = useState("");         // "": none picked yet — Start waits for one
  const [folderName, setFolderName] = useState("");
  const [accountPick, setAccountPick] = useState<string | null>(null);   // null: as the settings say
  const [prompt, setPrompt] = useState("");
  const [terminal, setTerminal] = useState("");     // "" = the machine decides
  const [recipeId, setRecipeId] = useState("");     // "": one agent, this session; else a tree recipe
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // the spawn sent, and the machine's refusal of it (QA-518: only a toast
  // said so, gone in seconds, while the form still said "sent")
  const [sent, setSent] = useState<{ machine: string; cmd: SentCommand } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  // the session the spawn makes: the first new row of the agent in the folder
  // (a new folder: by its name) — opened as soon as the machine lists it
  const [awaiting, setAwaiting] = useState<{ machine: string; known: Set<string>; agent: RemoteAgent;
                                             folder: string | null; name: string | null } | null>(null);
  useEffect(() => onRemoteFrame((machine, frame) => {
    if (frame.type === "result" && !frame.ok && sent && machine === sent.machine && answers(frame, sent.cmd)) {
      setRefused(frame.error || "the machine did not say why");
      setDone(false);
      setAwaiting(null);
    }
  }), [sent]);
  const started = awaiting && hosts.find((h) => h.machine_id === awaiting.machine)?.sessions.find((x) =>
    !awaiting.known.has(x.id) && x.agent === awaiting.agent && x.status !== "ended"
    && (awaiting.folder !== null ? folderKey(x.cwd) === awaiting.folder : basename(x.cwd) === awaiting.name));
  useEffect(() => {
    if (started && awaiting) {
      navigate(`sessions/${encodeURIComponent(awaiting.machine)}/${encodeURIComponent(started.id)}`);
    }
  }, [started, awaiting]);
  useEffect(() => {
    if (!awaiting) return;
    const t = setTimeout(() => setAwaiting(null), RESUME_ROW_WAIT_MS);
    return () => clearTimeout(t);
  }, [awaiting]);
  // a refusal stays until the form is changed (or closed)
  useEffect(() => setRefused(null), [machineId, agent, folder, folderName, accountPick, prompt, terminal, recipeId]);
  // another machine or agent: the account follows the settings again (a folder
  // picked after it keeps it: the account was chosen, the folder only follows)
  useEffect(() => setAccountPick(null), [machineId, agent]);
  // what each step of a recipe runs as, picked here: another recipe starts over
  const [stepPicks, setStepPicks] = useState<Record<string, StepPick>>({});
  useEffect(() => setStepPicks({}), [recipeId, machineId]);
  // what was sent said for what it was: another recipe is another form
  useEffect(() => setDone(false), [recipeId]);

  // the first online machine, until one is picked
  const chosen = online.find((h) => h.machine_id === machineId) ?? online[0];
  const mine = useMyMachines();
  const machine = [...mine, ...runners].find((m) => m.machine_id === chosen?.machine_id);
  const machinesLoading = useMachinesLoading();
  // the repositories the machine reports first (its heartbeat's `repos`), then
  // the folders its sessions ran in that are none of them
  const folders = useMemo(() => {
    const repos = machine?.repos ?? [];
    const isRepo = new Set(repos.map((r) => folderKey(r.path)));
    return [...knownFolders([], repos),
            ...knownFolders(chosen?.sessions ?? [], repos).filter((f) => !isRepo.has(folderKey(f.path)))];
  }, [chosen, machine]);
  // a recipe runs as a tree on the machine's worker: the task is its prompt,
  // and it runs in one of the repositories the worker serves (or a new folder)
  const guest = isGuestToken(useApp((s) => s.apiToken));
  // a coding menu has no Agents: a queued tree run shows in Sessions' list
  const coding = useApp((s) => s.journey) === "coding";
  const recipesQ = useQuery({ queryKey: ["tree-recipes"], queryFn: api.treeRecipes, enabled: !guest });
  const recipes = (recipesQ.data?.recipes ?? []).filter((r) => r.id !== ONE_AGENT_RECIPE);
  // the free plan runs one agent family per tree: a recipe of two is the paid plan's
  const oneFamily = !!recipesQ.data && !recipesQ.data.mixed_ok;
  const recipe = recipes.find((r) => r.id === recipeId && !(oneFamily && r.mixed));
  const scopes = useScopes();
  const shown = useMemo(() => recipe ? knownFolders([], machine?.repos ?? []) : folders, [recipe, folders, machine]);
  // one of them, or a new one the machine makes — picked, never assumed: a
  // folder of another machine picked before is no pick here
  const where: string | null = folder === NEW_FOLDER ? NEW_FOLDER
    : shown.find((f) => f.path === folder)?.path ?? null;
  const folderWrong = where === null ? "pick a folder"
    : where === NEW_FOLDER ? folderNameProblem(folderName)
    : recipe && !prompt.trim() ? "say what to do" : null;
  // the machine's accounts of this agent: the folder's (Settings → machines), else the default
  // (never one on a provider the team's policy turned off: said below instead)
  const accounts = accountsOf(machine, agent, true);
  const turnedOff = accountsOf(machine, agent).filter((a) => a.refused);
  const ruled = accountFor(machine, agent, where === NEW_FOLDER ? null : where, true);
  const account = accounts.find((a) => a.id === accountPick) ?? ruled.account;
  // a recipe's steps, each as it runs: its agent, model and account as picked
  // here, else as the recipe says (the account: the folder's, else the default)
  const stepAccounts = !!machine?.capabilities?.includes("step_accounts");
  const steps = recipe ? recipeSteps(recipe, stepPicks, machine, where === NEW_FOLDER ? null : where) : [];
  const families = new Set(steps.map((x) => x.agent));
  // one terminal is no choice
  const terminals = chosen?.terminals ?? [];
  const asTerminal = terminals.length > 1 && terminals.includes(terminal) ? terminal : null;

  const onRunner = isRunner(chosen?.machine_id);
  const blocked = !chosen ? null
    : onRunner && !recipe && access(chosen).kind !== "paired" ? RUNNER_JOINING
    : !recipe ? spawnBlocked(access(chosen), phone)
    : scopes && scopes.length > 0 && !scopes.includes("operate") ? "your access may not run agent trees"
    : !machine?.jobs?.includes("tree_run")
      ? `${chosen.host || "this machine"} does not run recipes — update axor-wrap there` : null;

  const submit = async () => {
    if (!chosen || !where || folderWrong || busy || blocked) return;
    if (recipe) {
      setBusy(true);
      try {
        const spec = toSpec(prompt, fromNodes(Object.fromEntries(steps.map((x) => [x.name, x.node]))));
        if (stepAccounts) {
          for (const x of steps) if (x.account && spec.nodes[x.name]) spec.nodes[x.name].account = x.account.id;
        }
        await api.queueTreeRun(chosen.machine_id, {
          ...spec, recipe: recipe.id,
          ...(where === NEW_FOLDER ? { new_folder: folderName } : { repo: where }),
        });
        setDone(true);
        setRefused(null);
        setPrompt("");
      } catch (e) {
        setRefused(errText(e));
        setDone(false);
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    const waitFor = { machine: chosen.machine_id, known: new Set(chosen.sessions.map((x) => x.id)), agent,
                      folder: where === NEW_FOLDER ? null : folderKey(where),
                      name: where === NEW_FOLDER ? folderName.trim() : null };
    const ok = await send(chosen.machine_id, {
      type: "spawn", agent, ...(where === NEW_FOLDER ? { new_folder: folderName } : { cwd: where }),
      prompt: prompt.trim(), profile: null, terminal: asTerminal,
      ...(account ? { account: account.id } : {}),
    });
    setBusy(false);
    if (ok) {
      setDone(true);
      setRefused(null);
      setPrompt("");
      setSent({ machine: chosen.machine_id, cmd: ok });
      setAwaiting(waitFor);
    }
  };

  const row: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 };
  const lbl: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.mut, margin: "0 0 0 2px" };
  return (
    <div data-testid="new-session" style={{ overflowY: "auto", maxWidth: 560 }}>
      <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", margin: "0 0 16px" }}>New session</h1>
      {online.length === 0 ? (
        <NoMachineOnline hosts={hosts} />
      ) : (
        <>
          <label style={row}>
            <span style={lbl}>What should it do?</span>
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3}
              placeholder={recipe ? "what the agents should do" : "what to do (may be left empty)"}
              style={{ ...field, resize: "vertical", borderRadius: 14, padding: "12px 14px", fontSize: 15, lineHeight: 1.45 }}
              data-testid="new-session-prompt" />
          </label>
          <label style={row}>
            <span style={lbl}>Where</span>
            <select value={chosen?.machine_id ?? ""} onChange={(e) => setMachineId(e.target.value)}
              style={{ ...field, borderRadius: 12, padding: "11px 12px", fontSize: 15 }}>
              {online.map((h) => <option key={h.machine_id} value={h.machine_id}>
                {machineName(h.machine_id, h.host, [...mine, ...runners])}{isRunner(h.machine_id) ? " · team runner" : ""}</option>)}
            </select>
          </label>
          {recipes.length > 0 && (
            <div style={row}>
              <span style={lbl}>How</span>
              <div role="radiogroup" aria-label="recipe" data-testid="new-session-recipes" style={rowsCard}>
                {[{ id: "", name: "one agent", about: "One session you can chat with", mixed: false }, ...recipes].map((r, i) => {
                  const on = r.id === (recipe?.id ?? "");
                  // two agent families on the free plan: shown, and said why it cannot be picked
                  const locked = oneFamily && r.mixed;
                  if (locked) return (
                    <div key={r.id} data-testid="new-session-recipe-locked"
                      style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "12px 16px",
                        borderTop: i ? rowLine : "none" }}>
                      <Lock size={16} style={{ color: C.dim, flex: "none", marginTop: 3, marginLeft: 2 }} aria-hidden="true" />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span className="cap-first" style={{ display: "block", fontFamily: SANS, fontSize: 15,
                          fontWeight: 500, color: C.mut }}>{r.name}</span>
                        <span style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 1,
                          overflowWrap: "anywhere" }}>
                          Two agent families in one run are on the paid plan; yours runs one at a time.{" "}
                          <button data-testid="new-session-recipe-pricing" onClick={() => navigate("pricing?for=coding")}
                            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
                              fontFamily: SANS, fontSize: 13 }}>See plans</button>
                        </span>
                      </span>
                    </div>
                  );
                  return (
                    <div key={r.id} onClick={() => setRecipeId(r.id)}
                      style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "12px 16px", cursor: "pointer",
                        borderTop: i ? rowLine : "none", background: on ? "color-mix(in srgb, var(--axor-accent) 6%, transparent)" : "none" }}>
                      <span aria-hidden="true" style={{ width: 20, height: 20, flex: "none", borderRadius: "50%",
                        marginTop: 1, boxSizing: "border-box",
                        border: on ? `6px solid ${C.accent}` : "2px solid var(--axor-border-strong)" }} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <button role="radio" aria-checked={on} onClick={() => setRecipeId(r.id)}
                          data-testid="new-session-recipe" className="cap-first"
                          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left",
                            fontFamily: SANS, fontSize: 15, fontWeight: 500, color: C.text }}>
                          {r.name}
                        </button>
                        {!on && r.about && (
                          <span style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 1,
                            overflowWrap: "anywhere" }}>{r.about}</span>
                        )}
                        {on && (r.id === "" ? (
                          <span style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 1 }}>
                            {r.about}</span>
                        ) : recipe && (
                          <span data-testid="new-session-recipe-about"
                            style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 1,
                              overflowWrap: "anywhere" }}>
                            {recipe.about || `your team's recipe${recipe.by ? `, saved by ${recipe.by}` : ""}`}

                          </span>
                        ))}
                      </span>
                    </div>
                  );
                })}
                <button data-testid="new-session-edit-recipes" onClick={() => navigate("sessions/recipes")}
                  style={{ display: "block", width: "100%", background: "none", border: "none", borderTop: rowLine,
                    padding: "10px 16px", cursor: "pointer", textAlign: "left",
                    fontFamily: SANS, fontSize: 14, color: C.steel }}>
                  edit recipes →
                </button>
              </div>
            </div>
          )}
          {recipe && steps.length > 0 && (
            <div style={row}>
              <span style={lbl}>Who does each step</span>
              {oneFamily && (
                <>
                  <AgentPick value={steps[0].agent} onChange={(a) => setStepPicks((all) => Object.fromEntries(
                    steps.map((x) => [x.name, { ...all[x.name], agent: a, model: undefined, account: undefined }])))} />
                  <span data-testid="new-session-one-family" style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
                    every step runs on one agent on your plan — mixing them is the paid plan
                  </span>
                </>
              )}
              <div data-testid="new-session-steps" style={rowsCard}>
                {steps.map((x, i) => (
                  <RecipeStep key={x.name} step={x} first={i === 0} accounts={stepAccounts} agents={!oneFamily}
                    pick={(p) => setStepPicks((all) => ({ ...all, [x.name]: { ...all[x.name], ...p } }))} />
                ))}
              </div>
              {!stepAccounts && machine && accountsOf(machine).length > 1 && (
                <span data-testid="new-session-steps-no-accounts" style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
                  {chosen?.host || "this machine"} runs every step on its default account — update axor-wrap there
                  to pick one per step
                </span>
              )}
            </div>
          )}
          {!recipe && <div style={row}>
            <span style={lbl}>Agent</span>
            <AgentPick value={agent} onChange={setAgent} />
            {agent === "qwen-code" && (
              <span data-testid="new-session-qwen-rules" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.5 }}>
                {QWEN_RULES}
              </span>
            )}
          </div>}
          <div style={{ ...row, marginTop: -4 }}>
            <div role="radiogroup" aria-label="folder" data-testid="new-session-folders"
              style={{ ...rowsCard, display: "flex", flexDirection: "column", maxHeight: 236, overflowY: "auto",
                ...(shown.length ? {} : { border: "none", background: "none" }) }}>
              {shown.map((f, i) => {
                const on = f.path === where;
                return (
                  <button key={f.path} role="radio" aria-checked={on} onClick={() => setFolder(f.path)}
                    data-testid="new-session-folder" title={f.path}
                    style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", minWidth: 0,
                      background: on ? "color-mix(in srgb, var(--axor-accent) 8%, transparent)" : "none", border: "none",
                      borderTop: i ? rowLine : "none", padding: "10px 14px", cursor: "pointer", color: C.text }}>
                    <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
                      <span style={{ fontFamily: SANS, fontSize: 15, fontWeight: on ? 600 : 400, overflow: "hidden",
                        textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.label}</span>
                      <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim, overflow: "hidden",
                        textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.path}</span>
                    </span>
                    {on && <Check size={16} style={{ color: C.accent, flex: "none" }} />}
                  </button>
                );
              })}
              {shown.length === 0 && machinesLoading && (
                <Waiting words="loading folders…" testId="new-session-folders-loading" />
              )}
              {shown.length === 0 && !machinesLoading && (
                <span data-testid="new-session-no-folders" style={{ fontFamily: MONO, fontSize: 13, color: C.dim, lineHeight: 1.5 }}>
                  {chosen?.host || "this machine"} reports no repositories yet — they show here once an agent has
                  worked in one there
                </span>
              )}
            </div>
            {/* a new folder is its own choice, never what an unpicked form falls back to */}
            <button role="radio" aria-checked={where === NEW_FOLDER} onClick={() => setFolder(NEW_FOLDER)}
              data-testid="new-session-new-folder"
              style={{ background: "none", border: "none", padding: "4px 2px", cursor: "pointer", textAlign: "left",
                alignSelf: "flex-start", fontFamily: SANS, fontSize: 14, display: "flex", alignItems: "center", gap: 6,
                color: where === NEW_FOLDER ? C.text : C.steel, fontWeight: where === NEW_FOLDER ? 600 : 400 }}>
              <Plus size={15} /> new folder…
            </button>
            {where === null && (
              <span data-testid="new-session-folder-pick" style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
                pick where the agent works
              </span>
            )}
            {where === NEW_FOLDER && (
              <>
                <input value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="my-app"
                  aria-label="new folder's name" style={field} data-testid="new-session-folder-name" />
                <span data-testid="new-session-folder-note"
                  style={{ fontFamily: MONO, fontSize: 12, color: folderName && folderWrong ? C.amber : C.dim,
                    lineHeight: 1.5, overflowWrap: "anywhere" }}>
                  {folderName && folderWrong ? folderWrong : chosen && newFolderWhere({ host: chosen.host,
                    platform: machine?.platform })}
                </span>
              </>
            )}
          </div>
          {!recipe && accounts.length > 1 && account && (
            <div style={row}>
              <span style={lbl}>Account</span>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="account"
                data-testid="new-session-accounts">
                {accounts.map((a) => (
                  <button key={a.id} role="radio" aria-checked={a.id === account.id} onClick={() => setAccountPick(a.id)}
                    data-testid="new-session-account" style={chip(a.id === account.id, a.color)}>
                    <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 10, marginRight: 6,
                      background: a.color }} />
                    {a.label}
                  </button>
                ))}
              </div>
              <span data-testid="new-session-account-why"
                style={{ fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.5, overflowWrap: "anywhere" }}>
                {account.id === ruled.account?.id ? ruled.why : `chosen for this session — ${ruled.why}`}
                {" · "}
                <button onClick={() => navigate("settings", { tab: "machines" })} data-testid="new-session-account-settings"
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
                    fontFamily: SANS, fontSize: 12 }}>
                  settings
                </button>
              </span>
            </div>
          )}
          {!recipe && turnedOff.length > 0 && (
            <div data-testid="new-session-turned-off" style={{ fontFamily: SANS, fontSize: 12, color: C.dim,
              lineHeight: 1.6, marginTop: -6, marginBottom: 12, overflowWrap: "anywhere" }}>
              {turnedOff.map((a) => <div key={a.id}>not offered: {a.label} — {a.refused}</div>)}
            </div>
          )}
          {!recipe && chosen && where && where !== NEW_FOLDER && (
            <FolderSessions host={chosen} agent={agent} folder={where} account={account?.id ?? null}
              hidden={access(chosen).kind === "plain"
                ? "earlier sessions are listed for a machine paired end to end only" : blocked} send={send} />
          )}
          {!recipe && terminals.length > 1 && (
            <label style={row}>
              <span style={lbl}>Terminal</span>
              <select value={asTerminal ?? ""} onChange={(e) => setTerminal(e.target.value)} style={field}
                data-testid="new-session-terminal">
                <option value="">the usual one</option>
                {terminals.map((t) => <option key={t} value={t}>{TERMINAL_LABEL[t] ?? t}</option>)}
              </select>
            </label>
          )}
          {blocked && chosen && !onRunner && access(chosen).kind === "unpaired" ? (
            <Unpaired machineId={chosen.machine_id} testId="new-session-blocked"
              style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 10, lineHeight: 1.6 }} />
          ) : blocked && (
            <div data-testid="new-session-blocked"
              style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 10, lineHeight: 1.6 }}>
              {blocked}
            </div>
          )}
          <div className="flex flex-col" style={{ gap: 8, marginTop: 8 }}>
            <button data-testid="new-session-submit" onClick={() => void submit()} disabled={!!folderWrong || busy || !!blocked}
              style={btnPrimary({ width: "100%", minHeight: 48, fontSize: 15.5,
                opacity: folderWrong || blocked ? 0.4 : 1 })}>
              {busy && <Loader2 size={14} className="animate-spin" />} Start
            </button>
          </div>
          <LaunchRules testId="new-session-rules" />
          {refused && (
            <div data-testid="new-session-refused" role="alert"
              style={{ fontFamily: SANS, fontSize: 14, color: C.red, marginTop: 10, lineHeight: 1.6 }}>
              {recipe ? "The run was not queued" : "The machine did not start the session"}: {refused}
            </div>
          )}
          {done && (
            <div style={{ fontFamily: SANS, fontSize: 14, color: C.green, marginTop: 10, lineHeight: 1.6 }}>
              {recipe ? coding ? <>Queued. The run shows under Tree runs in the list once the machine starts it.</>
                : <>Queued. The run shows on Agents once the machine starts it.{" "}
                <button onClick={() => navigate("govern")} data-testid="new-session-to-agents"
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
                    fontFamily: SANS, fontSize: 14 }}>Open Agents</button></>
                : awaiting ? <span className="inline-flex items-center gap-2" data-testid="new-session-opening">
                    <Loader2 size={12} className="animate-spin" /> starting — it opens here once the machine lists it</span>
                : "Command sent. The session shows up in the list once the machine starts it."}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** How long to wait for the machine's list of a folder's earlier sessions. */
const FOLDER_SESSIONS_WAIT_MS = 20000;
/** How long a resumed session's row may take to show up before the phone stops waiting. */
const RESUME_ROW_WAIT_MS = 60000;
const FOLDER_SESSIONS_SHOWN = 10;

/** "Continue in this folder": the folder's earlier sessions of the agent, from
 *  its own history on the laptop (any age, ones Axor never saw too). One tap
 *  resumes one in a new pane there and opens its chat; one running now opens
 *  its screen instead, when Axor lists it. */
function FolderSessions({ host, agent, folder, account, hidden, send }: {
  host: RemoteHost; agent: RemoteAgent; folder: string; account: string | null;
  hidden: string | null; send: SendFn;
}) {
  const machineId = host.machine_id;
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [list, setList] = useState<RemoteFolderSession[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  // the one being resumed: its command, then the row the machine lists for it
  const [opening, setOpening] = useState<{ sid: string; sent: SentCommand | null } | null>(null);
  const [refused, setRefused] = useState<{ sid: string; text: string } | null>(null);
  const asked = useRef<string | null>(null);
  const off = hidden ?? (!host.online ? "the machine is offline" : null);

  useEffect(() => {
    setList([]); setMore(false); setRefused(null); setOpening(null); setProblem(null);
    if (off) return;
    setState("loading");
    let live = true;
    let t: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const sent = await send(machineId, { type: "folder_sessions", agent, folder, ...(account ? { account } : {}) }, true);
      if (!live) return;
      if (!sent || !sent.id) { setProblem("could not ask the machine"); setState("error"); return; }
      asked.current = sent.id;
      t = setTimeout(() => {
        if (!live || asked.current !== sent.id) return;
        setProblem("the machine did not answer"); setState("error");
      }, FOLDER_SESSIONS_WAIT_MS);
    })();
    return () => { live = false; asked.current = null; if (t) clearTimeout(t); };
  }, [machineId, agent, folder, account, off, send]);

  useEffect(() => onRemoteFrame((m, frame) => {
    if (m !== machineId || !("id" in frame) || typeof frame.id !== "string") return;
    if (frame.id === asked.current) {
      asked.current = null;
      if (frame.type === "folder_sessions") {
        setList(frame.ok ? frame.sessions : []);
        setProblem(frame.ok ? null : frame.error || "the machine did not say why");
        setState(frame.ok ? "ready" : "error");
      } else if (frame.type === "result" && !frame.ok) {
        setProblem(frame.error || "the machine did not say why");
        setState("error");
      }
    } else if (frame.type === "result" && opening?.sent && answers(frame, opening.sent) && !frame.ok) {
      setRefused({ sid: opening.sid, text: frame.error || "the machine did not say why" });
      setOpening(null);
    }
  }), [machineId, opening]);

  // resumed: its row shows up once the laptop's pane is open — then its chat
  const rowId = opening?.sent ? `${agent}:${opening.sid}` : null;
  const listed = rowId ? host.sessions.find((x) => x.id === rowId && x.status !== "ended") : undefined;
  useEffect(() => {
    if (listed) navigate(`sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(listed.id)}`);
  }, [listed, machineId]);
  useEffect(() => {
    if (!opening?.sent) return;
    const t = setTimeout(() => {
      setRefused({ sid: opening.sid, text: "the laptop did not show it yet — look for it in the session list" });
      setOpening(null);
    }, RESUME_ROW_WAIT_MS);
    return () => clearTimeout(t);
  }, [opening]);

  const resume = async (s: RemoteFolderSession) => {
    if (opening) return;
    setRefused(null);
    setOpening({ sid: s.session_id, sent: null });
    const sent = await send(machineId, { type: "resume", agent, session_id: s.session_id, folder,
      ...(account ? { account } : {}) }, true);
    if (!sent) {
      setRefused({ sid: s.session_id, text: "could not reach the machine" });
      setOpening(null);
      return;
    }
    setOpening({ sid: s.session_id, sent });
  };

  const small: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.dim, lineHeight: 1.5 };
  const shown = more ? list : list.slice(0, FOLDER_SESSIONS_SHOWN);
  return (
    <div data-testid="folder-sessions" style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 12 }}>
      <span style={label}>CONTINUE IN THIS FOLDER</span>
      {off ? (
        <span data-testid="folder-sessions-off" style={small}>{off}</span>
      ) : state === "loading" ? (
        <span data-testid="folder-sessions-loading" className="flex items-center gap-2" style={small}>
          <Loader2 size={12} className="animate-spin" /> looking for earlier sessions…
        </span>
      ) : state === "error" ? (
        <span data-testid="folder-sessions-error" style={{ ...small, color: C.amber, overflowWrap: "anywhere" }}>
          {problem}
        </span>
      ) : list.length === 0 ? (
        <span data-testid="folder-sessions-empty" style={small}>No earlier sessions here</span>
      ) : (
        <>
          {shown.map((s) => {
            const busy = opening?.sid === s.session_id;
            const open = s.running && s.session;
            const why = refused?.sid === s.session_id ? refused.text : null;
            return (
              <div key={s.session_id} style={{ minWidth: 0 }}>
                <button data-testid="folder-session" data-session={s.session_id}
                  disabled={(s.running && !s.session) || (!!opening && !busy)}
                  onClick={() => (open ? navigate(`sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(s.session!)}`)
                    : void resume(s))}
                  style={{ display: "block", width: "100%", textAlign: "left", borderRadius: 12, padding: "8px 11px",
                    background: C.panel, border: `1px solid ${busy ? C.steel : C.line}`, minWidth: 0,
                    cursor: (s.running && !s.session) || opening ? "default" : "pointer",
                    opacity: !!opening && !busy ? 0.5 : 1 }}>
                  <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700, overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.title || "untitled session"}</div>
                  <div data-testid="folder-session-meta" style={{ ...small, marginTop: 2, overflow: "hidden",
                    textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {busy ? (
                      <span className="flex items-center gap-2" style={{ color: C.mut }}>
                        <Loader2 size={11} className="animate-spin" /> opening a terminal on the laptop…
                      </span>
                    ) : s.running ? (
                      <span data-testid="folder-session-running" style={{ color: C.green }}>
                        {s.session ? "running — open it" : "running in a terminal on the laptop"}
                      </span>
                    ) : folderSessionWords(s)}
                  </div>
                </button>
                {why && (
                  <div data-testid="folder-session-refused" role="alert"
                    style={{ ...small, color: C.red, marginTop: 3, overflowWrap: "anywhere" }}>{why}</div>
                )}
              </div>
            );
          })}
          {list.length > FOLDER_SESSIONS_SHOWN && !more && (
            <button data-testid="folder-sessions-more" onClick={() => setMore(true)}
              style={{ background: "none", border: "none", padding: "2px 0", cursor: "pointer", alignSelf: "flex-start",
                fontFamily: SANS, fontSize: 13, color: C.steel }}>
              Show more ({list.length - FOLDER_SESSIONS_SHOWN})
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** "2 h ago · 14 turns · claude-opus-4-1" */
function folderSessionWords(s: RemoteFolderSession): string {
  const turns = `${s.turns}${s.turns_more ? "+" : ""} turn${s.turns === 1 && !s.turns_more ? "" : "s"}`;
  return [seenAgo(s.updated), turns, s.model].filter(Boolean).join(" · ");
}

/** "12 min ago", "3 h ago": when a machine was last heard from. */
function seenAgo(ts: string | null | undefined, now = Date.now()): string {
  // no time at all read as 1970: "20799 days ago"
  const t = ts ? new Date(ts).getTime() : NaN;
  if (Number.isNaN(t) || t <= 0) return "a while ago";
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** What starts Axor on a machine again, by its system (axor_wrap/service.py):
 *  the service `axor-wrap connect` installed, else the daemon by hand. */
export function startCommand(platform?: string | null): { cmd: string; where: string } {
  if (platform === "windows") return { cmd: "schtasks /Run /TN axor-wrap", where: "in PowerShell" };
  if (platform === "linux") return { cmd: "systemctl --user start axor-wrap", where: "in a terminal" };
  if (platform === "darwin") {
    return { cmd: "launchctl kickstart gui/$(id -u)/net.useaxor.axor-wrap", where: "in Terminal" };
  }
  return { cmd: "axor-wrap daemon", where: "in a terminal" };
}

/** No machine online: never a dead end. A machine seen before — when, and
 *  what starts Axor on it; none ever — connect a laptop or pair a phone. */
function NoMachineOnline({ hosts, only }: { hosts: RemoteHost[]; only?: string }) {
  const mine = useMyMachines();
  // asleep or off: a machine that is on but hosts no sessions is said as that
  const seen = [...hosts.map((h) => ({ id: h.machine_id, host: h.host, last: h.last_seen })),
    ...mine.filter((m) => !m.online).map((m) => ({ id: m.machine_id, host: m.host, last: m.last_seen }))]
    .filter((x) => !only || x.id === only)
    // newest first; one with no time ("null" sorted above every date) last
    .sort((a, b) => String(b.last || "").localeCompare(String(a.last || "")));
  const last = seen[0];
  const onNoSessions = mine.find((m) => m.online);
  const platform = last && mine.find((m) => m.machine_id === last.id)?.platform;
  const start = startCommand(platform);
  const text: React.CSSProperties = { fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.6 };
  return (
    <div data-testid="new-session-offline" style={{ ...text, display: "flex", flexDirection: "column", gap: 10 }}>
      {last ? (
        <>
          <div data-testid="new-session-last-seen" style={{ color: C.text }}>
            {last.host || last.id} was last seen {seenAgo(last.last)} — wake it, or start Axor on it
            <span style={{ color: C.dim }}> {start.where}:</span>
          </div>
          <MachineCommand cmd={start.cmd} testId="new-session-start-cmd" connectHint={false} />
          {start.cmd !== "axor-wrap daemon" && (
            <div style={{ fontSize: 12, color: C.dim }}>no background service there (WSL without systemd)? run axor-wrap daemon</div>
          )}
        </>
      ) : onNoSessions ? (
        <div data-testid="new-session-no-remote">{onNoSessions.host || onNoSessions.machine_id} is on — {noRemoteWords(onNoSessions)}</div>
      ) : (
        <>
          <LaptopElsewhere testId="new-session-elsewhere" />
          <div>No laptop connected yet — sessions run on your laptop.</div>
          <div className="flex gap-2 flex-wrap">
            <button data-testid="new-session-connect" onClick={() => navigate("connect", { for: "coding" })}
              style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px" })}>Connect a laptop</button>
            <button data-testid="new-session-pair-phone" onClick={() => navigate("sessions/pair-phone")}
              style={btn({ padding: "8px 14px" })}><Smartphone size={13} /> Pair a phone</button>
          </div>
        </>
      )}
    </div>
  );
}

/** One machine (#/sessions/<machine>, where a "went quiet" push lands): gone
 *  quiet — when it was last seen and what wakes it; back — its sessions. */
function MachinePane({ machineId, hosts }: { machineId: string; hosts: RemoteHost[] }) {
  const mine = useMyMachines();
  const m = mine.find((x) => x.machine_id === machineId);
  const h = hosts.find((x) => x.machine_id === machineId);
  const name = machineName(machineId, h?.host || m?.host, mine);
  const text: React.CSSProperties = { fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.6 };
  const loading = useMachinesLoading();
  // a push about one session (`?s=` its tag, a hash of machine and session —
  // what the plane knows of it): straight to that session
  const tag = currentRoute().query.s ?? "";
  const ids = (h?.sessions ?? []).map((x) => x.id).join("\n");
  useEffect(() => {
    if (!/^s:[0-9a-f]{16}$/.test(tag) || !ids) return;
    let gone = false;
    void (async () => {
      for (const id of ids.split("\n")) {
        const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${machineId}|${id}`));
        const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (`s:${hex.slice(0, 16)}` === tag) {
          // in place of the machine page: Back does not land here and bounce again
          if (!gone) window.location.replace(`#/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(id)}`);
          return;
        }
      }
    })();
    return () => { gone = true; };
  }, [tag, ids, machineId]);
  if (!m && !h && loading) return <Waiting words="loading…" />;
  if (!m && !h) {
    return <div data-testid="machine-pane-unknown" style={text}>no machine {machineId} of yours here</div>;
  }
  if (h?.online || m?.online) {
    // the one that last finished first: a "finished its task" push lands here
    // when the phone could not open the laptop's own link to the session
    const list = [...(h?.sessions ?? [])].sort((a, b) => (b.finished || "").localeCompare(a.finished || ""));
    return (
      <div data-testid="machine-back" style={text}>
        <div style={{ color: C.text, fontWeight: 700, marginBottom: 6 }}>{name} is {m?.back_ts ? "back" : "on"}</div>
        {!list.length && "no sessions there now"}
        <div className="flex flex-col" style={{ gap: 6 }}>
          {list.map((s) => (
            <button key={s.id} data-testid={`machine-session-${s.id}`}
              onClick={() => navigate(`sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(s.id)}`)}
              style={{ display: "block", width: "100%", textAlign: "left", cursor: "pointer", borderRadius: 12,
                padding: "9px 12px", background: C.panel, border: `1px solid ${C.line}`, minWidth: 0 }}>
              <div className="flex items-baseline gap-2" style={{ minWidth: 0 }}>
                <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700, overflow: "hidden",
                  textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{s.topic || sessionTitle(s)}</span>
                <span data-testid="machine-session-state" style={{ fontFamily: SANS, fontSize: 12, color: C.dim,
                  whiteSpace: "nowrap", flexShrink: 0 }}>{lastWords(s)}</span>
              </div>
              <div title={s.cwd} style={{ fontFamily: MONO, fontSize: 13, color: C.mut, marginTop: 3, overflow: "hidden",
                textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.cwd || sessionTitle(s)}</div>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div data-testid="machine-quiet" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700 }}>{name} went quiet</div>
      <NoMachineOnline hosts={hosts} only={machineId} />
    </div>
  );
}

// ── pairing (docs/remote-sessions-e2e-v0.1.md §3) ────────────────────────────
// #/sessions/pair?m=<machine>&k=<host_pub>&c=<code>, the QR the laptop's own
// Sessions page shows (Pair a phone) or `axor-wrap connect` prints. The code and the host key stay in this browser (the hash never reaches
// the plane); the plane gets device_id, device_pub, label and the proof only.

const PAIR_LABEL_MAX = 60;
const PAIR_WINDOW_MS = 6 * 60 * 1000;   // the request lives 5 minutes on the plane

type PairPhase = "prepare" | "ready" | "sending" | "waiting" | "deriving" | "done" | "rejected" | "expired" | "error";

function PairScreen({ query }: { query: Record<string, string> }) {
  const machineId = (query.m ?? "").trim();
  const hostPub = (query.k ?? "").trim();
  const code = (query.c ?? "").trim();
  const [deviceLabel, setDeviceLabel] = useState(defaultDeviceLabel);
  const [device, setDevice] = useState<remoteCrypto.Device | null>(null);
  const [sasText, setSasText] = useState<string | null>(null);
  const [phase, setPhase] = useState<PairPhase>("prepare");
  const [problem, setProblem] = useState<string | null>(null);
  const ctl = useRef<AbortController | null>(null);

  useEffect(() => () => ctl.current?.abort(), []);

  // the link must carry all three; then this browser's device keys (made now if
  // it has none: the SAS needs the device's public key) and the SAS
  useEffect(() => {
    let live = true;
    setPhase("prepare");
    setProblem(null);
    void (async () => {
      try {
        if (!machineId || !hostPub || !code) throw new Error("the link has no machine, key or code — scan the QR again");
        try { remoteCrypto.rawPub(hostPub); }
        catch { throw new Error("the machine's key in the link is damaged — scan the QR again"); }
        if (!remoteCrypto.supported()) throw new Error("this browser cannot keep keys (no IndexedDB or WebCrypto)");
        const d = await remoteCrypto.ensureDevice();
        const s = await remoteCrypto.sas(hostPub, d.pub);
        if (!live) return;
        setDevice(d);
        setSasText(s);
        setPhase("ready");
      } catch (e) {
        if (!live) return;
        setProblem((e as Error).message);
        setPhase("error");
      }
    })();
    return () => { live = false; };
  }, [machineId, hostPub, code]);

  const pair = async () => {
    if (!device || phase !== "ready") return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setPhase("sending");
    setProblem(null);
    try {
      const proof = await remoteCrypto.pairProof(code, machineId, device.id, device.pub);
      const name = deviceLabel.trim().slice(0, PAIR_LABEL_MAX) || defaultDeviceLabel().slice(0, PAIR_LABEL_MAX);
      const { pairing_id } = await api.remotePair(machineId, {
        device_id: device.id, device_pub: device.pub, label: name, proof,
      });
      setPhase("waiting");
      const until = Date.now() + PAIR_WINDOW_MS;
      let fails = 0;
      let status: RemotePairingStatus = "pending";
      while (!c.signal.aborted && status === "pending") {
        if (Date.now() > until) { status = "expired"; break; }
        const started = Date.now();
        let st;
        try {
          st = await api.remotePairing(pairing_id, 25, c.signal);
        } catch {
          if (c.signal.aborted) return;
          await sleep(BACKOFF[Math.min(fails, BACKOFF.length - 1)], c.signal);
          fails += 1;
          continue;
        }
        fails = 0;
        if ((st.machine_id && st.machine_id !== machineId) || (st.device_id && st.device_id !== device.id)) {
          throw new Error("the plane answered about another pairing");
        }
        status = st.status;
        if (status === "pending" && Date.now() - started < 500) await sleep(1000, c.signal);
      }
      if (c.signal.aborted) return;
      if (status === "approved") {
        setPhase("deriving");
        await remoteCrypto.derivePairKey(hostPub, machineId);
        // the app's remote state reads this device and its new key again
        await refreshRemoteKeys(machineId);
        // push enabled before this pairing: the push device learns this
        // browser's device id now, so the laptop's `sessions` pushes reach it
        void syncPushRemoteDevice();
        setPhase("done");
        // replace, so the link with the code does not stay in the history
        window.location.replace(`${window.location.pathname}${window.location.search}#/sessions`);
        return;
      }
      setPhase(status === "rejected" ? "rejected" : "expired");
    } catch (e) {
      if (c.signal.aborted) return;
      setProblem(errText(e));
      setPhase("error");
    }
  };

  const busy = phase === "sending" || phase === "waiting" || phase === "deriving";
  return (
    <div data-testid="sessions-pair" style={{ maxWidth: 520, margin: "0 auto", fontFamily: SANS }}>
      <div style={{ fontSize: 14, color: C.text, fontWeight: 700, marginBottom: 6 }}>Pair this device with a machine</div>
      <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 14 }}>
        Once paired, the laptop encrypts sessions for this device; the plane passes them on but cannot read them.
      </div>
      <AppHasOwnKeys />
      <div style={{ ...label, marginBottom: 4 }}>MACHINE</div>
      <div data-testid="pair-machine" style={{ fontSize: 14, color: C.text, marginBottom: 14, wordBreak: "break-all" }}>
        {machineId || "—"}
      </div>
      <label style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 16 }}>
        <span style={label}>DEVICE NAME</span>
        <input value={deviceLabel} onChange={(e) => setDeviceLabel(e.target.value)} maxLength={PAIR_LABEL_MAX} disabled={busy}
          data-testid="pair-label" style={field} />
      </label>
      {sasText && (
        <div style={{ border: `1px solid ${C.steel}`, borderRadius: 10, padding: "14px 12px", marginBottom: 16,
          textAlign: "center", background: C.panel }}>
          <div data-testid="pair-sas" style={{ fontSize: 40, letterSpacing: "0.12em", color: C.text, fontWeight: 700 }}>
            {sasText}
          </div>
          <div style={{ fontSize: 14, color: C.amber, marginTop: 6 }}>compare with the laptop</div>
          <div style={{ fontSize: 13, color: C.dim, marginTop: 4, lineHeight: 1.5 }}>
            confirm on the laptop only if it shows the same code
          </div>
        </div>
      )}
      {phase === "prepare" && (
        <div className="flex items-center gap-2" style={{ fontSize: 14, color: C.mut }}>
          <Loader2 size={13} className="animate-spin" /> preparing keys…
        </div>
      )}
      {(phase === "ready" || busy) && (
        <button data-testid="pair-submit" onClick={() => void pair()} disabled={busy}
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 16px" })}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : null} Pair
        </button>
      )}
      <div data-testid="pair-status" style={{ fontSize: 14, lineHeight: 1.6, marginTop: 12 }}>
        {phase === "sending" && <span style={{ color: C.mut }}>sending the request…</span>}
        {phase === "waiting" && <span style={{ color: C.mut }}>waiting for the laptop to confirm…</span>}
        {phase === "deriving" && <span style={{ color: C.mut }}>saving the key…</span>}
        {phase === "done" && <span style={{ color: C.green }}>paired</span>}
        {phase === "rejected" && <span style={{ color: C.red }}>the laptop declined the pairing</span>}
        {phase === "expired" && (
          <span style={{ color: C.red }}>the request expired — on the laptop, press Pair a phone again and scan the new code</span>
        )}
        {phase === "error" && problem && <span style={{ color: C.red }}>{problem}</span>}
      </div>
      <button onClick={() => navigate("sessions")} style={btn({ padding: "6px 12px", marginTop: 14 })}>back to sessions</button>
    </div>
  );
}
