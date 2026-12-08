// Handoffs — a production agent's problem, fixed by the team's coding agents,
// in one thread (backend handoffs.py). The list (#/handoffs) and one handoff
// (#/handoffs/<id>): what production saw (personal data already taken out),
// who fixes it, the messages either way — each held until a person lets it
// through — the fix, its merge and deploy, the production agent's check, and
// the handoff's chain on the audit trail.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { api } from "../api";
import type { Handoff, HandoffDetail, HandoffMessage, HandoffStatus } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, btn, SANS } from "../theme";
import { useNodeNames } from "../useNodeName";

const card: React.CSSProperties = {
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 12px",
};
const label: React.CSSProperties = {
  fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", margin: "20px 0 8px",
};

export const STATUS_WORDS: Record<HandoffStatus, string> = {
  open: "waiting for someone to decide who fixes it",
  fixing: "being fixed",
  fix_proposed: "a fix is ready to look at",
  merged: "fix merged",
  deployed: "deployed — production agent asked to check",
  verified: "fixed — production agent confirmed",
  reopened: "still broken after the deploy — reopened",
  declined: "declined",
};
const STATUS_COLOR: Partial<Record<HandoffStatus, string>> = {
  open: C.amber, reopened: C.red, fix_proposed: C.amber, verified: C.green, declined: C.dim,
};
const STEPS: HandoffStatus[] = ["open", "fixing", "fix_proposed", "merged", "deployed", "verified"];

function short(ts: string | null | undefined): string {
  return ts ? new Date(ts).toLocaleString() : "";
}

export default function Handoffs({ id }: { id?: string }) {
  return id ? <One id={id} /> : <List />;
}

function List() {
  const list = useQuery({ queryKey: ["handoffs"], queryFn: api.handoffs, refetchInterval: 15_000 });
  const { name } = useNodeNames();
  const rows = list.data?.handoffs ?? [];
  return (
    <div data-testid="handoffs" style={{ maxWidth: 760, margin: "0 auto" }}>
      <h1 style={{ fontSize: 20, fontWeight: 650, margin: 0 }}>Handoffs</h1>
      <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 4, lineHeight: 1.5 }}>
        problems production agents handed to the coding agents — one thread each, every message read by a person first
      </div>
      {list.isPending && <Loader2 size={13} className="animate-spin" style={{ marginTop: 16 }} />}
      {list.isError && <div role="alert" style={{ color: C.red, fontFamily: SANS, fontSize: 13.5, marginTop: 12 }}>
        {errorWords((list.error as Error).message)}</div>}
      {!list.isPending && !rows.length && (
        <div style={{ fontFamily: MONO, fontSize: 13.5, color: C.mut, marginTop: 18 }}>
          nothing handed over yet. A production agent hands a problem over with axor-wrap's
          <code> Handoffs.report(…)</code>, or hand a run over from its page.
        </div>
      )}
      <div className="flex flex-col" style={{ gap: 6, marginTop: 16 }}>
        {rows.map((h) => (
          <button key={h.id} data-testid={`handoff-row-${h.id}`} onClick={() => navigate(`handoffs/${h.id}`)}
            style={{ ...card, textAlign: "left", cursor: "pointer", color: C.text,
              borderLeft: `3px solid ${STATUS_COLOR[h.status] ?? C.steel}` }}>
            <div style={{ fontSize: 14.5, lineHeight: 1.45, overflowWrap: "anywhere" }}>{h.title || h.id}</div>
            <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 3 }}>
              {name(h.from_node)} · <span style={{ color: STATUS_COLOR[h.status] ?? C.mut }}>{STATUS_WORDS[h.status]}</span>
              {h.seen > 1 && <span style={{ color: C.amber }}> · {h.seen}×</span>}
              {h.result?.recurred && <span style={{ color: C.red }}> · came back after the fix</span>}
              <span style={{ color: C.dim }}> · {short(h.updated_ts)}</span>
            </div>
          </button>
        ))}
      </div>
      <Fields />
    </div>
  );
}

