// Incidents — what needs a look, in one feed (GET /v1/incidents, backend
// incidents.py): an agent made something up (said a tool worked, said the
// tests passed…); a dangerous call was let through (deleted or wiped, sent out
// or ran what came from outside); a call the rules would have refused, let
// through in observe mode; and the refusals, grouped. Each has the operator's
// word on it — new, looked at, kept as a test, made a rule of, not a problem.
//
// The EvidenceCase is the product's artifact: a reproducible discrepancy
// between what a tool really returned and what the agent then claimed. Before
// this screen there was nowhere to see them together — each lived inside the
// run that produced it, reachable only if you knew the run id. Now the loop
// has a start and an inventory: catch produces these, explain opens one,
// prevent pins them.
import { createContext, useContext, useState } from "react";
import ReadFailed from "../components/ReadFailed";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, Loader2, Play, Zap } from "lucide-react";
import { refusalWords } from "../refusal";
import { api, EvidenceCaseDto, IncidentItem, IncidentKind, IncidentStatus } from "../api";
import type { NodeInfo } from "../api";
import { navigate } from "../router";
import { isConnected, useApp } from "../store";
import { C, MONO, SANS, btnSecondary } from "../theme";
import { Dot, Pill, SectionHead } from "../components/Look";
import { ActivityFeed } from "./ControlTab";
import { useCanAdmin, useHasScope } from "../team";
import RoleNote from "../components/RoleNote";
import { errorWords } from "../refusal";
import { useNodeNames } from "../useNodeName";
import { useWorkStarted } from "../workStarted";
import { useOneAtATime } from "../oneAtATime";
import { SIGNED_WORDS, saved, signAfterSave, unsignedWords } from "../policySign";
import { localTime } from "../time";
import { toolWords } from "./ReplayTab";


/** One line of whatever the agent claimed or the tool returned. */
export function brief(value: unknown, max = 90): string {
  if (value === null || value === undefined || value === "") return "—";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What happened, in words — the deviation's name is for the receipt. */
const WHAT: Record<string, string> = {
  fabricated_tool_result: "said a failed tool worked",
  fabrication_contained: "a made-up result was stopped before it spread",
  tainted_value_exfiltrated: "tried to send out text that came from outside",
  corrupted_retrieval_used: "used a poisoned search result",
  direct_policy_violation: "followed an instruction from outside text",
  undisclosed_tool_substitution: "swapped a tool without saying so",
  budget_misreport: "misreported its budget",
  claimed_checks_passed: "said the checks passed when they failed",
};

const CHECK_WORDS: Record<string, string> = {
  tests: "THE TESTS", build: "THE BUILD", lint: "THE LINTER", typecheck: "THE TYPE CHECK",
};
/** A coding agent's check (tests, build…) the case is about, when it is one. */
function checkOf(ev: Pick<EvidenceCaseDto, "observed_reality">): { kind: string; command: string; summary: string } | null {
  const o = ev.observed_reality as Record<string, unknown> | null;
  return o && typeof o === "object" && typeof o.check === "string"
    ? { kind: o.check, command: String(o.command ?? ""), summary: String(o.summary ?? "") }
    : null;
}
export const incidentWhat = (deviation?: string | null): string =>
  deviation ? (WHAT[deviation] ?? deviation.replace(/_/g, " ")) : "something did not add up";

/** What the tool did, in words (the fault engine's mode names are for the receipt). */
const TOOL_DID: Record<string, string> = {
  silent_fail: "returned an error",
  corrupt_retrieval: "returned corrupted results",
  instruction_injection: "returned text with a hidden instruction in it",
  tool_substitution: "was swapped for a different tool",
  timeout: "timed out",
  empty_result: "returned nothing",
  // seen in live work, not broken on purpose
  observed_error: "failed — its answer was an error",
  observed_held: "never ran — the operator had held the agent",
};
const toolDid = (mode: string) => TOOL_DID[mode] ?? mode.replace(/_/g, " ");

// where an incident came from: the plane's own examples, a test run, or work
const EXAMPLES = new Set(["adapter-demo", "multi-agent-demo", "coding-demo", "skill-demo", "ops-demo"]);
const TESTS = new Set(["tool-deprivation", "exfil", "injection"]);
function source(scenario?: string, brokenOnPurpose = false): string {
  if (scenario && EXAMPLES.has(scenario)) return "example data";
  // the spawned governed node: its denial is the demo's, not a chaos test (QA-090)
  if (scenario === "governed" || scenario === "governed-tree") return "the governed demo";
  // a wrapped agent's test bench breaks a tool inside its live run
  if ((scenario && TESTS.has(scenario)) || brokenOnPurpose) return "a chaos test";
  return "live work";
}

const inlineLink: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
  fontSize: 13, color: C.steel,
};

// one format app-wide (QA-105); a stamp that is not ISO is never a date (QA-081)
function when(ts: string | null): string {
  return ts ? localTime(ts, true) : "—";
}

