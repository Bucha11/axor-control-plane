// What a finished tree run changed, on its page: the branch it worked on, the
// files with lines added and removed, the diff (folded, "show all" opens it),
// and — for a recipe with side-by-side attempts — each attempt: what it
// changed, whether its tests passed (their last lines folded), and which one
// was kept. The laptop sends it when the job completes (axor-wrap's worktrees);
// the job list leaves the diff out, so it is read from the job itself.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type MachineJob, type TreeAttempt, type TreeJobResult } from "../api";
import { C, MONO, SANS } from "../theme";

const FOLDED_LINES = 12;
const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim };
const head: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.steel, letterSpacing: "0.06em" };
const box: React.CSSProperties = { border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 12px", minWidth: 0 };

export const lineColor = (l: string) =>
  l.startsWith("+") && !l.startsWith("+++") ? C.green : l.startsWith("-") && !l.startsWith("---") ? C.red
    : l.startsWith("@@") ? C.steel : C.mut;

export function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span style={{ fontFamily: SANS, whiteSpace: "nowrap" }}>
      <span style={{ color: C.green }}>+{added}</span> <span style={{ color: C.red }}>−{removed}</span>
    </span>
  );
}

/** The diff, its first lines unless opened; long lines wrap, a long diff scrolls inside. */
function Diff({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const lines = text.replace(/\n$/, "").split("\n");
  const shown = all ? lines : lines.slice(0, FOLDED_LINES);
  return (
    <>
      <pre data-testid="tree-diff" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 10,
        padding: "8px 10px", fontFamily: MONO, fontSize: 12.5, margin: "8px 0 0", whiteSpace: "pre-wrap",
        overflowWrap: "anywhere", maxHeight: all ? 520 : undefined, overflowY: all ? "auto" : undefined }}>
        {shown.map((l, i) => <div key={i} style={{ color: lineColor(l) }}>{l || " "}</div>)}
      </pre>
      {lines.length > FOLDED_LINES && (
        <button data-testid="tree-diff-all" onClick={() => setAll(!all)}
          style={{ background: "none", border: "none", padding: 0, marginTop: 4, cursor: "pointer",
                   fontFamily: SANS, fontSize: 12.5, color: C.steel }}>
          {all ? "▴ fold" : `▾ show all (${lines.length} lines)`}
        </button>
      )}
    </>
  );
}

function Attempt({ a }: { a: TreeAttempt }) {
  const id = `${a.node}-${a.run}`;
  const t = a.stat_total;
  return (
    <div data-testid={`tree-attempt-${id}`} style={{ ...box, borderColor: a.chosen ? C.green : C.line }}>
      <div className="flex items-center gap-2 flex-wrap">
        <span style={{ fontFamily: SANS, fontSize: 13.5, color: C.text }}>{a.node} {a.run}</span>
        {a.chosen && (
          <span data-testid={`tree-attempt-kept-${id}`} style={{ fontFamily: SANS, fontSize: 12, color: C.green,
            border: `1px solid ${C.green}`, borderRadius: 4, padding: "0 6px" }}>kept</span>
        )}
      </div>
      <div style={{ ...small, marginTop: 4, overflowWrap: "anywhere" }}>{a.branch}</div>
      <div style={{ fontFamily: MONO, fontSize: 12.5, color: C.mut, marginTop: 4 }}>
        {t.files} {t.files === 1 ? "file" : "files"} · <Counts added={t.added} removed={t.removed} />
      </div>
      <div data-testid={`tree-attempt-check-${id}`} style={{ fontFamily: SANS, fontSize: 12.5, marginTop: 4,
        color: !a.check ? C.dim : a.check.ok ? C.green : C.red }}>
        {!a.check ? "no tests run" : a.check.ok ? "tests passed" : "tests failed — never kept"}
      </div>
      {a.check?.tail && (
        <details data-testid={`tree-attempt-tail-${id}`} style={{ marginTop: 4 }}>
          <summary style={{ ...small, cursor: "pointer" }}>the tests' last lines</summary>
          <pre style={{ fontFamily: MONO, fontSize: 12, color: C.mut, margin: "4px 0 0", whiteSpace: "pre-wrap",
            overflowWrap: "anywhere", maxHeight: 220, overflowY: "auto" }}>{a.check.tail}</pre>
        </details>
      )}
    </div>
  );
}

export default function TreeChanges({ job }: { job: MachineJob }) {
  const listed = job.progress.result as TreeJobResult | undefined;
  // the list leaves the diff out: the job itself has it
  const full = useQuery({
    queryKey: ["machine-job", job.job_id, job.updated_ts], queryFn: () => api.machineJob(job.job_id),
    enabled: !!listed && listed.diff === undefined,
  });
  const result = (full.data?.progress.result as TreeJobResult | undefined) ?? listed;
  if (!result || typeof result.branch !== "string") return null;
  const added = result.stat.reduce((n, f) => n + f.added, 0);
  const removed = result.stat.reduce((n, f) => n + f.removed, 0);
  return (
    <div className="flex flex-col gap-3" style={{ marginBottom: 18 }}>
      <section data-testid="tree-changes" style={box}>
        {/* the branch's row: where opening a pull request will go */}
        <div className="flex items-center gap-2 flex-wrap">
          <span style={head}>CHANGES</span>
          <span data-testid="tree-changes-branch" style={{ fontFamily: MONO, fontSize: 13, color: C.text,
            overflowWrap: "anywhere" }}>{result.branch}</span>
        </div>
        {result.stat.length === 0 ? (
          <div data-testid="tree-changes-none" style={{ ...small, marginTop: 6 }}>no file changed</div>
        ) : (
          <>
            <div style={{ ...small, marginTop: 6 }}>
              {result.stat.length} {result.stat.length === 1 ? "file" : "files"} · <Counts added={added} removed={removed} />
            </div>
            <ul data-testid="tree-changes-files" style={{ listStyle: "none", padding: 0, margin: "6px 0 0" }}>
              {result.stat.map((f) => (
                <li key={f.path} className="flex gap-2" style={{ fontFamily: MONO, fontSize: 12.5, color: C.mut }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", color: C.text }}>{f.path}</span>
                  <Counts added={f.added} removed={f.removed} />
                </li>
              ))}
            </ul>
            {result.diff ? <Diff text={result.diff} />
              : full.isLoading ? <div style={{ ...small, marginTop: 6 }}>loading the diff…</div> : null}
          </>
        )}
        {result.notes.length > 0 && (
          <ul data-testid="tree-changes-notes" style={{ margin: "8px 0 0", paddingLeft: 16, fontSize: 14,
            color: C.mut, lineHeight: 1.5 }}>
            {result.notes.map((n) => <li key={n} style={{ overflowWrap: "anywhere" }}>{n}</li>)}
          </ul>
        )}
      </section>
      {result.attempts.length > 0 && (
        <section data-testid="tree-attempts">
          <div style={{ ...head, marginBottom: 6 }}>ATTEMPTS</div>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
            {result.attempts.map((a) => <Attempt key={`${a.node}-${a.run}`} a={a} />)}
          </div>
          {!result.attempts.some((a) => a.chosen) && (
            <div data-testid="tree-attempts-none-kept" style={{ ...small, marginTop: 6 }}>
              no attempt was kept — nothing was merged
            </div>
          )}
        </section>
      )}
    </div>
  );
}
