// Who a lead started (axor-wrap's agents/lead_run): on an issue's page and on a swarm's.
import type { FactoryNode } from "../api";
import { RUNTIME } from "./Lanes";
import { C, MONO, btnSecondary } from "../theme";
import { Pill, rowLine, rowsCard, type Tone } from "./Look";
import { levelTone, levelWords, toolWords } from "../toolWords";

const NODE: Record<FactoryNode["state"], [Tone, string]> = { running: ["blue", "working"], checking: ["blue", "being checked"], merged: ["green", "merged"],
  refused: ["amber", "did not go in"], failed: ["red", "failed"], stopped: ["gray", "stopped"], empty: ["gray", "changed nothing"], said: ["green", "told the lead"], asks: ["amber", "asks"] };
const KIND: Record<FactoryNode["kind"], string> = { root: "leads the whole", parent: "leads a part", leaf: "", neighbour: "" };

export const amount = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
export const lasted = (s: number) => s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
export const since = (at: number, to = Date.now() / 1000) => lasted(Math.max(0, to - at));

/** Each with what it may use and took, and a stop for it and all below it. */
export function LeadTree({ nodes, live, ends, onStop }: { nodes: FactoryNode[]; live: boolean; ends: (node: string) => boolean; onStop: (node: string) => void }) {
  const rows = (of: string, deep: number): { n: FactoryNode; deep: number }[] => nodes.filter((n) => n.parent === of && n.id !== of)
    .flatMap((n) => [{ n, deep }, ...(deep < 4 ? rows(n.id, deep + 1) : [])]);
  return (
    <div className="rows-card" data-testid="factory-tree" style={rowsCard}>
      {rows("", 0).map(({ n, deep }, k) => {
        const runs = live && (n.state === "running" || n.state === "checking");
        const [tone, word] = NODE[!live && (n.state === "running" || n.state === "checking") ? "stopped" : n.state] ?? ["gray", n.state];
        return (
          <div key={n.id} data-testid={`factory-node-${n.id}`} style={{ borderTop: k ? rowLine : "none", padding: "11px 16px", paddingLeft: 16 + deep * 20 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14.5, overflowWrap: "anywhere" }}><b>{n.kind === "root" ? "The lead" : n.name}</b>
                <span style={{ color: C.mut, fontSize: 13 }}> {[KIND[n.kind], n.kind !== "root" && n.lane ? `lane ${n.lane}` : "", n.lane === n.runs ? "" : RUNTIME[n.runs ?? ""] ?? n.runs,
                  n.host && n.host !== "self" ? `on ${n.host}` : ""].filter(Boolean).join(" · ")}</span>
                {n.engine && <span data-testid={`factory-engine-${n.id}`} style={{ color: C.mut, fontSize: 13 }}> by {toolWords(n.engine)}</span>}</span>
              {n.engine && n.level && <Pill tone={levelTone(n.level)} testId={`factory-engine-level-${n.id}`}>{levelWords(n.level)}</Pill>}
              <Pill tone={tone}>{word}</Pill>
              {runs && n.kind !== "root" && <button data-testid={`factory-prune-${n.id}`} aria-label={`Stop ${n.name}`} style={btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 })} disabled={ends(n.id)}
                onClick={() => onStop(n.id)}>{ends(n.id) ? "Stopping" : "Stop"}</button>}</div>
            <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.45, marginTop: 3, overflowWrap: "anywhere" }}>
              {n.kind !== "root" && <>{n.does}<br /><span style={{ fontFamily: MONO, fontSize: 12 }}>{n.paths.join(", ")}</span> · </>}
              {n.kind === "neighbour" && n.agents > 1 ? `${n.agents} agents · ` : ""}{since(n.at, n.ended || undefined)} · {n.counted === false ? "tokens not counted" : <>{amount(n.used)}{n.tokens ? ` of ${amount(n.tokens)}` : ""} tokens</>}{n.paid === "api" ? " · paid by API key" : ""}</div>
            {n.why && !runs && n.state !== "merged" && <div style={{ fontSize: 13.5, marginTop: 4, lineHeight: 1.45, overflowWrap: "anywhere" }}>{n.why}</div>}
          </div>);
      })}
    </div>
  );
}