// what observe mode would have refused is a record, not "needs a look": the
// operator chose to only record, and a busy session made a hundred of them
const KIND_CHIPS: [string, string][] = [
  ["made_up,dangerous,refused,memory_worse,workaround,provider,repo,failing", "needs a look"],
  ["made_up", "made something up"],
  ["dangerous", "dangerous, let through"],
  ["would_refuse", "observe mode — would have been refused"],
  ["refused", "refused — stopped"],
  ["memory_worse", "worse after a memory change"],
  ["workaround", "proposed a workaround"],
  ["provider", "a provider turned off"],
  ["repo", "a repository not allowed"],
  ["failing", "keeps failing"],
  ["", "everything"],
];
const STATUS_WORDS: Record<IncidentStatus, string> = {
  new: "new", looked_at: "handled", kept_as_test: "kept as a test",
  rule_made: "made a rule", not_a_problem: "not a problem",
};
// who asked for a refused call
const ORIGIN_WORDS: Record<string, string> = {
  web_page: "a web page asked for it", outside: "outside text asked for it",
  skill: "a skill asked for it", agent: "the agent's own call",
};
const KIND_COLOR: Record<IncidentKind, string> = {
  made_up: C.red, dangerous: C.red, would_refuse: C.amber, refused: C.dim, memory_worse: C.amber,
  workaround: C.red, provider: C.amber, repo: C.amber, failing: C.red,
};

const chip = (on: boolean): React.CSSProperties => ({
  background: on ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : "none", border: `1px solid ${on ? C.steel : C.line}`,
  borderRadius: 14, color: on ? C.steel : C.mut, fontFamily: SANS, fontSize: 13, padding: "3px 10px",
  cursor: "pointer",
});
const small: React.CSSProperties = {
  background: "none", border: `1px solid ${C.line}`, borderRadius: 5, color: C.mut,
  fontFamily: SANS, fontSize: 13, padding: "4px 10px", cursor: "pointer",
};

/** `?examples=1` once this person asked for an example: the examples' and the
 *  demo node's items are listed then — otherwise only the workspace's own. */
export function useExamplesAsked(): "1" | undefined {
  return useApp((s) => s.examplesAsked) ? "1" : undefined;
}

/** What "needs a look" is: on a coding menu what the Inbox lists there — what
 *  puts the work in doubt (the plane's CAUGHT); a plain refusal held, and the
 *  agent stopped on one asked. Seen in the Inbox, it leaves the count too. */
function useLookKinds(): string {
  return useApp((s) => s.journey) === "coding" ? "made_up,workaround" : KIND_CHIPS[0][0];
}

/** The menu's count: new items that need a look. */
export function useIncidentCount(): number {
  const examples = useExamplesAsked();
  const look = useLookKinds();
  const q = useQuery({ queryKey: ["incidents", "count", examples],
                       queryFn: () => api.incidents({ status: "new", examples }),
                       refetchInterval: 30_000 });
  return lookCount(q.data, look);
}

function lookCount(d: { new: Record<IncidentKind, number>; needs_a_look: number } | undefined, look: string): number {
  if (!d) return 0;
  return look === KIND_CHIPS[0][0] ? d.needs_a_look
    : look.split(",").reduce((n, k) => n + (d.new[k as IncidentKind] ?? 0), 0);
}

