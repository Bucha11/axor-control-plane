// A remote session's changes (its folder's git, as the laptop reads it): the
// files with lines added and removed, each file's diff folded until opened, a
// "Viewed" box per file (kept on this device for that file's content: a file
// that changes again is unviewed), and — for a device with control rights — a
// commit, then a pull request. Everything goes sealed to the laptop and back
// (`changes`, `commit`, `pr` in axor-wrap's host); the plane sees none of it.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import type { RemoteActFrame, RemoteChangedFile, RemoteChangesFrame, RemoteInnerCommand, RemoteSession } from "../api";
import { onRemoteFrame, type SentCommand } from "../remoteStore";
import { C, MONO, btn } from "../theme";
import { Counts, lineColor } from "./TreeChanges";

const ANSWER_MS = 30_000;
const ACT_MS = 240_000;     // a push and gh can take a while
const small: React.CSSProperties = { fontFamily: MONO, fontSize: 11, color: C.dim, overflowWrap: "anywhere" };

type Send = (machineId: string, cmd: RemoteInnerCommand, quiet?: boolean) => Promise<SentCommand | false>;

/** A short hash of a file's diff: "viewed" holds for this content only. */
function hashOf(f: RemoteChangedFile): string {
  let h = 0x811c9dc5;
  const s = `${f.path}\0${f.diff}\0${f.added}/${f.removed}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const viewedKey = (machineId: string, session: string) => `axor.changes.viewed:${machineId}/${session}`;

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
    else if (frame.type === "result" && !frame.ok) done({ error: frame.error || "refused on the machine" });
    else return;
    waiting.current.delete(frame.id);
  }), [machineId]);
  return useCallback(async <T,>(cmd: RemoteInnerCommand, ms: number): Promise<T | { error: string }> => {
    const sent = await send(machineId, cmd, true);
    if (!sent || !sent.id) return { error: "could not reach the machine" };
    const id = sent.id;
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiting.current.delete(id); resolve({ error: "the machine did not answer" }); }, ms);
      waiting.current.set(id, (f) => { clearTimeout(t); resolve(f as T | { error: string }); });
    });
  }, [machineId, send]);
}

function FileDiff({ f, viewed, onViewed }: { f: RemoteChangedFile; viewed: boolean; onViewed: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const lines = f.diff ? f.diff.replace(/\n$/, "").split("\n") : [];
  return (
    <li data-testid="changes-file" data-path={f.path} style={{ border: `1px solid ${C.line}`, borderRadius: 6,
      padding: "6px 8px", minWidth: 0, opacity: viewed && !open ? 0.6 : 1 }}>
      <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
        <button onClick={() => setOpen(!open)} aria-expanded={open} data-testid="changes-file-toggle"
          style={{ display: "flex", alignItems: "center", gap: 4, flex: 1, minWidth: 0, background: "none",
            border: "none", padding: 0, cursor: "pointer", textAlign: "left", fontFamily: MONO, fontSize: 11.5,
            color: C.text }}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>
            {f.old_path ? `${f.old_path} → ` : ""}{f.path}
          </span>
        </button>
        <span style={{ fontSize: 11 }}>
          {f.binary ? <span style={{ fontFamily: MONO, color: C.dim }}>binary</span> : <Counts added={f.added} removed={f.removed} />}
        </span>
        <label className="flex items-center" style={{ gap: 3, fontFamily: MONO, fontSize: 10.5, color: C.mut,
          cursor: "pointer", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={viewed} data-testid="changes-viewed"
            onChange={(e) => { onViewed(e.target.checked); if (e.target.checked) setOpen(false); }} />
          Viewed
        </label>
      </div>
      <div style={{ ...small, marginLeft: 16 }}>{f.status === "untracked" ? "new, not tracked yet" : f.status}</div>
      {open && (f.cut ? (
        <div data-testid="changes-file-cut" style={{ ...small, marginTop: 6 }}>
          not shown: the diff is past what one answer carries — see it on the laptop
        </div>
      ) : lines.length > 0 && (
        <pre data-testid="changes-diff" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 6,
          padding: "6px 8px", fontFamily: MONO, fontSize: 11, margin: "6px 0 0", whiteSpace: "pre-wrap",
          overflowWrap: "anywhere", wordBreak: "break-word", maxWidth: "100%" }}>
          {lines.map((l, i) => <div key={i} style={{ color: lineColor(l) }}>{l || " "}</div>)}
        </pre>
      ))}
    </li>
  );
}

export default function SessionChanges({ machineId, session, canCommit, send }: {
  machineId: string; session: RemoteSession; canCommit: boolean; send: Send;
}) {
  const ask = useAsk(machineId, send);
  const [data, setData] = useState<RemoteChangesFrame | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = viewedKey(machineId, session.id);
  const [viewed, setViewed] = useState<Record<string, string>>(() => loadViewed(key));
  const [message, setMessage] = useState(session.topic ?? "");
  const [acting, setActing] = useState<"commit" | "pr" | null>(null);
  const [act, setAct] = useState<RemoteActFrame | null>(null);
  const [committed, setCommitted] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    const got = await ask<RemoteChangesFrame>({ type: "changes", session: session.id }, ANSWER_MS);
    setBusy(false);
    if ("type" in got) {
      if (got.ok) setData(got); else setError(got.error || "the machine could not read the changes");
    } else {
      setError(got.error);
    }
  }, [ask, session.id]);
  useEffect(() => { void refresh(); }, [refresh]);

  const mark = (f: RemoteChangedFile, on: boolean) => {
    setViewed((v) => {
      const next = { ...v };
      if (on) next[f.path] = hashOf(f); else delete next[f.path];
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode: kept in memory */ }
      return next;
    });
  };

  const run = async (cmd: RemoteInnerCommand & { type: "commit" | "pr" }) => {
    setActing(cmd.type);
    setAct(null);
    const got = await ask<RemoteActFrame>(cmd, ACT_MS);
    setActing(null);
    const frame: RemoteActFrame = "type" in got ? got
      : { type: "act", act: cmd.type, session: session.id, ok: false, text: got.error };
    setAct(frame);
    if (frame.act === "commit" && frame.ok) { setCommitted(true); void refresh(); }
  };

  const files = data?.files ?? [];
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const seen = files.filter((f) => viewed[f.path] === hashOf(f)).length;
  const onBranch = !!data?.base && data.base !== "HEAD" && data.base !== "no commits yet";
  const firstLine = message.trim().split("\n")[0];

  return (
    <div data-testid="session-changes" className="axor-scroll"
      style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, flex: 1, minHeight: 0,
        overflowY: "auto", overflowX: "hidden" }}>
      <div className="flex items-center gap-2 flex-wrap">
        <span style={{ fontFamily: MONO, fontSize: 10.5, color: C.steel, letterSpacing: "0.06em" }}>CHANGES</span>
        {data?.repo && (
          <span data-testid="changes-branch" style={{ ...small, color: C.mut }}>
            {data.branch || "detached HEAD"}{data.base && data.base !== "HEAD" ? ` vs ${data.base}` : " · not committed"}
          </span>
        )}
        <span style={{ flex: 1 }} />
        <button data-testid="changes-refresh" onClick={() => void refresh()} disabled={busy} title="read the changes again"
          style={btn({ padding: "3px 8px", fontSize: 11 })}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} refresh
        </button>
      </div>

      {error && <div role="alert" data-testid="changes-error" style={{ ...small, color: C.red }}>{error}</div>}
      {!data && busy && !error && (
        <span className="flex items-center gap-2" style={{ ...small, color: C.mut }}>
          <Loader2 size={12} className="animate-spin" /> asking the machine…
        </span>
      )}
      {data && data.repo === false && (
        <div data-testid="changes-no-repo" style={{ ...small, color: C.mut }}>{data.message}</div>
      )}
      {data?.repo && (files.length === 0 ? (
        <div data-testid="changes-none" style={{ ...small, color: C.mut }}>no changes</div>
      ) : (
        <>
          <div data-testid="changes-summary" style={{ ...small, color: C.mut }}>
            {files.length} {files.length === 1 ? "file" : "files"} · <Counts added={added} removed={removed} />
            {" · "}{seen} of {files.length} viewed
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            {files.map((f) => (
              <FileDiff key={`${f.path}\0${hashOf(f)}`} f={f} viewed={viewed[f.path] === hashOf(f)}
                onViewed={(on) => mark(f, on)} />
            ))}
          </ul>
        </>
      ))}
      {data?.note && <div data-testid="changes-note" style={{ ...small, color: C.amber }}>{data.note}</div>}

      {data?.repo && (canCommit ? (
        <div data-testid="changes-actions" style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, marginTop: 4,
          display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={5000}
            data-testid="changes-message" placeholder="commit message" aria-label="commit message"
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 6, color: C.text,
              fontFamily: MONO, fontSize: 12, padding: "6px 8px", resize: "vertical", width: "100%",
              boxSizing: "border-box" }} />
          <div className="flex items-center gap-2 flex-wrap">
            <button data-testid="changes-commit" disabled={!!acting || !message.trim() || files.length === 0}
              onClick={() => void run({ type: "commit", session: session.id, message: message.trim() })}
              style={btn({ color: C.text, borderColor: C.steel, padding: "5px 12px",
                opacity: acting || !message.trim() || files.length === 0 ? 0.4 : 1 })}>
              {acting === "commit" && <Loader2 size={12} className="animate-spin" />} Commit
            </button>
            {(committed || onBranch) && (
              <button data-testid="changes-pr" disabled={!!acting}
                onClick={() => void run({ type: "pr", session: session.id,
                  ...(firstLine ? { title: firstLine, body: message.trim().split("\n").slice(1).join("\n").trim() } : {}) })}
                style={btn({ color: C.text, padding: "5px 12px", opacity: acting ? 0.4 : 1 })}>
                {acting === "pr" && <Loader2 size={12} className="animate-spin" />} Open PR
              </button>
            )}
          </div>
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
        </div>
      ) : (
        <div data-testid="changes-view-only" style={{ ...small }}>
          commit and pull request need control rights on this machine
        </div>
      ))}
    </div>
  );
}
