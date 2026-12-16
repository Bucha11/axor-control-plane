// Session info, on Activity: where the session runs and under what — its
// machine, folder, agent and model, repository and branch (as the laptop last
// said, with Changes), and the team's policy it runs under. A line without
// something known is left out: no "undefined", no dash standing for nothing.
import { useQuery } from "@tanstack/react-query";
import { api, type RemoteSession } from "../api";
import { useRemote } from "../remoteStore";
import { isGuestToken, useApp } from "../store";
import { C, MONO, SANS } from "../theme";
import type { ChangesRead } from "./SessionChanges";

export default function SessionInfo({ machineId, session, agent, read }: {
  machineId: string; session: RemoteSession; read: ChangesRead | null;
  /** the agent as Sessions names it (agentWords) */
  agent: string;
}) {
  const host = useRemote((s) => s.hosts?.find((h) => h.machine_id === machineId)?.host);
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const rules = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules, enabled: !guest, retry: false });
  const r = rules.data;
  const rows: [string, string, string?][] = [
    ["Machine", host || machineId],
    ["Folder", session.cwd, "mono"],
    ["Agent", agent],
    ...(read?.repo ? [["Repository", read.repo] as [string, string]] : []),
    ...(read?.branch ? [["Branch", `${read.branch} · last seen with Changes`, "mono"] as [string, string, string]] : []),
    ...(r ? [["Policy", r.set ? `the team's, version ${r.version}${r.mode === "observe" ? " · only recording" : ""}`
                              : "each repository's own — the team has not set one"] as [string, string]] : []),
  ];
  return (
    <dl data-testid="session-info" style={{ display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", gap: "6px 16px",
      margin: "0 0 14px", padding: "12px 14px", border: `1px solid ${C.line}`, borderRadius: 12, background: C.panel,
      fontFamily: SANS, fontSize: 14 }}>
      {rows.filter(([, v]) => !!v).map(([k, v, mono]) => (
        <div key={k} data-testid={`session-info-${k.toLowerCase()}`} style={{ display: "contents" }}>
          <dt style={{ color: C.mut }}>{k}</dt>
          <dd style={{ margin: 0, color: C.text, overflowWrap: "anywhere", fontFamily: mono ? MONO : SANS }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