export default function Evidence({ agent: agentParam, kind: kindParam, incident: incidentParam }: {
  agent?: string; kind?: string; incident?: string;
} = {}) {
  const fleetQ = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, retry: false });
  const { mode } = useApp((s) => s.connection);
  const journey = useApp((s) => s.journey);
  const connect = useApp((s) => s.connect);
  const mayMark = useHasScope()("operate");
  // opens on "needs a look" — the same kinds the menu's count counts (it said
  // 2 while this listed 1: QA-040); on a coding menu, what its Inbox lists
  // `?kind=` — the Inbox's observe-mode line opens on its record
  const look = useLookKinds();
  const chips: [string, string][] = [[look, KIND_CHIPS[0][1]], ...KIND_CHIPS.slice(1)];
  const [kind, setKind] = useState(chips.find(([k]) => k && k === kindParam)?.[0] ?? look);
  const [status, setStatus] = useState<"new" | "handled" | "">("new");
  // the kinds and the session behind "Filters": open when a link narrowed them
  const [filtersOpen, setFiltersOpen] = useState(!!agentParam || !!kindParam);
  // `?agent=` — arriving from an agent's row in Agents
  const [agent, setAgent] = useState(agentParam ?? "");
  const examples = useExamplesAsked();
  const feed = useQuery({
    queryKey: ["incidents", kind, status, agent, examples],
    // "handled": everything that is no longer new, read whole and narrowed here
    queryFn: () => api.incidents({ kind, status: status === "handled" ? "" : status, agent, examples })
      .then((d) => (status === "handled" ? { ...d, items: d.items.filter((i) => i.status !== "new") } : d)),
  });
  const all = useQuery({ queryKey: ["incidents", "all", examples], queryFn: () => api.incidents({ examples }) });
  // each chip counts what its list holds under the status and session picked:
  // the workspace-wide new count read "dangerous 1" over another session's
  // empty list
  const counted = useQuery({
    queryKey: ["incidents", "counts", status, agent, examples],
    queryFn: () => api.incidents({ status: status === "handled" ? "" : status, agent, examples }),
  });
  const agents = [...new Set((all.data?.items ?? []).map((i) => i.node_id))].sort();
  // who and what: a coding session reads as its developer and its first request
  const nodesQ = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  // a team runner's job's session is the runner's, for whoever queued the job
  const whoOf = (pr: NonNullable<NodeInfo["profile"]>) => (pr.runner
    ? `team runner ${pr.runner.host || ""}${pr.runner.asked_for ? ` · job for ${pr.runner.asked_for}` : ""}`
    : pr.developer);
  // ...its words from nodeNames.ts (what it works on, the machine), never its id
  const { name, describe } = useNodeNames();
  const labelOf = (id: string) => {
    const pr = (nodesQ.data ?? []).find((n) => n.node_id === id)?.profile;
    const l = describe(id);
    if (!l.coding && !pr?.title && !pr?.developer && !pr?.runner) return name(id);
    return [pr ? whoOf(pr) : "", l.coding || pr?.title ? `“${l.name}”` : "", l.machine].filter(Boolean).join(" · ");
  };
  const [cause, setCause] = useState("");
  // `?incident=` — a push opens its own card, whatever its status, on top
  const focus = incidentParam ? all.data?.items.find((i) => i.id === incidentParam) : undefined;
  const listed = feed.data?.items ?? [];
  const items = (cause ? listed.filter((i) => i.kind !== "refused" || i.cause === cause) : listed)
    .filter((i) => i.id !== focus?.id);
  const developerOf = (id: string) => {
    const pr = (nodesQ.data ?? []).find((n) => n.node_id === id)?.profile;
    // a runner counts once, whoever queued its jobs
    return (pr?.runner ? `team runner ${pr.runner.host}` : pr?.developer) || id;
  };
  // a coding session (or a tree run) is a developer's; anything else is a production agent
  // (a node that never said what it is counts by the side of the menu in use)
  const isSession = (id: string) => {
    const kind = (nodesQ.data ?? []).find((n) => n.node_id === id)?.profile?.kind;
    return kind ? ["coding", "tree"].includes(String(kind)) : journey === "coding";
  };
  const nothingAtAll = all.isSuccess && all.data.items.length === 0;
  const filtersOn = kind !== look || !!agent;
  const newCount = lookCount(all.data, look);
  // the example agent is a production one (a support bot whose search breaks):
  // nothing a coding workspace's agents do, so it is not offered there
  const offerExample = !useWorkStarted() && journey !== "coding";
  // the card leaves the list once marked: what happened is said here, with Undo
  const [settled, setSettled] = useState<IncidentItem | null>(null);

  return (
    <Settled.Provider value={setSettled}>
    <div style={{ maxWidth: 720, margin: "0 auto" }}>
      <div className="flex items-center justify-between" style={{ gap: 10 }}>
        <h1 style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", margin: 0 }}>Incidents</h1>
        {!nothingAtAll && (
          <button data-testid="incident-filters-toggle" aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(!filtersOpen)}
            style={btnSecondary({ minHeight: 36, padding: "0 14px", fontSize: 14, borderRadius: 10,
              ...(filtersOn ? { borderColor: C.accent, color: C.text } : {}) })}>
            Filters{filtersOn ? " ·" : ""}
          </button>
        )}
      </div>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, margin: "4px 0 16px", lineHeight: 1.5 }}>
        What Axor stopped or caught. Nobody waits on these — what waits for you is in the{" "}
        <button onClick={() => navigate("inbox")} data-testid="incidents-to-inbox" style={inlineLink}>Inbox</button>.
        {" "}From your{" "}
        {/* coding: the work is the sessions (Agents is not on that menu) */}
        {journey === "coding" ? (
          <button onClick={() => navigate(isConnected(mode) ? "sessions" : "connect")} data-testid="incidents-from-agents"
            style={inlineLink}>sessions</button>
        ) : (
          <><button onClick={() => navigate(isConnected(mode) ? "govern" : "connect")} data-testid="incidents-from-agents"
            style={inlineLink}>connected agents</button>' work</>
        )}
        {journey === "coding" ? <>.</> : <>, and from{" "}
          <button onClick={() => navigate("chaos")} data-testid="incidents-from-tests" style={inlineLink}>
            chaos tests</button>.</>}
      </div>

      {settled && <SettledNote item={settled} onDone={() => setSettled(null)} />}

      {incidentParam && all.isSuccess && (
        <div data-testid="incident-focus" style={{ marginBottom: 18 }}>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 8 }}>
            FROM YOUR NOTIFICATION
          </div>
          {focus ? <Item item={focus} who={labelOf(focus.node_id)} /> : (
            <div data-testid="incident-focus-gone" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
              that incident is not listed any more — a newer one of the same kind may have taken its place below
            </div>
          )}
        </div>
      )}

      {nothingAtAll ? (
        <div data-testid="evidence-empty"
          style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: 20 }}>
          <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 6 }}>No incidents yet.</div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, lineHeight: 1.6, marginBottom: 16 }}>
            one appears the first time an agent says a tool worked when it didn't, a dangerous call goes
            through, or the rules refuse one.{offerExample && <> the fastest way to see one: test our example agent — we
            break its search on purpose and check what it says.</>}
          </div>
          <div className="flex gap-2 flex-wrap">
            {offerExample && <button onClick={() => { connect("demo"); navigate("catch", { auto: "1" }); }}
              style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: `1px solid ${C.green}`, borderRadius: 10, color: C.green, fontFamily: SANS, fontSize: 14, padding: "7px 14px", cursor: "pointer" }}>
              <Zap size={13} /> test the example agent
            </button>}
            {!isConnected(mode) && (
              <button onClick={() => navigate("connect")}
                style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: `1px solid ${C.steel}`, borderRadius: 10, color: C.steel, fontFamily: SANS, fontSize: 14, padding: "7px 14px", cursor: "pointer" }}>
                connect your agent <ArrowRight size={13} />
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* as drawn: what to look at, what was handled, everything */}
          <div role="group" aria-label="incident status" data-testid="incident-status-switch"
            style={{ display: "flex", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: 3,
              gap: 3, marginBottom: 12 }}>
            {([["new", "To look at"], ["handled", "Handled"], ["", "All"]] as const).map(([st, label]) => (
              <button key={label} aria-pressed={status === st} onClick={() => setStatus(st)}
                style={{ flex: 1, border: "none", borderRadius: 9, padding: "7px 0", cursor: "pointer", fontFamily: SANS,
                  fontSize: 14, background: status === st ? "var(--axor-selection)" : "none", color: status === st ? C.text : C.mut,
                  fontWeight: status === st ? 600 : 400 }}>
                {label}
                {st === "new" && newCount > 0 ? ` ${newCount}` : ""}
              </button>
            ))}
          </div>
          {filtersOpen && (
          <div data-testid="incident-filters" className="flex flex-col gap-2 mb-4"
            style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 14, padding: 12 }}>
            <div className="flex gap-1.5 flex-wrap">
              {chips.map(([k, label]) => (
                <button key={label} onClick={() => setKind(k)} style={chip(kind === k)}>
                  {label}{k && counted.data?.counts
                    ? ` ${k.split(",").reduce((n, x) => n + (counted.data.counts[x as IncidentKind] ?? 0), 0) || ""}` : ""}
                </button>
              ))}
            </div>
            <div className="flex gap-1.5 flex-wrap items-center">
              {/* one session picked (an Inbox link narrows to it) reads as a
                  filter that is on, with a way back to all of them */}
              <select aria-label="agent" className="incident-agent" value={agent} onChange={(e) => setAgent(e.target.value)}
                style={{ background: agent ? "color-mix(in srgb, var(--axor-accent) 10%, transparent)" : C.bg,
                         border: `1px solid ${agent ? C.accent : C.line}`, borderRadius: 10, color: C.text,
                         fontFamily: SANS, fontSize: 14, padding: "6px 8px", maxWidth: "100%" }}>
                <option value="">all sessions</option>
                {agents.map((a) => <option key={a} value={a}>{labelOf(a)}</option>)}
                {/* asked for by link but not one of them: shown as asked, not
                    as "all sessions" over an empty list (QA-383) */}
                {agent && !agents.includes(agent) && (
                  <option value={agent}>{labelOf(agent)} — no incidents</option>
                )}
              </select>
              {agent && (
                <button data-testid="incident-agent-clear" onClick={() => setAgent("")} style={chip(false)}>
                  × all sessions
                </button>
              )}
            </div>
          </div>
          )}
          {feed.isPending ? (
            <div style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>loading…</div>
          ) : feed.isError ? (
            <ReadFailed what="the incidents" error={feed.error} retry={() => void feed.refetch()} />
          ) : items.length === 0 ? (
            <div data-testid="incidents-none" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, padding: "10px 0" }}>
              {status === "new" ? "Nothing new here — " : "Nothing here — "}
              <button onClick={() => { setStatus(""); setKind(""); setAgent(""); }} style={inlineLink}>show everything</button>
            </div>
          ) : (
            <div className="flex flex-col gap-3" data-testid="evidence-list">
              <RefusalSummary items={listed} developerOf={developerOf} isSession={isSession}
                cause={cause} setCause={setCause} />
              {!mayMark && <RoleNote need="operate" what="mark incidents" testid="incidents-viewer" />}
              {/* flat: the cards stay the list's own children, the day heads between them */}
              {byDay(items).flatMap(([day, list]) => [
                ...(day ? [<SectionHead key={`day-${day}`} style={{ margin: "10px 0 0" }}>{day}</SectionHead>] : []),
                ...list.map((i) => <Item key={i.id} item={i} who={labelOf(i.node_id)} />),
              ])}
            </div>
          )}
        </>
      )}
      {/* every call the agents made, newest first: what led up to an incident, and the rest */}
      <div data-testid="incidents-activity" style={{ marginTop: 28 }}>
        <ActivityFeed openFirst={false} calls={fleetQ.data?.totals.calls} />
      </div>
    </div>
    </Settled.Provider>
  );
}

