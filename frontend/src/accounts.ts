// A machine's agent accounts (axor_wrap.remote.accounts: each Claude Code
// config folder, each Codex home, each Qwen Code home; a provider account may
// start more than one agent — `agents`) and what its owner set for them in
// Settings → machines: names, colours, the default account per agent, and the
// folders that start their sessions with another one. New session preselects
// from these; the session list shows each session's account.
import type { Machine, MachineAccount, MachineRepo, RemoteAgent, RemoteHost, RemoteSession } from "./api";

export interface KnownFolder { path: string; label: string }

/** One folder however it is written: C:\a\b, c:/a/b/ and C:\A\B are one on Windows. */
export function folderKey(p: string): string {
  const k = p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[A-Za-z]:/.test(k) ? k.toLowerCase() : k;
}

function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** The folders a new session may start in on a machine: those its sessions
 *  worked in, latest first, then the repositories it reports; once each. */
export function knownFolders(sessions: RemoteSession[], repos: MachineRepo[]): KnownFolder[] {
  const named = new Map(repos.map((r) => [folderKey(r.path), r.label]));
  const out = new Map<string, KnownFolder>();
  const add = (path: string) => {
    const k = folderKey(path);
    if (path && !out.has(k)) out.set(k, { path, label: named.get(k) || basename(path) });
  };
  // the home folder is no project: Claude Code asks there every time, and the laptop refuses it
  for (const s of [...sessions].sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""))) {
    if (!s.home_folder) add(s.cwd);
  }
  for (const r of repos) add(r.path);
  return [...out.values()];
}

/** The folders New session offers on a machine: where its person started agents,
 *  as the machine says, then its other repositories. A machine that names none:
 *  its repositories, then its sessions' folders. */
export function startFolders(host: Pick<RemoteHost, "sessions" | "folders"> | undefined, repos: MachineRepo[]): KnownFolder[] {
  const own = host?.folders;
  const label = new Map(repos.map((r) => [folderKey(r.path), r.label]));
  const all = own ? [...own.map((path) => ({ path, label: label.get(folderKey(path)) || basename(path) })),
                     ...knownFolders([], repos)]
    : [...knownFolders([], repos), ...knownFolders(host?.sessions ?? [], repos)];
  const seen = new Set<string>();
  return all.filter((f) => !seen.has(folderKey(f.path)) && seen.add(folderKey(f.path)));
}

/** Whether `path` is `folder` or inside it. */
export function under(path: string, folder: string): boolean {
  const p = folderKey(path), f = folderKey(folder);
  return p === f || p.startsWith(f.endsWith("/") ? f : f + "/");
}

/** Known folders and every folder above them (not the root or a drive):
 *  "C:\work" covers C:\work\api and C:\work\web. Sorted, once each. */
export function folderChoices(folders: string[]): string[] {
  const out = new Map<string, string>();
  for (const path of folders) {
    const sep = path.includes("\\") ? "\\" : "/";
    const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
    // "/home/ada/api" → ["", "home", "ada", "api"]; "C:\work\api" → ["C:", "work", "api"]
    for (let n = 2; n <= parts.length; n++) {
      const p = parts.slice(0, n).join(sep);
      if (!out.has(folderKey(p))) out.set(folderKey(p), p);
    }
  }
  return [...out.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => p);
}

export const ACCOUNT_COLORS = ["#7fa8cc", "#f59e0b", "#a78bfa", "#34d399", "#f472b6", "#f87171"];

export interface Account extends MachineAccount { label: string; color: string }

/** The machine's accounts (of one agent), with the names and colours set for them.
 *  `startable`: only those a session may start with now — not one on a provider
 *  the team's policy turned off (`refused`). */
export function accountsOf(m: Machine | undefined, agent?: RemoteAgent, startable = false): Account[] {
  const set = m?.account_settings?.accounts ?? {};
  // a provider account waiting for its models is not one a session can start with yet
  return (m?.accounts ?? []).map((a, i) => ({
    ...a, label: set[a.id]?.name || a.name, color: set[a.id]?.color || ACCOUNT_COLORS[i % ACCOUNT_COLORS.length],
  })).filter((a) => (!agent || a.agent === agent || !!a.agents?.includes(agent))
    && (!a.provider || a.state === "ready") && !(startable && a.refused));
}

/** The account a new session of this agent starts with when no folder says otherwise. */
export function defaultAccount(m: Machine | undefined, agent: RemoteAgent, startable = false): Account | undefined {
  const list = accountsOf(m, agent, startable);
  const chosen = m?.account_settings?.defaults?.[agent];
  return list.find((a) => a.id === chosen) ?? list.find((a) => a.standard) ?? list[0];
}

/** Which account a new session in `cwd` starts with, and why, in words:
 *  the closest folder given to an account, else the default. */
export function accountFor(m: Machine | undefined, agent: RemoteAgent, cwd: string | null, startable = false):
  { account: Account | undefined; why: string } {
  const list = accountsOf(m, agent, startable);
  const fallback = defaultAccount(m, agent, startable);
  const rule = (m?.account_settings?.folders ?? [])
    .filter((f) => cwd && under(cwd, f.path) && list.some((a) => a.id === f.account))
    .sort((a, b) => folderKey(b.path).length - folderKey(a.path).length)[0];
  if (rule) {
    const account = list.find((a) => a.id === rule.account)!;
    return { account, why: `${rule.path} → ${account.label}` };
  }
  return { account: fallback, why: fallback ? `the default account: ${fallback.label}` : "" };
}

/** The account of a session, when its machine has two or more of that agent's. */
export function sessionAccount(m: Machine | undefined, s: Pick<RemoteSession, "agent" | "account">): Account | undefined {
  const list = accountsOf(m, s.agent);
  return list.length > 1 ? list.find((a) => a.id === s.account) : undefined;
}
