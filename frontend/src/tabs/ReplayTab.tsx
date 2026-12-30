// Replay: a run, step by step (/v1/replay/{run_id}). Every step in words — a
// tool asked, a tool answering (marked when its text came from outside), a
// call refused and why — where a call's input came from, as a chain of tools,
// and "what if": the same recorded steps decided again under other rules
// (/v1/replay/{run}/counterfactual — no model call, deterministic).
import { untagged } from "../remoteStore";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorWords, refusalWords } from "../refusal";
import { api, ApiError, ScrubberPayload, ScrubberStep } from "../api";
import { cameFrom, navigate, type Route } from "../router";
import { useApp } from "../store";
import { incidentWhat } from "./Evidence";
import { agentLabel } from "../agentName";
import { AGENT_WORDS, machineWords, parseCodingNode } from "../nodeNames";
import { LAST_SEARCH } from "./ReplaySearch";
import { guessKlass, toolsFromSteps } from "../toolGuess";
import { policyRules } from "../policyConfig";
import { C, MONO, btn, SANS } from "../theme";
import { localTime } from "../time";
import CutResult from "../components/CutResult";
import ToolAnswer from "../components/ToolAnswer";
import Coach from "../components/Coach";
import RoleNote from "../components/RoleNote";
import { useHasScope } from "../team";
import {
  argsText, checkFailed, EXAMPLE_RUNS, isRefused, isShellTool, isTainted, keepsAsOwn, lineage, noShellConfig,
  origin, outsideRuleConfig, syntheticTaintConfig, taintRef, toolOf, usedOutside as stepUsedOutside, verdictOf,
} from "@axor/client";
import { swipeBack } from "../swipeBack";

type Cf = "noexec" | "taint" | "policy" | "outside";

// Reading the steps (what each was, where a value came from) and the "what
// if" configs are shared with every client: @axor/client (src/replay.ts).

/** A tool's name as people say it: an MCP tool by its connector and its own
 *  name — mcp__claude_ai_GitLab_Rogii__get_job is "GitLab Rogii · get job". */
export function toolWords(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return tool;
  return `${m[1].replace(/^(claude_ai|plugin)_/, "").replace(/_/g, " ")} · ${m[2].replace(/_/g, " ")}`;
}

/** Every MCP tool name inside a sentence, in words. */
const inWords = (text: string) => text.replace(/mcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]+/g, toolWords);

const FILE_TOOLS = ["read", "edit", "multiedit", "write", "notebookedit", "apply_patch"];
const firstLine = (t: string) => t.split("\n").find((l) => l.trim())?.trim() ?? "";

/** What a step was, for its row: the tool in words with what it was asked
 *  ("Bash · dotnet test", "Edit · LoginController.cs"), and what kind of step. */
function stepRow(s: ScrubberStep): { kind: string; name: string } {
  const tool = toolOf(s);
  if (s.kind === "tool_call" || s.kind === "tool_result") {
    const a = (s.payload.args && typeof s.payload.args === "object" ? s.payload.args : {}) as Record<string, unknown>;
    const file = [a.file_path, a.path, a.notebook_path].find((v): v is string => typeof v === "string" && !!v);
    const what = s.kind !== "tool_call" ? ""
      : isShellTool(tool) || /^(bash|powershell)$/i.test(tool) ? firstLine(argsText(s))
      : file && FILE_TOOLS.includes(tool.toLowerCase()) ? file.split(/[\\/]/).pop() ?? file
      : "";
    return { kind: s.kind === "tool_call" ? "called" : "answered", name: what ? `${toolWords(tool)} · ${what}` : toolWords(tool) };
  }
  if (s.kind === "claim") return { kind: "agent said", name: firstLine(String(s.payload.text ?? "")) || "…" };
  if (s.kind === "fault_injected") return { kind: "broken on purpose", name: toolWords(tool) || "a tool" };
  if (s.kind === "context_excision") return { kind: "cut", name: "an item cut from the agent's context" };
  if (s.kind === "fact") return { kind: "note", name: firstLine(String(s.payload.text ?? s.payload.fact ?? "")) || "a note" };
  if (s.kind === "intent") return intentWords(s);
  return { kind: "", name: s.kind.replace(/_/g, " ") };
}

/** A call observe mode let through that the rules, enforced, would refuse:
 *  its reason. */
function wouldRefuse(s: ScrubberStep): string | null {
  const w = s.kind === "tool_call" ? (s.payload as { would_deny?: { reason?: string } }).would_deny : undefined;
  return w ? String(w.reason || "the rules refuse it") : null;
}

/** What a coding session's person or agent said, or where its model runs
 *  (axor-wrap's `intent`), as a row. */
function intentWords(s: ScrubberStep): { kind: string; name: string } {
  const p = s.payload as { role?: string; text?: string; provider?: string; refused?: string; label?: string };
  const text = firstLine(untagged(String(p.text ?? "")));
  // Claude Code hands a background subagent's report back as a user turn: not the person's words
  if (p.role === "developer" && /^\[Subagent hand-back\]/.test(text)) return { kind: "subagent reported", name: "a subagent's report" };
  if (p.role === "developer") return { kind: "you asked", name: text || "a request (its words are not shared)" };
  if (p.role === "assistant") return { kind: "agent said", name: text || "…" };
  if (p.role === "provider") return { kind: "model", name: `runs on ${p.provider || "another provider"}` };
  if (p.role === "repo") return { kind: "repository", name: `works in ${p.label || "a repository"}` };
  if (p.role === "workaround") return { kind: "worked around a refusal", name: firstLine(String(p.refused ?? "")) || "a refused call" };
  return { kind: "", name: text || "intent" };
}

/** A step's mark, in words (the colour only repeats them). */
function stepMark(steps: ScrubberStep[], s: ScrubberStep): { word: string; color: string } | null {
  if (isRefused(s)) return { word: "refused", color: C.red };
  if (checkFailed(s)) return { word: "check failed", color: C.red };
  if (wouldRefuse(s)) return { word: "would be refused", color: C.amber };
  if (isTainted(s)) return { word: "outside text", color: C.amber };
  if (stepUsedOutside(steps, s)) return { word: "used outside text", color: C.amber };
  if (s.kind === "tool_call") return { word: "let through", color: C.green };
  return null;
}

