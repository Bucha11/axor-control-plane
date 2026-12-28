// The Swarms tab (#/swarms): every swarm with what it works on; under one that
// works, the agents its lead started, each with a stop. The factory's are on
// its own tab, single sessions on Sessions.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus } from "lucide-react";
import { api, type TreeSummary } from "../api";
import { LeadTree } from "../components/LeadTree";
import { SectionHead, rowLine, rowsCard } from "../components/Look";
import { errorWords } from "../refusal";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, SANS, btnPrimary, btnSecondary } from "../theme";
import { treeProgress } from "../treeLabels";
import { seenAgo } from "./Sessions";
import { WorkRows, useWork } from "./SwarmLive";

export function Swarms() {
  const { rows, ready } = useWork(false);
  return (
    <div data-testid="swarm-live-rows" style={{ maxWidth: 760, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", flex: 1 }}>Swarms</h1>
        <button data-testid="swarm-settings-open" style={btnSecondary({ padding: "10px 14px" })} onClick={() => navigate("govern/swarm/settings")}>Settings</button>
        <button data-testid="swarm-new" style={btnPrimary({ whiteSpace: "nowrap" })} onClick={() => navigate("govern/swarm/build")}><Plus size={16} /> New swarm</button>
      </div>
      {ready && !rows.length && <p style={{ margin: 0, fontSize: 15, color: C.mut, lineHeight: 1.5 }}>
        Say what to build: one agent leads, starts the others on your computer, and you get a pull request.</p>}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
        {rows.map((r) => <div key={r.testId}><WorkRows rows={[r]} />{r.state?.[1] === "working" && <Agents program={r.id} />}</div>)}
      </div>
      <TreeRuns />
    </div>
  );
}

/** Who works on it now; nothing for a swarm its owner cut into parts. */
function Agents({ program }: { program: string }) {
  const qc = useQueryClient(), [error, setError] = useState("");
  const v = useQuery({ queryKey: ["program", program], queryFn: () => api.program(program), refetchInterval: 5000, retry: false }).data;
  if (!v?.tree?.length) return null;
  return (
    <div style={{ margin: "8px 0 0 14px" }}>
      <LeadTree nodes={v.tree} live={v.stopped_at == null} ends={(node) => (v.prune ?? []).includes(node)}
        onStop={(node) => { setError(""); api.programPrune(program, node).then(() => qc.invalidateQueries({ queryKey: ["program", program] }),
          (e: Error) => setError(errorWords(e.message))); }} />
      {error && <p style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </div>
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
