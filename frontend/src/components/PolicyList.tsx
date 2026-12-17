// The policies on Governance → Policy, in one list (AXOR Design Kit,
// Policies): each with how it stands, where that is known, and a way to its
// own screen below. Shown when the page holds more than one.
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Code, Layers, Plug, type LucideIcon } from "lucide-react";
import { Pill, type Tone } from "./Look";
import { api } from "../api";
import { isGuestToken, useApp } from "../store";
import { C, SANS } from "../theme";

export type Which = "coding" | "mcp" | "production";

export type PolicyFilter = "all" | "coding" | "production";
const GROUP: Record<Which, "coding" | "production"> = { coding: "coding", mcp: "production", production: "production" };
const ICON: Record<Which, LucideIcon> = { coding: Code, mcp: Plug, production: Layers };

/** The policy library, as the design kit draws it: All / Coding / Production,
 *  then each kind's policies — what each covers, whether it is in force — a
 *  row scrolling to its own screen below. */
export default function PolicyList({ show, filter = "all", setFilter }: {
  show: Which[]; filter?: PolicyFilter; setFilter?: (f: PolicyFilter) => void;
}) {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const rules = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules, enabled: show.includes("coding") && !guest,
                           retry: false });
  const mcp = useQuery({ queryKey: ["mcp-servers"], queryFn: api.mcpServers, enabled: show.includes("mcp"), retry: false });
  if (show.length < 2) return null;
  const r = rules.data;
  const waiting = (mcp.data?.servers ?? []).filter((s) => s.status === "pending").length;
  const rows: Record<Which, { title: string; what: string; status: string; tone: Tone }> = {
    coding: { title: "Coding policy", what: "Coding agents · what they may read, send and run",
      status: !r ? "" : !r.set ? "Default" : r.mode === "observe" ? "Observe" : "Active",
      tone: r?.mode === "observe" ? "amber" : r?.set ? "green" : "gray" },
    mcp: { title: "MCP servers and tools", what: "All agents · the servers they start, approved as seen",
      status: !mcp.data ? "" : waiting ? `${waiting} to look at` : `${mcp.data.servers.length} seen`,
      tone: waiting ? "amber" : "gray" },
    production: { title: "Production policy", what: "Production agents · built here, kept in your code",
      status: "In your code", tone: "gray" },
  };
  const groups = (["coding", "production"] as const).filter((g) => filter === "all" || filter === g)
    .map((g) => [g, show.filter((k) => GROUP[k] === g)] as const).filter(([, ks]) => ks.length > 0);
  const kinds = new Set(show.map((k) => GROUP[k]));
  return (
    <div style={{ maxWidth: 820, margin: "0 auto 28px", fontFamily: SANS }}>
      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 12 }}>
        <h2 style={{ fontSize: 20, fontWeight: 650, margin: 0, flex: 1, color: C.text }}>Policies</h2>
        {setFilter && kinds.size > 1 && (
          <div role="group" aria-label="which policies" data-testid="policy-filter" className="flex" style={{ gap: 6 }}>
            {(["all", "coding", "production"] as const).map((f) => (
              <button key={f} aria-pressed={filter === f} data-testid={`policy-filter-${f}`} onClick={() => setFilter(f)}
                style={{ border: `1px solid ${filter === f ? "var(--axor-primary)" : C.line}`, borderRadius: 999,
                  padding: "5px 14px", cursor: "pointer", fontFamily: SANS, fontSize: 13, fontWeight: filter === f ? 600 : 500,
                  background: filter === f ? "var(--axor-primary)" : C.panel, color: filter === f ? "var(--axor-on-primary)" : C.text }}>
                {f === "all" ? "All" : f === "coding" ? "Coding" : "Production"}</button>
            ))}
          </div>
        )}
      </div>
      <nav data-testid="policy-list" aria-label="policies"
        style={{ border: `1px solid ${C.line}`, borderRadius: 16, background: C.panel, padding: "4px 0" }}>
        {groups.map(([g, ks]) => (
          <div key={g}>
            <div style={{ fontSize: 13, fontWeight: 650, color: C.text, padding: "10px 16px 4px" }}>
              {g === "coding" ? "Coding" : "Production"}</div>
            {ks.map((k) => {
              const Icon = ICON[k];
              return (
                <button key={k} data-testid={`policy-list-${k}`}
                  onClick={() => document.getElementById(`policy-${k}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}
                  className="kit-row"
                  style={{ width: "100%", textAlign: "left", background: "none", border: "none", cursor: "pointer",
                    borderTop: "1px solid var(--axor-divider)", padding: "10px 16px", minHeight: 56, color: C.text }}>
                  <span aria-hidden="true" className="kit-row-icon" style={{ width: 36, height: 36, borderRadius: 10, display: "flex",
                    alignItems: "center", justifyContent: "center", background: "var(--axor-selection)", color: "var(--axor-primary)" }}>
                    <Icon size={18} /></span>
                  <span className="kit-row-text">
                    <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{rows[k].title}</span>
                    <span style={{ display: "block", fontSize: 13, color: C.mut }}>{rows[k].what}</span>
                  </span>
                  {rows[k].status && <span className="kit-row-right">
                    <Pill tone={rows[k].tone} testId={`policy-list-${k}-status`}>{rows[k].status}</Pill></span>}
                  <ChevronRight size={18} aria-hidden="true" className="kit-row-go" style={{ color: C.dim }} />
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </div>
  );
}
