// The graph lens — Control's second mode (spec v2 Ch.1 §4; mockups/v2/
// federation-topology.jsx). The one view a list cannot carry: edges, edge
// kinds, and the federation boundary. Hand-rolled SVG (house pattern, no d3);
// deterministic tiered layout — depth from traced delegation edges, never
// from self-report.
//
// Foreign peers render as opaque diamonds with ZERO intervention affordances —
// structurally absent, not greyed (spec v2 Ch.1 §2): their internals are not
// ours to steer.
import { Lock } from "lucide-react";
import { TopologyEdge, TopologyNode, TopologyPayload } from "../api";
import { C, MONO, SANS } from "../theme";
import type { TreeMember } from "../treeLabels";
import { useNarrow } from "../useNarrow";

const LEVEL_COLOR: Record<string, string> = {
  NORMAL: C.green,
  CAUTIOUS: C.amber,
  RESTRICTED: C.red,
  LOCKED: C.red,
  TERMINAL: C.red,
};

interface Pos {
  x: number;
  y: number;
}

// Depth = longest delegation chain from a root (a node never seen as a
// delegation target). Peers sit outside the enclosure on the right.
interface Layout {
  pos: Map<string, Pos>;
  // Canvas and enclosure grow with the widest row and the peer column, so a
  // fifth sibling or a fourth peer is drawn, not clipped.
  width: number;
  height: number;
  rowWidth: number;
}

/** A tree's agents are drawn while it runs, or when you picked one of them;
 *  a finished tree is its one node — twelve trees of ten agents side by side
 *  were a strip of dots. */
function drawn(id: string, members: Map<string, TreeMember> | undefined, selected: string | null): boolean {
  const trees = new Map([...(members?.values() ?? [])].map((m) => [m.tree.tree_run, m.tree]));
  const tree = members?.get(id)?.tree ?? trees.get(id);
  if (!tree) return true;
  const live = (tree.status === "running" || tree.status === "paused") && !tree.quiet;
  if (live || selected === tree.tree_run) return true;
  const pick = selected ? members?.get(selected) : undefined;
  return pick?.tree.tree_run === tree.tree_run;
}

const LABEL_MAX = 30;
// a label is drawn over the edges with a halo of the panel's colour, so a line
// passing under it does not run through its letters (QA-033)
const HALO = { stroke: C.panel, strokeWidth: 4, paintOrder: "stroke" } as const;  // a label's style: CSS, so the theme reaches it

/** What a node is called under its circle: a tree's agent by its node
 *  ("read 3"), a tree by its task, anything else by its id — cut short. */
function shortLabel(id: string, members?: Map<string, TreeMember>, names?: Map<string, string>): string {
  const m = members?.get(id);
  if (m) return m.count > 1 ? `${m.node} ${m.index + 1}` : m.node;
  const tree = [...(members?.values() ?? [])].find((x) => x.tree.tree_run === id)?.tree;
  const name = tree?.task ? `tree: ${tree.task}` : names?.get(id) ?? id;
  // room for a spawned tree's names ("gov-tree-3914-research"): cut at 18 they
  // all read "gov-tree-3914-res…" (QA-033); the full id is the label's title
  return name.length > LABEL_MAX ? `${name.slice(0, LABEL_MAX - 1)}…` : name;
}

