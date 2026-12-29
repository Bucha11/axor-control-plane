// The Swarms tab (#/swarms): every swarm with what it works on; under one that
// works, the agents its lead started, each with a stop. The factory's are on
// its own tab, single sessions on Sessions.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus } from "lucide-react";
import { api } from "../api";
import { LeadTree } from "../components/LeadTree";
import { errorWords } from "../refusal";
import { navigate } from "../router";
import { C, SANS, btnPrimary, btnSecondary } from "../theme";
import { WorkRows, useWork } from "./SwarmLive";

export function Swarms() {
  const { rows, ready } = useWork(false);
  return (
    <div data-testid="swarm-live-rows" style={{ maxWidth: 760, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", flex: 1 }}>Swarms</h1>
        <button data-testid="swarm-settings-open" style={btnSecondary({ padding: "10px 14px" })} onClick={() => navigate("govern/swarm/settings")}>Settings</button>
        <button data-testid="swarm-new" style={btnPrimary({ whiteSpace: "nowrap" })} onClick={() => navigate("govern/swarm/build")}><Plus size={16} /> New swarm</button>
      </div>
      {ready && !rows.length && <p style={{ margin: 0, fontSize: 15, color: C.mut, lineHeight: 1.5 }}>
        Say what to build: one agent leads, starts the others on your computer, and you get a pull request.</p>}
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
        {rows.map((r) => <div key={r.testId}><WorkRows rows={[r]} />{r.state?.[1] === "working" && <Agents program={r.id} />}</div>)}
      </div>
    </div>
  );
}

/** Who works on it now; nothing for a swarm its owner cut into parts. */
function Agents({ program }: { program: string }) {
  const qc = useQueryClient(), [error, setError] = useState("");
  const v = useQuery({ queryKey: ["program", program], queryFn: () => api.program(program), refetchInterval: 5000, retry: false }).data;
  if (!v?.tree?.length) return null;
  return (
    <div style={{ margin: "8px 0 0 14px" }}>
      <LeadTree nodes={v.tree} live={v.stopped_at == null} ends={(node) => (v.prune ?? []).includes(node)}
        onStop={(node) => { setError(""); api.programPrune(program, node).then(() => qc.invalidateQueries({ queryKey: ["program", program] }),
          (e: Error) => setError(errorWords(e.message))); }} />
      {error && <p style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </div>
  );
}
