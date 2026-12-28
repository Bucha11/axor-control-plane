// What a swarm works on (plan PG10): the work's own page, made for a phone.
//
// One question first: what is happening now, and does it need me. Then the
// parts, each with where it is and why it went back. What only explains
// (the branch, the version, who reviewed) is folded.
//
// It comes from the plane (routers/programs_api), as the owner's laptop
// reported it over the program its owner signed. The page signs nothing;
// Stop needs no signature (running again is a new Start, signed).
// #/govern/program/<id>.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api, type ProgramRow, type ProgramView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { Composed } from "../components/Lanes";
import { LeadTree } from "../components/LeadTree";
import { RouteLive } from "../components/RouteLive";
import { ResetName } from "../components/ResetName";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";

const LIVE_MS = 5000;
const CHECKING_S = 600;   // the last checks may take minutes; after this, offer them again
const QUIET_S = 90;       // the laptop reports every few seconds

/** The gate's word against what the agent, asked after its work, believed. */
const DRIFT: Record<string, string> = {
  belief_gap: "The agent thought it was done; the check says no.",
  context_lag: "It passes, though the agent did not know it.",
  off_course: "The agent lost track of its task; a next attempt starts clean.",
};

const short = (sha: string | null | undefined) => sha ? sha.slice(0, 10) : "—";

/** A name for the work: its first line, or the first words of a long one. */
export function titleOf(feature: string): string {
  // an issue's title is outside text: axor-wrap's factory keeps it inside its markers
  const issue = feature.startsWith("GitHub issue ") && /\nTitle: (.+)/.exec(feature)?.[1];
  if (issue) return issue.length > 70 ? `${issue.slice(0, 69).trimEnd()}…` : issue;
  const line = feature.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (line.length <= 70) return line;
  const cut = line.slice(0, 70);
  return `${cut.slice(0, Math.max(40, cut.lastIndexOf(" "))).replace(/[\s,;:.]+$/, "")}…`;
}

const ago = (s: number) => s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;

/** Where the work is, in two words: the list and the page say the same. */
export function workState(r: Pick<ProgramRow, "stuck" | "stopped_at" | "reported_ago" | "finish"> & { allIn: boolean }): [Tone, string] {
  if (r.finish === "opened") return ["green", "PR open"];
  if (r.finish === "waits") return ["red", "needs you"];
  if (r.finish === "merged") return ["gray", "merged"];
  if (r.finish === "closed") return ["gray", "PR closed"];
  if (r.finish === "refused") return ["red", "PR not opened"];
  if (r.finish === "checking") return ["blue", "last checks"];
  if (r.allIn) return ["green", "ready for its PR"];
  const quiet = r.reported_ago != null && r.reported_ago > QUIET_S;
  if (r.stopped_at != null) return r.reported_ago == null || quiet ? ["gray", "stopped"] : ["amber", "stopping"];
  if (r.stuck) return ["red", "needs you"];
  if (r.reported_ago == null) return ["amber", "waiting for your computer"];
  return quiet ? ["red", `no word for ${ago(r.reported_ago)}`] : ["blue", "working"];
}

type Part = NonNullable<ProgramView["workstreams"]>[number];
const reachedOf = (v: ProgramView) => new Set((v.gates ?? []).filter((g) => g.reached).map((g) => g.id));
const spent = (w: Part) => w.legs.some((l) => (l.refused ?? []).some((x) => x.startsWith("stopped after")));

/** Nobody works on it now, whatever the last report said of its agents. */
const idle = (v: ProgramView) => v.reported_ago == null || v.reported_ago > QUIET_S;

function partState(v: ProgramView, w: Part): [Tone, string] {
  const reached = reachedOf(v), leg = w.legs[w.legs.length - 1];
  if (w.gates.every((g) => reached.has(g))) return ["green", "in"];
  if (spent(w)) return ["red", "needs you"];
  if (!leg) {
    const first = (v.gates ?? []).filter((g) => w.gates.includes(g.id)).flatMap((g) => g.after).find((a) => !reached.has(a));
    return ["gray", first ? `after ${first}` : "next"];
  }
  if (idle(v)) return ["gray", "not running"];
  if (leg.status === "live") return ["blue", leg.attempt > 1 ? `try ${leg.attempt}` : "writing"];
  if (leg.held) return ["amber", "waits to merge"];
  if ((leg.refused ?? []).length) return ["amber", "going back"];
  return leg.status === "done" ? ["blue", "in review"] : ["gray", "next"];
}

/** The number of the issue the factory leads as this work, by the name it gives it. */
export const factoryIssue = (id: string) => /^issue-(\d+)-.*-[0-9a-f]{4}(-\d+)?$/.exec(id)?.[1];