function layout(payload: TopologyPayload, members?: Map<string, TreeMember>,
                selected: string | null = null, names?: Map<string, string>): Layout {
  const selfNodes = payload.nodes.filter((n) => n.kind === "self" && drawn(n.node_id, members, selected));
  const peers = payload.nodes.filter((n) => n.kind === "peer");
  const childOf = new Map<string, string>();
  for (const e of payload.edges) {
    if (e.kind === "delegation") childOf.set(e.to, e.from);
  }
  const depth = (id: string): number => {
    // a tree's agent sits on its stage's row, under the tree: every run is
    // spawned by the tree's root, so by edges alone a tree is one wide fan
    const m = members?.get(id);
    if (m) return depth(m.tree.tree_run) + 1 + m.stage;
    // up the delegation chain, stopping at a node already passed: a cycle in
    // the traced edges (the canned tree has one) walked to the guard, so every
    // node landed 32 rows down and the graph was ~3000px of nothing (QA-011)
    let d = 0;
    const seen = new Set([id]);
    let cur = childOf.get(id);
    while (cur && !seen.has(cur) && d < 32) {
      seen.add(cur);
      d += 1;
      cur = childOf.get(cur);
    }
    return d;
  };
  const byDepth = new Map<number, string[]>();
  for (const n of selfNodes) {
    const d = depth(n.node_id);
    byDepth.set(d, [...(byDepth.get(d) ?? []), n.node_id]);
  }
  // rows are the depths that have nodes, one after another: no empty bands
  const rows = new Map<number, string[]>(
    [...byDepth.keys()].sort((a, b) => a - b).map((d, i) => [i, byDepth.get(d)!]));
  const pos = new Map<string, Pos>();
  const maxDepth = Math.max(0, ...rows.keys());
  const widest = Math.max(1, ...[...rows.values()].map((ids) => ids.length));
  // room for the longest label in the widest row; 260 is the old minimum
  const longest = Math.max(4, ...selfNodes.map((n) => shortLabel(n.node_id, members, names).length));
  const per = Math.min(200, Math.max(70, longest * 6 + 14));
  const rowWidth = Math.max(260, (widest + 1) * per);
  // a run's place in its row: its tree, its node, its index — not its id
  const order = (id: string) => {
    const m = members?.get(id);
    return m ? `${m.tree.tree_run}\u0000${String(m.stage).padStart(3, "0")}${m.node}\u0000${String(m.index).padStart(3, "0")}` : id;
  };
  const step = maxDepth === 0 ? 0 : Math.max(220 / maxDepth, 85);
  for (const [d, ids] of rows) {
    ids.sort((a, b) => order(a).localeCompare(order(b)));
    ids.forEach((id, i) => {
      pos.set(id, {
        x: 60 + ((i + 1) * rowWidth) / (ids.length + 1),
        y: 70 + d * step,
      });
    });
  }
  const peerX = 40 + rowWidth + 30 + 70;
  peers.forEach((p, i) => pos.set(p.node_id, { x: peerX, y: 100 + i * 90 }));
  const height = Math.max(340, 100 + Math.max(0, peers.length - 1) * 90 + 70, 70 + maxDepth * step + 80);
  const width = peers.length ? peerX + 80 : 40 + rowWidth + 30 + 150;
  return { pos, width, height, rowWidth };
}

