// MCP servers behind your proxies, and the changes to their tools that wait
// for you. A server can change a tool's description or schema after it was
// trusted and write an instruction for the model into it; the proxy keeps the
// approved definitions and, in guard mode, does not let a changed or new tool
// be used until someone approves exactly that change here.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type McpChange, type McpServerRow, type McpSnapshot, type McpToolDef } from "../api";
import { sendToLaptop } from "../pairedControl";
import { useRemote } from "../remoteStore";
import { errorWords } from "../refusal";
import { useHasScope } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import RoleNote from "./RoleNote";

const STATUS: Record<McpServerRow["status"], { words: string; color: string }> = {
  approved: { words: "approved", color: C.green },
  pending: { words: "awaits your approval", color: C.amber },
  approved_elsewhere: { words: "approved — its proxy takes it at its next look", color: C.steel },
  rejected: { words: "rejected — its changed tools stay off", color: C.red },
};

// A longest-common-subsequence diff over tokens: words of a description, lines
// of a schema. Small inputs; past the cap it says "changed" as one block.
type Part = { kind: "same" | "add" | "del"; text: string };
function diffTokens(a: string[], b: string[]): Part[] {
  if (a.length * b.length > 250_000) {
    return [{ kind: "del", text: a.join("") }, { kind: "add", text: b.join("") }];
  }
  const m = a.length, n = b.length;
  const L: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--)
    for (let k = n - 1; k >= 0; k--)
      L[i][k] = a[i] === b[k] ? L[i + 1][k + 1] + 1 : Math.max(L[i + 1][k], L[i][k + 1]);
  const out: Part[] = [];
  const push = (kind: Part["kind"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text; else out.push({ kind, text });
  };
  let i = 0, k = 0;
  while (i < m && k < n) {
    if (a[i] === b[k]) { push("same", a[i]); i++; k++; }
    else if (L[i + 1][k] >= L[i][k + 1]) { push("del", a[i]); i++; }
    else { push("add", b[k]); k++; }
  }
  while (i < m) push("del", a[i++]);
  while (k < n) push("add", b[k++]);
  return out;
}

const words = (s: string) => s.split(/(\s+)/).filter((t) => t !== "");
const lines = (v: unknown) => (v === undefined || v === null ? [] : JSON.stringify(v, null, 2).split("\n").map((l) => l + "\n"));

function Diff({ parts, block }: { parts: Part[]; block?: boolean }) {
  return (
    <div style={{ fontFamily: SANS, fontSize: 13, lineHeight: 1.6, whiteSpace: block ? "pre" : "pre-wrap",
                  overflowX: "auto", background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 10,
                  padding: "8px 10px" }}>
      {parts.map((p, i) => (
        <span key={i} style={p.kind === "same" ? { color: C.mut }
          : p.kind === "add" ? { color: C.text, background: "color-mix(in srgb, var(--axor-danger) 18%, transparent)" }
            : { color: C.dim, textDecoration: "line-through" }}>{p.text}</span>
      ))}
    </div>
  );
}

function ToolChange({ change, approved, seen }: {
  change: McpChange; approved: McpSnapshot | null; seen: McpSnapshot | null;
}) {
  const before: McpToolDef = approved?.tools[change.tool] ?? {};
  const after: McpToolDef = seen?.tools[change.tool] ?? {};
  const head = change.change === "added" ? "new tool" : change.change === "removed" ? "removed" : "changed";
  const fields = change.change === "changed" ? change.fields ?? []
    : Object.keys(change.change === "added" ? after : before).filter((f) => (change.change === "added" ? after : before)[f] != null);
  return (
    <div data-testid={`mcp-change-${change.tool}`} style={{ borderTop: `1px solid ${C.line}`, padding: "10px 0" }}>
      <div style={{ fontFamily: SANS, fontSize: 14, marginBottom: 6 }}>
        <span style={{ color: C.text }}>{change.tool}</span>{" "}
        <span style={{ color: change.change === "removed" ? C.dim : C.amber }}>· {head}</span>
        {change.change === "changed" && <span style={{ color: C.dim }}> · {fields.join(", ")}</span>}
      </div>
      {change.change !== "removed" && fields.filter((f) => f !== "name").map((f) => (
        <div key={f} style={{ marginBottom: 8 }}>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 3 }}>{f}</div>
          {typeof (after[f] ?? before[f]) === "string"
            ? <Diff parts={diffTokens(words(String(before[f] ?? "")), words(String(after[f] ?? "")))} />
            : <Diff block parts={diffTokens(lines(before[f]), lines(after[f]))} />}
        </div>
      ))}
    </div>
  );
}