// the field names whose values never leave production (backend pii.py): the
// defaults always, and the team's own
function Fields() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["handoff-fields"], queryFn: api.handoffFields });
  const [text, setText] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (fields: string[]) => api.setHandoffFields(fields),
    onSuccess: () => { setText(null); void qc.invalidateQueries({ queryKey: ["handoff-fields"] }); },
  });
  if (!q.data) return null;
  const value = text ?? q.data.fields.join(", ");
  const fields = value.split(/[,\s]+/).map((f) => f.trim()).filter(Boolean);
  return (
    <div data-testid="handoff-fields" style={{ marginTop: 28 }}>
      <div style={label}>FIELDS THAT NEVER LEAVE PRODUCTION</div>
      <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, lineHeight: 1.5 }}>
        emails, phones, cards, IBANs, IPs, tokens and keys are taken out wherever they are, and the value of
        any of these fields: {q.data.defaults.join(", ")}. Add your own — a customer reference, a free-text note.
        Check your logs first: <code>python -m axor_wrap.pii logs/*.jsonl</code> shows what would be left.
      </div>
      <div className="flex gap-2" style={{ marginTop: 8 }}>
        <input value={value} onChange={(e) => setText(e.target.value)} placeholder="customer_ref, order_note"
          style={{ flex: 1, fontFamily: SANS, fontSize: 13.5, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "5px 8px" }} />
        <button disabled={text === null || save.isPending} style={btn()} onClick={() => save.mutate(fields)}>save</button>
      </div>
      {save.isError && <div role="alert" style={{ color: C.red, fontFamily: SANS, fontSize: 13, marginTop: 6 }}>
        {errorWords((save.error as Error).message)}</div>}
    </div>
  );
}

function One({ id }: { id: string }) {
  const qc = useQueryClient();
  const { name } = useNodeNames();
  const q = useQuery({ queryKey: ["handoff", id], queryFn: () => api.handoff(id), refetchInterval: 10_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["handoff", id] });
    void qc.invalidateQueries({ queryKey: ["handoffs"] });
    void qc.invalidateQueries({ queryKey: ["inbox"] });
  };
  const act = useMutation({
    mutationFn: ({ what, body }: { what: "take" | "decline" | "messages" | "status" | "verify"; body: Record<string, unknown> }) =>
      api.handoffAct(id, what, body),
    onSuccess: refresh,
  });
  const h = q.data;
  if (q.isPending) return <Loader2 size={13} className="animate-spin" />;
  if (q.isError || !h) {
    return <div role="alert" style={{ color: C.red, fontFamily: SANS, fontSize: 13.5 }}>
      {q.isError ? errorWords((q.error as Error).message) : "no such handoff"}</div>;
  }
  const redacted = Object.entries(h.redacted).map(([k, n]) => `${n} ${k}`).join(", ");
  return (
    <div data-testid="handoff" style={{ maxWidth: 760, margin: "0 auto" }}>
      <button onClick={() => navigate("handoffs")} style={{ ...btn({ color: C.mut }), marginBottom: 12 }}>← handoffs</button>
      <h1 style={{ fontSize: 19, fontWeight: 650, margin: 0, overflowWrap: "anywhere" }}>{h.title || h.id}</h1>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 4 }}>
        from <b style={{ color: C.text }}>{name(h.from_node)}</b> · {short(h.ts)}
        {Math.max(h.seen ?? 1, h.bundle.count) > 1 && <> · <span style={{ color: C.amber }}>{Math.max(h.seen ?? 1, h.bundle.count)}×</span>
          <span> · last {short(h.last_seen_ts ?? h.ts)}</span></>}
      </div>
      {h.result.recurred && (
        <div data-testid="handoff-recurred" style={{ ...card, marginTop: 10, borderLeft: `3px solid ${C.red}`, fontSize: 14 }}>
          the same failure came back {short(h.result.recurred.ts)}, after the fix was {h.result.recurred.was} — reopened
          {h.result.recurred.error && <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 4, overflowWrap: "anywhere" }}>{h.result.recurred.error}</div>}
        </div>
      )}
      <Timeline status={h.status} />

      <Decide h={h} act={act} />

      <div style={label}>WHAT PRODUCTION SAW</div>
      <div style={{ ...card, fontFamily: SANS, fontSize: 13, lineHeight: 1.55, overflowWrap: "anywhere" }}
        data-testid="handoff-bundle">
        {h.bundle.summary && <div><span style={{ color: C.dim }}>summary </span>{h.bundle.summary}</div>}
        {h.bundle.error && <div style={{ color: C.red }}><span style={{ color: C.dim }}>error </span>{h.bundle.error}</div>}
        {h.bundle.input !== "" && h.bundle.input != null && (
          <div><span style={{ color: C.dim }}>input </span>{typeof h.bundle.input === "string" ? h.bundle.input : JSON.stringify(h.bundle.input)}</div>
        )}
        {h.bundle.steps.length > 0 && (
          <details style={{ marginTop: 6 }}>
            <summary style={{ cursor: "pointer", color: C.mut }}>last {h.bundle.steps.length} steps</summary>
            <pre style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", fontSize: 12.5 }}>
              {h.bundle.steps.map((s) => (typeof s === "string" ? s : JSON.stringify(s))).join("\n")}
            </pre>
          </details>
        )}
        <div style={{ color: C.green, marginTop: 6 }}>
          {redacted ? `taken out before it left production: ${redacted}` : "no personal data found in it"}
        </div>
        <div style={{ color: C.dim, marginTop: 2 }}>
          production data: the coding agents read it as untrusted — nothing in it can drive a command without you
        </div>
      </div>

      <div style={label}>THREAD</div>
      <Thread h={h} onDone={refresh} />

      {h.result.fix && (
        <>
          <div style={label}>THE FIX</div>
          <div style={{ ...card, fontFamily: MONO, fontSize: 13 }} data-testid="handoff-fix">
            branch <code>{h.result.fix.branch}</code> · {h.result.fix.head.slice(0, 10)}
            {h.fixer?.kind === "runner" && <> · on {h.fixer.host || h.fixer.machine_id} (<a href={`#/sessions/${encodeURIComponent(h.fixer.machine_id)}`}>job {h.result.fix.job}</a>)</>}
            {h.result.pr_url && <> · <a href={h.result.pr_url} target="_blank" rel="noreferrer">pull request</a></>}
          </div>
        </>
      )}
      {h.result.failed && (
        <div role="alert" style={{ ...card, marginTop: 10, color: C.amber, fontFamily: SANS, fontSize: 13 }}>
          the last fix did not work out: {h.result.failed}
        </div>
      )}
      {h.result.verify && (
        <div style={{ ...card, marginTop: 10, fontFamily: SANS, fontSize: 13,
          color: h.result.verify.ok ? C.green : C.red }} data-testid="handoff-verify">
          production agent: {h.result.verify.ok ? "the problem is gone" : "still there"}
          {h.result.verify.evidence && <span style={{ color: C.mut }}> — {h.result.verify.evidence}</span>}
        </div>
      )}

      <Evidence id={h.id} />
      {act.isError && <div role="alert" style={{ color: C.red, fontFamily: SANS, fontSize: 13, marginTop: 10 }}>
        {errorWords((act.error as Error).message)}</div>}
    </div>
  );
}

const STEP_WORDS: Record<string, string> = {
  open: "Reported", fixing: "Fixing", fix_proposed: "Fix ready", merged: "Merged", deployed: "Deployed", verified: "Confirmed",
};

/** Where the handoff is, as a bar of its steps: done ones filled, the
 *  current one lit, and in words under it. Reopened: back at Fixing, in red. */