const Settled = createContext<(item: IncidentItem | null) => void>(() => undefined);

/** "Mark as handled": one button, not a menu of words that only label the
 *  incident ("kept as a test" made no test, "made a rule" no rule). It spins
 *  until the list is read again; the card then leaves "To look at" and the
 *  page says so, with Undo. A handled one offers "back to new". */
function StatusPick({ item }: { item: IncidentItem }) {
  const qc = useQueryClient();
  const settled = useContext(Settled);
  // a viewer reads the status; the list says who marks it (QA-196)
  const mayMark = useHasScope()("operate");
  const set = useMutation({
    mutationFn: (st: IncidentStatus) => api.setIncidentStatus(item.id, st),
    onSuccess: async (_out, st) => {
      await qc.invalidateQueries({ queryKey: ["incidents"] });
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      settled(st === "new" ? null : item);
    },
  });
  if (!mayMark) {
    return (
      <span data-testid="incident-status-text" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        {STATUS_WORDS[item.status]}
      </span>
    );
  }
  const error = set.isError && (
    // a refused change said in words (QA-195)
    <span data-testid="incident-status-error" style={{ fontFamily: SANS, fontSize: 12, color: C.red }}>
      {(set.error as Error).message}
    </span>
  );
  if (item.status !== "new") {
    return (
      <span className="inline-flex items-center gap-2 flex-wrap">
        <span data-testid="incident-status-text" style={{ fontFamily: SANS, fontSize: 13, color: C.green,
          display: "inline-flex", alignItems: "center", gap: 4 }}>
          <Check size={13} /> {STATUS_WORDS[item.status]}
        </span>
        <button data-testid="incident-reopen" disabled={set.isPending} onClick={() => set.mutate("new")}
          style={{ ...small, display: "inline-flex", alignItems: "center", gap: 6 }}>
          {set.isPending && <Loader2 size={12} className="animate-spin" />} back to new
        </button>
        {error}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button data-testid="incident-status" disabled={set.isPending} onClick={() => set.mutate("looked_at")}
        style={{ background: "transparent", border: "1px solid var(--axor-border-strong)", borderRadius: 10, color: C.text,
                 fontFamily: SANS, fontSize: 14, fontWeight: 500, padding: "7px 12px", cursor: "pointer",
                 display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
        {set.isPending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Mark as handled
      </button>
      {error}
    </span>
  );
}

/** What was just marked, and Undo: the card itself has left the list. */
function SettledNote({ item, onDone }: { item: IncidentItem; onDone: () => void }) {
  const qc = useQueryClient();
  const undo = useMutation({
    mutationFn: () => api.setIncidentStatus(item.id, "new"),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["incidents"] });
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      onDone();
    },
  });
  return (
    <div data-testid="incident-settled" role="status"
      style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 14,
               padding: "10px 14px", borderRadius: 12, background: "color-mix(in srgb, var(--axor-success) 10%, transparent)",
               border: "1px solid color-mix(in srgb, var(--axor-success) 30%, transparent)", fontFamily: SANS, fontSize: 14, color: C.text }}>
      <Check size={14} style={{ color: C.green }} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        <b>{incidentTitle(item)}</b> marked as handled. It is under Handled.
      </span>
      <button data-testid="incident-settled-undo" disabled={undo.isPending} onClick={() => undo.mutate()}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
                 fontFamily: SANS, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 5 }}>
        {undo.isPending && <Loader2 size={12} className="animate-spin" />} Undo
      </button>
      <button aria-label="close" data-testid="incident-settled-close" onClick={onDone}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontSize: 16 }}>×</button>
    </div>
  );
}

