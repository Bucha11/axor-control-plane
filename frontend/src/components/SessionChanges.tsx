// A remote session's changes (its folder's git, as the laptop reads it, and
// every other repository its agent worked in, each in a block of its own): the
// files with lines added and removed, each file's diff folded until opened, a
// "Viewed" box per file (kept on this device for that file's content: a file
// that changes again is unviewed), and — for a device with control rights — a
// commit, a new branch, then a pull request. When git says no, the sentence and
// the way out: set who commits on the laptop, pull first, make a branch, or the
// command to run there. Everything goes sealed to the laptop and back
// (`changes`, `commit`, `pr`, `git_identity`, `branch`, `pull` in axor-wrap's
// host); the plane sees none of it.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Copy, FileText, Loader2, RefreshCw } from "lucide-react";
import type {
  RemoteActFrame, RemoteChangedFile, RemoteChangesFrame, RemoteInnerCommand, RemoteRepoChanges, RemoteSession,
} from "../api";
import { onRemoteFrame, type SentCommand } from "../remoteStore";
import { useApp } from "../store";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { Counts, lineColor } from "./TreeChanges";
import { machineWords } from "../refusal";

const ANSWER_MS = 30_000;
const ACT_MS = 240_000;     // a push and gh can take a while
const small: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.dim, overflowWrap: "anywhere" };

type Send = (machineId: string, cmd: RemoteInnerCommand, quiet?: boolean) => Promise<SentCommand | false>;

