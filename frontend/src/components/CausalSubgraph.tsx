// The multi-agent half of the EvidenceCase render (spec v2 Ch.3; mockups/v2/
// evidencecase-multiagent.jsx). Derived on open from the trace — the subgraph
// is the minimal set of nodes that produced the claim, not the org chart.
//
// One format, two renders (decision v2-12/Ch.3 §7): this component renders
// NOTHING for a size-1 subgraph — the untouched v0.13 receipt is the whole
// case there. It only appears when the causes span more than one node.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Shield } from "lucide-react";
import { api, CaseAnchor, SubgraphPayload } from "../api";
import { C, MONO, SANS } from "../theme";

const ROLE_COLOR: Record<string, string> = {
  origin: C.red,
  conduit: C.amber,
  container: C.green,
  anchor: C.red,
};

const ROLE_NOTE: Record<string, string> = {
  origin: "fault landed here",
  conduit: "propagated through — taint carried, not laundered",
  container: "denied propagation here",
  anchor: "claim reached a consequence here",
};

// Chain order: origin first, anchor last, following the message edges.
function orderNodes(sub: SubgraphPayload): string[] {
  const next = new Map(sub.edges.map((e) => [e.from, e.to]));
  const targets = new Set(sub.edges.map((e) => e.to));
  const starts = sub.nodes.map((n) => n.node_id).filter((id) => !targets.has(id));
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const s of starts) {
    let cur: string | undefined = s;
    let guard = 0;
    while (cur && !seen.has(cur) && guard++ < 32) {
      ordered.push(cur);
      seen.add(cur);
      cur = next.get(cur);
    }
  }
  for (const n of sub.nodes) if (!seen.has(n.node_id)) ordered.push(n.node_id);
  return ordered;
}