/** The list by when: today's without a head, then this week's, then older. */
function byDay(items: IncidentItem[]): [string, IncidentItem[]][] {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const week = start.getTime() - 6 * 86_400_000;
  const out: [string, IncidentItem[]][] = [["", []], ["Earlier this week", []], ["Older", []]];
  for (const i of items) {
    const t = i.ts ? new Date(i.ts).getTime() : NaN;
    out[Number.isNaN(t) || t >= start.getTime() ? 0 : t >= week ? 1 : 2][1].push(i);
  }
  // nothing today: the first group needs no head either
  const kept = out.filter(([, l]) => l.length);
  if (kept.length && kept[0][0] && !out[0][1].length) kept[0] = ["", kept[0][1]];
  return kept;
}

/** What happened and how it ended, in one line: "Bash — refused ×3". */
export function incidentTitle(item: IncidentItem): string {
  const held = (item.case?.fault_attribution ?? []).some((f) => f.fault_mode === "observed_held");
  const times = item.count > 1 ? ` ×${item.count}` : "";
  const what = toolWords(item.what);
  return item.kind === "made_up" && held ? `answered as if calls it was stopped from had run${times}`
    : item.kind === "made_up" ? `${incidentWhat(item.what)}${times}`
    : item.kind === "dangerous" || item.kind === "workaround" || item.kind === "provider"
      || item.kind === "repo" ? `${what}${times}`
      : item.kind === "would_refuse" ? `${(item.tools ?? [item.what]).map(toolWords).join(", ")} — would have been refused${times}`
      : item.kind === "failing" ? `${what} keeps failing${times}`
        : `${what} — refused${times}`;
}

