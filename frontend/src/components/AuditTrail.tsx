// The workspace's audit trail: who paused, stopped or capped which agent, who
// pulled the team's brake, granted an exception, changed the rules, the seat
// limit, a skill — and the keys minted and revoked. Filtered here, exported as
// CSV or JSON lines for an archive. Admins only (the plane says so with 403).
import { askConfirm, askPrompt } from "./Ask";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type AuditItem, type Hold } from "../api";
import { C, MONO, btn, SANS } from "../theme";
import { errorWords } from "../refusal";
import { localDate, localTime } from "../time";
import { parseCodingNode } from "../nodeNames";
import { useNodeNames } from "../useNodeName";

// an act, as a person says it
const WORDS: Record<string, string> = {
  pause: "paused", resume: "resumed", stop: "stopped", cascade_stop: "stopped with everything it started",
  start_again: "let start again", pin_must_block: "kept as an attack that must stay blocked",
  pin_must_pass: "kept as normal work that must keep passing", unpin: "took out of the release check",
  share_made: "shared a link to the case", share_revoked: "revoked the shared link to",
  alert_subscribed: "subscribed alerts to", alert_unsubscribed: "stopped alerts to",
  policy_saved: "changed what these tools do:",
  mcp_approved: "approved the changed tools of the MCP server", mcp_rejected: "rejected the changed tools of the MCP server",
  budget: "capped the calls of", excise: "cut context from", inject: "injected into",
  replan: "asked to replan", experiment: "armed an experiment on", say: "said to the agent of",
  brake_on: "pulled the team's brake on", brake_off: "released the team's brake on",
  rule_allowed: "allowed the rule", rule_refused: "refused again the rule", rules_mode: "set the rules to",
  exception_granted: "granted an exception", exception_withdrawn: "withdrew the exception",
  own_rule_added: "added the rule", own_rule_changed: "changed the rule", own_rule_removed: "deleted the rule",
  own_rule_off: "turned off the rule", own_rule_on: "turned back on the rule",
  source_trusted: "trusted the source", source_untrusted: "stopped trusting",
  site_opened: "opened to agents the site", site_closed: "closed to agents the site",
  suggestion_dismissed: "dismissed the suggestion to allow",
  skill_off: "turned off the skill", skill_on: "turned back on the skill",
  skill_shared_on: "shared with the team the skill", skill_shared_off: "took off the team the skill",
  pair_open: "opened a pair on", pair_end: "ended the pair on", pair_let_in: "let a teammate pair on",
  pair_declined: "declined a pair on", pair_note: "sent a note to",
  handoff_created: "production handed over", handoff_taken: "gave to a fixer the handoff",
  handoff_declined: "declined the handoff", handoff_given: "gave the production bundle of",
  handoff_message: "held a message on the handoff", handoff_message_sent: "let through a message on",
  handoff_message_dismissed: "dismissed a message on", handoff_note: "wrote on the handoff",
  handoff_fix_proposed: "a fix was proposed for", handoff_fix_failed: "the fix failed for",
  handoff_merged: "merged the fix for", handoff_deployed: "deployed the fix for",
  handoff_verified: "the fix works in production for", handoff_reopened: "still broken in production — reopened",
  handoff_fields: "set the fields never to leave production:",
  handoff_recurred: "the failure came back after the fix — reopened",
  incident_settled: "settled", incident_new: "reopened", muted: "muted", unmuted: "unmuted",
  // the operator's word on an incident (incidents.STATUSES), raw before (QA-404)
  incident_looked_at: "marked as looked at", incident_kept_as_test: "marked as kept as a test",
  incident_rule_made: "made a rule from", incident_not_a_problem: "marked as not a problem",
  memory_on: "put in the team's memory", memory_off: "took out of the team's memory",
  memory_deleted: "deleted from the team's memory", memory_forgotten: "deleted the team's memory of",
  memory_note: "added to the team's memory", memory_fresh_days: "set memory freshness to (days)",
  seat_limit: "set the seat limit to", seat_limit_removed: "removed the seat limit",
  agent_family: "kept on the free plan", key_mint: "minted the key", key_revoke: "revoked the key",
  key_change: "changed what this key may do:",
  permission_granted: "let", permission_withdrawn: "no longer lets",
  runner_added: "added a team runner, key", runner_removed: "removed the team runner with key",
  runner_job: "queued work on the team runner",
  audit_retention: "set how long the audit trail is kept:",
  member_added: "added to the workspace", member_role: "changed the role of", member_removed: "removed from the workspace",
  invite_sent: "invited", invite_withdrawn: "withdrew the invitation",
  sso_set: "set up single sign-on with", sso_removed: "turned single sign-on off",
  scim_token_made: "made a SCIM token", scim_token_revoked: "turned SCIM provisioning off",
  scim_group_role: "mapped the provider's group", scim_added: "added", scim_removed: "removed",
  scim_role: "changed the role of", scim_renamed: "changed the address of",
  sessions_limit: "set how long a sign-in lasts:", sessions_ended: "signed out",
  plan_activated: "activated the plan", plan_renewed: "renewed the plan",
  // QA-306: these showed as raw event names beside worded rows
  plan_upgraded: "moved the plan up to", plan_downgraded: "moved the plan down to",
  plan_change_requested: "asked to change the plan to",
  vault_token: "made the workspace's vault token for", vault_token_dropped: "dropped the workspace's vault token for",
  swarm_reset: "reset the swarm", program_reset: "reset the work",
  hold_placed: "put a legal hold on the trail", hold_released: "lifted the legal hold",
};