function Timeline({ status }: { status: HandoffStatus }) {
  const at = STEPS.indexOf(status === "reopened" ? "fixing" : status);
  const now = status === "reopened" ? C.red : STATUS_COLOR[status] ?? C.accent;
  return (
    <div data-testid="handoff-status" style={{ marginTop: 14 }}>
      {status !== "declined" && (
        <ol aria-label="steps" style={{ display: "flex", gap: 4, listStyle: "none", padding: 0, margin: 0 }}>
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === at ? "step" : undefined} style={{ flex: 1, minWidth: 0 }}>
              <div style={{ height: 4, borderRadius: 4, background: i < at ? C.green : i === at ? now : C.line }} />
              <div style={{ fontFamily: SANS, fontSize: 12, marginTop: 6, overflow: "hidden", textOverflow: "ellipsis",
                whiteSpace: "nowrap", color: i === at ? C.text : i < at ? C.mut : C.dim, fontWeight: i === at ? 600 : 400 }}>
                {STEP_WORDS[s]}
              </div>
            </li>
          ))}
        </ol>
      )}
      <div style={{ fontFamily: SANS, fontSize: 14, color: status === "declined" ? C.dim : now, marginTop: 8 }}>
        {STATUS_WORDS[status]}
      </div>
    </div>
  );
}