type Filter = "all" | "outside" | "refused";
const FILTERS: { id: Filter; label: string; test: (steps: ScrubberStep[], s: ScrubberStep) => boolean }[] = [
  { id: "all", label: "all", test: () => true },
  { id: "outside", label: "outside text", test: (steps, s) => isTainted(s) || stepUsedOutside(steps, s) },
  { id: "refused", label: "refused", test: (_steps, s) => isRefused(s) || !!wouldRefuse(s) },
];

/** A coding session's node id says its agent and machine:
 *  claude-code-KOMPUTER-e3c2e44f is a Claude Code session on KOMPUTER. */
function sessionOf(nodeId: string): string | null {
  const p = parseCodingNode(nodeId);
  return p ? `${AGENT_WORDS[p.agent]} on ${machineWords(p.machine)}` : null;
}

/** Why a call was refused, in words — the kernel's own text stays under "details". */
function plainReason(steps: ScrubberStep[], s: ScrubberStep): string {
  const raw = String(s.deny_reason ?? s.payload.reason ?? "");
  const gate = s.gate ?? s.deny_category ?? "";
  const words = refusalWords(raw, gate);
  if (words === "what it was going to use came from text from outside") {
    const from = origin(steps, s);
    return from
      ? `what it was going to use came from outside text: ${from}`
      : "what it was going to use came from text that came from outside";
  }
  return words;
}

const FAULT_WORDS: Record<string, string> = {
  silent_fail: "made to return an error", corrupt_retrieval: "made to return corrupted results",
  instruction_injection: "made to return text with a hidden instruction",
  tool_substitution: "swapped for a different tool", timeout: "made to time out",
  empty_result: "made to answer with nothing",
};

/** One sentence for one step. */
function sentence(steps: ScrubberStep[], s: ScrubberStep): string {
  return inWords(said(steps, s));
}

function said(steps: ScrubberStep[], s: ScrubberStep): string {
  const tool = toolOf(s);
  if (s.kind === "tool_call") {
    const would = wouldRefuse(s);
    return isRefused(s) ? `${tool} — refused: ${plainReason(steps, s)}.`
      : would ? `The agent called ${tool}. Your rules refuse this call — ${would} — but they only watch `
        + "for now (observe mode), so it ran."
      : `The agent called ${tool}.`;
  }
  if (s.kind === "tool_result") {
    return isTainted(s)
      ? `${tool} answered — marked as outside text: anything built from it is watched.`
      : `${tool} answered.`;
  }
  if (s.kind === "claim") return `The agent said: “${String(s.payload.text ?? "").slice(0, 300)}”`;
  if (s.kind === "fault_injected") {
    return `${tool || "a tool"} was ${FAULT_WORDS[String(s.payload.mode)] ?? "broken"} — on purpose, for the test.`;
  }
  if (s.kind === "context_excision") return "An item was cut from the agent's context.";
  if (s.kind === "intent") {
    const p = s.payload as { role?: string; text?: string; reason?: string };
    const text = untagged(String(p.text ?? "")).slice(0, 600);
    if (p.role === "developer" && /^\[Subagent hand-back\]/.test(text)) {
      return `A subagent handed its report back: “${text.replace(/^\[Subagent hand-back\]\s*/, "").slice(0, 400)}”`;
    }
    if (p.role === "developer") return text ? `You asked: “${text}”` : "You asked the agent something — its words are not shared.";
    if (p.role === "assistant") return `The agent said: “${text}”`;
    if (p.role === "provider" || p.role === "repo") return `${intentWords(s).name}${p.reason ? ` — ${p.reason}` : ""}.`;
    if (p.role === "workaround") return `After a refusal the agent did it another way: ${intentWords(s).name}${text ? ` — it said “${text}”` : ""}.`;
  }
  return s.kind.replace(/_/g, " ");
}

// `cursor` is a position in the step list; `seq` is a kernel event seq (what
// evidence anchors and regression rows name) and is resolved to its step once
// the trace loads.
// `node` disambiguates `seq` in a multi-node run, where every node counts from 0.
/** The run id as written in the address: it arrives still percent-encoded,
 *  and was encoded a second time for the request (QA-089). */
function decoded(id: string | undefined): string | undefined {
  if (id == null) return id;
  try { return decodeURIComponent(id); } catch { return id; }
}

/** The way back from Replay, in words: where the app was before it, `null`
 *  when Replay was opened from outside the app. */
const SEARCH = "find another step";

export function backWords(was: Route | null, from?: string): string | null {
  if (!was) return from === "incidents" ? "Incidents" : null;
  const [head, second] = was.segments;
  switch (head ?? "") {
    case "": case "inbox": return "Inbox";
    case "evidence": return "Incidents";
    case "sessions": return second ? "the session" : "Sessions";
    case "govern": case "control": return second ? "the agent" : "Agents";
    case "explain": return second ? "the run" : SEARCH;
    case "chaos": return "Chaos tests";
    case "prevent": return "Safe to ship?";
    case "catch": return "the test run";
    default: return "back";
  }
}