/** An act in words; one this page has no words for yet is still not shown as
 *  an event name ("some_act" → "some act"). */
function actionWords(action: string): string {
  return WORDS[action] ?? action.replace(/_/g, " ");
}

function detailWords(it: AuditItem): string {
  const d = it.detail ?? {};
  const parts: string[] = [];
  if (typeof d.calls === "number") parts.push(`${d.calls} calls`);
  if (typeof d.reason === "string") parts.push(`“${d.reason}”`);
  if (typeof d.note === "string") parts.push(`“${d.note}”`);
  if (typeof d.text === "string") parts.push(`“${d.text}”`);
  if (typeof d.asked_by === "string") parts.push(`asked by ${d.asked_by}`);
  if (typeof d.to === "string") parts.push(typeof d.from === "string" ? `${d.from} → ${d.to}` : `→ ${d.to}`);
  if (Array.isArray(d.invited) && d.invited.length) parts.push(`invited ${d.invited.join(", ")}`);
  if (d.invited === true) parts.push("by invitation");
  if (typeof d.repo === "string") parts.push(`in ${d.repo}`);
  if (typeof d.role === "string") parts.push(`as ${d.role}`);
  if (typeof d.protocol === "string") parts.push(d.protocol === "saml" ? "SAML" : "OpenID Connect");
  if (Array.isArray(d.domains) && d.domains.length) parts.push(d.domains.join(", "));
  if (d.enforce === true) parts.push("the only way in");
  if (typeof d.via === "string") parts.push(`through ${d.via}`);
  if (typeof d.until === "string") parts.push(`until ${d.until}`);
  if (d.by_group === true) parts.push("by the provider's groups");
  if (Array.isArray(d.scopes)) parts.push(d.scopes.join(", "));
  if (d.guest) parts.push("a guest");
  if (d.replaced === true) parts.push("replacing the one before — whoever held it is cut off");
  return parts.join(" · ");
}

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Team: how long the trail is kept, and a month of it as a reviewer
 *  reads it (who acted on whose agent, every exception, permission, brake). */