/** The issue the factory leads, when this work is one's. */
const issueOf = (program: string, v: ProgramView) => {
  const n = factoryIssue(program);
  return n && v.program ? `https://github.com/${v.program.repo}/issues/${n}` : undefined;
};

/** What a part's agent asked its owner, as it asked it. */
const ASKS = "its agent's run failed: asks you: ";
const question = (w: Part) => !spent(w) ? undefined
  : w.legs[w.legs.length - 1]?.refused?.find((x) => x.startsWith(ASKS))?.slice(ASKS.length);

function Why({ title, lines, testId }: { title: string; lines: string[]; testId?: string }) {
  const text = lines.filter(Boolean).join("\n");
  if (!text) return null;
  return (
    <details style={{ marginTop: 8, fontSize: 13, color: C.mut }}>
      <summary style={{ cursor: "pointer", color: C.steel, padding: "4px 0" }}>{title}</summary>
      <div data-testid={testId} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.5, marginTop: 4 }}>{text}</div>
    </details>
  );
}

function Parts({ v, program }: { v: ProgramView; program: string }) {
  const issue = issueOf(program, v);
  return (
    <div className="rows-card" style={rowsCard} data-testid="program-workstreams">
      {(v.workstreams ?? []).map((w, i) => {
        const [tone, word] = partState(v, w), leg = w.legs[w.legs.length - 1];
        const gates = (v.gates ?? []).filter((g) => w.gates.includes(g.id));
        const isIn = gates.every((g) => g.reached);
        return (
          <div key={w.id} data-testid={`program-ws-${w.id}`} style={{ borderTop: i ? rowLine : "none", padding: "14px 16px" }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 16, fontWeight: 600, overflowWrap: "anywhere" }}>{w.id}</span>
              <Pill tone={tone}>{word}</Pill>
            </div>
            <div style={{ fontSize: 13, color: C.mut, marginTop: 4, overflowWrap: "anywhere" }}>
              {w.paths.join(", ") === "**" ? "any file" : w.paths.join(", ")}
              {w.members.length > 1 && leg ? ` · ${leg.member}` : ""}</div>
            {!isIn && gates.map((g) => g.seen?.verdict && DRIFT[g.seen.verdict] && (
              <div key={g.id} data-testid={`program-gate-drift-${g.id}`} style={{ fontSize: 13.5, marginTop: 6 }}>{DRIFT[g.seen.verdict]}</div>))}
            {!isIn && leg?.held && <div data-testid={`program-held-${w.id}`} style={{ fontSize: 13.5, marginTop: 6 }}>It is done, but does not merge now: {leg.held}.</div>}
            {!isIn && question(w) && <p data-testid={`program-asks-${w.id}`}
              style={{ margin: "10px 0 0", fontSize: 14.5, lineHeight: 1.5, overflowWrap: "anywhere" }}>{question(w)}</p>}
            {!isIn && spent(w) && issue && <a href={issue} target="_blank" rel="noreferrer" data-testid={`program-answer-${w.id}`}
              style={btnSecondary({ marginTop: 10, textDecoration: "none" })}>Answer on the issue</a>}
            {!isIn && spent(w) && !issue && <button data-testid={`program-again-${w.id}`} style={btnSecondary({ marginTop: 10 })}
              onClick={() => navigate(`govern/swarm/build/${encodeURIComponent(program)}`)}>
              {question(w) ? "Answer in the task and start again" : "Change the task and start again"}</button>}
            {!isIn && !question(w) && <Why title={spent(w) ? "Why it stopped" : "Why it went back"} lines={leg?.refused ?? []} />}
            {!isIn && gates.map((g) => (g.seen?.misread ?? []).length > 0 &&
              <Why key={g.id} title="What the agent misread" lines={g.seen!.misread!} />)}
            {gates.map((g) => g.seen?.saw &&
              <Why key={g.id} title="Last check" testId={`program-gate-saw-${g.id}`} lines={[g.seen.saw]} />)}
          </div>
        );
      })}
    </div>
  );
}

/** All of it is in the program's branch: what is left is the pull request. */
function allIn(v: ProgramView): boolean {
  const reached = reachedOf(v);
  return !!v.workstreams?.length && v.workstreams.every((w) => w.gates.every((g) => reached.has(g)));
}