function Review({ row, onDone }: { row: McpServerRow; onDone: (said: string) => void }) {
  const qc = useQueryClient();
  const drift = useQuery({ queryKey: ["mcp-drift", row.node_id, row.server, row.seen_hash],
                           queryFn: () => api.mcpDrift(row.node_id, row.server) });
  const [said, setSaid] = useState<string | null>(null);
  // a viewer approves nothing: the plane refuses it, the panel says who can (QA-514)
  const mayDecide = useHasScope()("operate");
  const laptop = gateMachine(row.node_id);
  const decide = useMutation({
    mutationFn: async (decision: "approve" | "reject") => {
      const out = await api.mcpDecide(row.node_id, row.server, row.seen_hash, decision);
      // a laptop's gate takes an approval from a paired device, sealed to it
      if (laptop && decision === "approve") {
        try {
          await sendToLaptop(laptop, { type: "mcp_approve", server: row.server, hash: row.seen_hash });
          return { ...out, delivered: 1 };
        } catch (e) {
          return { ...out, delivered: 0,
                   failed: [{ node_id: "the laptop", error: e instanceof Error ? e.message : String(e) }] };
        }
      }
      return out;
    },
    onSuccess: (out) => {
      const words = out.status === "rejected" ? "rejected — the agent keeps the approved tools only"
        : out.failed.length
          ? `approved, but not delivered to ${out.failed.map((f) => f.node_id).join(", ")}: ${errorWords(out.failed[0].error)}`
          : laptop ? "approved — the laptop uses the changed tools again"
          : `approved — sent to ${out.delivered} agent${out.delivered === 1 ? "" : "s"}; their proxy takes it at its next look`;
      void qc.invalidateQueries({ queryKey: ["mcp-servers"] });
      // a delivery that failed stays open, with what to fix; one that went closes
      if (out.failed.length) setSaid(words); else onDone(words);
    },
    onError: (e) => {
      setSaid(errorWords(e instanceof Error ? e.message : String(e)));
      // a 409 means the server changed again: load the change that is there now
      void qc.invalidateQueries({ queryKey: ["mcp-servers"] });
    },
  });
  const d = drift.data;
  return (
    <div data-testid="mcp-review" style={{ padding: "4px 14px 14px" }}>
      {drift.isLoading && <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>loading the change…</div>}
      {d && (
        <>
          {d.endpoint_changed && (
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, margin: "6px 0" }}>
              registered at another address: {d.approved?.endpoint} → {d.endpoint}
            </div>
          )}
          {!d.approved && (
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, margin: "6px 0" }}>
              first time seen — nothing was approved for this server yet. Its tools:
            </div>
          )}
          {d.changes.map((c) => <ToolChange key={c.tool} change={c} approved={d.approved} seen={d.seen} />)}
          {!mayDecide ? (
            <div style={{ marginTop: 10 }}>
              <RoleNote need="operate" what="approve or reject a change" testid="mcp-viewer" />
            </div>
          ) : <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
            <button data-testid="mcp-approve" disabled={decide.isPending}
              onClick={() => decide.mutate("approve")}
              style={btn({ color: C.text, borderColor: C.green })}>
              {row.status === "approved_elsewhere" ? "Deliver the approval" : "Approve this change"}
            </button>
            {row.status !== "approved_elsewhere" && (
              <button data-testid="mcp-reject" disabled={decide.isPending}
                onClick={() => decide.mutate("reject")} style={btn({ borderColor: C.red })}>
                Reject
              </button>
            )}
          </div>}
        </>
      )}
      {said && <div data-testid="mcp-said" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 8 }}>{said}</div>}
    </div>
  );
}

// the node a laptop's MCP gate reports as: `mcp-gate.<machine id>`
const GATE = "mcp-gate.";
function gateMachine(node: string): string | null {
  return node.startsWith(GATE) ? node.slice(GATE.length) : null;
}

const MODES: { mode: "lock" | "notify"; words: string; detail: string }[] = [
  { mode: "lock", words: "Lock until approved (recommended)",
    detail: "the agent does not see nor call a changed tool until you approve the change here" },
  { mode: "notify", words: "Only tell me",
    detail: "the changed tool keeps working; you get the alert and review after" },
];