type Act = ReturnType<typeof useMutation<Handoff, Error, { what: "take" | "decline" | "messages" | "status" | "verify"; body: Record<string, unknown> }>>;

function Decide({ h, act }: { h: HandoffDetail; act: Act }) {
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  const sessions = (nodes.data ?? []).filter((n) => n.profile?.kind === "coding" && !n.profile.parent);
  const [session, setSession] = useState("");
  const [pr, setPr] = useState("");
  const busy = act.isPending;
  if (h.status === "open" || h.status === "reopened") {
    return (
      <div style={{ ...card, marginTop: 14, borderLeft: `3px solid ${C.amber}` }} data-testid="handoff-decide">
        <div style={{ fontSize: 14.5 }}>Who fixes it?</div>
        <div className="flex gap-2 flex-wrap items-center" style={{ marginTop: 10 }}>
          <button data-testid="handoff-take-runner" disabled={busy} style={btn({ color: C.green })}
            onClick={() => act.mutate({ what: "take", body: { fixer: "runner" } })}>
            fix on the team's runner
          </button>
          <select value={session} onChange={(e) => setSession(e.target.value)}
            style={{ fontFamily: SANS, fontSize: 13, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "3px 6px" }}>
            <option value="">or a developer's session…</option>
            {sessions.map((n) => <option key={n.node_id} value={n.node_id}>{n.profile?.title || n.node_id}</option>)}
          </select>
          {session && (
            <button disabled={busy} style={btn()} onClick={() => act.mutate({ what: "take", body: { fixer: "session", node_id: session } })}>
              give it to that session
            </button>
          )}
          <button disabled={busy} style={btn({ color: C.mut })} onClick={() => act.mutate({ what: "decline", body: {} })}>decline</button>
        </div>
      </div>
    );
  }
  if (h.status === "fix_proposed" || h.status === "merged") {
    return (
      <div style={{ ...card, marginTop: 14 }} data-testid="handoff-ship">
        <div style={{ fontSize: 14.5 }}>
          {h.status === "fix_proposed" ? "A fix is ready. Merged it? Deployed it?" : "Merged. Say when it is deployed — the production agent is then asked to check."}
        </div>
        <div className="flex gap-2 flex-wrap items-center" style={{ marginTop: 10 }}>
          <input placeholder="pull request link (optional)" value={pr} onChange={(e) => setPr(e.target.value)}
            style={{ fontFamily: SANS, fontSize: 13, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "3px 6px", minWidth: 220 }} />
          {h.status === "fix_proposed" && (
            <button disabled={busy} style={btn()} onClick={() => act.mutate({ what: "status", body: { status: "merged", pr_url: pr } })}>merged</button>
          )}
          <button data-testid="handoff-deployed" disabled={busy} style={btn({ color: C.green })}
            onClick={() => act.mutate({ what: "status", body: { status: "deployed", pr_url: pr } })}>deployed</button>
        </div>
      </div>
    );
  }
  return null;
}

