// Sentinel — what a node's axor-sentinel found ACROSS sessions, as a graph.
//
// Sentinel exists to catch what no single session shows: a resource read a
// little at a time in many tainted sessions, then exported. That is a shape —
// resources joined by the sessions that touched them — and until now the plane
// showed it as one count on a node ("1 flagged") and a list of fact strings.
//
// The graph here is REBUILT from the facts behind each verdict. Sentinel posts
// levels and those facts, not its full graph, so an edge exists exactly where a
// fact names a session (P1, P3, P4, W1). A clean resource has no facts, hence
// no edges — it is drawn, unconnected, rather than left out.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { behindProxy } from "../agentName";
import { isCodingSession } from "../components/CodingOnboarding";
import { isCodingNode } from "@axor/client";
import { Radar } from "lucide-react";
import { api, type ReputationSnapshot } from "../api";
import { C, MONO, btn, SANS } from "../theme";
import { navigate, useRoute } from "../router";
import { useWorkStarted } from "../workStarted";

type Level = "CLEAN" | "WATCH" | "FLAGGED";
type EdgeKind = "export_denied" | "staging" | "read" | "export" | "touched";

interface Link { resource: string; session: string; kind: EdgeKind; heuristic: boolean }

const LEVEL_COLOR: Record<Level, string> = { FLAGGED: C.red, WATCH: C.amber, CLEAN: C.green };
const EDGE_STYLE: Record<EdgeKind, { color: string; dash?: string; label: string }> = {
  export_denied: { color: C.red, label: "sending it out was refused" },
  export: { color: C.red, dash: "5 4", label: "sent out" },
  staging: { color: C.amber, label: "copied after reading outside text" },
  read: { color: C.steel, label: "read after reading outside text" },
  touched: { color: C.amber, dash: "3 4", label: "touched after reading outside text" },
};

function sessionsIn(text: string): string[] {
  return Array.from(text.matchAll(/'([^']+)'/g), (m) => m[1]);
}

const COUNTED: Record<string, string> = {
  P1: "a call that would change it or send it out was refused",
  P2: "it came close to being sent out",
  P3: "copied in sessions that had read outside text",
  P4: "read after outside text and sent out in a later session",
  W1: "touched in sessions that had read outside text",
};

/** Facts → links, and the same facts in words. Formats are axor-sentinel's
 * predicates.py: P1/P3/W1 list sessions, P4 names a read and an export,
 * P2 lists origins, C1/C2 are about containers, `heuristic_ceiling:` wraps a
 * predicate that fired on a guessed resource id. A coding agent's sidecar says
 * by default only how many (`P3:refused_work=3`, `P1:count=2`), and a session
 * named `gate:…` is a piece of work that a program's gate refused. */
