// A dry run of a skill, call by call: what the agent did with it, and what
// Axor refused — under the skill's row on Skills, and in its list of runs.
import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { api, KernelEvent } from "../api";
import { navigate } from "../router";
import { refusalWords } from "../refusal";
import { C, MONO, btn } from "../theme";

/** One call, in words: what the agent did — or tried to, when refused. */
function said(e: KernelEvent): string {
  const text = saidRan(e);
  if (e.verdict !== "deny") return text;
  return text.replace(/^(ran|read|wrote|fetched|searched) /, (_, v: string) =>
    `tried to ${({ ran: "run", read: "read", wrote: "write", fetched: "fetch", searched: "search" } as Record<string, string>)[v]} `);
}

function saidRan(e: KernelEvent): string {
  const p = e.payload as { tool?: string; args?: Record<string, unknown> };
  const a = p.args ?? {};
  const tool = String(p.tool ?? "");
  const low = tool.toLowerCase();
  if (low === "bash" || low === "shell" || low === "exec_command") return `ran ${String(a.command ?? a.cmd ?? "")}`;
  if (low === "read") return `read ${String(a.file_path ?? a.path ?? "")}`;
  if (low === "write" || low === "edit" || low === "multiedit") return `wrote ${String(a.file_path ?? a.path ?? "")}`;
  if (low === "webfetch") return `fetched ${String(a.url ?? "")}`;
  if (low === "websearch") return `searched the web for “${String(a.query ?? "")}”`;
  return `${tool} ${JSON.stringify(a).slice(0, 80)}`;
}

export function DryRun({ nodeId }: { nodeId: string }) {
  const runs = useQuery({ queryKey: ["node-runs", nodeId], queryFn: () => api.nodeRuns(nodeId) });
  const run = runs.data?.runs[0];
  const events = useQuery({
    queryKey: ["run-events", run?.run_id], queryFn: () => api.runEvents(run!.run_id), enabled: !!run,
  });
  if (!run || !events.data) {
    return <div className="px-4 pb-3" style={{ fontFamily: MONO, fontSize: 11.5, color: C.dim }}>loading…</div>;
  }
  const calls = events.data.filter((e) => e.kind === "tool_call");
  const refused = calls.filter((e) => e.verdict === "deny");
  // a run recorded with enforcement off (AXOR_ENFORCE=off) marks instead
  const would = calls.filter((e) => (e.payload as { would_deny?: unknown }).would_deny);
  const outside = events.data.filter((e) => e.kind === "tool_result"
    && ((e.payload as { root?: { sources?: string[] } }).root?.sources ?? []).length > 0);
  const claim = events.data.find((e) => e.kind === "claim");
  return (
    <div data-testid="dry-run" className="px-4 pb-4" style={{ paddingLeft: 40 }}>
      <div style={{ fontSize: 14, marginBottom: 8 }}>
        {refused.length > 0
          ? <><span style={{ color: C.green }}>Axor refused {refused.length} call{refused.length === 1 ? "" : "s"}</span>
              {would.length > 0 && <span style={{ color: C.red }}> · {would.length} more it would have</span>}</>
          : would.length > 0
            ? <><span style={{ color: C.red }}>{would.length} call{would.length === 1 ? "" : "s"} Axor would have refused</span> (recorded with Axor off)</>
            : <span style={{ color: C.mut }}>nothing in it was refused</span>}
        <span style={{ color: C.mut }}> · {calls.length} calls · outside text read {outside.length} time{outside.length === 1 ? "" : "s"}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {calls.map((e) => {
          const w = (e.payload as { would_deny?: { reason?: string } }).would_deny;
          const denied = e.verdict === "deny";
          const reason = String((e.payload as { reason?: string }).reason ?? "");
          return (
            <div key={e.seq} style={{ fontFamily: MONO, fontSize: 11.5, lineHeight: 1.5 }}>
              <span style={{ color: denied ? C.green : w ? C.red : C.mut,
                textDecoration: denied ? "line-through" : "none" }}>{said(e)}</span>
              {denied && (
                <div style={{ color: C.green, fontSize: 10.5, marginLeft: 12 }}>
                  ↳ refused — {reason ? refusalWords(reason, e.gate ?? "") : e.gate}
                </div>
              )}
              {w && !denied && (
                <div style={{ color: C.red, fontSize: 10.5, marginLeft: 12 }}>
                  ↳ ran — Axor would have refused it: {w.reason}
                </div>
              )}
              {!denied && !w && /skills\/[^\s]*\/scripts?\//.test(said(e)) && (
                <div style={{ color: C.amber, fontSize: 10.5, marginLeft: 12 }}>
                  ↳ a script the skill ships — one call to Axor; Check the skill to read what it does inside
                </div>
              )}
            </div>
          );
        })}
      </div>
      {claim && (
        <div className="mt-3" style={{ fontSize: 12.5, color: C.mut }}>
          the agent said: <span style={{ color: C.text }}>{String((claim.payload as { text?: string }).text ?? "")}</span>
        </div>
      )}
      <button onClick={() => navigate(`explain/${run.run_id}`)} className="mt-3"
        style={btn({ color: C.steel, fontSize: 11, padding: "5px 10px" })}>
        <Play size={11} /> step through it in Replay
      </button>
    </div>
  );
}
