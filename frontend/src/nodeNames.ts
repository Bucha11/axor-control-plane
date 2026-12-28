// What a person reads for an agent node: the one place a node id becomes words.
//
// A coding session's node id is axor-wrap's `<agent>-<host slug>-<first 8 of
// the session id>` (a subagent's: its session's id, then `.<kind>-<tail>`).
// It named nothing a person knows ("claude-code-KOMPUTER-WSL-2240c31f"). Here
// it becomes what the session works on — its topic as this device's Sessions
// knows it (the laptop's frames, decrypted in remoteStore), else the title the
// plane holds, else its folder — and a second line: the agent, the machine,
// the folder. The raw id stays in the agent panel's details.
//
// Pure: Agents, the Inbox, Incidents and the audit trail call it with what
// they hold (useNodeName.ts reads that for them).
import type { NodeInfo, RemoteHost, RemoteSession, RemoteStatus } from "./api";
import { agentLabel } from "./agentName";
import { toolWords } from "./toolWords";

export const AGENT_WORDS: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", "qwen-code": "Qwen Code",
};

export interface CodingNodeId {
  agent: string;
  /** the machine as axor-wrap writes it in an id ("KOMPUTER-WSL") */
  machine: string;
  /** the first 8 characters of the agent's session id */
  tail: string;
  /** a subagent: the node id of the session that started it */
  parent: string | null;
  /** a subagent: its kind ("Explore", "subagent") */
  sub: string | null;
}

// a subagent's first: a host name may hold dots, a subagent's suffix is after one
const SUBAGENT_ID = /^(claude-code|codex|qwen-code)-(.+)-([^.\s]{8})\.([A-Za-z0-9_-]+-[A-Za-z0-9]{1,8})$/;
const SESSION_ID = /^(claude-code|codex|qwen-code)-(.+)-([^.\s]{8})$/;

/** A coding session's node id, read; null for anything else. */
export function parseCodingNode(id: string): CodingNodeId | null {
  const m = SUBAGENT_ID.exec(id) ?? SESSION_ID.exec(id);
  if (!m) return null;
  const [, agent, machine, tail, sub] = m;
  const kind = sub ? sub.replace(/-[A-Za-z0-9]{1,8}$/, "") || "subagent" : null;
  return { agent, machine, tail, parent: sub ? `${agent}-${machine}-${tail}` : null, sub: kind };
}

/** How axor-wrap turns a host name into an id's part ("KOMPUTER (WSL)" → "KOMPUTER-WSL"). */
export function hostSlug(host: string): string {
  return host.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "host";
}

/** The machine in words: the name a machine reported, when one matches the
 *  id's part; else the part itself, a WSL one said as axor-wrap names it. */
export function machineWords(slug: string, hostNames: Iterable<string> = []): string {
  for (const h of hostNames) if (h && hostSlug(h) === slug) return h;
  const wsl = /^(.+)-WSL$/i.exec(slug);
  return wsl ? `${wsl[1]} (WSL)` : slug;
}

function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** The laptop session a node reports, among the hosts this device knows. */
export function sessionOfNode(id: string, hosts: RemoteHost[] | null | undefined):
  { host: RemoteHost; session: RemoteSession } | null {
  const p = parseCodingNode(id);
  if (!p || p.parent) return null;
  let found: { host: RemoteHost; session: RemoteSession } | null = null;
  for (const host of hosts ?? []) {
    for (const session of host.sessions) {
      if (session.agent !== p.agent || (session.session_id ?? "").slice(0, 8) !== p.tail) continue;
      // two machines with one session prefix: the one whose name is in the id
      if (hostSlug(host.host) === p.machine) return { host, session };
      found ??= { host, session };
    }
  }
  return found;
}

export interface NodeLabel {
  /** the first line: what it works on */
  name: string;
  /** "Claude Code", "Claude Code · DeepSeek · deepseek-flash", "Claude Code via Orca" ("" for a production agent) */
  agent: string;
  /** "KOMPUTER (WSL)" ("" when unknown) */
  machine: string;
  /** "api" / "acme/api" ("" when unknown) */
  folder: string;
  /** a subagent: the session that started it */
  parent: string | null;
  /** the laptop session it is, when this device has it */
  session: { machineId: string; host: string; session: RemoteSession } | null;
  coding: boolean;
}

/** A node in words. `node` may be missing (a node the list does not hold, or
 *  one that never posted its profile): the id and the laptop's sessions then
 *  say what they can. */