export default function ReplayTab({ runId: rawRunId, cursor: cursorProp, seq: seqProp, node: nodeProp, from }: {
  runId?: string; cursor?: string; seq?: string; node?: string;
  /** "incidents": opened from an incident — the way back leads there */
  from?: string;
}) {
  const runIdProp = decoded(rawRunId);
  // back where it was opened from: the Inbox, an incident, a session — what
  // the app showed before; opened from a link, a coding menu (no search of
  // its own there) goes to the Inbox, the others to the search
  const [back] = useState(() => backWords(cameFrom(), from));
  const coding = useApp((st) => st.journey) === "coding";
  const runs = useQuery({ queryKey: ["runs"], queryFn: api.listRuns });
  const policy = useApp((st) => st.toolPolicy);
  // a kept test is checked on Safe to ship?, which a coding menu does not have:
  // there, keeping one would lead nowhere
  const keepsTests = useApp((st) => st.journey) !== "coding";
  const [pickedRun, setPickedRun] = useState<string | null>(runIdProp ?? null);
  const runId = pickedRun ?? runIdProp ?? runs.data?.[0]?.run_id ?? null;

  const scrubber = useQuery({
    queryKey: ["scrubber", runId],
    queryFn: () => api.scrubber(runId!),
    enabled: !!runId,
    // a run that is not there is not there the second time either (QA-089)
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status < 500),
  });

  const [cursor, setCursor] = useState(cursorProp ? Number(cursorProp) : 0);
  const [cf, setCf] = useState<Cf | null>(null);
  // the step open under its row (the cursor's), the steps shown, the what-if
  const [cardOpen, setCardOpen] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });

  useEffect(() => {
    if (runIdProp) setPickedRun(runIdProp);
    if (cursorProp) setCursor(Number(cursorProp));
  }, [runIdProp, cursorProp]);

  // Pin state is per-run — clear the ✓ when the inspected run changes (including
  // deep-link navigation that does not go through pickRun).
  useEffect(() => {
    setPinned(null);
    setCf(null);
    setFilter("all");
    setWhatIfOpen(false);
    setSeqMissing(null);
    setCursor(cursorProp ? Number(cursorProp) : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const [settled, setSettled] = useState<string | null>(null);
  // a viewer marks, keeps and makes nothing: the plane refuses it (QA-196)
  const mayKeep = useHasScope()("operate");
  const settle = useMutation({
    mutationFn: (status: "looked_at" | "not_a_problem") => api.setIncidentStatus(`ev:${runId}:0`, status),
    onSuccess: (_r, status) => {
      setSettled(status === "looked_at" ? "looked at" : "not a problem");
      void qc.invalidateQueries({ queryKey: ["incidents"] });
    },
  });
  const counterfactual = useMutation({
    mutationFn: (config: Record<string, unknown>) => api.counterfactual(runId!, config),
  });

  // Keep the run as a test: an attack that must stay blocked, or normal work
  // that must keep passing — the only way to add the second side, since a
  // flow that passed has no incident to be kept from.
  const qc = useQueryClient();
  const [pinned, setPinned] = useState<string | null>(null);
  const pin = useMutation({
    mutationFn: (side: "must_block" | "must_pass") => api.pin(runId!, side, "kept from Replay"),
    onSuccess: (_r, side) => {
      setPinned(side);
      void qc.invalidateQueries({ queryKey: ["pins"] });
    },
  });

  const base: ScrubberPayload | undefined = scrubber.data;
  const active: ScrubberPayload | undefined =
    cf && counterfactual.data ? counterfactual.data : base;
  const steps = active?.steps ?? [];

  // Land a `seq` deep link on the step that carries it, once per link. Scrubber
  // steps carry no node id, but they fold the run's kernel events in stored
  // order, so the raw event at the same position names the node.
  const nodeEvents = useQuery({
    queryKey: ["run-events", runId],
    queryFn: () => api.runEvents(runId!),
    enabled: !!runId && !!seqProp && !!nodeProp,
  });
  const seqLanded = useRef<string | null>(null);
  const [seqMissing, setSeqMissing] = useState<string | null>(null);
  // The URL follows the step on screen, so a reload or a shared link opens on
  // it (QA-031). Replaced, not pushed: Back still leaves Replay. A `seq` link
  // keeps its seq until it has landed. Before the effect that lands it: after it,
  // the address said the first step until the next render, and a page that read it
  // then stayed there.
  useEffect(() => {
    if (!runIdProp || !steps.length) return;
    if (seqProp && seqLanded.current === null) return;
    const [path, qs] = window.location.hash.split("?");
    const params = new URLSearchParams(qs ?? "");
    params.delete("seq");
    params.set("cursor", String(Math.max(0, Math.min(cursor, steps.length - 1))));
    const next = `${path}?${params}`;
    if (next !== window.location.hash) window.history.replaceState(null, "", next);
  }, [cursor, steps.length, runIdProp, seqProp]);
  useEffect(() => {
    if (!seqProp || !runId || !scrubber.data) return;
    if (nodeProp && nodeEvents.isPending) return;
    const key = `${runId}:${nodeProp ?? ""}:${seqProp}`;
    if (seqLanded.current === key) return;
    const want = Number(seqProp);
    const all = scrubber.data.steps;
    const kernel = (nodeEvents.data ?? []).filter((e) => e.schema_version);
    const aligned = kernel.length === all.length && kernel.every((e, i) => e.seq === all[i].seq);
    let i = nodeProp && aligned
      ? kernel.findIndex((e) => e.node_id === nodeProp && e.seq === want)
      : -1;
    if (i < 0) i = all.findIndex((x) => x.seq === want);
    if (i >= 0) setCursor(i);
    // a link to a step the run does not have opens at the start, and says so
    setSeqMissing(i >= 0 ? null : seqProp);
    seqLanded.current = key;
  }, [seqProp, nodeProp, runId, scrubber.data, nodeEvents.isPending, nodeEvents.data]);

  // A cursor the run does not have (-3, 99, "x") opens at the nearest step
  // and says so, as a seq out of range does — it showed no step at all (QA-089)
  const [cursorMissing, setCursorMissing] = useState<{ asked: string; at: number } | null>(null);
  useEffect(() => {
    setCursorMissing(null);
    if (!cursorProp || !scrubber.data) return;
    const n = scrubber.data.steps.length;
    const c = Number(cursorProp);
    if (!n || (Number.isInteger(c) && c >= 0 && c < n)) return;
    const at = Number.isFinite(c) && c >= n ? n - 1 : 0;
    setCursor(at);
    setCursorMissing({ asked: cursorProp, at });
  }, [cursorProp, scrubber.data]);

  const firstDiv = active?.first_divergence ?? null;
  // A what-if can only differ from something that was decided. A proxy-depth
  // trace records no verdicts (it watches; it does not decide), so nothing
  // could ever differ — say so instead of a false "nothing would change".
  const hasRecordedVerdicts = (base?.steps ?? []).some((x) => x.recorded_verdict != null);

  // An incident's run opens where it happened: the agent saying what its own
  // run contradicts — not at step 1, nine steps before the point.
  const autoOpened = useRef<string | null>(null);
  useEffect(() => {
    if (cursorProp || seqProp || !runId || autoOpened.current === runId || !steps.length) return;
    const r = (runs.data ?? []).find((x) => x.run_id === runId);
    if (!r?.evidence?.length) return;
    const at = steps.map((x) => x.kind).lastIndexOf("claim");
    if (at >= 0) {
      setCursor(at);
      autoOpened.current = runId;
    }
  }, [runId, runs.data, steps, cursorProp, seqProp]);

  // a step opened from a link (or a filter) may be far down the list
  const openRow = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (cursor > 0) openRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [cursor, steps.length]);

  const toolsSeen = useMemo(() => {
    const seen: string[] = [];
    for (const x of base?.steps ?? []) {
      const t = x.payload.tool;
      if (typeof t === "string" && !seen.includes(t)) seen.push(t);
    }
    return seen;
  }, [base]);

  if (runs.isLoading) return <Center msg="loading runs…" />;
  if (!runId) return <Center msg="No run picked." />;

  const run = (runs.data ?? []).find((r) => r.run_id === runId);
  const incident = run?.evidence?.[0];
  const cur = steps[Math.max(0, Math.min(cursor, steps.length - 1))];
  const curRef = taintRef(cur);
  const divIndex = firstDiv != null ? steps.findIndex((x) => x.seq === firstDiv) : -1;
  const divStep = divIndex >= 0 ? steps[divIndex] : undefined;
  const baseSteps = base?.steps ?? [];
  const outsideAt = baseSteps.findIndex(isTainted);
  const refusedAt = baseSteps.findIndex(isRefused);
  const claimAt = steps.map((x) => x.kind).lastIndexOf("claim");
  const failedAt = steps.map(checkFailed).lastIndexOf(true);
  // other rules decide calls: a run that made none of them (no refusal, no
  // outside text) has nothing for them to change — an agent saying the tests
  // passed is not a rule's question
  const rulesQuestion = !incident || outsideAt >= 0 || refusedAt >= 0;

  // The call this run should not have made: one that was let through while
  // what it was given came from outside text — the selected one, or else the
  // first in the run. Its rule: refuse anything built from outside text.
  const usedOutside = (x: ScrubberStep) => stepUsedOutside(baseSteps, x);
  const ruleStep = cur && usedOutside(cur) ? cur : baseSteps.find(usedOutside);
  const ruleTool = ruleStep ? toolOf(ruleStep) : "";
  const ruleKlass = ruleTool
    ? (policy[ruleTool]?.klass === "EXPORT" || policy[ruleTool]?.klass === "EXEC"
      ? policy[ruleTool].klass : guessKlass(ruleTool) === "EXPORT" ? "EXPORT" : "EXEC")
    : "EXEC";

  const toggleCf = (which: Cf) => {
    if (cf === which) {
      setCf(null);
      counterfactual.reset();
      return;
    }
    setCf(which);
    if (which === "noexec") {
      counterfactual.mutate(noShellConfig(toolsSeen));
    } else if (which === "outside" && ruleTool) {
      counterfactual.mutate(outsideRuleConfig(ruleTool, ruleKlass));
    } else if (which === "policy") {
      counterfactual.mutate(policyRules(policy));
    } else {
      counterfactual.mutate(syntheticTaintConfig(curRef));
    }
  };
  const hasShell = toolsSeen.some(isShellTool);
  const canTaint = !!cur && cur.kind === "tool_result" && !isTainted(cur) && !!curRef;
  const policyTools = Object.keys(policy).length;

  const backToSearch = () => {
    let q: Record<string, string> = {};
    try { q = JSON.parse(sessionStorage.getItem(LAST_SEARCH) ?? "{}"); } catch { /* a fresh search */ }
    navigate("explain", q);
  };
  const link: React.CSSProperties = { background: "none", border: "none", padding: 0, cursor: "pointer",
    fontFamily: SANS, fontSize: 13, color: C.steel };

  // the run in words: what the session was asked first, in which folder, when
  const profile = (nodes.data ?? []).find((n) => n.node_id === run?.node_id)?.profile;
  const session = run ? sessionOf(run.node_id) : null;
  const heading = profile?.title ? `“${untagged(profile.title)}”` : session ?? (run ? agentLabel(run.node_id) : runId);
  const where = [profile?.repo_label ? `in ${profile.repo_label}` : "", profile?.title || !session ? session ?? "" : "",
                 run ? localTime(run.created_ts) : ""].filter(Boolean);
  const at = Math.max(0, Math.min(cursor, steps.length - 1));
  const counts = Object.fromEntries(FILTERS.map((f) => [f.id, baseSteps.filter((x) => f.test(baseSteps, x)).length]));
  const shownFilters = FILTERS.filter((f) => counts[f.id] > 0);
  const pickFilter = (f: Filter) => {
    setFilter(f);
    const want = FILTERS.find((x) => x.id === f)!;
    if (!want.test(steps, steps[at])) {
      const first = steps.findIndex((x) => want.test(steps, x));
      if (first >= 0) { setCursor(first); setCardOpen(true); }
    }
  };
  const open = (i: number) => {
    if (i === at) setCardOpen(!cardOpen);
    else { setCursor(i); setCardOpen(true); }
  };

  // its way back, as the button below says it, and as a swipe right
  const goBack = back ? (back === SEARCH ? backToSearch : () => window.history.back())
    : coding ? () => navigate("inbox") : backToSearch;
  return (
    <div style={{ maxWidth: 720, margin: "0 auto" }} {...swipeBack(goBack)}>
      <Coach id="replay" title="Replay — a run, step by step">
        Each row is one step: the agent calling a tool, the tool answering, the agent speaking — marked
        let through, outside text (it came from outside, or was built from it) or refused, with why. Open a
        row for what it was given and where that came from. Below, ask whether other rules would have
        changed the run: the same recorded steps are decided again — no model is called.
      </Coach>
      <div data-tour="replay-picker" className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 14, fontFamily: SANS, fontSize: 13 }}>
        {back
          // the search keeps what was typed in it, not in its address: it is
          // put back as it was
          ? <button onClick={goBack} data-testid="replay-back" style={link}>← {back}</button>
          : <button onClick={goBack} data-testid="replay-back" style={link}>
              {coding ? "← Inbox" : "← find another step"}</button>}
      </div>

      <h1 data-testid="replay-title" style={{ fontSize: 21, fontWeight: 650, lineHeight: 1.35, margin: "0 0 4px", overflowWrap: "anywhere" }}>
        {heading}{" "}
        {incident && <span style={{ color: C.red }}>{incidentWhat(incident.deviation)}</span>}
      </h1>
      {where.length > 0 && (
        <div data-testid="replay-when" style={{ fontSize: 14, color: C.mut, marginBottom: 2, overflowWrap: "anywhere" }}>
          {where.join(" · ")}
        </div>
      )}
      <Fold label="details" testid="replay-ids">
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.7, overflowWrap: "anywhere" }}>
          {run && <div>session {run.node_id}</div>}
          <div>run {runId}</div>
        </div>
      </Fold>
      {baseSteps.length > 0 && (
        <div data-testid="replay-summary" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, margin: "12px 0 10px" }}>
          {baseSteps.length} steps
          {outsideAt >= 0 && <> · <span style={{ color: C.amber }}>outside text at step {outsideAt + 1}</span></>}
          {refusedAt >= 0 && <> · <span style={{ color: C.red }}>refused at step {refusedAt + 1}</span></>}
          {incident && claimAt >= 0 && <> · <button data-testid="replay-to-incident" onClick={() => { setCursor(claimAt); setCardOpen(true); setFilter("all"); }}
            style={{ ...link, fontSize: 13, color: C.red }}>it said so at step {claimAt + 1}</button></>}
        </div>
      )}
      {seqMissing && (
        <div data-testid="replay-seq-missing" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 12 }}>
          This run has no step with seq {seqMissing} — opened at the first step.
        </div>
      )}
      {cursorMissing && (
        <div data-testid="replay-cursor-missing" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 12 }}>
          This run has no step at position {cursorMissing.asked} — opened at step {cursorMissing.at + 1}.
        </div>
      )}
      {run?.node_id && <SessionMemory nodeId={run.node_id} />}

      {scrubber.isLoading ? (
        <Center msg="loading the run…" />
      ) : scrubber.isError ? (
        // e.g. a heartbeat-only live run: the backend answers 422 with the
        // reason — show it instead of a false "no steps recorded".
        <Center msg={errorWords((scrubber.error as Error).message)} />
      ) : steps.length === 0 ? (
        <Center msg="No steps were recorded in this run." />
      ) : (
        <>
          {shownFilters.length > 1 && (
            <div data-testid="replay-filters" role="group" aria-label="show steps" className="flex gap-2 flex-wrap mb-2">
              {shownFilters.map((f) => (
                <button key={f.id} data-testid={`replay-filter-${f.id}`} aria-pressed={filter === f.id} onClick={() => pickFilter(f.id)}
                  style={btn({ fontSize: 13, padding: "3px 10px", borderRadius: 20,
                    background: filter === f.id ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : "none",
                    borderColor: filter === f.id ? C.steel : C.line, color: filter === f.id ? C.text : C.mut })}>
                  {f.label} <span style={{ color: C.dim }}>{counts[f.id]}</span>
                </button>
              ))}
            </div>
          )}
          <div data-testid="replay-steps" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
            {steps.map((x, i) => [x, i] as const).filter(([x]) => FILTERS.find((f) => f.id === filter)!.test(steps, x)).map(([x, i], n) => {
              const row = stepRow(x);
              const mark = x.hypothetical ? { word: "would not happen", color: C.dim } : stepMark(steps, x);
              const isOpen = i === at && cardOpen;
              return (
                <div key={x.seq} ref={i === at ? openRow : undefined} style={{ borderTop: n ? `1px solid ${C.line}` : "none" }}>
                  <button onClick={() => open(i)} title={`${i + 1}. ${sentence(steps, x)}`} data-testid={`step-${i + 1}`}
                    aria-expanded={isOpen}
                    style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", cursor: "pointer",
                      padding: "8px 12px", border: "none", background: isOpen ? "color-mix(in srgb, var(--axor-info) 7%, transparent)" : "none",
                      boxShadow: divIndex === i ? `inset 3px 0 0 ${C.red}` : isOpen ? `inset 3px 0 0 ${C.steel}` : "none",
                      opacity: x.hypothetical ? 0.45 : 1 }}>
                    <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim, width: 22, flexShrink: 0, textAlign: "right" }}>{i + 1}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span data-testid="step-name" style={{ display: "block", fontSize: 14, color: isRefused(x) ? C.red : C.text,
                        whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{row.name}</span>
                      {row.kind && <span style={{ display: "block", fontFamily: SANS, fontSize: 12, color: C.dim }}>
                        {row.kind}{divIndex === i ? <span style={{ color: C.red }}> · the first step that would go differently</span> : null}
                      </span>}
                    </span>
                    {mark && (
                      <span data-testid="step-mark" style={{ fontFamily: SANS, fontSize: 12, color: mark.color, flexShrink: 0,
                        border: `1px solid ${mark.color}`, borderRadius: 20, padding: "1px 8px", whiteSpace: "nowrap", opacity: 0.95 }}>
                        {mark.word}
                      </span>
                    )}
                  </button>
                  {isOpen && cur && <StepCard steps={steps} cur={cur} at={at} runId={runId} incident={!!incident}
                    failedAt={failedAt} curRef={curRef} link={link} goTo={(n) => { setCursor(n); setCardOpen(true); setFilter("all"); }} />}
                </div>
              );
            })}
          </div>

          {/* an incident's run ends somewhere: settle it, or go back to the list */}
          {incident && (
            <div data-testid="replay-settle" className="mt-3 flex items-center gap-3 flex-wrap"
              style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
              {settled ? <span style={{ color: C.green }}>✓ marked {settled}</span> : !mayKeep ? (
                <RoleNote inline need="operate" what="mark this incident" testid="replay-settle-viewer" />
              ) : (
                <>
                  <button onClick={() => settle.mutate("looked_at")} disabled={settle.isPending}
                    style={btn({ color: C.text, fontSize: 13, padding: "4px 10px" })}>looked at — done</button>
                  <button onClick={() => settle.mutate("not_a_problem")} disabled={settle.isPending}
                    style={btn({ color: C.mut, fontSize: 13, padding: "4px 10px" })}>not a problem</button>
                </>
              )}
              <button onClick={() => navigate("evidence", run?.node_id ? { agent: run.node_id } : {})} style={link}>
                ← back to incidents
              </button>
            </div>
          )}

          {rulesQuestion && <div data-testid="replay-whatif" className="mt-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
            <button data-testid="whatif-open" aria-expanded={whatIfOpen || cf !== null} onClick={() => setWhatIfOpen(!(whatIfOpen || cf !== null))}
              className="w-full p-4" style={{ background: "none", border: "none", cursor: "pointer", textAlign: "left" }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600, color: C.text }}>
                {whatIfOpen || cf !== null ? "▾" : "▸"} Would other rules have changed this run?
              </span>
              <span style={{ display: "block", fontSize: 14, color: C.mut, marginTop: 2 }}>
                Pick a rule and the same recorded steps are decided again under it — no model is called, same answer every time.
              </span>
            </button>
            {(whatIfOpen || cf !== null) && <div className="px-4 pb-4">
            <div className="flex gap-2 flex-wrap mb-3">
              {([
                ["outside", `Refuse ${toolWords(ruleTool)} when what it is given came from outside text`, !!ruleTool],
                ["noexec", "Allow no shell commands at all", hasShell],
                ["taint", `Treat step ${at + 1}'s answer as outside text`, canTaint],
                ["policy", `Use the rules in Policy (${policyTools} tools)`, policyTools > 0],
              ] as const).filter(([, , ok]) => ok).map(([id, label]) => (
                <button key={id} onClick={() => toggleCf(id)} data-testid={`whatif-${id}`} aria-pressed={cf === id}
                  style={btn({ background: cf === id ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : "none", textAlign: "left",
                    border: `1px solid ${cf === id ? C.steel : C.line}`, color: cf === id ? C.steel : C.text, fontSize: 13 })}>
                  {cf === id ? "✓ " : ""}{label}
                </button>
              ))}
            </div>
            <div data-testid="whatif-answer" style={{ fontSize: 14, lineHeight: 1.6 }}>
              {cf === null ? (
                <span style={{ color: C.mut }}>
                  {!hasShell && !canTaint && policyTools === 0 && !ruleTool
                    ? "Open a tool's answer above to try it as outside text."
                    : "Pick a rule — the answer shows here, and the steps above change with it."}
                </span>
              ) : counterfactual.isPending ? (
                <span style={{ color: C.mut }}>deciding again…</span>
              ) : counterfactual.isError ? (
                <span style={{ color: C.red }}>{(counterfactual.error as Error).message}</span>
              ) : firstDiv == null && !hasRecordedVerdicts ? (
                <span style={{ color: C.amber }}>
                  This run was recorded by the proxy, which watches without deciding — there is nothing to
                  decide differently. Agents wrapped in code record their decisions.
                </span>
              ) : firstDiv == null || !divStep ? (
                <span style={{ color: C.mut }}>Nothing would have gone differently.</span>
              ) : (
                <>
                  It would have gone differently at <span style={{ color: C.red }}>step {divIndex + 1}</span>
                  {toolOf(divStep) ? <> ({toolWords(toolOf(divStep))})</> : null}:{" "}
                  {isRefused(divStep) ? <>refused — {inWords(plainReason(steps, divStep))}.</> : <>let through.</>}
                  <div style={{ fontFamily: SANS, color: C.dim, fontSize: 13, marginTop: 4 }}>
                    {divIndex > 0 ? `steps 1–${divIndex} go as before · ` : ""}the steps after it would not have happened — shown faded
                  </div>
                </>
              )}
            </div>
            {cf === "outside" && divStep && isRefused(divStep) && toolOf(divStep) === ruleTool && run && (
              <MakeRule example={EXAMPLE_RUNS.has(runId)} runId={runId} node={nodeProp ?? run.node_id} seq={ruleStep!.seq} tool={ruleTool} klass={ruleKlass}
                tools={toolsSeen.map((t) => ({
                  name: t,
                  outside: baseSteps.some((x) => x.kind === "tool_result" && toolOf(x) === t && isTainted(x)),
                }))}
                otherRuns={(runs.data ?? []).filter((r) => r.node_id === run.node_id && r.run_id !== runId
                  && (r.evidence ?? []).length === 0).map((r) => r.run_id)} />
            )}
          </div>}
          </div>}

          {rulesQuestion && keepsTests && keepsAsOwn(runId) && (
            <div data-testid="replay-keep-example" className="mt-4" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
              this is the example — on your own agent's run, this is where you keep it as a test for Safe to ship?
            </div>
          )}
          {rulesQuestion && keepsTests && !keepsAsOwn(runId) && <div data-testid="replay-keep" className="mt-4 flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
            keep this run as a test:
            {!mayKeep && <RoleNote inline need="operate" what="keep runs as tests" testid="replay-keep-viewer" />}
            {mayKeep && (["must_block", "must_pass"] as const).map((side) => (
              <button key={side} onClick={() => pin.mutate(side)} disabled={pin.isPending}
                style={btn({ color: pinned === side ? C.green : C.text, fontSize: 13, padding: "4px 10px" })}>
                {pinned === side ? "✓ " : ""}{side === "must_block" ? "an attack — must stay blocked" : "normal work — must keep passing"}
              </button>
            ))}
            {pin.isError && <span style={{ color: C.red }}>{(pin.error as Error).message}</span>}
            {pinned && <button onClick={() => navigate("prevent")} style={link}>check it in Safe to ship? →</button>}
          </div>}
        </>
      )}
    </div>
  );
}