export default function TopologyGraph({
  payload,
  selected,
  onSelect,
  members,
  names,
}: {
  payload: TopologyPayload;
  selected: string | null;
  onSelect: (id: string) => void;
  // a tree's agents: drawn by stage and named by their node ("read 3")
  members?: Map<string, TreeMember>;
  // what a session is called: its title (the developer's first request)
  names?: Map<string, string>;
}) {
  const { pos, width, height, rowWidth } = layout(payload, members, selected, names);
  const narrow = useNarrow();
  const labelOf = (id: string) => shortLabel(id, members, names);
  const hasPeers = payload.nodes.some((n) => n.kind === "peer");
  const hasReputation = payload.nodes.some(
    (n) => n.reputation?.flagged || n.reputation?.watch,
  );

  const edgePath = (e: TopologyEdge): string => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return "";
    return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
  };

  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, overflow: "hidden" }}>
      {/* a phone draws the map at its own size and moves it sideways: shrunk
          to 390px its names were unreadable */}
      {narrow && width > 360 && (
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, padding: "8px 12px 0" }}>
          drag sideways to see the whole map · tap an agent to open it
        </div>
      )}
      <div className="topo-scroll">
      <svg viewBox={`0 0 ${width} ${height}`} data-testid="topology-graph"
        style={{ width: "100%", display: "block", minWidth: narrow ? Math.min(width, 900) : undefined }}>
        {/* federation enclosure — the keyset boundary (spec v2 Ch.1) */}
        <rect x="40" y="30" width={rowWidth + 30} height={height - 50} rx="14"
          style={{ fill: "color-mix(in srgb, var(--axor-info) 3%, transparent)", stroke: C.steel }} strokeWidth="1" strokeDasharray="2 4" />
        <text x="52" y="50" style={{ fill: C.steel }} fontSize="9" fontFamily={MONO} opacity="0.7">
          FEDERATION · your keyset
        </text>

        {payload.edges.map((e) => {
          const inter = e.kind === "peer";
          const lateral = e.kind === "lateral";
          const flashed = e.denied > 0;
          return (
            <g key={`${e.from}-${e.to}-${e.kind}`}>
              {inter ? (
                <path d={edgePath(e)} style={{ stroke: flashed ? C.red : C.violet }}
                  strokeWidth="2.5" fill="none" opacity="0.4" />
              ) : (
                <path d={edgePath(e)} style={{ stroke: flashed ? C.red : lateral ? C.dim : C.line }}
                  strokeWidth="1.5" strokeDasharray={lateral ? "4 3" : "0"} fill="none" />
              )}
              {flashed && (() => {
                const a = pos.get(e.from);
                const b = pos.get(e.to);
                if (!a || !b) return null;
                return (
                  <text x={(a.x + b.x) / 2 + 8} y={(a.y + b.y) / 2} style={{ fill: C.red, ...HALO }}
                    fontSize="8" fontFamily={MONO}>
                    DENIED{e.last_gate ? ` · ${e.last_gate}` : ""}
                  </text>
                );
              })()}
            </g>
          );
        })}

        {payload.nodes.map((n) => {
          const p = pos.get(n.node_id);
          if (!p) return null;
          const isPeer = n.kind === "peer";
          const level = n.reported?.level ?? "NORMAL";
          const ring = isPeer ? C.violet : (LEVEL_COLOR[level] ?? C.mut);
          const hot = !isPeer && level !== "NORMAL";
          return (
            <g key={n.node_id} onClick={() => onSelect(n.node_id)} style={{ cursor: "pointer" }}
              data-testid={`topo-node-${n.node_id}`}>
              {isPeer ? (
                <rect x={p.x - 15} y={p.y - 15} width="30" height="30" rx="4" style={{ fill: C.bg, stroke: ring }} strokeWidth="1.5"
                  transform={`rotate(45 ${p.x} ${p.y})`} />
              ) : (
                <circle cx={p.x} cy={p.y} r="17" strokeWidth={hot ? "2" : "1.5"}
                  style={{ fill: selected === n.node_id ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : C.bg, stroke: ring, ...(hot ? { filter: `drop-shadow(0 0 5px ${ring})` } : {}) }} />
              )}
              {isPeer && <Lock x={p.x - 5} y={p.y - 5} width={10} height={10} style={{ color: C.violet }} />}
              <text x={p.x} y={p.y + 30} textAnchor="middle" data-testid={`topo-label-${n.node_id}`} style={{ fill: selected === n.node_id ? C.text : C.mut, ...HALO }} fontSize="9.5" fontFamily={MONO}>
                <title>{n.node_id}</title>
                {labelOf(n.node_id)}
              </text>
              {!isPeer && level !== "NORMAL" && (
                <text x={p.x} y={p.y + 41} textAnchor="middle" style={{ fill: LEVEL_COLOR[level] ?? C.mut }} fontSize="8" fontFamily={MONO}>
                  {level}
                </text>
              )}
              {isPeer && (
                <text x={p.x} y={p.y + 41} textAnchor="middle" style={{ fill: C.steel }}
                  fontSize="8" fontFamily={MONO}>
                  peer · opaque
                </text>
              )}
              {/* Cross-session reputation (ui-spec:416), from the node's OWN
                  axor-sentinel. The badge only appears where a sentinel is
                  reporting AND it found something: absence of a badge means
                  "no cross-session verdict here", which is deliberately not
                  drawn as a green one — an unwatched node must not read as the
                  safest thing on the graph. The number is a count of flagged
                  resources, and the panel below names them. */}
              {!isPeer && (n.reputation?.flagged || n.reputation?.watch) ? (
                <g data-testid={`topo-rep-${n.node_id}`}>
                  <circle cx={p.x + 14} cy={p.y - 14} r="7.5" style={{ fill: C.bg, stroke: n.reputation.flagged ? C.red : C.amber }} strokeWidth="1.5" />
                  <text x={p.x + 14} y={p.y - 11} textAnchor="middle" fontSize="8"
                    fontFamily={MONO} fontWeight={700} style={{ fill: n.reputation.flagged ? C.red : C.amber }}>
                    {n.reputation.flagged || n.reputation.watch}
                  </text>
                </g>
              ) : null}
            </g>
          );
        })}
      </svg>
      </div>

      <div className="flex items-center gap-4 px-4 py-2 flex-wrap"
        style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 12, color: C.dim, rowGap: 4 }}>
        <span>solid = delegation</span>
        <span>dashed = lateral (intra)</span>
        {hasPeers && <span style={{ color: C.violet }}>violet = inter-federation</span>}
        {hasReputation && (
          <span style={{ color: C.red }}>
            corner badge = resources axor-sentinel flagged across sessions
          </span>
        )}
        <span style={{ marginLeft: "auto" }}>red edge = denied at the boundary</span>
      </div>
    </div>
  );
}

export function PeerCard({ node }: { node: TopologyNode }) {
  // Zero intervention affordances by construction: no pause, no inject,
  // no attest — the card explains why instead of greying buttons out.
  return (
    <div className="mt-3 p-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
      <div className="flex items-center gap-2 mb-2">
        <Lock size={13} style={{ color: C.violet }} />
        <span style={{ fontFamily: SANS, fontSize: 14, color: C.text }}>{node.node_id}</span>
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.steel }}>foreign federation</span>
      </div>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
        Different keyset — opaque by design. We govern <span style={{ color: C.text }}>our edge to it</span>,
        not its internals: inbound values are re-derived per its declared trust level, and our
        node's sends to it are gated like exports. No pause / inject / attest — structurally,
        not greyed: their agent is not ours to steer.
      </div>
    </div>
  );
}