function KeepAndReport({ field }: { field: React.CSSProperties }) {
  const qc = useQueryClient();
  const keep = useQuery({ queryKey: ["audit-retention"], queryFn: api.auditRetention, retry: false });
  const setKeep = useMutation({
    mutationFn: (days: number | null) => api.setAuditRetention(days),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["audit-retention"] });
      void qc.invalidateQueries({ queryKey: ["audit"] });
    },
  });
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const report = useQuery({ queryKey: ["audit-report", month], queryFn: () => api.auditReport(month),
                            retry: false });
  const r = report.data;
  return (
    <div style={{ marginBottom: 10 }}>
      <div className="flex gap-2 items-center flex-wrap" data-testid="audit-retention">
        <span>keep the trail</span>
        <select value={keep.data?.days ?? ""} aria-label="keep the trail" style={field}
          disabled={setKeep.isPending}
          onChange={(e) => setKeep.mutate(e.target.value ? Number(e.target.value) : null)}>
          <option value="">as long as the deployment keeps it</option>
          {[90, 180, 365, 730, 2555].map((d) => <option key={d} value={d}>{d >= 365 ? `${Math.round(d / 365)} year${d >= 730 ? "s" : ""}` : `${d} days`}</option>)}
        </select>
        {setKeep.data && setKeep.data.pruned > 0 && (
          <span style={{ color: C.dim }}>{setKeep.data.pruned} older act{setKeep.data.pruned === 1 ? "" : "s"} dropped</span>
        )}
      </div>
      <div className="flex gap-2 items-center flex-wrap mt-2" data-testid="audit-report">
        <span>monthly report</span>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="report month" style={field} />
        {r && (
          <>
            <span style={{ color: C.text }}>{r.acts} act{r.acts === 1 ? "" : "s"}</span>
            <span>· {Object.keys(r.by_person).length} {Object.keys(r.by_person).length === 1 ? "person" : "people"}</span>
            <span style={{ color: r.on_others_sessions.length ? C.amber : C.dim }}>
              · {r.on_others_sessions.length} on someone else&apos;s agent
            </span>
            <span>· {r.policy_changes.length} policy, {r.permission_changes.length} permission change{r.permission_changes.length === 1 ? "" : "s"}, {r.brakes.length} brake{r.brakes.length === 1 ? "" : "s"}</span>
            <span data-testid="audit-report-access">· {(r.access_changes ?? []).length} change{(r.access_changes ?? []).length === 1 ? "" : "s"} to people and sign-in</span>
            <button data-testid="audit-report-save"
              onClick={() => save(new Blob([JSON.stringify(r, null, 2)], { type: "application/json" }), `axor-audit-report-${r.month}.json`)}
              style={btn({ color: C.mut, fontSize: 13, padding: "2px 8px" })}>
              save the report
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Enterprise: a period of the whole governed surface as one document a
 *  reviewer can read and check, and a hold that stops this workspace's own
 *  retention from deleting the evidence under it. */
function ForTheReviewer({ field }: { field: React.CSSProperties }) {
  const qc = useQueryClient();
  // holds are Enterprise's: below it they are not asked for (a 402 on every
  // load, QA-214) — the plan says so
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const enterprise = ent.data?.tier === "enterprise";
  const holds = useQuery({ queryKey: ["audit-holds"], queryFn: api.holds, retry: false, enabled: enterprise });
  const place = useMutation({
    mutationFn: (reason: string) => api.placeHold(reason),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["audit-holds"] });
                       void qc.invalidateQueries({ queryKey: ["audit"] }); },
  });
  const release = useMutation({
    mutationFn: (id: string) => api.releaseHold(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["audit-holds"] });
                       void qc.invalidateQueries({ queryKey: ["audit"] }); },
  });
  const quarter = (() => {
    const now = new Date();
    const q = Math.floor(now.getUTCMonth() / 3);
    const start = q === 0 ? new Date(Date.UTC(now.getUTCFullYear() - 1, 9, 1))
                          : new Date(Date.UTC(now.getUTCFullYear(), (q - 1) * 3, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 3, 1));
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  })();
  const [from, setFrom] = useState(quarter.from);
  const [to, setTo] = useState(quarter.to);
  const [error, setError] = useState<string | null>(null);
  // the pack is Enterprise's: below it the holds call says so, and this whole
  // section stays out of the way
  if (ent.isPending) return null;
  if (holds.isError || ent.isError || (ent.data && !enterprise)) {
    return (
      <div data-testid="audit-pack-note" style={{ color: C.dim, fontSize: 12, marginBottom: 10 }}>
        a compliance pack for auditors (a period of the trail as one document, with a legal hold) is on{" "}
        <a href="#/pricing" style={{ color: C.steel }}>Enterprise</a>
      </div>
    );
  }
  const get = async (format: "json" | "html") => {
    setError(null);
    try {
      const { blob, name } = await api.compliancePack(from, to, format);
      if (format === "html") window.open(URL.createObjectURL(blob), "_blank");
      else save(blob, name);
    } catch (e) { setError(errorWords((e as Error).message)); }
  };
  const open = (holds.data?.holds ?? []).filter((h: Hold) => !h.released_ts);
  return (
    <div data-testid="audit-reviewer" style={{ marginBottom: 10 }}>
      <div className="flex gap-2 items-center flex-wrap">
        <span>compliance pack</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
          aria-label="period from" style={field} data-testid="pack-from" />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
          aria-label="period to" style={field} data-testid="pack-to" />
        <button data-testid="pack-read" onClick={() => void get("html")}
          style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "3px 10px" })}>
          read it
        </button>
        <button data-testid="pack-json" onClick={() => void get("json")}
          style={btn({ color: C.mut, fontSize: 13, padding: "3px 10px" })}>
          save the JSON
        </button>
      </div>
      <div style={{ color: C.dim, fontSize: 12, lineHeight: 1.6, marginTop: 2 }}>
        one document for a reviewer: who oversaw which agent and why, every attestation,
        policy and access change, and what each answers — with a digest over the body.
      </div>
      <div className="flex gap-2 items-center flex-wrap mt-2" data-testid="audit-holds">
        <span>legal hold</span>
        {open.length === 0 ? (
          <>
            <span style={{ color: C.dim }}>none — retention prunes on its schedule</span>
            <button data-testid="hold-place" disabled={place.isPending}
              onClick={async () => { const r = await askPrompt("What is the hold for? (a case, an investigation)");
                               if (r && r.trim().length > 2) place.mutate(r.trim()); }}
              style={btn({ color: C.amber, fontSize: 13, padding: "2px 8px" })}>
              put one on
            </button>
          </>
        ) : open.map((h: Hold) => (
          <span key={h.hold_id} className="flex gap-2 items-center">
            <span style={{ color: C.amber }}>● {h.reason}</span>
            <span style={{ color: C.dim }}>since {localDate(h.placed_ts)} · nothing is pruned</span>
            <button data-testid={`hold-release-${h.hold_id}`} disabled={release.isPending}
              onClick={async () => { if (await askConfirm("Lift the hold? Retention starts pruning again.")) release.mutate(h.hold_id); }}
              style={btn({ color: C.mut, fontSize: 13, padding: "2px 8px" })}>
              lift it
            </button>
          </span>
        ))}
      </div>
      {(error || place.isError || release.isError) && (
        <div style={{ color: C.red, fontSize: 13 }}>
          {error ?? errorWords(((place.error ?? release.error) as Error).message)}
        </div>
      )}
    </div>
  );
}