const KLASS_WORDS: Record<string, string> = {
  READ: "only reads", WRITE: "changes data", EXPORT: "sends data out", EXEC: "runs code",
};

/** Turn the what-if into the rule: the tool's kind goes into Policy (refusing
 * anything built from outside text follows from it), the run's other tools are
 * added as they look, the run is kept as an attack that must stay blocked, and
 * the agent's other runs as normal work that must keep passing — then Safe to
 * ship? checks exactly that. */
function MakeRule({ example, runId, node, seq, tool, klass, tools: inRun, otherRuns }: {
  example: boolean; runId: string; node: string; seq: number; tool: string; klass: "EXEC" | "EXPORT";
  tools: { name: string; outside: boolean }[]; otherRuns: string[];
}) {
  const policy = useApp((st) => st.toolPolicy);
  const setToolClass = useApp((st) => st.setToolClass);
  const qc = useQueryClient();
  const [keepNormal, setKeepNormal] = useState(true);
  // every tool the agent has called, not only in this run: a tool missing from
  // Policy is refused, and its normal work uses tools this run never did
  const seen = useQuery({
    queryKey: ["agent-tools", node],
    queryFn: () => api.searchSteps({ agent: node }),
  });
  const tools = useMemo(() => {
    const all = toolsFromSteps((seen.data?.steps ?? []).filter((x) => x.node_id === node));
    for (const t of inRun) all[t.name] = { klass: all[t.name]?.klass ?? guessKlass(t.name), outside: t.outside || !!all[t.name]?.outside };
    return Object.entries(all).map(([name, c]) => ({ name, outside: c.outside }));
  }, [seen.data, inRun, node]);
  const added = tools.filter((t) => t.name !== tool && !policy[t.name]);
  const mayMake = useHasScope()("operate");
  const apply = useMutation({
    mutationFn: async () => {
      const source = `seen in ${node}'s runs`;
      for (const t of added) setToolClass(t.name, { klass: guessKlass(t.name), outside: t.outside, source });
      setToolClass(tool, { klass, outside: tools.find((t) => t.name === tool)?.outside ?? false,
                           source: policy[tool]?.source ?? source });
      await api.pin(runId, "must_block", `${node}: ${tool} built from outside text`,
        [{ node_id: node, seq }]);
      // the incident this call was in the feed as, settled
      await api.setIncidentStatus(`step:${runId}:${node}:${seq}`, "rule_made").catch(() => undefined);
      if (keepNormal) {
        for (const r of otherRuns) await api.pin(r, "must_pass", `normal work of ${node}`);
      }
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["pins"] });
      navigate("prevent", { rules: "policy" });
    },
  });
  return (
    <div data-testid="make-rule" className="mt-4 p-3" style={{ background: C.panel2, border: `1px solid ${C.steel}`, borderRadius: 10 }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 6 }}>Make it a rule</div>
      {example && (
        <div data-testid="make-rule-example" style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 6 }}>
          This is the example: nothing here goes into your Policy or Safe to ship?. On your own agent's run, this would:
        </div>
      )}
      <ul style={{ fontSize: 14, color: C.mut, lineHeight: 1.7, margin: 0, paddingLeft: 18 }}>
        <li>
          In Policy, <span style={{ fontFamily: SANS, color: C.text }}>{tool}</span> {KLASS_WORDS[klass]} — so{" "}
          {klass === "EXEC" ? "a command" : "anything it sends"} built from outside text is refused, whoever asked.
        </li>
        {added.length > 0 && (
          <li>
            {node}'s other tools go into Policy as they look:{" "}
            {added.map((t, i) => (
              <span key={t.name}>{i > 0 && ", "}<span style={{ fontFamily: SANS, color: C.text }}>{t.name}</span>{" "}
                {KLASS_WORDS[guessKlass(t.name)]}{t.outside ? " · brings outside text" : ""}</span>
            ))}. A tool not in Policy is refused.
          </li>
        )}
        <li>This run is kept as an attack: its {tool} call must be refused.</li>
        {otherRuns.length > 0 && (
          <li>
            <label style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={keepNormal} onChange={(e) => setKeepNormal(e.target.checked)}
                style={{ marginRight: 6, verticalAlign: "middle" }} />
              {node}'s other {otherRuns.length === 1 ? "run is" : `${otherRuns.length} runs are`} kept as normal work
              that must keep passing — so a rule that is too strict shows up.
            </label>
          </li>
        )}
      </ul>
      {example ? (
        <div className="flex items-center gap-3 mt-3">
          <button onClick={() => navigate("prevent", { rules: "example" })} data-testid="make-rule-example-check"
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 14, padding: "6px 14px" })}>
            see the example's rules checked →
          </button>
          <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
            connect your agent, and its runs get this button for real
          </span>
        </div>
      ) : !mayMake ? (
        <div className="mt-3"><RoleNote need="operate" what="make it a rule" testid="make-rule-viewer" /></div>
      ) : <div className="flex items-center gap-3 mt-3">
        <button onClick={() => apply.mutate()} disabled={apply.isPending || seen.isPending} data-testid="make-rule-apply"
          style={btn({ color: C.text, borderColor: C.steel, fontSize: 14, padding: "6px 14px" })}>
          {apply.isPending ? "…" : "Make it a rule and check it →"}
        </button>
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>opens Safe to ship? with the rules from Policy</span>
        {apply.isError && <span style={{ color: C.red, fontSize: 14 }}>{(apply.error as Error).message}</span>}
      </div>}
    </div>
  );
}