export function describeNode(id: string, node: Pick<NodeInfo, "profile"> | null | undefined,
                             hosts: RemoteHost[] | null | undefined): NodeLabel {
  const pr = node?.profile ?? null;
  const parsed = parseCodingNode(id);
  const coding = !!parsed || pr?.kind === "coding";
  if (!coding) {
    return { name: pr?.title || agentLabel(id), agent: "", machine: "", folder: "", parent: null,
             session: null, coding: false };
  }
  const found = sessionOfNode(id, hosts);
  const s = found?.session ?? null;
  const family = pr?.agent || parsed?.agent || "";
  const family_words = AGENT_WORDS[family] ?? (family || "coding agent");
  const provider = s?.provider ? (s.model ? `${s.provider} · ${s.model}` : s.provider) : pr?.backend || "";
  // started by one of the person's own tools (its profile's launcher, or the laptop's frame)
  const launcher = s?.launcher || pr?.launcher || "";
  const agent = `${provider ? `${family_words} · ${provider}` : family_words}${launcher ? ` via ${toolWords(launcher)}` : ""}`;
  const names = (hosts ?? []).map((h) => h.host);
  const machine = found?.host.host || (parsed ? machineWords(parsed.machine, names) : pr?.runner?.host || "");
  const folder = s ? (s.title || basename(s.cwd || "")) : pr?.repo_label || "";
  const parent = pr?.parent || parsed?.parent || null;
  const name = (s?.topic || pr?.title
    || (parent ? parsed?.sub && parsed.sub !== "subagent" ? `${parsed.sub} subagent` : "subagent" : "")
    || folder || `${family_words} session`).trim();
  return { name, agent, machine, folder, parent, coding: true,
           session: found ? { machineId: found.host.machine_id, host: found.host.host, session: found.session } : null };
}

/** The second line: agent · machine · folder (the folder left out when it is the name). */
export function detailWords(l: NodeLabel): string {
  return [l.agent, l.machine, l.folder && l.folder !== l.name ? l.folder : ""].filter(Boolean).join(" · ");
}

/** One line, for a card or a list that has no room for two: the name, and the
 *  machine when there is one ("fix the login · KOMPUTER (WSL)"). */
export function nodeName(id: string, node: Pick<NodeInfo, "profile"> | null | undefined,
                         hosts: RemoteHost[] | null | undefined): string {
  const l = describeNode(id, node, hosts);
  return l.coding && l.machine ? `${l.name} · ${l.machine}` : l.name;
}

// ── what a coding session is doing ───────────────────────────────────────────

/** A coding node's sidecar heartbeats every 10 s while it holds the session
 *  (the session has not ended and its folder saw a hook within 30 minutes);
 *  silent past this, it is done with (QUIET_MS, three missed beats). */
const BEAT_MS = 30_000;
/** Past this, a session that ended or went silent is under "Older". As
 *  Sessions keeps an ended session in its main list for ten minutes. */
export const OLDER_MS = 10 * 60 * 1000;

export type SessionTone = "asks" | "working" | "open" | "ended";

export interface SessionState {
  word: string;
  tone: SessionTone;
  /** ended or silent for over ten minutes: folded under "Older" */
  older: boolean;
  /** live first: 0 asks, 1 working, 2 open, 3 ended */
  rank: number;
}

function clock(ms: number, now: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return new Date(now).toDateString() === d.toDateString() ? time
    : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}

const SESSION_WORD: Record<RemoteStatus, [string, SessionTone]> = {
  working: ["working", "working"], asks: ["waits for you", "asks"], permission: ["asks for permission", "asks"],
  done: ["done", "open"], ended: ["ended", "ended"], unknown: ["", "open"],
};

/** What a coding session is doing, as Sessions says it when this device has
 *  the session; else from what the plane holds: a call in the last 30 s is
 *  "working", a heartbeat is a session still open (its turn over — the plane
 *  cannot tell "done" from "waits for you"), silence is a session that ended
 *  or whose folder has been idle half an hour ("last active 14:02": the plane
 *  cannot tell which). A subagent that went silent has finished. */
export function sessionState(o: {
  session?: RemoteSession | null; subagent?: boolean;
  activeRun?: boolean; lastStep?: string | null; heartbeat?: string | null; now?: number;
}): SessionState {
  const now = o.now ?? Date.now();
  const at = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return isNaN(t) ? null : t; };
  const s = o.session;
  if (s && s.status !== "unknown") {
    const [word, tone] = SESSION_WORD[s.status];
    const upd = at(s.updated);
    if (s.status === "ended") {
      return { word: upd ? `ended ${clock(upd, now)}` : "ended", tone, rank: 3,
               older: upd != null && now - upd > OLDER_MS };
    }
    return { word, tone, rank: tone === "asks" ? 0 : tone === "working" ? 1 : 2, older: false };
  }
  if (o.activeRun) return { word: "working", tone: "working", rank: 1, older: false };
  const beat = at(o.heartbeat);
  const step = at(o.lastStep);
  if (beat != null && now - beat > BEAT_MS) {
    const last = Math.max(beat, step ?? 0);
    return { word: `${o.subagent ? "finished" : "last active"} ${clock(last, now)}`, tone: "ended", rank: 3,
             older: now - last > OLDER_MS };
  }
  return { word: step != null ? `open · last step ${clock(step, now)}` : "open", tone: "open", rank: 2, older: false };
}