export function readFacts(resource: string, facts: string[]): { links: Link[]; lines: string[] } {
  const links: Link[] = [];
  const lines: string[] = [];
  for (const raw of facts) {
    const heuristic = raw.startsWith("heuristic_ceiling:");
    const fact = heuristic ? raw.slice("heuristic_ceiling:".length) : raw;
    const caveat = heuristic ? " (which data this is was guessed, so it can only reach watch)" : "";
    const n = Number(fact.match(/:(?:count|refused_work)=(\d+)$/)?.[1] ?? 0);
    const refused = fact.includes(":refused_work=") ? n
      : sessionsIn(fact).length > 0 && sessionsIn(fact).every((s) => s.startsWith("gate:")) ? sessionsIn(fact).length : 0;
    if (refused) {
      const which = sessionsIn(fact).map((s) => s.slice("gate:".length)).join(", ");
      lines.push(`agents had read it before ${refused} piece${refused === 1 ? "" : "s"} of work that the checks refused${which && `: ${which}`}`
        + (fact.startsWith("P3:") ? ", and before none that went in" : " — not enough to flag, enough to watch"));
    } else if (fact.startsWith("P5:")) {
      const times = n || sessionsIn(fact).length;
      lines.push(`two agents or more got the same wrong picture of the repository from it, ${times === 1 ? "once" : `${times} times`}`);
    } else if (n) {
      lines.push(`${COUNTED[fact.slice(0, 2)] ?? fact.slice(0, 2)}, ${n === 1 ? "once" : `${n} times`}${caveat}`);
    } else if (fact.startsWith("P1:")) {
      const s = sessionsIn(fact);
      s.forEach((session) => links.push({ resource, session, kind: "export_denied", heuristic }));
      lines.push(`sending it out was refused in ${s.join(", ")}${caveat}`);
    } else if (fact.startsWith("P3:")) {
      const s = sessionsIn(fact);
      s.forEach((session) => links.push({ resource, session, kind: "staging", heuristic }));
      lines.push(`copied a little at a time in ${s.length} sessions that had read outside text: ${s.join(", ")}${caveat}`);
    } else if (fact.startsWith("P4:")) {
      const m = fact.match(/read=([^:]+):export=(.+)$/);
      if (m) {
        links.push({ resource, session: m[1], kind: "read", heuristic });
        links.push({ resource, session: m[2], kind: "export", heuristic });
        lines.push(`read in ${m[1]} after it had read outside text, then sent out in a later session, ${m[2]}${caveat}`);
      }
    } else if (fact.startsWith("W1:")) {
      const s = sessionsIn(fact);
      s.forEach((session) => links.push({ resource, session, kind: "touched", heuristic }));
      lines.push(`touched in sessions that had read outside text, ${s.join(", ")} — not enough to flag, enough to watch`);
    } else if (fact.startsWith("P2:")) {
      lines.push(`close to being sent out, from several sources: ${sessionsIn(fact).join(", ")}${caveat}`);
    } else if (fact.startsWith("C1:")) {
      lines.push(`flagged inside it: ${fact.split("=")[1]}`);
    } else if (fact.startsWith("C2:")) {
      lines.push("something inside it is not clean");
    } else {
      lines.push(raw);
    }
  }
  return { links, lines };
}

const ORDER: Record<Level, number> = { FLAGGED: 0, WATCH: 1, CLEAN: 2 };

function Graph({ snap, selected, onSelect }: {
  snap: ReputationSnapshot; selected: string | null; onSelect: (r: string | null) => void;
}) {
  const resources = Object.keys(snap.resource_level)
    .sort((a, b) => ORDER[snap.resource_level[a]] - ORDER[snap.resource_level[b]] || a.localeCompare(b));
  const links = resources.flatMap((r) => readFacts(r, snap.verdict_facts[r] ?? []).links);
  const sessions = Array.from(new Set(links.map((l) => l.session))).sort();
  const rowH = 46;
  const height = Math.max(resources.length, sessions.length, 1) * rowH + 30;
  const rY = (i: number) => 30 + i * rowH + (Math.max(0, sessions.length - resources.length) * rowH) / 2;
  const sY = (i: number) => 30 + i * rowH + (Math.max(0, resources.length - sessions.length) * rowH) / 2;
  const RX = 170;
  const SX = 470;
  const related = selected
    ? new Set(links.filter((l) => l.resource === selected).map((l) => l.session))
    : null;

  return (
    <svg viewBox={`0 0 600 ${height}`} style={{ width: "100%", display: "block" }} role="img"
      aria-label="sentinel graph: resources and the sessions that touched them">
      <text x={RX} y={14} textAnchor="end" style={{ fill: C.dim }} fontSize="9.5" fontFamily={MONO} letterSpacing="1">DATA</text>
      <text x={SX} y={14} style={{ fill: C.dim }} fontSize="9.5" fontFamily={MONO} letterSpacing="1">SESSIONS</text>
      {links.map((l, i) => {
        const y1 = rY(resources.indexOf(l.resource));
        const y2 = sY(sessions.indexOf(l.session));
        const st = EDGE_STYLE[l.kind];
        const dim = selected !== null && l.resource !== selected;
        return (
          <path key={i} d={`M ${RX + 10} ${y1} C ${(RX + SX) / 2} ${y1}, ${(RX + SX) / 2} ${y2}, ${SX - 10} ${y2}`}
            fill="none" style={{ stroke: st.color }} strokeWidth={dim ? 1 : 1.8} strokeDasharray={st.dash}
            opacity={dim ? 0.15 : 0.9} />
        );
      })}
      {resources.map((r, i) => {
        const level = snap.resource_level[r];
        const on = selected === r;
        return (
          <g key={r} style={{ cursor: "pointer" }} onClick={() => onSelect(on ? null : r)}
            data-testid={`sentinel-resource-${r}`}>
            <circle cx={RX} cy={rY(i)} r={9} strokeWidth={on ? 3 : 2}
              style={{ fill: C.panel, stroke: LEVEL_COLOR[level], ...(level !== "CLEAN" ? { filter: `drop-shadow(0 0 5px ${LEVEL_COLOR[level]})` } : {}) }} />
            <text x={RX - 16} y={rY(i) + 4} textAnchor="end" style={{ fill: on ? C.text : C.mut }} fontSize="11.5" fontFamily={MONO}>{r}</text>
            <text x={RX - 16} y={rY(i) + 17} textAnchor="end" style={{ fill: LEVEL_COLOR[level] }} fontSize="9" fontFamily={MONO}>{level.toLowerCase()}</text>
          </g>
        );
      })}
      {sessions.map((s, i) => (
        <g key={s} opacity={related && !related.has(s) ? 0.3 : 1}>
          <rect x={SX - 8} y={sY(i) - 8} width={16} height={16} rx={3} style={{ fill: C.panel, stroke: C.line }} />
          <text x={SX + 16} y={sY(i) + 4} style={{ fill: C.mut }} fontSize="11.5" fontFamily={MONO}>{s}</text>
        </g>
      ))}
    </svg>
  );
}