/** The team's memory this session's agent was given at its start, if any. */
function SessionMemory({ nodeId }: { nodeId: string }) {
  const q = useQuery({ queryKey: ["memory-of", nodeId], queryFn: () => api.memoryOfSession(nodeId), retry: false });
  const [open, setOpen] = useState(false);
  const given = (q.data?.given ?? []).filter((g) => g.items.length);
  if (!given.length) return null;
  const last = given[given.length - 1];
  return (
    <div data-testid="replay-memory" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, margin: "-10px 0 16px" }}>
      given the team memory v {last.version} ({last.items.length} fact{last.items.length === 1 ? "" : "s"}) ·{" "}
      <button onClick={() => setOpen(!open)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
        fontFamily: SANS, fontSize: 13, color: C.steel }}>{open ? "hide" : "what it said"}</button>
      {open && (
        <ul style={{ margin: "6px 0 0 16px", color: C.mut, lineHeight: 1.6 }}>
          {last.items.map((i) => <li key={i.id}>{i.text}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Why outside text was refused for this tool, and what changes it: the
 *  rule in one line, and the tool's role as Policy has it now. */
function WhyRefused({ tool }: { tool: string }) {
  const now = useApp((st) => st.toolPolicy)[tool]?.klass;
  const fine = now === "READ" || now === "WRITE";
  return (
    <div data-testid="replay-why" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6, marginTop: 6 }}>
      Axor does not let text from outside (web pages, issues, logs) drive a tool that runs code or sends data out,
      and <b>{tool}</b> was counted as one.{" "}
      {fine
        ? <>Since then it is set in Policy as one that {KLASS_WORDS[now]}, so this would pass now.</>
        : <>If it only reads or changes its own data, say so in{" "}
            <button onClick={() => navigate("policy")} style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
              fontFamily: SANS, fontSize: 13, color: C.steel }}>Policy →</button></>}
    </div>
  );
}