function Finish({ program, v }: { program: string; v: ProgramView }) {
  const [asked, setAsked] = useState<string | null>(null);
  const [error, setError] = useState("");
  const f = v.finish;
  const ask = () => {
    setError("");
    api.swarmAsk(program, { kind: "finish" }).then((r) => setAsked(r.id), (e: Error) => setError(errorWords(e.message)));
  };
  const p = { margin: "0 0 12px", lineHeight: 1.5 };
  return (
    <div data-testid="program-finish" style={{ ...rowsCard, padding: 16, marginTop: 16, fontSize: 15 }}>
      {f?.state === "opened" ? <>
          <p style={p}>Every check passed again. The pull request is open; merging it is yours.</p>
          <a href={f.url} target="_blank" rel="noreferrer" className="kit-page-action"
            style={btnPrimary({ textDecoration: "none" })}>Open the pull request</a></>
        : asked ? <>
            <p style={p}>One more signature:</p>
            <SignOnLaptop key={asked} swarm={program} request={asked} />
          </>
        : f?.state === "checking" ? <>
            <p style={{ ...p, margin: 0 }}>Your computer runs every check once more, then opens the pull request.</p>
            {Date.now() / 1000 - f.at > CHECKING_S && <>
              <p style={{ ...p, margin: "10px 0 12px", color: C.mut }}>This takes long: the computer may have been switched off.</p>
              <button data-testid="program-finish-ask" style={btnSecondary()} onClick={ask}>Try again</button></>}</>
        : f?.state === "merged" || f?.state === "closed" ? <>
            <p style={p}>{f.state === "merged" ? "Its pull request is merged." : "Its pull request was closed without merging."}</p>
            <a href={f.url} target="_blank" rel="noreferrer" style={btnSecondary({ textDecoration: "none" })}>Open the pull request</a></>
        : f?.state === "waits" ? <>
            <div style={{ ...p, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{f.why}</div>
            <a href={issueOf(program, v)} target="_blank" rel="noreferrer" style={btnSecondary({ textDecoration: "none" })}>Answer on the issue</a></>
        : issueOf(program, v) ? <p style={{ ...p, margin: 0 }}>{f ? `The checks before its pull request: ${f.why || "running"}`
            : "All of it is in. Your computer runs every check once more and opens the pull request by itself."}</p>
        : <>
            {f?.state === "refused"
              ? <div style={{ ...p, color: C.red, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>The pull request was not opened: {f.why}</div>
              : <p style={p}>All of it is in. Your computer runs every check once more, then opens the pull request.</p>}
            <button data-testid="program-finish-ask" className="kit-page-action" style={btnPrimary()} onClick={ask}>
              {f ? "Try again" : "Check and open the pull request"}</button>
          </>}
      {error && <p style={{ color: C.red, margin: "10px 0 0" }}>{error}</p>}
    </div>
  );
}

/** What is going on, in a sentence. */
function nowLine(v: ProgramView): string {
  const parts = v.workstreams ?? [], n = parts.filter((w) => partState(v, w)[1] === "in").length;
  const writing = idle(v) ? [] : parts.filter((w) => partState(v, w)[1] !== "in" && w.legs[w.legs.length - 1]?.status === "live" && !spent(w)).map((w) => w.id);
  const review = parts.filter((w) => partState(v, w)[1] === "in review").map((w) => w.id);
  return [parts.length > 1 ? `${n} of ${parts.length} parts are in` : "",
    writing.length ? `an agent writes ${writing.join(", ")}` : "",
    review.length ? `${review.join(", ")} in review` : ""].filter(Boolean).join(" · ");
}

export function ProgramLive({ program }: { program: string }) {
  const swarms = useBack(), back = factoryIssue(program) ? { to: "factory", label: "Factory" } : swarms;
  const q = useQuery({ queryKey: ["program", program], queryFn: () => api.program(program),
    refetchInterval: LIVE_MS, retry: false });
  const qc = useQueryClient();
  const [stopError, setStopError] = useState("");
  const v = q.data;
  const stop = () => {
    setStopError("");
    api.programStop(program).then(() => qc.invalidateQueries({ queryKey: ["program", program] }),
      (e: Error) => setStopError(errorWords(e.message)));
  };
  const prune = (node: string) => {
    setStopError("");
    api.programPrune(program, node).then(() => qc.invalidateQueries({ queryKey: ["program", program] }),
      (e: Error) => setStopError(errorWords(e.message)));
  };
  const done = !!v && allIn(v), title = titleOf(v?.program?.feature ?? "");
  const [tone, word] = workState({ allIn: done, stuck: !!v?.workstreams?.some(spent), stopped_at: v?.stopped_at ?? null,
    reported_ago: v?.reported_ago ?? null, finish: v?.finish?.state ?? null });
  const line = v ? nowLine(v) : "";
  return (
    <div data-testid="program-live" style={{ maxWidth: 720, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <BackLink onClick={() => navigate(back.to)}>{back.label}</BackLink>
      {q.error && <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>}
      {v && !v.program && <p style={{ color: C.mut }}>{v.refused ?? "No work yet."}</p>}
      {v?.program && <>
        <h1 style={{ margin: "0 0 10px", fontSize: 24, lineHeight: 1.25, fontWeight: 700, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{title}</h1>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Pill tone={tone} testId="program-state">{word}</Pill>
          <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: C.mut, overflowWrap: "anywhere" }}>{v.program.repo}</span>
          {v.composition && v.stopped_at == null && !done && !factoryIssue(program) && <button data-testid="program-settings"
            style={btnSecondary({ padding: "6px 14px", minHeight: 36, fontSize: 14 })} onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(program)}/edit`)}>Settings</button>}
          {v.stopped_at == null && !done && <button data-testid="program-stop"
            style={btnSecondary({ padding: "6px 14px", minHeight: 36, fontSize: 14 })} onClick={stop}>Stop</button>}
        </div>
        {line && <p style={{ margin: "10px 0 0", fontSize: 15 }}>{line}</p>}
        {stopError && <p style={{ color: C.red, fontSize: 14 }}>{stopError}</p>}
        {title !== v.program.feature.trim() && <Why title="The whole task" lines={[v.program.feature]} />}
        {(done || v.finish?.state === "waits") && <Finish key={v.finish?.at ?? 0} program={program} v={v} />}
        <SectionHead style={{ marginTop: 22 }}>{(v.workstreams ?? []).length === 1 ? "The work" : "Parts"}</SectionHead>
        <Parts v={v} program={program} />
        {v.route && <><SectionHead style={{ marginTop: 22 }}>Checkpoints</SectionHead>
          <RouteLive program={program} route={v.route} live={v.stopped_at == null && !done && !idle(v)}
            repo={v.program.repo} task={v.program.feature} /></>}
        {!!v.tree?.length && <><SectionHead style={{ marginTop: 22 }}>Who works on it</SectionHead>
          <LeadTree nodes={v.tree} live={v.stopped_at == null && !idle(v)} onStop={prune} ends={(node) => (v.prune ?? []).includes(node)} /></>}
        {v.composition && <><SectionHead style={{ marginTop: 22 }}>Lanes</SectionHead><Composed c={v.composition} live={v.stopped_at == null && !idle(v)} /></>}
        <details data-testid="program-more" style={{ marginTop: 18, fontSize: 14, color: C.mut }}>
          <summary style={{ cursor: "pointer", padding: "6px 4px" }}>Details</summary>
          <dl style={{ ...rowsCard, margin: "8px 0 0", padding: "12px 16px", display: "grid",
            gridTemplateColumns: "auto minmax(0, 1fr)", gap: "8px 14px", overflowWrap: "anywhere" }}>
            <dt>Branch</dt><dd style={{ margin: 0, fontFamily: MONO, color: C.text }}>{v.program.branch}</dd>
            <dt>At</dt><dd style={{ margin: 0, fontFamily: MONO, color: C.text }}>{short(v.integration_head)}</dd>
            <dt>Version</dt><dd style={{ margin: 0, color: C.text }}>{v.program.seq}</dd>
            <dt>Last word</dt><dd style={{ margin: 0, color: C.text }}>{v.reported_ago == null ? "none yet" : `${ago(v.reported_ago)} ago`}</dd>
            {(v.members ?? []).length > 1 && <><dt>People</dt><dd style={{ margin: 0, color: C.text }}>
              {v.members!.map((m) => `${m.id}${m.breaker ? ` (quarantined: ${m.breaker})` : m.state === "gone" ? " (gone)" : ""}`).join(", ")}</dd></>}
            {(v.reviews ?? []).length > 0 && <><dt>Reviews</dt><dd style={{ margin: 0, color: C.text }}>
              {v.reviews!.reduce((n, r) => n + r.count, 0)}</dd></>}
          </dl>
          <button data-testid="program-agents" onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(program)}`)}
            style={btnSecondary({ marginTop: 10 })}>Its agents and controls <ChevronRight size={16} /></button>
          <ResetName name={program} what="program" reset={api.programReset} />
        </details>
      </>}
    </div>
  );
}

export function BackLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontFamily: SANS,
      fontSize: 15, padding: "6px 8px 6px 0", minHeight: 40, display: "inline-flex", alignItems: "center", gap: 2, marginBottom: 6 }}>
      <ChevronLeft size={18} /> {children}</button>
  );
}