export default function Sentinel() {
  const qc = useQueryClient();
  const topo = useQuery({ queryKey: ["topology"], queryFn: api.topology });
  const watched = (topo.data?.nodes ?? []).filter((n) => n.reputation);
  // every agent of the workspace is pickable, reporting or not: one that does
  // not report gets said why, instead of being left off the list
  const nodesQ = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  // examples hide once the workspace's own agents report, as on every screen
  const hidden = new Set((nodesQ.data ?? []).filter((n) => n.example_hidden).map((n) => n.node_id));
  const codingIds = new Set((nodesQ.data ?? []).filter(isCodingNode).map((n) => n.node_id));
  const pickable = [...new Map([...watched, ...(topo.data?.nodes ?? []).filter((n) => n.kind === "self")]
    // production agents: a developer's coding sessions and their subagents —
    // hundreds, none reporting here — filled the list
    .filter((n) => !hidden.has(n.node_id) && !codingIds.has(n.node_id) && !isCodingSession(n.node_id))
    .map((n) => [n.node_id, n])).values()];
  // ...and the repositories they work in: one book each, kept by their sidecars
  const reposQ = useQuery({ queryKey: ["reputations"], queryFn: api.reputations });
  const repos = reposQ.data ?? [];
  const pickedRepo = (id: string | null) => repos.find((r) => r.node_id === id);
  const exampleIds = new Set((topo.data?.nodes ?? []).filter((n) => n.example).map((n) => n.node_id));
  const route = useRoute();
  // `#/sentinel?node=X` (the Agents list links here) opens on that node.
  const [node, setNode] = useState<string | null>(route.query.node || null);
  const shownNode = (nodesQ.data ?? []).find((n) => n.node_id === node);
  // opened on a non-reporting agent only because nothing reported yet: once
  // one does, it is the one to show — the first pick stuck, on an agent with
  // nothing to say beside one that reported (QA-366)
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (route.query.node) { setNode(route.query.node); setFallback(false); }
  }, [route.query.node]);
  useEffect(() => {
    // which nodes are hidden examples is known only once the node list is in
    if (!nodesQ.isSuccess || reposQ.isLoading) return;
    // a pick that turned out to be a hidden example (not asked for by link)
    if (node !== null && hidden.has(node) && route.query.node !== node) {
      setNode(null);
      return;
    }
    const shownWatched = [...watched.filter((n) => !hidden.has(n.node_id)), ...repos];
    if ((node === null || fallback) && shownWatched.length > 0) {
      // the node with the most to say first
      const best = [...shownWatched].sort((a, b) => (b.reputation!.flagged - a.reputation!.flagged)
        || (b.reputation!.watch - a.reputation!.watch))[0];
      setNode(best.node_id);
      setFallback(false);
    } else if (node === null && pickable.length > 0) {
      // nobody reports: open on the workspace's own agent and say why
      setNode((pickable.find((n) => !n.example) ?? pickable[0]).node_id);
      setFallback(true);
    }
  }, [node, fallback, watched.length, pickable.length, repos.length, nodesQ.isSuccess, reposQ.isLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  const rep = useQuery({
    queryKey: ["reputation", node],
    queryFn: () => api.reputation(node!),
    enabled: node !== null,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const started = useWorkStarted();
  const seed = useMutation({
    mutationFn: api.seedFleet,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["topology"] });
      void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
  });

  const snap = rep.data?.reputation ?? null;
  // flagged first, so the default selection is the one worth reading
  const firstFlagged = useMemo(() => {
    if (!snap) return null;
    return Object.keys(snap.resource_level).find((r) => snap.resource_level[r] === "FLAGGED") ?? null;
  }, [snap]);
  useEffect(() => { setSelected(firstFlagged); }, [firstFlagged, node]);

  const facts = selected && snap ? readFacts(selected, snap.verdict_facts[selected] ?? []).lines : [];

  return (
    <div style={{ maxWidth: 680, margin: "0 auto" }}>
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 6px" }}>Data an agent touched, across sessions</h1>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 18, lineHeight: 1.6 }}>
        one session reading a customer table is normal. the same table copied a little at a time
        in many sessions that had read outside text, then sent out, is a slow leak no single
        session shows. each piece of data an agent touched is marked clean, watch or flagged.
      </div>

      {topo.isSuccess && pickable.length + repos.length === 0 && (
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: 18 }}
          data-testid="sentinel-empty">
          <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 6 }}>
            No agent is reporting this yet.
          </div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, lineHeight: 1.6, marginBottom: 14 }}>
            so nothing here is marked clean either. axor-sentinel runs beside the agent and
            reports here.{!started && " to see what it looks like:"}
          </div>
          {!started && <button onClick={() => seed.mutate()} disabled={seed.isPending}
            style={btn({ color: C.steel, borderColor: C.steel, fontSize: 14, padding: "7px 14px" })}>
            <Radar size={13} /> {seed.isPending ? "loading…" : "Show an example"}
          </button>}
          {seed.isError && <div style={{ color: C.red, fontFamily: SANS, fontSize: 13, marginTop: 8 }}>{(seed.error as Error).message}</div>}
        </div>
      )}

      {pickable.length + repos.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          {pickedRepo(node) ? "repository" : "agent"}
          <select value={node ?? ""} onChange={(e) => { setNode(e.target.value); setFallback(false); }}
            aria-label="sentinel node"
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "4px 8px" }}>
            {pickable.map((n) => (
              <option key={n.node_id} value={n.node_id}>
                {n.node_id}{n.example ? " (example)" : !n.reputation ? " — not reporting" : ""}
              </option>
            ))}
            {repos.map((r) => (
              <option key={r.node_id} value={r.node_id}>
                {r.repo} — its coding agents{repos.some((o) => o !== r && o.repo === r.repo) ? `, ${r.developer}` : ""}
              </option>
            ))}
          </select>
          {snap && (
            <span style={{ color: C.dim }}>
              as of {new Date(snap.generated_at * 1000).toLocaleString()}
            </span>
          )}
          {node && exampleIds.has(node) && (
            <span data-testid="sentinel-example" style={{ color: C.amber, border: `1px solid ${C.amber}`,
              borderRadius: 10, padding: "0 8px" }}>example data — not your workspace&apos;s</span>
          )}
        </div>
      )}

      {node && !snap && (rep.isSuccess || rep.isError) && (
        <div data-testid="sentinel-not-reporting" style={{ background: C.panel, border: `1px solid ${C.line}`,
          borderRadius: 10, padding: 18, fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          {behindProxy(shownNode) ? (
            <>
              <div style={{ color: C.text, marginBottom: 6 }}>Not available behind the proxy.</div>
              {node} is guarded by the proxy, which sees its tool calls one by one — Sentinel keeps a
              reputation from the agent&apos;s own loop, across its sessions. Wrap the agent in code and
              it reports here; the guard keeps working the same way.
              <div className="mt-3">
                <button onClick={() => navigate("connect?for=production&how=code")}
                  style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 10px" })}>
                  wrap it in code →
                </button>
              </div>
            </>
          ) : (
            <>
              <div style={{ color: C.text, marginBottom: 6 }}>{node} is not reporting this.</div>
              axor-sentinel runs beside a wrapped agent and its plane link sends the snapshot here
              (axor-sentinel README, “Reporting to the Control Plane”). Data is tracked by what a call
              names — a path or a URL; a call that names none records no access.
            </>
          )}
        </div>
      )}

      {snap && (
        <>
          <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "8px 6px" }}
            data-testid="sentinel-graph">
            <Graph snap={snap} selected={selected} onSelect={setSelected} />
          </div>
          <div className="flex flex-wrap" style={{ gap: "6px 14px", marginTop: 8, fontFamily: SANS, fontSize: 12, color: C.dim }}>
            {(Object.keys(EDGE_STYLE) as EdgeKind[]).map((k) => (
              <span key={k} className="flex items-center gap-1">
                <svg width="22" height="6"><line x1="0" y1="3" x2="22" y2="3" style={{ stroke: EDGE_STYLE[k].color }} strokeWidth="2" strokeDasharray={EDGE_STYLE[k].dash} /></svg>
                {EDGE_STYLE[k].label}
              </span>
            ))}
            <span>· click a piece of data to read why</span>
          </div>

          {selected && (
            <div data-testid="sentinel-why" style={{ marginTop: 14, background: C.panel, border: `1px solid ${C.line}`,
              borderLeft: `3px solid ${LEVEL_COLOR[snap.resource_level[selected]]}`, borderRadius: 12, padding: "12px 14px" }}>
              <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 6 }}>
                {selected} · <span style={{ color: LEVEL_COLOR[snap.resource_level[selected]] }}>
                  {snap.resource_level[selected].toLowerCase()}</span>
              </div>
              {facts.length === 0 ? (
                <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>nothing it was used for gives pause.</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
                  {facts.map((f, i) => <li key={i}>{f}</li>)}
                </ul>
              )}
            </div>
          )}

          {Object.keys(snap.container_level ?? {}).length > 0 && (
            <div style={{ marginTop: 14, fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
              <div style={{ fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 4 }}>WHERE THE DATA LIVES</div>
              {Object.entries(snap.container_level).map(([c, lvl]) => (
                <div key={c}>
                  <span style={{ color: LEVEL_COLOR[lvl] }}>●</span> {c} · {lvl.toLowerCase()}
                  {(snap.verdict_facts[c] ?? []).length > 0 && (
                    <span style={{ color: C.dim }}> — {readFacts(c, snap.verdict_facts[c]).lines.join("; ")}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {pickedRepo(node) && Object.keys(snap.resource_level).some((r) => /^(file|page) [0-9a-f]{8}$/.test(r)) && (
            <div data-testid="sentinel-names" style={{ marginTop: 14, fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 }}>
              the names of the files stay on {pickedRepo(node)!.developer}&apos;s computers. to see them here, run
              there: <span style={{ fontFamily: MONO }}>axor-wrap connect --file-names on</span>
            </div>
          )}

          <div style={{ marginTop: 14, fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 }}>
            a line is drawn wherever a reason names a session, so clean data stands alone. this only
            watches: a flagged piece of data makes the rules more careful, it never refuses anything by itself.
          </div>
        </>
      )}
    </div>
  );
}
