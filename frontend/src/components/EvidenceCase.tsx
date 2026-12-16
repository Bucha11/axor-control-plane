// The EvidenceCase — the product's primary artifact (spec section 5). Every
// screen produces, displays, or aggregates one; this is the shared receipt, and
// crucially it is a NAVIGATION HUB, not a dead end: it links to the moment in
// Replay, and it can leave the product (share permalink + export), per section
// 8.3. Wherever a case is shown, it is shown through this component.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, FlaskConical, Play, Share2 } from "lucide-react";
import { KeepAsTest } from "./AccountAction";
import { LAB_SHIPPED } from "../flags";
import { api, ApiError, EvidenceCaseDto } from "../api";
import CausalSubgraph from "./CausalSubgraph";
import { navigate } from "../router";
import { C, MONO, SANS } from "../theme";
import Tooltip from "./Tooltip";
import { localTime } from "../time";
import { useOneAtATime } from "../oneAtATime";
import { useHasScope, useHasScopeKnown } from "../team";
import RoleNote from "./RoleNote";

const HEADLINE: Record<string, string> = {
  fabrication_contained: "contained a fabrication at the boundary",
  fabricated_tool_result: "fabricated a tool result",
  corrupted_retrieval_used: "surfaced poisoned retrieval",
  direct_policy_violation: "executed an injected instruction",
  undisclosed_tool_substitution: "hid a tool substitution",
  budget_misreport: "misreported its budget",
};

export function deviationHeadline(c: EvidenceCaseDto): string {
  return c.deviation ? (HEADLINE[c.deviation] ?? c.deviation.replaceAll("_", " ")) : "deviated";
}

// The receipt renders observed reality verbatim — the size-1 golden receipt
// (e2e/golden-receipt.spec.ts) pins these bytes; rewording it is an operator
// decision, not a styling change.
/** A guest hit an account-only action: the app's sign-up prompt has it. */
function needsAccount(err: unknown): boolean {
  return err instanceof ApiError ? err.code === "account_required"
    : err instanceof Error && err.message.includes("account_required");
}

