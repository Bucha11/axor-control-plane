// The last five things the fleet did: an agent's latest call, a tree run's
// latest step — newest first, from what the page already read. Ordered by time
// then by name, so a poll that changes nothing moves nothing.
import { Bot, Workflow } from "lucide-react";
import type { FleetRow, TreeSummary } from "../api";
import { C, SANS } from "../theme";
import { localTime } from "../time";

interface Item { key: string; ts: string; tree: boolean; who: string; what: string; open: () => void }

export default function RecentActivity({ rows, trees, nameOf, openNode, openTree }: {
  rows: FleetRow[]; trees: TreeSummary[]; nameOf: (id: string) => string;
  openNode: (id: string) => void; openTree: (run: string) => void;
}) {
  const items: Item[] = [
    ...rows.filter((r) => r.last_ts).map((r) => ({ key: `n:${r.node_id}`, ts: r.last_ts!, tree: false, who: nameOf(r.node_id),
      what: r.current_tool ? `calling ${r.current_tool}` : `${r.calls} call${r.calls === 1 ? "" : "s"}${r.failed ? ` · ${r.failed} failed` : ""}`,
      open: () => openNode(r.node_id) })),
    ...trees.map((t) => ({ key: `t:${t.tree_run}`, ts: t.updated_ts, tree: true, who: t.task || t.tree_run,
      what: `tree run · ${t.status}`, open: () => openTree(t.tree_run) })),
  ].sort((a, b) => b.ts.localeCompare(a.ts) || a.key.localeCompare(b.key)).slice(0, 5);
  if (!items.length) return null;
  return (
    <div data-testid="recent-activity" style={{ border: `1px solid ${C.line}`, borderRadius: 12, background: C.panel,
      padding: "10px 14px", marginBottom: 16, fontFamily: SANS }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: C.mut, marginBottom: 4 }}>Recent activity</div>
      {items.map((i) => (
        <button key={i.key} data-testid="recent-activity-item" onClick={i.open} className="flex items-center gap-2"
          style={{ width: "100%", textAlign: "left", background: "none", border: "none", padding: "5px 0", cursor: "pointer",
            fontSize: 14, color: C.text, minHeight: 32 }}>
          {i.tree ? <Workflow size={14} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />
            : <Bot size={14} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />}
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {i.who} <span style={{ color: C.mut }}>· {i.what}</span>
          </span>
          <span style={{ fontSize: 12, color: C.dim, flex: "none" }}>{localTime(i.ts)}</span>
        </button>
      ))}
    </div>
  );
}