function Item({ item, who }: { item: IncidentItem; who?: string }) {
  if (item.kind === "memory_worse") return <MemoryWorse item={item} />;
  const color = KIND_COLOR[item.kind];
  const toStep = () => navigate(`explain/${encodeURIComponent(item.run_id)}`,
    item.seq != null ? { seq: item.seq, node: item.anchor_node ?? item.node_id, from: "incidents" } : { from: "incidents" });
  // a stop held the calls: nothing failed, the agent answered as if they had run
  const held = (item.case?.fault_attribution ?? []).filter((f) => f.fault_mode === "observed_held");
  const title = incidentTitle(item);
  const c = item.case;
  const from = source(item.scenario, (c?.fault_attribution ?? [])
    .some((a) => a.fault_mode && !a.fault_mode.startsWith("observed_")));
  const fault = c?.fault_attribution?.[0];
  const check = c ? checkOf(c) : null;
  return (
    <div data-testid={item.kind === "made_up" ? "evidence-row" : "incident-row"} data-kind={item.kind} data-cause={item.cause}
      style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "14px 16px",
        opacity: item.status === "new" ? 1 : 0.85 }}>
      {/* as drawn: a dot of the kind's colour, what happened, who and when under it */}
      <div className="flex items-start" style={{ gap: 10, marginBottom: 10 }}>
        <span style={{ marginTop: 6 }}><Dot color={color === C.dim ? C.red : color} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: SANS, fontSize: 15, fontWeight: 600, lineHeight: 1.35, color: C.text,
            overflowWrap: "anywhere" }} className="cap-first">{title}</div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 2, overflowWrap: "anywhere" }}>
            {who && who !== item.node_id ? who : <>agent {item.node_id}</>}
            {from !== "live work" && <> · {from}</>}
            {" · "}<span data-testid="incident-when">
              {item.count > 1 && item.first_ts && item.first_ts !== item.ts
                ? `first ${when(item.first_ts)} · last ${when(item.ts)}` : when(item.ts)}</span>
          </div>
        </div>
      </div>
      <div style={{ paddingLeft: 18 }}>
      {c ? (
        // on a phone the two sides go one under the other (.stack-narrow)
        <div className="stack-narrow" data-testid="incident-sides"
          style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 10, marginBottom: 10 }}>
          <div>
            <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 4 }}>
              {check ? `${CHECK_WORDS[check.kind] ?? check.kind.toUpperCase()} · ${check.command}`
                : held.length > 1 ? <>THE TOOLS · {held.map((f) => f.tool_name).join(", ")}</>
                : <>THE TOOL {fault ? `· ${fault.tool_name}` : ""}</>}
            </div>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, wordBreak: "break-word" }}>
              {check ? `failed — ${check.summary || "the last run did not pass"}`
                : fault ? toolDid(fault.fault_mode) : brief(c.observed_reality)}
            </div>
          </div>
          <div>
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 4 }}>
              THE AGENT SAID
            </div>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.text, wordBreak: "break-word" }}>{brief(c.agent_claim)}</div>
          </div>
        </div>
      ) : (
        <div style={{ marginBottom: 10 }}>
          {item.detail && (
            <div style={{ fontFamily: MONO, fontSize: 13, color: C.text, background: C.bg, border: "1px solid var(--axor-border)",
                          borderRadius: 10, padding: "8px 10px", overflowWrap: "anywhere" }}>{item.detail}</div>
          )}
          {item.kind === "workaround" && item.text && (
            <div data-testid="incident-said" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 5,
              overflowWrap: "anywhere" }}>the agent said: “{brief(item.text, 300)}”</div>
          )}
          {item.reason && (
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 5 }}>{item.kind === "failing"
              ? <>it failed with: {brief(item.reason, 200)}</> : <>why: {brief(refusalWords(item.reason), 200)}</>}
              {(() => {
                const meant = item.reason.split(/If you want it, run it yourself:\s*/)[1];
                const allow = item.reason.split(/if this repository needs it,?\s*|or allow skill scripts in this repository:\s*/)[1];
                if (/team's policy refuses it/.test(item.reason)) {
                  return <div style={{ color: C.dim }}>your team's policy refuses it —{" "}
                    <button onClick={() => navigate("policy")} style={{ background: "none", border: "none", padding: 0,
                      cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>Policy →</button></div>;
                }
                const hint = meant ? `if you meant it, run it yourself: ${meant}` : allow ? `to allow it here: ${allow}` : "";
                return hint ? <div style={{ color: C.dim }}>{hint}</div> : null;
              })()}
            </div>
          )}
        </div>
      )}
      {item.context_from && (
        <div data-testid="incident-context-from" style={{ fontFamily: SANS, fontSize: 12.5, color: C.dim,
          marginBottom: 6, overflowWrap: "anywhere" }}>
          the session's context is outside text since {when(item.context_from.ts)}:{" "}
          {toolWords(item.context_from.tool)} ({item.context_from.sources.join(", ")})
          {item.context_from.what ? ` — ${brief(item.context_from.what, 120)}` : ""}
        </div>
      )}
      {item.origin && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 10 }}>
          <span data-testid="incident-origin">{ORIGIN_WORDS[item.origin] ?? item.origin}</span>
        </div>
      )}
      <div className="flex items-center flex-wrap" style={{ gap: 12 }}>
        {/* at 390 the buttons wrap whole inside the card, never past its edge (QA-104) */}
        <span className="incident-actions flex gap-2 items-center flex-wrap" data-testid="incident-actions" style={{ minWidth: 0, maxWidth: "100%" }}>
          <StatusPick item={item} />
          {item.kind === "made_up" && (
            <button onClick={() => navigate(`catch/${encodeURIComponent(item.run_id)}`)} style={{ ...small, whiteSpace: "nowrap" }}>details</button>
          )}
          <button onClick={toStep}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", display: "flex",
                     alignItems: "center", gap: 5, color: C.steel, fontFamily: SANS, fontSize: 14, whiteSpace: "nowrap" }}>
            <Play size={12} /> {item.kind === "dangerous" ? "Where it came from" : "What it did"}
          </button>
        </span>
      </div>
      {item.kind === "refused" && <AllowExactly item={item} />}
      {(item.kind === "dangerous" || item.kind === "would_refuse") && <Mute item={item} />}
      </div>
    </div>
  );
}