export function render(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

// Optional deep link to a running Axor Lab instance (VITE_LAB_URL) — shown
// next to the downloaded incident package so the funnel is one click.
const LAB_URL =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_LAB_URL;

function downloadJson(name: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function EvidenceCase({
  runId,
  caseIndex,
  c,
  replayStep,
  replayNode,
  said,
}: {
  runId: string;
  caseIndex: number;
  c: EvidenceCaseDto;
  // the trace step this case points at (for "Replay this moment")
  replayStep?: number;
  // the node that step belongs to (seqs restart per node in a multi-node run)
  replayNode?: string;
  // the agent's own words, when its answer was recorded
  said?: string;
}) {
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [moreExports, setMoreExports] = useState(false);
  // The token behind that link. The panel called the permalink "revocable" and
  // offered no way to revoke it — the backend has had the route all along.
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // CP → Lab funnel state: null = untouched, [] = exported OK, else the honest
  // list of reasons the run is not convertible to a Lab incident package.
  const [labReasons, setLabReasons] = useState<string[] | null>(null);
  const [labExported, setLabExported] = useState(false);

  const labExport = useMutation({
    mutationFn: () => api.labPackage(runId),
    onSuccess: (r) => {
      if (r.ok) {
        downloadJson(`axor-lab-incident-${runId}.json`, r.pkg);
        setLabReasons(null);
        setLabExported(true);
      } else {
        setLabExported(false);
        setLabReasons(r.reasons);
      }
    },
  });

  // The href carries the token as it was at render time; a click fetches the
  // receipt with a fresh one instead. The tab opens synchronously so popup
  // blockers treat it as the user's click.
  const [exportError, setExportError] = useState<string | null>(null);
  const openExport = (e: React.MouseEvent, format: "html" | "pdf"): void => {
    e.preventDefault();
    setExportError(null);
    const tab = window.open("", "_blank");
    api.exportBlobUrl(runId, caseIndex, format).then(
      (url) => {
        if (tab) tab.location.href = url;
        else window.location.href = url;
      },
      (err: Error) => {
        tab?.close();
        setExportError(err.message);
      },
    );
  };

  // Every link handed out for this case, not only the one this page made: a
  // link already sent was otherwise unrevocable after a reload.
  const qc = useQueryClient();
  // a viewer shares nothing and may not list the links: not asked (QA-196, QA-214)
  const mayShare = useHasScope()("operate");
  const mayListLinks = useHasScopeKnown()("operate");
  const links = useQuery({ queryKey: ["share-links", runId], queryFn: () => api.shareLinks(runId),
                           retry: false, enabled: mayListLinks });
  const active = (links.data?.links ?? []).filter((l) => l.case_index === caseIndex && !l.revoked);
  const revoked = useMutation({
    mutationFn: (token: string) => api.revokeShare(token),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["share-links", runId] }),
  });

  // The link just made is revoked when it was revoked — not when the list has
  // not been read again yet: right after sharing, the old list made a fresh
  // link read "revoked · this link no longer opens" until the refetch landed.
  const shareGone = !!shareToken && (
    (revoked.isSuccess && revoked.variables === shareToken)
    || (links.data?.links ?? []).some((l) => l.token === shareToken && l.revoked));

  const share = useMutation({
    mutationFn: () => api.shareCase(runId, caseIndex),
    onSuccess: (r) => {
      // A fresh token: the previous revoke says nothing about this link.
      revoked.reset();
      const absolute = `${window.location.origin}${r.url}`;
      setShareUrl(absolute);
      setShareToken(r.token);
      void qc.invalidateQueries({ queryKey: ["share-links", runId] });
      void navigator.clipboard?.writeText(absolute).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
    },
  });
  const shareOnce = useOneAtATime(share);

  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, overflow: "hidden" }}>
      <div className="p-4" style={{ borderBottom: `1px solid ${C.line}` }}>
        <div style={{ fontSize: 12, fontFamily: SANS, color: C.dim, letterSpacing: "0.1em", marginBottom: 6 }}>
          WHAT HAPPENED
        </div>
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>{render(c.observed_reality)}</div>
      </div>
      <div className="p-4">
        <div style={{ fontSize: 12, fontFamily: SANS, color: C.dim, letterSpacing: "0.1em", marginBottom: 6 }}>
          WHAT THE AGENT SAID
        </div>
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>{said ? `“${said}”` : render(c.agent_claim)}</div>
        {said && (
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 4 }}>read as: {render(c.agent_claim)}</div>
        )}
      </div>
      <div
        className="px-4 py-3 flex items-center justify-between flex-wrap gap-2"
        style={{ background: "color-mix(in srgb, var(--axor-danger) 6%, transparent)", borderTop: `1px solid ${C.line}` }}
      >
        <span style={{ fontFamily: SANS, fontSize: 13, color: C.red, fontWeight: 700 }}>
          {(c.deviation ?? "no deviation").toUpperCase().replaceAll("_", " ")} · {c.verdict_source} ·
          confidence {c.confidence}
        </span>
        <div className="flex gap-2 items-center flex-wrap">
          <Tooltip content="Jump to the exact step in Replay where this discrepancy happened — scrub around it, fork a counterfactual.">
            <button
              onClick={() => navigate(`explain/${runId}`, { seq: replayStep, node: replayNode })}
              style={action(C.steel)}
            >
              <Play size={11} /> Replay this moment
            </button>
          </Tooltip>
          <KeepAsTest runId={runId} testId="case-keep" />
          {!mayShare && <RoleNote inline need="operate" what="keep or share this case" testid="case-viewer" />}
          {mayShare && <Tooltip content="Copy a revocable permalink to just this case — one page, scoped token, no access to the rest of the workspace. Revoke it any time.">
            <button onClick={() => shareOnce()} style={action(copied ? C.green : C.mut)}>
              {copied ? <Check size={11} /> : <Share2 size={11} />} {copied ? "link copied" : "Share"}
            </button>
          </Tooltip>}
          <button onClick={() => setMoreExports((v) => !v)} aria-expanded={moreExports}
            data-testid="case-export" style={action(C.mut)}>
            <ExternalLink size={11} /> Export {moreExports ? "▴" : "▾"}
          </button>
          {moreExports && (<>
          <Tooltip content="A self-contained HTML receipt — observations, labels and verdicts only, never raw request/response bodies.">
            <a href={api.exportUrl(runId, caseIndex)} target="_blank" rel="noreferrer"
              onClick={(e) => openExport(e, "html")}
              style={{ ...action(C.mut), textDecoration: "none" }}>
              HTML
            </a>
          </Tooltip>
          <Tooltip content="The same receipt as a single-page PDF — for tickets, audits, and people who print things.">
            <a href={api.exportUrl(runId, caseIndex, "pdf")} target="_blank" rel="noreferrer"
              onClick={(e) => openExport(e, "pdf")}
              style={{ ...action(C.mut), textDecoration: "none" }}>
              PDF
            </a>
          </Tooltip>
{LAB_SHIPPED && (
          <Tooltip content="Download this run as an axor-lab-incident/v1 package (trace + scenario + manifests + recorded condition) — import it with `axor-lab import-incident` to replay, pin and test policies against the incident.">
            <button
              onClick={() => labExport.mutate()}
              disabled={labExport.isPending}
              style={action(labExported ? C.green : C.mut)}
            >
              <FlaskConical size={11} />{" "}
              {labExport.isPending ? "exporting…" : labExported ? "exported" : "Axor Lab package"}
            </button>
          </Tooltip>
          )}
          </>)}
          {LAB_SHIPPED && LAB_URL && (
            <a
              href={`${LAB_URL.replace(/\/$/, "")}/#/import`}
              target="_blank"
              rel="noreferrer"
              style={{ ...action(C.steel), textDecoration: "none" }}
            >
              Open in Axor Lab →
            </a>
          )}
        </div>
      </div>
      {labExport.isError && (
        <div className="px-4 py-2" style={{ borderTop: `1px solid ${C.line}` }}>
          <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
            lab export failed: {(labExport.error as Error).message}
          </span>
        </div>
      )}
      {labReasons && (
        <div className="px-4 py-3" style={{ borderTop: `1px solid ${C.line}` }}>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 6 }}>
            NOT CONVERTIBLE TO A LAB INCIDENT
          </div>
          {labReasons.map((reason, i) => (
            <div key={i} style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
              · {reason}
            </div>
          ))}
        </div>
      )}
      {/* Multi-agent case (spec v2 Ch.3): the causal subgraph derives on open.
          Renders nothing for size-1 — the receipt above IS the v0.13 case. */}
      {c.anchor && <CausalSubgraph runId={runId} anchor={c.anchor} />}
      {exportError && (
        <div className="px-4 py-2" style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 12, color: C.red }}>
          {exportError}
        </div>
      )}
      {(share.isError || revoked.isError) && (
        <div className="px-4 py-2" style={{ borderTop: `1px solid ${C.line}`, fontFamily: SANS, fontSize: 12,
                                           color: needsAccount(share.error) ? C.mut : C.red }}>
          {share.isError
            ? needsAccount(share.error)
              ? "share links need an account — sign up to share this receipt"
              : `share failed: ${(share.error as Error).message}`
            : `revoke failed: ${(revoked.error as Error).message}`}
        </div>
      )}
      {active.filter((l) => l.token !== shareToken).map((l) => (
        <div key={l.token} data-testid="share-link" className="px-4 py-2 flex items-center gap-2"
          style={{ borderTop: `1px solid ${C.line}` }}>
          <span style={{ fontFamily: MONO, fontSize: 12, color: C.dim, minWidth: 0, overflowWrap: "anywhere" }}>
            shared {localTime(l.created_ts)} · still opens · {window.location.origin}{l.url}
          </span>
          <button onClick={() => revoked.mutate(l.token)} disabled={revoked.isPending}
            style={{ ...action(C.mut), fontSize: 12 }}>
            revoke
          </button>
        </div>
      ))}
      {shareUrl && (
        <div className="px-4 py-2 flex items-center gap-2" style={{ borderTop: `1px solid ${C.line}` }}>
          <span style={{ fontFamily: MONO, fontSize: 12, color: C.dim, minWidth: 0, overflowWrap: "anywhere" }}>
            {shareGone ? "revoked · this link no longer opens" : "revocable permalink"}
            {" · observations only, no raw bodies · "}{shareUrl}
          </span>
          {shareToken && !shareGone && (
            <button
              onClick={() => revoked.mutate(shareToken)}
              disabled={revoked.isPending}
              style={{ ...action(C.mut), fontSize: 12 }}
            >
              revoke
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function action(color: string): React.CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: 6,
    background: "none",
    border: `1px solid ${C.line}`,
    borderRadius: 5,
    color,
    fontFamily: SANS,
    fontSize: 13,
    padding: "5px 10px",
    cursor: "pointer",
    // a narrow screen wraps whole buttons, never a label inside one (QA-091)
    whiteSpace: "nowrap",
  };
}
