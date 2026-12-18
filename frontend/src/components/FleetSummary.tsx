// Fleet at a glance (AXOR Design Kit, Fleet): agents, tree runs and runners,
// each a number and how it stands — counted from what the page already read,
// the same numbers as the list under it.
import { Bot, Server, Workflow } from "lucide-react";
import { C, SANS } from "../theme";
import { navigate } from "../router";

export interface FleetCounts {
  /** as the list under it counts them: a developer's sessions are one, an agent of no tree one */
  agents: number;
  /** the coding side's tree runs; left out on the production side */
  trees?: number;
  /** of the agents, how many are at work now */
  running?: number;
  /** the team's runners; left out where runners are not the page's (the production side) */
  runners?: number; runnersOnline?: number;
}

export default function FleetSummary({ c }: { c: FleetCounts }) {
  const tiles = [
    { key: "agents", Icon: Bot, label: "Agents", n: c.agents, status: !c.agents ? "none yet" : c.running ? `${c.running} running now` : "none running now", warn: false },
    ...(c.trees === undefined ? [] : [{ key: "trees", Icon: Workflow, label: "Tree runs", n: c.trees,
      status: c.trees ? "in the list below" : "none", warn: false }]),
    ...(c.runners === undefined ? [] : [{ key: "runners", Icon: Server, label: "Runners", n: c.runners,
      status: c.runners ? `${c.runnersOnline ?? 0} online` : "add one", warn: c.runners > 0 && !c.runnersOnline,
      go: () => navigate("settings", { tab: "runners" }) }]),
  ] as { key: string; Icon: typeof Bot; label: string; n: number; status: string; warn: boolean; go?: () => void }[];
  return (
    <div data-testid="fleet-summary" style={{ display: "grid", gap: 12, marginBottom: 16,
      gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))" }}>
      {tiles.map(({ key, Icon, label, n, status, warn, go }) => (
        <div key={key} data-testid={`fleet-summary-${key}`} onClick={go} role={go ? "link" : undefined}
          tabIndex={go ? 0 : undefined} onKeyDown={go ? (e) => { if (e.key === "Enter") go(); } : undefined}
          style={{ border: `1px solid ${C.line}`, borderRadius: 12, background: C.panel, padding: "12px 14px",
            fontFamily: SANS, cursor: go ? "pointer" : "default" }}>
          <div className="flex items-center gap-2" style={{ fontSize: 13, color: C.mut }}>
            <Icon size={15} aria-hidden="true" /> {label}
          </div>
          <div data-testid={`fleet-summary-${key}-n`} style={{ fontSize: 24, fontWeight: 700, color: C.text, marginTop: 4 }}>{n}</div>
          <div style={{ fontSize: 13, color: warn ? C.amber : C.mut }}>{status}</div>
        </div>
      ))}
    </div>
  );
}
