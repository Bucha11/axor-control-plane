// The workspace under the logo in the sidebar, and the way to another one the
// person belongs to. Nothing when there is only one: no choice to show.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown, Layers } from "lucide-react";
import { api } from "../api";
import { C, SANS, btnPrimary } from "../theme";
import { useApp } from "../store";
import { useSwitchWorkspace } from "../workspaces";

export default function WorkspaceSwitcher() {
  const email = useApp((s) => s.identityEmail);
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled: !!email, retry: false });
  const switchTo = useSwitchWorkspace();
  // picked, then switched with the button: arrow keys on a closed select fire
  // change on some systems, and a switch resets every page's data
  const [pick, setPick] = useState("");
  const d = me.data;
  if (!d || d.memberships.length < 2) return null;
  const chosen = pick && pick !== d.active_org ? pick : "";
  return (
    <label data-testid="side-workspace" style={{ display: "block", margin: "0 0 18px", fontFamily: SANS }}>
      <span style={{ display: "block", fontSize: 12, color: C.dim, margin: "0 0 4px 4px" }}>Workspace</span>
      <span style={{ position: "relative", display: "flex", alignItems: "center" }}>
        <Layers size={16} aria-hidden="true" style={{ position: "absolute", left: 10, color: C.mut, pointerEvents: "none" }} />
        <select value={chosen || d.active_org} disabled={switchTo.isPending} aria-label="workspace"
          onChange={(e) => setPick(e.target.value)}
          style={{ appearance: "none", width: "100%", minHeight: 40, padding: "0 30px 0 34px", borderRadius: 8,
            border: `1px solid ${C.line}`, background: C.panel, color: C.text, fontFamily: SANS, fontSize: 14,
            cursor: "pointer" }}>
          {d.memberships.map((m) => <option key={m.org_id} value={m.org_id}>{m.name}</option>)}
        </select>
        <ChevronsUpDown size={14} aria-hidden="true" style={{ position: "absolute", right: 10, color: C.mut, pointerEvents: "none" }} />
      </span>
      {chosen && (
        <button data-testid="side-workspace-switch" disabled={switchTo.isPending}
          onClick={() => switchTo.mutate(chosen, { onSuccess: () => setPick("") })}
          style={btnPrimary({ width: "100%", marginTop: 6, fontSize: 14, padding: "6px 12px" })}>
          Switch to {d.memberships.find((m) => m.org_id === chosen)?.name ?? "it"}
        </button>
      )}
      {switchTo.isError && (
        <span role="alert" style={{ display: "block", marginTop: 4, fontSize: 12, color: C.red }}>
          {(switchTo.error as Error).message}
        </span>
      )}
    </label>
  );
}