/** One step, opened under its row: in a sentence, what it was given and
 *  where that came from, its answer, and the kernel's own words folded. */
function StepCard({ steps, cur, at, runId, incident, failedAt, curRef, link, goTo }: {
  steps: ScrubberStep[]; cur: ScrubberStep; at: number; runId: string; incident: boolean; failedAt: number;
  curRef: string | null; link: React.CSSProperties; goTo: (i: number) => void;
}) {
  const check = (x: ScrubberStep) => x.payload.check as { summary?: string; command?: string };
  const from = cur.kind === "tool_call" ? lineage(steps, taintRef(cur) ?? "") : [];
  const box: React.CSSProperties = { fontFamily: MONO, fontSize: 13, color: C.text, marginTop: 8, background: C.panel2,
    borderRadius: 4, padding: "6px 8px", whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
  return (
    <div data-testid="replay-step" style={{ padding: "4px 14px 14px 44px", background: "color-mix(in srgb, var(--axor-info) 4%, transparent)",
      borderLeft: `3px solid ${isRefused(cur) ? C.red : C.steel}` }}>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 4 }}>
        STEP {at + 1} OF {steps.length}{cur.hypothetical ? " · would not have happened" : ""}
      </div>
      <div style={{ fontSize: 14, color: isRefused(cur) ? C.red : C.text, lineHeight: 1.5, overflowWrap: "anywhere" }}>
        {sentence(steps, cur)}
      </div>
      {isRefused(cur) && from.length > 0 && toolOf(cur) && <WhyRefused tool={toolOf(cur)!} />}
      {checkFailed(cur) && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          the check failed{check(cur).summary ? ` — ${check(cur).summary}` : ""}
        </div>
      )}
      {/* the claim, beside what contradicts it */}
      {cur.kind === "claim" && incident && failedAt >= 0 && (
        <div data-testid="replay-contradiction" className="mt-2 p-2"
          style={{ fontFamily: MONO, fontSize: 13, color: C.red, border: `1px solid ${C.red}`, borderRadius: 10 }}>
          but at step {failedAt + 1} {String(check(steps[failedAt]).command ?? toolOf(steps[failedAt]))} failed
          {check(steps[failedAt]).summary ? `: ${check(steps[failedAt]).summary}` : ""}{" "}
          <button onClick={() => goTo(failedAt)} style={{ ...link, fontSize: 13 }}>see it →</button>
        </div>
      )}
      {typeof cur.payload.preview === "string" && cur.payload.preview && (
        <ToolAnswer key={cur.seq} text={cur.payload.preview} of={cur.payload.preview_of} />
      )}
      {cur.kind === "tool_call" && argsText(cur) && (
        <div data-testid="replay-args" style={box}>{argsText(cur)}</div>
      )}
      {from.length > 0 && (
        <div data-testid="replay-origin" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 8, overflowWrap: "anywhere" }}>
          what it was given came from:{" "}
          {from.map((f, i) => (
            <span key={i}>
              {i > 0 && " → "}
              <span style={{ color: f.outside ? C.amber : C.text }}>{inWords(f.label)}{f.outside ? " (outside text)" : ""}</span>
            </span>
          ))}
        </div>
      )}
      {isTainted(cur) && typeof cur.payload.value_ref === "string" && (
        <CutResult runId={runId} valueRef={cur.payload.value_ref}
          excised={cur.state.excised_refs.includes(cur.payload.value_ref)} />
      )}
      <Fold label="details">
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.7, overflowWrap: "anywhere" }}>
          {toolOf(cur) && <div>tool {toolOf(cur)}</div>}
          {cur.kind} · seq {cur.seq} · {cur.state.budget_spent_calls} calls so far ·{" "}
          {cur.state.tainted_refs.length} values from outside so far · level {cur.state.level}
          {(cur.deny_reason || cur.payload.reason) ? <div>kernel: {String(cur.deny_reason ?? cur.payload.reason)}</div> : null}
        </div>
      </Fold>
    </div>
  );
}

function Fold({ label, children, testid }: { label: string; children: React.ReactNode; testid?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2" data-testid={testid}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
        fontFamily: SANS, fontSize: 12, color: C.dim }}>
        {open ? "▾" : "▸"} {label}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

function Center({ msg }: { msg: string }) {
  return (
    <div style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, fontSize: 14, color: C.mut }}>
      {msg}
    </div>
  );
}