/** The trail is a hash chain: an edited row, one removed from the middle or
 *  one slipped in shows here. The compliance pack carries the head it saw. */
function TrailCheck() {
  const [res, setRes] = useState<Awaited<ReturnType<typeof api.verifyTrail>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setErr(null);
    try { setRes(await api.verifyTrail()); } catch (e) { setErr((e as Error).message); }
  };
  const broken = res ? Object.entries(res.chains).find(([, c]) => !c.ok) : undefined;
  return (
    <div data-testid="trail-check" className="flex gap-2 items-center flex-wrap" style={{ marginBottom: 6 }}>
      <button data-testid="trail-verify" onClick={() => void run()}
        style={btn({ fontSize: 13, padding: "3px 10px" })}>check the trail is untouched</button>
      {res && (res.ok
        ? <span data-testid="trail-ok" style={{ color: C.green }}>
            untouched — {Object.values(res.chains).reduce((n, c) => n + c.rows, 0)} rows chained
          </span>
        : <span data-testid="trail-broken" style={{ color: C.red }}>
            broken at row {broken?.[1].broken_at}: {broken?.[1].reason}
          </span>)}
      {err && <span style={{ color: C.red }}>{err}</span>}
    </div>
  );
}

export default function AuditTrail() {
  const [action, setAction] = useState("");
  const [who, setWho] = useState("");
  const [target, setTarget] = useState("");
  const [since, setSince] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["audit", action, who, target, since],
    queryFn: () => api.audit({ action, who, target, since, limit: 200 }),
    retry: false,
  });
  // node ids read as what the session works on (nodeNames.ts); the id stays
  // on hover — this is the trail
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  const { name } = useNodeNames();
  const known = new Set((nodes.data ?? []).map((n) => n.node_id));
  const targetWords = (t: string) => (known.has(t) || parseCodingNode(t) ? name(t) : t);
  const field = { background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
                  fontFamily: SANS, fontSize: 13, padding: "3px 7px", outline: "none" } as const;
  const download = async (format: "csv" | "jsonl") => {
    setExportError(null);
    try {
      const { blob, name } = await api.auditExport(format, since || undefined);
      save(blob, name);
    } catch (e) {
      setExportError(errorWords((e as Error).message));
    }
  };
  if (q.isError) {
    return (
      <div data-testid="audit-trail" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        {errorWords((q.error as Error).message)} — the audit trail is for the workspace&apos;s admins.
      </div>
    );
  }
  return (
    <div data-testid="audit-trail" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <TrailCheck />
      <div style={{ color: C.dim, fontSize: 12, lineHeight: 1.6, marginBottom: 10 }}>
        Every control acted on in this workspace — who paused, stopped or capped which agent, the team&apos;s
        brake, the rules and their exceptions, skills, the seat limit, pairs and notes, keys — newest first.
        Kept under the deployment&apos;s retention, never trimmed by how much happens.
      </div>
      <div className="flex gap-2 flex-wrap items-center" style={{ marginBottom: 10 }}>
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="action" style={field}
          data-testid="audit-action">
          <option value="">every act</option>
          {(q.data?.actions ?? []).map((a) => <option key={a} value={a}>{actionWords(a)}</option>)}
        </select>
        <input value={who} onChange={(e) => setWho(e.target.value)} placeholder="who" aria-label="who"
          style={{ ...field, width: 130 }} data-testid="audit-who" />
        <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="agent, rule, key…"
          aria-label="target" style={{ ...field, width: 140 }} />
        <input type="date" value={since} onChange={(e) => setSince(e.target.value)} aria-label="since"
          style={field} />
        <span style={{ flex: 1 }} />
        <button onClick={() => void download("csv")} data-testid="audit-export-csv"
          style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "3px 10px" })}>
          export CSV
        </button>
        <button onClick={() => void download("jsonl")} data-testid="audit-export-jsonl"
          style={btn({ color: C.mut, fontSize: 13, padding: "3px 10px" })}>
          JSON lines
        </button>
      </div>
      {exportError && <div style={{ color: C.red, fontSize: 13 }}>{exportError}</div>}
      {q.data?.window_days && (
        <div data-testid="audit-window" style={{ color: C.dim, fontSize: 12, marginBottom: 6 }}>
          the last {q.data.window_days} days — the whole trail and its export are on the{" "}
          <a href="#/pricing" style={{ color: C.steel }}>Team plan</a>
          {/* where people look for it: on any plan below it, the pack was not named at all */}
          <div data-testid="audit-pack-note" style={{ marginTop: 2 }}>
            a compliance pack for auditors (a period of the trail as one document, with a legal hold) is on{" "}
            <a href="#/pricing" style={{ color: C.steel }}>Enterprise</a>
          </div>
        </div>
      )}
      {q.data && !q.data.window_days && <KeepAndReport field={field} />}
      {q.data && !q.data.window_days && <ForTheReviewer field={field} />}
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
        {(q.data?.items ?? []).length === 0 && (
          <div className="p-3" style={{ color: C.dim }}>
            {q.isLoading ? "loading…" : "nothing on the trail yet — controls land here as they are used."}
          </div>
        )}
        {(q.data?.items ?? []).map((it, i) => (
          <div key={it.id} data-testid="audit-row" className="px-3 py-1.5 flex gap-2 flex-wrap"
            style={{ borderTop: i === 0 ? "none" : `1px solid ${C.line}`, fontSize: 13 }}>
            <span style={{ color: C.dim, width: 128 }}>{localTime(it.ts)}</span>
            <span style={{ color: C.text }}>{it.who || "—"}</span>
            <span>{actionWords(it.action)}</span>
            {it.target && (
              <span style={{ color: C.steel, overflowWrap: "anywhere" }} title={it.target}>{targetWords(it.target)}</span>
            )}
            {detailWords(it) && <span style={{ color: C.dim, overflowWrap: "anywhere" }}>{detailWords(it)}</span>}
          </div>
        ))}
      </div>
      {q.data && q.data.total > q.data.items.length && (
        <div style={{ color: C.dim, fontSize: 12, marginTop: 6 }}>
          showing {q.data.items.length} of {q.data.total} — the export has them all
        </div>
      )}
    </div>
  );
}