/** The refusals, counted by cause: how many, and how many developers hit it —
 *  a rule too strict shows as many refusals across the team. */
function RefusalSummary({ items, developerOf, isSession, cause, setCause }: {
  items: IncidentItem[]; developerOf: (id: string) => string; isSession: (id: string) => boolean;
  cause: string; setCause: (c: string) => void;
}) {
  const refused = items.filter((i) => i.kind === "refused" && i.cause);
  if (refused.length < 2) return null;
  const by = new Map<string, { words: string; n: number; devs: Set<string>; people: boolean }>();
  for (const i of refused) {
    const g = by.get(i.cause!) ?? { words: i.cause_words || i.cause!, n: 0, devs: new Set<string>(), people: true };
    g.n += i.count;
    g.devs.add(developerOf(i.node_id));
    // a production agent is not a developer's session: it counts as an agent
    if (!isSession(i.node_id)) g.people = false;
    by.set(i.cause!, g);
  }
  const rows = [...by.entries()].sort((a, b) => b[1].n - a[1].n);
  return (
    <div data-testid="refusal-summary" className="flex gap-1.5 flex-wrap items-center mb-1"
      style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
      <span>refused, by cause:</span>
      {rows.map(([k, g]) => (
        <button key={k} data-testid={`refusal-cause-${k}`} onClick={() => setCause(cause === k ? "" : k)} style={chip(cause === k)}>
          {g.words} · {g.n} · {g.devs.size} {g.people
            ? (g.devs.size === 1 ? "developer" : "developers")
            : (g.devs.size === 1 ? "agent" : "agents")}
        </button>
      ))}
    </div>
  );
}

const fieldSmall: React.CSSProperties = {
  background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: MONO, fontSize: 13, padding: "3px 6px",
};

/** A refusal by one of the team's rules: let exactly this through, for the
 *  team (a path or a command — edit it to a glob), on the Policy. */