/** A short hash of a file's diff: "viewed" holds for this content only. */
function hashOf(f: RemoteChangedFile): string {
  let h = 0x811c9dc5;
  const s = `${f.path}\0${f.diff}\0${f.added}/${f.removed}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const viewedKey = (machineId: string, session: string) => `axor.changes.viewed:${machineId}/${session}`;

/** The new branch's name, from the session's topic: `axor/fix-the-login-redirect`. */
export function branchFor(topic: string | undefined, id: string): string {
  const slug = (topic ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return `axor/${slug || id.replace(/[^A-Za-z0-9]+/g, "-").slice(-12) || "changes"}`;
}

/** A name to offer for git, from the account's email: ann.lee@… → Ann Lee. */
function nameFrom(email: string): string {
  return email.split("@")[0].split(/[._-]+/).filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

type Act = RemoteActFrame["act"];

function loadViewed(key: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(key) || "{}") as Record<string, string>; } catch { return {}; }
}

/** Sends a sealed command and waits for the frame answering it (by the id inside the seal). */
function useAsk(machineId: string, send: Send) {
  const waiting = useRef(new Map<string, (f: RemoteChangesFrame | RemoteActFrame | { error: string }) => void>());
  useEffect(() => onRemoteFrame((m, frame) => {
    if (m !== machineId || !("id" in frame) || typeof frame.id !== "string") return;
    const done = waiting.current.get(frame.id);
    if (!done) return;
    if (frame.type === "changes" || frame.type === "act") done(frame);
    else if (frame.type === "result" && !frame.ok) done({ error: machineWords(frame.error ?? "") });
    else return;
    waiting.current.delete(frame.id);
  }), [machineId]);
  return useCallback(async <T,>(cmd: RemoteInnerCommand, ms: number): Promise<T | { error: string }> => {
    const sent = await send(machineId, cmd, true);
    if (!sent || !sent.id) return { error: "could not reach the machine" };
    const id = sent.id;
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiting.current.delete(id); resolve({ error: "the laptop did not answer — is it awake and is axor-wrap running there? Try again" }); }, ms);
      waiting.current.set(id, (f) => { clearTimeout(t); resolve(f as T | { error: string }); });
    });
  }, [machineId, send]);
}

function FileDiff({ f, viewed, onViewed }: { f: RemoteChangedFile; viewed: boolean; onViewed: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const lines = f.diff ? f.diff.replace(/\n$/, "").split("\n") : [];
  return (
    <li data-testid="changes-file" data-path={f.path} style={{ borderTop: "1px solid var(--axor-divider)",
      padding: "11px 14px", minWidth: 0, opacity: viewed && !open ? 0.6 : 1, background: open ? "var(--axor-surface-subtle)" : "none" }}>
      <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
        <button onClick={() => setOpen(!open)} aria-expanded={open} data-testid="changes-file-toggle"
          style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0, background: "none",
            border: "none", padding: 0, cursor: "pointer", textAlign: "left", fontFamily: SANS, fontSize: 14,
            color: C.text }}>
          <FileText size={16} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />
          <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>
            {f.old_path ? `${f.old_path} → ` : ""}{f.path}
          </span>
        </button>
        <span style={{ fontSize: 13 }}>
          {f.binary ? <span style={{ fontFamily: SANS, color: C.dim }}>binary</span> : <Counts added={f.added} removed={f.removed} />}
        </span>
        <label className="flex items-center" style={{ gap: 3, fontFamily: SANS, fontSize: 12, color: C.mut,
          cursor: "pointer", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={viewed} data-testid="changes-viewed"
            onChange={(e) => { onViewed(e.target.checked); if (e.target.checked) setOpen(false); }} />
          Viewed
        </label>
        {open ? <ChevronDown size={16} aria-hidden="true" style={{ color: C.dim, flex: "none" }} />
          : <ChevronRight size={16} aria-hidden="true" style={{ color: C.dim, flex: "none" }} />}
      </div>
      <div style={{ ...small, marginLeft: 24 }}>{f.status === "untracked" ? "new, not tracked yet" : f.status}</div>
      {open && (f.cut ? (
        <div data-testid="changes-file-cut" style={{ ...small, marginTop: 6 }}>
          not shown: the diff is past what one answer carries — see it on the laptop
        </div>
      ) : lines.length > 0 && (
        <pre data-testid="changes-diff" style={{ background: C.bg, border: "1px solid var(--axor-border)", borderRadius: 12,
          padding: "6px 0", fontFamily: MONO, fontSize: 13, lineHeight: 1.6, margin: "10px 0 0", whiteSpace: "pre-wrap",
          overflowWrap: "anywhere", wordBreak: "break-word", maxWidth: "100%" }}>
          {lines.map((l, i) => <div key={i} style={{ color: lineColor(l), padding: "0 12px",
            background: l.startsWith("+") && !l.startsWith("+++") ? "color-mix(in srgb, var(--axor-success) 10%, transparent)"
              : l.startsWith("-") && !l.startsWith("---") ? "color-mix(in srgb, var(--axor-danger) 10%, transparent)" : "none" }}>{l || " "}</div>)}
        </pre>
      ))}
    </li>
  );
}

export interface ChangesRead { files: number; branch: string; repo: string }

export default function SessionChanges({ machineId, session, canCommit, send, onRead }: {
  machineId: string; session: RemoteSession; canCommit: boolean; send: Send;
  /** what the laptop said: how many files differ (the tab), its repository and branch (Session info) */
  onRead?: (r: ChangesRead) => void;
}) {
  const ask = useAsk(machineId, send);
  const [data, setData] = useState<RemoteChangesFrame | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = viewedKey(machineId, session.id);
  const [viewed, setViewed] = useState<Record<string, string>>(() => loadViewed(key));

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    const got = await ask<RemoteChangesFrame>({ type: "changes", session: session.id }, ANSWER_MS);
    setBusy(false);
    if ("type" in got) {
      if (got.ok) setData(got); else setError(got.error ? machineWords(got.error) : "the machine could not read the changes");
    } else {
      setError(got.error);
    }
  }, [ask, session.id]);
  useEffect(() => { void refresh(); }, [refresh]);

  const mark = (id: string, f: RemoteChangedFile, on: boolean) => {
    setViewed((v) => {
      const next = { ...v };
      if (on) next[id] = hashOf(f); else delete next[id];
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: kept in memory */ }
      return next;
    });
  };

  // every repository the session worked in: the laptop lists them (`repos`),
  // its own folder's first; a laptop that lists none answered for that one only
  const repos = data ? data.repos ?? (data.repo ? [data] : []) : [];
  const many = repos.length > 1;
  const count = data ? repos.reduce((n, r) => n + (r.files?.length ?? 0), 0) : null;
  // one repository: its name and branch; several: their names, no one branch
  const nameOf = (r: (typeof repos)[number]) => r.name || (r.top ? r.top.split(/[\\/]/).filter(Boolean).pop() ?? "" : "");
  const branch = repos.length === 1 ? repos[0].branch ?? "" : "";
  const repoName = repos.map(nameOf).filter(Boolean).join(", ");
  useEffect(() => {
    if (count != null) onRead?.({ files: count, branch, repo: repoName });
  }, [count, branch, repoName, onRead]);

  return (
    <div data-testid="session-changes" className="axor-scroll"
      style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, flex: 1, minHeight: 0,
        overflowY: "auto", overflowX: "hidden", overscrollBehavior: "contain" }}>
      <div className="flex items-center gap-2 flex-wrap">
        <span data-testid="changes-title" style={{ fontFamily: SANS, fontSize: 17, fontWeight: 650, color: C.text }}>
          Changes{count ? ` (${count})` : ""}</span>
        {many && <span data-testid="changes-repo-count" style={{ ...small, color: C.mut }}>{repos.length} repositories</span>}
        {!many && repos[0] && <RepoHeader r={repos[0]} />}
        <span style={{ flex: 1 }} />
        <button data-testid="changes-refresh" onClick={() => void refresh()} disabled={busy} title="read the changes again"
          style={btn({ padding: "3px 8px", fontSize: 13 })}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} refresh
        </button>
      </div>

      {error && (
        <div role="alert" data-testid="changes-error" className="flex items-center gap-2 flex-wrap"
          style={{ ...small, color: C.red }}>
          <span style={{ flex: 1, minWidth: 0 }}>{error}</span>
          <button data-testid="changes-retry" onClick={() => void refresh()} disabled={busy} style={btn({ padding: "4px 12px" })}>
            Try again
          </button>
        </div>
      )}
      {!data && busy && !error && (
        <span className="flex items-center gap-2" style={{ ...small, color: C.mut }}>
          <Loader2 size={12} className="animate-spin" /> asking the machine…
        </span>
      )}
      {data && repos.length === 0 && data.repo === false && (
        <div data-testid="changes-no-repo" style={{ ...small, color: C.mut }}>{data.message}</div>
      )}
      {repos.map((r, n) => {
        const idOf = (f: RemoteChangedFile) => (r.top ? `${r.top}\0${f.path}` : f.path);
        return (
          <RepoChanges key={r.top ?? n} r={r} many={many} session={session} canCommit={canCommit} ask={ask}
            refresh={refresh} viewed={(f) => viewed[idOf(f)] === hashOf(f)} mark={(f, on) => mark(idOf(f), f, on)} />
        );
      })}
      {data?.others_note && <div data-testid="changes-others-note" style={{ ...small, color: C.amber }}>{data.others_note}</div>}
    </div>
  );
}

/** A repository's branch, ahead / behind, as the panel's header (one repository)
 *  or its block's (several). */
function RepoHeader({ r }: { r: RemoteRepoChanges }) {
  return (<>
    <span data-testid="changes-branch" style={{ ...small, fontFamily: MONO, color: C.mut }}>
      {r.branch || "detached HEAD"}{r.base && r.base !== "HEAD" ? ` vs ${r.base}` : " · not committed"}
    </span>
    {r.ahead != null && (
      <span data-testid="changes-ahead" title={`against ${r.upstream ?? ""}`} style={{ ...small, color: C.mut }}>
        ↑{r.ahead} ↓{r.behind ?? 0}
      </span>
    )}
  </>);
}

type Ask = ReturnType<typeof useAsk>;

/** One repository's files, and — with control rights — its commit, branch and pull request. */
function RepoChanges({ r, many, session, canCommit, ask, refresh, viewed, mark }: {
  r: RemoteRepoChanges; many: boolean; session: RemoteSession; canCommit: boolean; ask: Ask;
  refresh: () => Promise<void>; viewed: (f: RemoteChangedFile) => boolean;
  mark: (f: RemoteChangedFile, on: boolean) => void;
}) {
  const data = r;
  const [message, setMessage] = useState(session.topic ?? "");
  const [acting, setActing] = useState<Act | null>(null);
  const [act, setAct] = useState<RemoteActFrame | null>(null);
  const [committed, setCommitted] = useState(false);
  const account = useApp((s) => s.identityEmail);
  const [who, setWho] = useState(() => ({ name: nameFrom(account || ""), email: account || "" }));
  const [copied, setCopied] = useState(false);
  // the commit git refused for want of an identity: made again once it is set
  const lastCommit = useRef<RemoteInnerCommand | null>(null);
  // the repository an act runs in: named when the laptop names it
  const where = r.top ? { repo: r.top } : {};

  const run = async (cmd: RemoteInnerCommand & { type: Act }): Promise<RemoteActFrame> => {
    setActing(cmd.type);
    setAct(null);
    setCopied(false);
    if (cmd.type === "commit") lastCommit.current = cmd;
    const got = await ask<RemoteActFrame>(cmd, ACT_MS);
    setActing(null);
    const frame: RemoteActFrame = "type" in got ? got
      : { type: "act", act: cmd.type, session: session.id, ok: false, text: got.error };
    setAct(frame);
    if (frame.act === "commit" && frame.ok) setCommitted(true);
    // the header (branch, ahead / behind, last commit) after every act
    void refresh();
    return frame;
  };

  const setIdentity = async () => {
    const done = await run({ type: "git_identity", session: session.id, name: who.name.trim(), email: who.email.trim(), ...where });
    if (done.ok && lastCommit.current) await run(lastCommit.current as RemoteInnerCommand & { type: Act });
  };

  const files = data.files ?? [];
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const seen = files.filter(viewed).length;
  const onBranch = !!data.base && data.base !== "HEAD" && data.base !== "no commits yet";
  const firstLine = message.trim().split("\n")[0];
  // one next step, the main button: a branch first when the changes sit on the
  // default branch, then the commit, then the pull request
  // nothing to commit and no commit of its own to open a pull request for:
  // the session changed nothing here — no next step, no buttons (it read
  // "Next: open a pull request" over a branch 0 ahead, merged long ago)
  const idle = files.length === 0 && !committed && data.ahead === 0;
  const nextStep: "branch" | "commit" | "pr" | null = files.length > 0 ? (onBranch ? "commit" : "branch")
    : idle ? null : committed || onBranch ? "pr" : null;
  const stepStyle = (step: "branch" | "commit" | "pr", off: boolean) => (nextStep === step
    ? btnPrimary({ minHeight: 40, padding: "8px 16px", fontSize: 14, opacity: off ? 0.4 : 1, maxWidth: "100%" })
    : btnSecondary({ minHeight: 40, padding: "8px 14px", fontSize: 14, opacity: off ? 0.4 : 1, maxWidth: "100%" }));
  const newBranch = branchFor(session.topic, session.id);
  const code = act && !act.ok ? act.code : undefined;

  return (
    <section data-testid="changes-repo" data-name={data.name ?? ""} title={data.top}
      style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, flexShrink: 0,
        ...(many ? { borderTop: `1px solid ${C.line}`, paddingTop: 8 } : {}) }}>
      {many && (
        <div className="flex items-center gap-2 flex-wrap">
          <span data-testid="changes-repo-name" style={{ fontFamily: MONO, fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>
            {data.name || data.top}
          </span>
          <RepoHeader r={data} />
        </div>
      )}
      {data.last_commit && (
        <div data-testid="changes-last-commit" style={{ ...small }}>
          last commit {data.last_commit.sha} · {data.last_commit.subject}
        </div>
      )}
      {files.length === 0 ? (
        <div data-testid="changes-none" style={{ ...small, color: C.mut }}>
          {idle ? <>Nothing changed here: no file differs, and {data.branch || "this branch"} has no commit
            that {data.base || "its base"} lacks — nothing to commit or open a pull request for.</> : "no changes"}
        </div>
      ) : (
        <>
          <div data-testid="changes-summary" style={{ ...small, color: C.mut }}>
            {files.length} {files.length === 1 ? "file" : "files"} · <Counts added={added} removed={removed} />
            {" · "}{seen} of {files.length} viewed
          </div>
          {/* never shrunk to the panel's height: overflow hidden lets a flex item
              shrink to nothing, and an open diff was cut off with no scroll */}
          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", flexShrink: 0,
            background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, overflow: "hidden" }}
            className="changes-files">
            {files.map((f) => (
              <FileDiff key={`${f.path}\0${hashOf(f)}`} f={f} viewed={viewed(f)}
                onViewed={(on) => mark(f, on)} />
            ))}
          </ul>
        </>
      )}
      {data.note && <div data-testid="changes-note" style={{ ...small, color: C.amber }}>{data.note}</div>}

      {!idle && (canCommit ? (
        <div data-testid="changes-actions" style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, marginTop: 4,
          display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={5000}
            data-testid="changes-message" placeholder="commit message" aria-label="commit message"
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 12, color: C.text,
              fontFamily: SANS, fontSize: 15, padding: "10px 12px", resize: "vertical", width: "100%",
              boxSizing: "border-box" }} />
          {nextStep && (
            <div data-testid="changes-next" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
              {nextStep === "branch" ? "Next: you're on the default branch — start a branch, then commit"
                : nextStep === "commit" ? "Next: commit, then open a pull request"
                : "Next: open a pull request"}
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <button data-testid="changes-commit" disabled={!!acting || !message.trim() || files.length === 0}
              onClick={() => void run({ type: "commit", session: session.id, message: message.trim(), ...where })}
              style={stepStyle("commit", !!acting || !message.trim() || files.length === 0)}>
              {acting === "commit" && <Loader2 size={12} className="animate-spin" />} Commit
            </button>
            <button data-testid="changes-new-branch" disabled={!!acting} title={`git switch -c ${newBranch}`}
              onClick={() => void run({ type: "branch", session: session.id, name: newBranch, ...where })}
              style={stepStyle("branch", !!acting)}>
              {acting === "branch" && <Loader2 size={12} className="animate-spin" />}
              New branch <span style={{ fontFamily: MONO, fontSize: 12, color: C.mut, overflowWrap: "anywhere" }}>{newBranch}</span>
            </button>
            {(committed || onBranch) && (
              <button data-testid="changes-pr" disabled={!!acting}
                onClick={() => void run({ type: "pr", session: session.id, ...where,
                  ...(firstLine ? { title: firstLine, body: message.trim().split("\n").slice(1).join("\n").trim() } : {}) })}
                style={stepStyle("pr", !!acting)}>
                {acting === "pr" && <Loader2 size={12} className="animate-spin" />} Open PR
              </button>
            )}
          </div>
          {(acting === "git_identity" || acting === "pull") && (
            <span data-testid="changes-acting" className="flex items-center gap-2" style={{ ...small, color: C.mut }}>
              <Loader2 size={12} className="animate-spin" />
              {acting === "pull" ? "pulling on the laptop…" : "setting your git name on the laptop…"}
            </span>
          )}
          {act && (
            <div data-testid="changes-act" role={act.ok ? "status" : "alert"}
              style={{ ...small, color: act.ok ? C.green : C.red }}>
              {act.text}
              {act.ok && act.url?.startsWith("https://") && (
                <> — <a data-testid="changes-pr-url" href={act.url} target="_blank" rel="noreferrer"
                  style={{ color: C.steel }}>{act.url}</a></>
              )}
            </div>
          )}
          {code === "no_identity" && (
            // the one place the phone types for git: who commits on that laptop
            <div data-testid="changes-identity" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {(["name", "email"] as const).map((k) => (
                <input key={k} data-testid={`changes-identity-${k}`} aria-label={k === "name" ? "your name for git" : "your email for git"}
                  value={who[k]} onChange={(e) => setWho({ ...who, [k]: e.target.value })}
                  type={k === "email" ? "email" : "text"} placeholder={k === "name" ? "name" : "email"} maxLength={k === "name" ? 100 : 254}
                  style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 10, color: C.text,
                    fontFamily: SANS, fontSize: 14, padding: "6px 8px", width: "100%", boxSizing: "border-box" }} />
              ))}
              <button data-testid="changes-identity-set" disabled={!!acting || !who.name.trim() || !who.email.trim()}
                onClick={() => void setIdentity()}
                style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px", alignSelf: "flex-start",
                  opacity: acting || !who.name.trim() || !who.email.trim() ? 0.4 : 1 })}>
                Set it on the laptop and commit
              </button>
              <span style={{ ...small }}>sets git config --global user.name and user.email there</span>
            </div>
          )}
          {code === "behind" && (
            <button data-testid="changes-pull" disabled={!!acting} title="git pull --rebase"
              onClick={() => void run({ type: "pull", session: session.id, ...where })}
              style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px", alignSelf: "flex-start" })}>
              Pull first (git pull --rebase)
            </button>
          )}
          {act && !act.ok && act.copy && (
            <button data-testid="changes-copy" title="copy the command to run on the laptop"
              onClick={() => { void navigator.clipboard?.writeText(act.copy!).then(() => setCopied(true), () => undefined); }}
              style={btn({ padding: "4px 10px", fontSize: 13, alignSelf: "flex-start" })}>
              <Copy size={12} /> {copied ? "copied" : act.copy}
            </button>
          )}
        </div>
      ) : (
        <div data-testid="changes-view-only" style={{ ...small }}>
          commit and pull request need control rights on this machine
        </div>
      ))}
    </section>
  );
}
