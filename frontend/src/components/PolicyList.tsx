// The policies on Governance → Policy, in one list (AXOR Design Kit,
// Policies): each with how it stands, where that is known, and a way to its
// own screen below. Shown when the page holds more than one.
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { isGuestToken, useApp } from "../store";
import { C, SANS } from "../theme";

type Which = "coding" | "mcp" | "production";

export default function PolicyList({ show }: { show: Which[] }) {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const rules = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules, enabled: show.includes("coding") && !guest,
                           retry: false });
  const mcp = useQuery({ queryKey: ["mcp-servers"], queryFn: api.mcpServers, enabled: show.includes("mcp"), retry: false });
  if (show.length < 2) return null;
  const r = rules.data;
  const waiting = (mcp.data?.servers ?? []).filter((s) => s.status === "pending").length;
  const rows: Record<Which, { title: string; what: string; status: string; tone: string }> = {
    coding: { title: "Coding policy", what: "What coding agents may read, send and run",
      status: !r ? "" : !r.set ? "Default" : r.mode === "observe" ? "Observe" : "Active",
      tone: r?.mode === "observe" ? C.amber : r?.set ? C.green : C.mut },
    mcp: { title: "MCP servers and tools", what: "The servers agents start, approved as they were seen",
      status: !mcp.data ? "" : waiting ? `${waiting} to look at` : `${mcp.data.servers.length} seen`,
      tone: waiting ? C.amber : C.mut },
    production: { title: "Production policy", what: "Your agents' config: built here, kept in your code",
      status: "In your code", tone: C.mut },
  };
  return (
    <nav data-testid="policy-list" aria-label="policies" style={{ maxWidth: 820, margin: "0 auto 28px",
      border: `1px solid ${C.line}`, borderRadius: 12, background: C.panel, fontFamily: SANS }}>
      {show.map((k, i) => (
        <button key={k} data-testid={`policy-list-${k}`}
          onClick={() => document.getElementById(`policy-${k}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}
          className="flex items-center gap-3"
          style={{ width: "100%", textAlign: "left", background: "none", border: "none", cursor: "pointer",
            borderTop: i ? `1px solid ${C.line}` : "none", padding: "12px 14px", minHeight: 44, color: C.text }}>
          <ShieldCheck size={16} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{rows[k].title}</span>
            <span style={{ display: "block", fontSize: 13, color: C.mut }}>{rows[k].what}</span>
          </span>
          {rows[k].status && <span data-testid={`policy-list-${k}-status`}
            style={{ fontSize: 13, fontWeight: 600, color: rows[k].tone, flex: "none" }}>{rows[k].status}</span>}
          <ChevronRight size={16} aria-hidden="true" style={{ color: C.dim, flex: "none" }} />
        </button>
      ))}
    </nav>
  );
}