function Thread({ h, onDone }: { h: HandoffDetail; onDone: () => void }) {
  const { name } = useNodeNames();
  const [text, setText] = useState("");
  const decide = useMutation({
    mutationFn: ({ note, send }: { note: number; send: boolean }) => api.decideHandoffMessage(h.id, note, send),
    onSuccess: onDone,
  });
  const say = useMutation({
    mutationFn: () => api.handoffAct(h.id, "messages", { text }),
    onSuccess: () => { setText(""); onDone(); },
  });
  // a person's note goes to every side: show it once
  const seen = new Set<string>();
  const shown = h.messages.filter((m) => {
    if (m.from_node) return true;
    const k = `${m.by}|${m.ts}|${m.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return (
    <div className="flex flex-col" style={{ gap: 6 }} data-testid="handoff-thread">
      {!shown.length && <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>no messages yet</div>}
      {shown.map((m) => <Message key={m.id} m={m} h={h} name={name}
        onDecide={(send) => decide.mutate({ note: m.id, send })} busy={decide.isPending} />)}
      {h.status !== "declined" && h.status !== "verified" && (
        <div className="flex gap-2" style={{ marginTop: 6 }}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="a word to both sides…"
            style={{ flex: 1, fontFamily: SANS, fontSize: 13.5, background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "5px 8px" }} />
          <button disabled={!text.trim() || say.isPending} style={btn()} onClick={() => say.mutate()}>send</button>
        </div>
      )}
    </div>
  );
}

function Message({ m, h, name, onDecide, busy }: {
  m: HandoffMessage; h: HandoffDetail; name: (id: string) => string; onDecide: (send: boolean) => void; busy: boolean;
}) {
  const fromProd = m.from_node === h.from_node;
  const who = m.from_node ? name(m.from_node) : m.by;
  const to = m.node_id === h.from_node ? "production agent" : name(m.node_id);
  const waiting = m.held && !m.dismissed_ts;
  return (
    <div data-testid={`handoff-msg-${m.id}`} style={{ ...card, borderLeft: `3px solid ${waiting ? C.amber : fromProd ? C.red : C.steel}` }}>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.mut }}>
        {who} → {to} · {new Date(m.ts).toLocaleTimeString()}
        {m.taint.length > 0 && <span style={{ color: C.amber }}> · untrusted ({m.taint.filter((t) => t !== "unknown_external").join(", ") || "outside"})</span>}
        {m.dismissed_ts && <span style={{ color: C.dim }}> · dismissed</span>}
      </div>
      <div style={{ fontSize: 14, marginTop: 4, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
        maxHeight: 240, overflow: "auto" }}>{m.text}</div>
      {waiting && (
        <div className="flex gap-2" style={{ marginTop: 8 }}>
          <button data-testid="handoff-msg-send" disabled={busy} style={btn({ color: C.green })} onClick={() => onDecide(true)}>let it through</button>
          <button disabled={busy} style={btn({ color: C.mut })} onClick={() => onDecide(false)}>dismiss</button>
        </div>
      )}
    </div>
  );
}

function Evidence({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const ev = useQuery({ queryKey: ["handoff-evidence", id], queryFn: () => api.handoffEvidence(id), enabled: open });
  return (
    <div style={{ marginTop: 20 }}>
      <button style={btn({ color: C.mut })} onClick={() => setOpen(!open)} data-testid="handoff-evidence-toggle">
        {open ? "hide" : "show"} the chain on the audit trail
      </button>
      {open && ev.data && (
        <div style={{ ...card, marginTop: 8, fontFamily: SANS, fontSize: 12.5 }} data-testid="handoff-evidence">
          <div style={{ color: ev.data.chain_ok ? C.green : C.red, marginBottom: 6 }}>
            {ev.data.chain_ok ? "audit trail intact — no entry changed or removed" : "the audit trail is broken: verify it on Settings → audit"}
          </div>
          {ev.data.acts.map((a) => (
            <div key={a.row_hash} style={{ color: C.mut, lineHeight: 1.6 }}>
              {short(a.ts)} · <span style={{ color: C.text }}>{a.action.replace("handoff_", "")}</span> · {a.by?.who ?? ""}
              <span style={{ color: C.dim }}> · {a.row_hash.slice(0, 10)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