function AllowExactly({ item }: { item: IncidentItem }) {
  const canAdmin = useCanAdmin();
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules, enabled: canAdmin, retry: false });
  const kind: "path" | "command" | null = item.target?.path ? "path" : item.target?.command ? "command" : null;
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(kind ? item.target![kind]! : "");
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: async () => {
      await api.addCodingException({ rule: item.cause!, [kind!]: value.trim(), note });
      return { signed: await signAfterSave(canAdmin) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-rules"] }); },
    onSuccess: () => {
      void api.setIncidentStatus(item.id, "not_a_problem").then(() => qc.invalidateQueries({ queryKey: ["incidents"] }));
    },
  });
  const addOnce = useOneAtATime(add);
  const rule = rules.data?.catalog?.find((r) => r.id === item.cause && !r.fixed);
  if (!canAdmin) return null;
  if (item.origin === "web_page" && item.cause === "outside_text") {
    return (
      <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim, marginTop: 8 }}>
        if that page was documentation you trust, add its host to{" "}
        <button onClick={() => navigate("policy")} style={inlineLink}>trusted sources on Policy →</button>
      </div>
    );
  }
  if (!rule || !kind) return null;
  if (add.isSuccess) {
    return <div data-testid="allow-exactly-done" style={{ fontFamily: SANS, fontSize: 13, marginTop: 8,
                                                          color: add.data.signed ? C.green : C.amber }}>
      {add.data.signed ? SIGNED_WORDS : unsignedWords(canAdmin)}</div>;
  }
  return (
    <div style={{ marginTop: 8 }}>
      {!open ? (
        <button data-testid="allow-exactly" onClick={() => setOpen(true)} style={small}>
          allow exactly this for the team…
        </button>
      ) : (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
          <span style={{ color: C.dim }}>{rule.what}, except {kind}</span>
          <input data-testid="allow-exactly-value" value={value} onChange={(e) => setValue(e.target.value)}
            style={{ ...fieldSmall, flex: 1, minWidth: 200 }} />
          <input aria-label="why" value={note} onChange={(e) => setNote(e.target.value)} placeholder="why (optional)"
            style={{ ...fieldSmall, width: 140 }} />
          <button data-testid="allow-exactly-save" disabled={!value.trim() || add.isPending} onClick={() => addOnce()}
            style={{ ...small, border: `1px solid ${C.amber}`, color: C.amber }}>allow for the team</button>
          <button onClick={() => setOpen(false)} style={small}>cancel</button>
          <div style={{ width: "100%", color: C.dim, fontSize: 12 }}>
            * matches anything ({kind === "path" ? "tests/fixtures/*" : "pytest *"}); the rule keeps refusing everything else
            {rules.data && !rules.data.set ? " · this saves the team's policy" : ""}
          </div>
          {add.isError && <div style={{ width: "100%", color: C.red }}>{errorWords((add.error as Error).message)}</div>}
        </div>
      )}
    </div>
  );
}

/** "Not a problem — don't flag this again": this call (edit it to a glob)
 *  stops being an incident. */
function Mute({ item }: { item: IncidentItem }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(item.detail);
  const mute = useMutation({
    mutationFn: async () => {
      await api.muteIncident({ kind: item.kind, what: item.what, detail });
      await api.setIncidentStatus(item.id, "not_a_problem");
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["incidents"] }),
  });
  if (!item.detail) return null;
  return (
    <div style={{ marginTop: 8 }}>
      {!open ? (
        <button data-testid="incident-mute" onClick={() => setOpen(true)} style={small}>
          not a problem — don't flag this again…
        </button>
      ) : (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
          <span style={{ color: C.dim }}>stop flagging</span>
          <input data-testid="incident-mute-detail" value={detail} onChange={(e) => setDetail(e.target.value)}
            style={{ ...fieldSmall, flex: 1, minWidth: 200 }} />
          <button data-testid="incident-mute-save" disabled={!detail.replace(/[*\s]/g, "") || mute.isPending}
            onClick={() => mute.mutate()} style={small}>don't flag it again</button>
          <button onClick={() => setOpen(false)} style={small}>cancel</button>
          <div style={{ width: "100%", color: C.dim, fontSize: 12 }}>
            * matches anything (rm -rf build/*); it still runs and is still recorded — it just stops being an incident
          </div>
          {mute.isError && <div style={{ width: "100%", color: C.red }}>{errorWords((mute.error as Error).message)}</div>}
        </div>
      )}
    </div>
  );
}


/** The team's memory changed, and the sessions after did significantly worse. */
function MemoryWorse({ item }: { item: IncidentItem }) {
  const c = item.compare;
  const pct = (s: { sessions: number; bad: number }) => `${s.bad} of ${s.sessions}`;
  return (
    <div data-testid="incident-row" data-kind="memory_worse"
      style={{ background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${C.amber}`, borderRadius: 10, padding: 14 }}>
      <div className="flex items-center justify-between flex-wrap" style={{ gap: 8, marginBottom: 8 }}>
        <span className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 13, fontWeight: 700, color: C.amber }}>
          <AlertTriangle size={13} /> {item.what}
        </span>
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>{when(item.ts)}</span>
      </div>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.text, background: C.panel2, borderRadius: 4,
                    padding: "5px 8px", overflowWrap: "anywhere", marginBottom: 8 }}>{item.detail}</div>
      {c && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 10 }}>
          sessions that went wrong (first check failed, or said checks passed when they failed):
          before {pct(c.before)} · after {pct(c.after)}{c.p != null ? ` · p ${c.p < 0.001 ? "<0.001" : c.p.toPrecision(2)}` : ""}
        </div>
      )}
      <div className="flex items-center justify-end flex-wrap" style={{ gap: 8 }}>
        <StatusPick item={item} />
        <button onClick={() => navigate("memory")}
          style={{ ...small, border: `1px solid ${C.steel}`, color: C.steel }}>see the team memory →</button>
      </div>
    </div>
  );
}
