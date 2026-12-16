// Sessions others let you into (a pair you were invited to): under your own on
// Sessions, each marked as shared, opening the pair. Only what /v1/pair lists
// for you — the plane's own rule (opener, invited, let in by the link).
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Users } from "lucide-react";
import { api, type PairInfo } from "../api";
import { navigate } from "../router";
import { C, SANS } from "../theme";
import { SectionHead, rowLine, rowsCard } from "./Look";
import VisibilityBadge from "./VisibilityBadge";

export function useSharedWithMe(on: boolean): PairInfo[] {
  const q = useQuery({ queryKey: ["pairs"], queryFn: api.pairs, enabled: on, retry: false, refetchInterval: 30_000 });
  return (q.data?.pairs ?? []).filter((p) => !p.yours && !p.example);
}

export default function SharedWithMe({ pairs }: { pairs: PairInfo[] }) {
  if (!pairs.length) return null;
  return (
    <div data-testid="sessions-shared" style={{ marginBottom: 16 }}>
      <SectionHead style={{ margin: "4px 0 8px" }}>Shared with me</SectionHead>
      <div style={rowsCard}>
        {pairs.map((p, i) => (
          <button key={p.token} data-testid="sessions-shared-pair" onClick={() => navigate(`pair/${p.token}`)}
            className="flex items-center gap-3" style={{ width: "100%", textAlign: "left", background: "none", border: "none",
              borderTop: i ? rowLine : "none", padding: "12px 14px", cursor: "pointer", fontFamily: SANS, minHeight: 44 }}>
            <Users size={18} aria-hidden="true" style={{ color: C.mut, flex: "none" }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 14, color: C.text, overflow: "hidden", textOverflow: "ellipsis",
                whiteSpace: "nowrap" }}>{p.title || p.node_id}</span>
              <span style={{ display: "block", fontSize: 13, color: C.mut }}>
                {p.developer ? `${p.developer}'s session` : "a teammate's session"}
              </span>
            </span>
            <VisibilityBadge v="collaborative" />
            <ChevronRight size={15} aria-hidden="true" style={{ color: C.dim, flex: "none" }} />
          </button>
        ))}
      </div>
    </div>
  );
}