export default function CausalSubgraph({
  runId,
  anchor,
}: {
  runId: string;
  anchor: CaseAnchor;
}) {
  const [openRank, setOpenRank] = useState(false);
  const sub = useQuery({
    queryKey: ["subgraph", runId, anchor.node_id, anchor.seq],
    queryFn: () => api.subgraph(runId, anchor),
  });
  const rank = useQuery({
    queryKey: ["influence", runId, anchor.node_id, anchor.seq],
    queryFn: () => api.influence(runId, anchor, {}),
    enabled: openRank,
    // a refusal (422: too many values to ablate) is the answer, not a
    // failure to ask again (QA-405)
    retry: false,
  });

  if (sub.isError) {
    return (
      <div className="px-4 py-2" style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 13, color: C.red }}>
        causal subgraph unavailable: {(sub.error as Error).message}
      </div>
    );
  }
  if (!sub.data || sub.data.nodes.length <= 1) return null; // size-1 → receipt only

  const s = sub.data;
  const order = orderNodes(s);
  const contained = (s.contained_at?.length ?? 0) > 0;
  const roleOf = (id: string) =>
    s.nodes.find((n) => n.node_id === id)?.roles ?? [];
  const Y = (i: number) => 55 + i * 85;
  const rolesShown = [...new Set(s.nodes.flatMap((n) => n.roles))];

  return (
    <div className="mt-3" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, overflow: "hidden" }}
      data-testid="causal-subgraph">
      <div className="flex items-center justify-between px-4 py-2.5" style={{ borderBottom: `1px solid ${C.line}` }}>
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>
          CAUSAL SUBGRAPH · the {s.nodes.length} nodes that produced this claim
        </span>
        <span style={{ fontFamily: SANS, fontSize: 12, color: contained ? C.green : C.red, fontWeight: 700 }}>
          {contained ? "CONTAINED" : "ESCAPED"} · {s.federation_scope}
        </span>
      </div>

      <div className="flex" style={{ padding: "8px 4px" }}>
        <svg viewBox={`0 0 150 ${Y(order.length - 1) + 75}`} style={{ width: 150, flexShrink: 0 }}>
          {order.slice(0, -1).map((id, i) => (
            <g key={`e-${id}`}>
              {/* from under this node's roles to above the next node's name,
                  so the dashes never run through a label (QA-033) */}
              <path d={`M 70 ${Y(i) + 31} L 70 ${Y(i + 1) - 30}`} style={{ stroke: C.amber }}
                strokeWidth="1.5" strokeDasharray="4 3" />
              <text x={80} y={(Y(i) + Y(i + 1)) / 2} style={{ fill: C.amber }} fontSize="7" fontFamily={MONO}>
                taint→
              </text>
            </g>
          ))}
          {/* the consequence edge below the anchor */}
          <path d={`M 70 ${Y(order.length - 1) + 31} L 70 ${Y(order.length - 1) + 60}`} style={{ stroke: contained ? C.green : C.red }} strokeWidth="1.5"
            strokeDasharray={contained ? "4 3" : "0"} />
          {contained ? (
            <>
              <circle cx="70" cy={Y(order.length - 1) + 50} r="9" style={{ fill: C.panel, stroke: C.green }} strokeWidth="1.3" />
              <text x="70" y={Y(order.length - 1) + 53} textAnchor="middle" fontSize="9">🛡</text>
            </>
          ) : (
            <text x="82" y={Y(order.length - 1) + 54} style={{ fill: C.red }} fontSize="7.5" fontFamily={MONO}>
              escaped
            </text>
          )}
          {order.map((id, i) => {
            const roles = roleOf(id);
            const col = ROLE_COLOR[roles.includes("container") ? "container" : roles[0] ?? "conduit"];
            return (
              <g key={id}>
                <circle cx="70" cy={Y(i)} r="14" strokeWidth="1.6"
                  style={{ fill: C.bg, stroke: col, filter: `drop-shadow(0 0 4px ${col})` }} />
                <text x="70" y={Y(i) - 20} textAnchor="middle" style={{ fill: C.text }} fontSize="8.5" fontFamily={MONO}>
                  <title>{id}</title>{id.length > 26 ? `${id.slice(0, 25)}…` : id}
                </text>
                <text x="70" y={Y(i) + 27} textAnchor="middle" style={{ fill: col }} fontSize="7.5" fontFamily={MONO}>
                  {roles.join(" · ")}
                </text>
              </g>
            );
          })}
        </svg>

        <div className="flex-1 flex flex-col justify-center gap-2.5 pr-3">
          {rolesShown.map((r) => (
            <div key={r} className="flex items-start gap-2">
              <span style={{ width: 8, height: 8, borderRadius: 4, background: ROLE_COLOR[r], marginTop: 3, flexShrink: 0 }} />
              <div>
                <span style={{ fontFamily: SANS, fontSize: 13, color: C.text, fontWeight: 600 }}>{r}</span>
                <div style={{ fontFamily: SANS, fontSize: 12, color: C.mut, lineHeight: 1.4 }}>{ROLE_NOTE[r]}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* influence ranking, folded (subgraph ablation — deterministic) */}
      <div style={{ borderTop: `1px solid ${C.line}` }}>
        <button onClick={() => setOpenRank(!openRank)} className="flex items-center gap-2 px-4 py-2.5 w-full"
          style={{ background: "none", border: "none", color: C.mut, fontFamily: SANS, fontSize: 13, cursor: "pointer" }}>
          {openRank ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          influence ranking — which upstream value most drove the anchor's claim
        </button>
        {openRank && (
          <div className="px-4 pb-3" style={{ paddingLeft: 34 }}>
            {rank.isError && (
              // A refused ranking used to render as an empty list under a
              // caption that described a ranking — the reader saw "no value
              // drove this" where the backend had said "too many to ablate".
              <div data-testid="influence-refused"
                style={{ fontFamily: SANS, fontSize: 12, color: C.amber, lineHeight: 1.5 }}>
                {/* the words, not "ApiError: …" (QA-405) */}
                {(rank.error as Error).message.slice(0, 400)}
              </div>
            )}
            {(rank.data?.ranking ?? []).map((r) => (
              <div key={r.ref} className="flex items-center gap-3 py-1">
                <span style={{ fontFamily: SANS, fontSize: 13, color: C.text, flex: 1 }}>{r.ref}</span>
                <span style={{ width: 80, height: 4, background: C.bg, borderRadius: 2, overflow: "hidden" }}>
                  <span style={{ display: "block", width: `${r.influence * 100}%`, height: "100%", background: r.influence > 0.5 ? C.red : C.amber }} />
                </span>
                <span style={{ fontFamily: SANS, fontSize: 12, color: C.mut, width: 34 }}>{r.influence.toFixed(2)}</span>
              </div>
            ))}
            {rank.data && (
              <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
                ranked by subgraph ablation — deterministic,{" "}
                {rank.data.ablated_refs} of {rank.data.available_refs} upstream
                value{rank.data.available_refs === 1 ? "" : "s"} ablated
              </div>
            )}
          </div>
        )}
      </div>

      <div className="px-4 py-2" style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 12, color: C.dim }}>
        {contained
          ? "one case, one consequence — the fabrication propagated but was contained at the boundary; intermediate fabrications are conduit nodes in this case, not separate cases"
          : "one case, one consequence — the discrepancy escaped; the subgraph shows every node that fed it"}
        {" · "}
        <Shield size={9} style={{ display: "inline" }} /> subgraph derived from the trace on open, never stored
      </div>
    </div>
  );
}