/** What a laptop's MCP gate does with a tool that changed after it was approved. */
export function McpMode() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mcp-settings"], queryFn: api.mcpSettings });
  const mayDecide = useHasScope()("admin");
  const set = useMutation({
    mutationFn: api.setMcpSettings,
    onSuccess: (out) => qc.setQueryData(["mcp-settings"], out),
  });
  const now = q.data?.changed_tools;
  return (
    <section data-testid="mcp-mode" style={{ maxWidth: 820, margin: "0 auto 24px" }}>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 10 }}>
        An MCP server can change a tool after you started using it, and write an instruction for the model
        into its description. Axor remembers each server's tools as first seen; when one changes, you get an alert.
      </div>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 6 }}>When a tool changes</div>
      {MODES.map((m) => (
        <label key={m.mode} data-testid={`mcp-mode-${m.mode}`}
          style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 0",
                   cursor: mayDecide ? "pointer" : "default", fontFamily: SANS }}>
          <input type="radio" name="mcp-mode" checked={now === m.mode} disabled={!mayDecide || set.isPending}
            onChange={() => set.mutate(m.mode)} style={{ marginTop: 3 }} />
          <span>
            <span style={{ fontSize: 14, color: C.text }}>{m.words}</span>
            <span style={{ display: "block", fontSize: 13, color: C.dim }}>{m.detail}</span>
          </span>
        </label>
      ))}
      {!mayDecide && <RoleNote need="admin" what="change this" testid="mcp-mode-viewer" />}
      {set.error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{errorWords(String(set.error.message))}</div>}
    </section>
  );
}

export function McpServers({ empty = false }: { empty?: boolean } = {}) {
  const q = useQuery({ queryKey: ["mcp-servers"], queryFn: api.mcpServers, refetchInterval: 15_000 });
  const [open, setOpen] = useState<string | null>(null);
  const [said, setSaid] = useState<Record<string, string>>({});
  const hosts = useRemote((s) => s.hosts);
  const where = (node: string) => {
    const m = gateMachine(node);
    return m ? hosts?.find((h) => h.machine_id === m)?.host ?? "a laptop" : node;
  };
  const servers = q.data?.servers ?? [];
  if (!servers.length) {
    return empty && q.isSuccess ? (
      <div data-testid="mcp-none" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, maxWidth: 820, margin: "0 auto" }}>
        No MCP servers seen yet. They show here once an agent starts one.
      </div>
    ) : null;
  }
  // only a change no one has decided waits: an approval its proxy has not taken
  // yet is decided, and a proxy that is gone would never take it (QA-516)
  const waiting = servers.filter((s) => s.status === "pending").length;
  return (
    <section data-testid="mcp-servers" style={{ maxWidth: 820, margin: "0 auto 32px" }}>
      <h2 style={{ fontSize: 18, fontWeight: 650, margin: "0 0 4px" }}>
        MCP servers
        {waiting > 0 && (
          <span data-testid="mcp-waiting" style={{ marginLeft: 10, fontFamily: SANS, fontSize: 13, color: C.bg,
                                                   background: C.amber, borderRadius: 10, padding: "2px 8px",
                                                   verticalAlign: 3 }}>
            {waiting} awaiting approval
          </span>
        )}
      </h2>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 12 }}>
        A server can change a tool after you trusted it — and write an instruction for the model into its
        description. Your proxy keeps the approved definitions: in guard mode a changed or new tool is not shown
        to the agent nor called until you approve that change.
      </div>
      <div style={{ border: `1px solid ${C.line}`, borderRadius: 12 }}>
        {servers.map((s, i) => {
          const key = `${s.node_id}/${s.server}`;
          const st = STATUS[s.status];
          return (
            <div key={key} data-testid={`mcp-row-${s.server}`}
              style={{ borderTop: i ? `1px solid ${C.line}` : "none" }}>
              <div className="flex items-center gap-3 flex-wrap" style={{ padding: "10px 14px" }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontFamily: SANS, fontSize: 14, color: C.text }}>
                    {s.server} <span style={{ color: C.dim }}>on {where(s.node_id)}</span>
                  </div>
                  <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, overflowWrap: "anywhere" }}>
                    {s.endpoint} · {s.tools} tool{s.tools === 1 ? "" : "s"}
                    {s.status !== "approved" && s.changes > 0 && ` · ${s.changes} change${s.changes === 1 ? "" : "s"}`}
                  </div>
                </div>
                <span data-testid="mcp-status" style={{ fontFamily: SANS, fontSize: 13, color: st.color }}>{st.words}</span>
                {s.status !== "approved" && (
                  <button data-testid="mcp-open" onClick={() => setOpen(open === key ? null : key)}
                    style={btn({ fontSize: 13, padding: "4px 10px" })}>
                    {open === key ? "close" : "review"}
                  </button>
                )}
              </div>
              {open === key && <Review row={s} onDone={(w) => { setSaid({ ...said, [key]: w }); setOpen(null); }} />}
              {open !== key && said[key] && (
                <div data-testid="mcp-said" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, padding: "0 14px 10px" }}>
                  {said[key]}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
