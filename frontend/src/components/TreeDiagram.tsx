// A tree's nodes as a small top-to-bottom flow, as the laptop runs them
// (axor_wrap.agents.tree.TreeSpec.stages): a node runs once every node it waits
// for is done; nodes whose waits are done together run side by side; a node
// sees what the nodes it waits for (and theirs) handed on. Fits a phone: no
// canvas, one column of steps, side-by-side nodes wrap.
import { C, MONO, SANS } from "../theme";
import { AGENT_LABEL } from "../agentModels";
import type { Row } from "./TreeBuilder";

/** The rows in an order the laptop can run them — each after the nodes it
 *  waits for and the plan whose questions it splits, otherwise as they are
 *  listed; null when some wait for each other in a circle. */
export function runOrder(rows: Row[]): Row[] | null {
  const names = new Set(rows.map((r) => r.name));
  const needs = (r: Row) => [...r.after, ...(r.shard ? [r.shard] : [])].filter((n) => names.has(n));
  const out: Row[] = [];
  const placed = new Set<string>();
  const left = [...rows];
  while (left.length) {
    const i = left.findIndex((r) => needs(r).every((n) => placed.has(n)));
    if (i < 0) return null;
    placed.add(left[i].name);
    out.push(...left.splice(i, 1));
  }
  return out;
}

/** A circle of waits, as names (the first again at the end); [] when there is none. */
export function circle(rows: Row[]): string[] {
  const after = new Map(rows.map((r) => [r.name, r.after]));
  const walk = (name: string, path: string[]): string[] => {
    const at = path.indexOf(name);
    if (at >= 0) return [...path.slice(at), name];
    for (const a of after.get(name) ?? []) {
      const found = walk(a, [...path, name]);
      if (found.length) return found;
    }
    return [];
  };
  for (const r of rows) {
    const found = walk(r.name, []);
    if (found.length) return found;
  }
  return [];
}

const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim };

/** What a node does, in words. */
function doing(r: Row, rows: Row[]): string {
  const copies = Number(r.count) > 1 ? `${r.count} copies side by side · ` : "";
  const reads = r.access === "read";
  if (r.out === "plan") return `${copies}plans${reads ? ", changes nothing" : ""}`;
  if (r.out === "findings") return `${copies}reads the code and reports what it found`;
  if (r.shard) return `${copies}each copy takes a share of ${r.shard}'s questions`;
  // attempts at the work itself (not plans or findings) from more than one run: it weighs them
  const answers = r.after.map((a) => rows.find((x) => x.name === a))
    .reduce((n, x) => n + (x && x.out === "text" ? Number(x.count) : 0), 0);
  if (answers >= 2) return `${copies}compares the ${answers} answers it gets, then ${reads ? "says which is best" : "applies the best"}`;
  return `${copies}${reads ? "reads only, changes nothing" : "changes files"}`;
}

export default function TreeDiagram({ rows }: { rows: Row[] }) {
  const ordered = runOrder(rows);
  if (!ordered || !rows.length) return null;
  const level = new Map<string, number>();
  for (const r of ordered) level.set(r.name, 1 + Math.max(-1, ...r.after.map((a) => level.get(a) ?? -1)));
  const stages: Row[][] = [];
  for (const r of ordered) (stages[level.get(r.name)!] ??= []).push(r);
  return (
    <div data-testid="tree-diagram" style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 2 }}>
      {stages.map((stage, k) => {
        const together = stage.length > 1;
        return (
          <div key={k}>
            {k > 0 && <div aria-hidden style={{ ...small, color: C.mut, paddingLeft: 12 }}>↓</div>}
            <div data-testid={`tree-diagram-stage-${k}`} style={small}>
              {k === 0 ? "first" : "then"}{together ? ", side by side" : ""}
            </div>
            <div className="flex flex-wrap gap-1" style={{ marginTop: 2 }}>
              {stage.map((r) => (
                <div key={r.name} data-testid={`tree-diagram-node-${r.name}`}
                  style={{ flex: "1 1 140px", minWidth: 0, border: `1px solid ${C.line}`, borderRadius: 10,
                           background: C.panel2, padding: "5px 8px", fontFamily: SANS, fontSize: 12.5,
                           color: C.mut, overflowWrap: "anywhere", lineHeight: 1.5 }}>
                  <span style={{ color: C.text }}>{r.name}</span>
                  {Number(r.count) > 1 && <span> ×{r.count}</span>}
                  <span> · {AGENT_LABEL[r.agent]}</span>
                  <div style={small}>{doing(r, rows)}</div>
                  {r.after.length > 0 && (
                    <div style={small}>
                      after{" "}
                      {r.after.map((a, i) => (
                        <span key={a}>
                          {i > 0 && ", "}
                          <span data-testid={`tree-diagram-edge-${a}-${r.name}`} style={{ color: C.steel }}>{a}</span>
                        </span>
                      ))}
                      {" "}— gets what {r.after.length > 1 ? "they" : "it"} handed on
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
