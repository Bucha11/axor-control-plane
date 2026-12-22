// A program across members (plan PG10).
//
// What it shows comes from the plane (routers/programs_api), as the owner's
// program gateway reported it over the program its owner signed:
// - the route, gate by gate, and the integration branch's head;
// - workstreams with their legs: who holds each, which attempt;
// - members: asleep or working, capacity in seats and windows, breakers;
// - who reviewed whom.
// The page signs nothing; Stop needs no signature (it only stops: running
// again is a new Start, signed). Opened from its row on Agents
// (#/govern/program/<id>).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { api, type ProgramView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";

const LIVE_MS = 5000;

const STATE: Record<string, [Tone, string]> = {
  working: ["blue", "working"],
  asleep: ["gray", "asleep"],
  gone: ["red", "lease lapsed"],
};

/** A gate's verdict in words: what the gate saw against what the agent, asked
 *  after its work, believed. progress and not_yet need none. */
const DRIFT: Record<string, string> = {
  belief_gap: "The agent thought it was done; the check says no.",
  context_lag: "It passes, though the agent did not know it.",
  off_course: "The agent lost track of its task; a next attempt starts clean.",
};

function short(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 10) : "—";
}

/** Programs as rows on Agents. Nothing when there are none. */
export function ProgramRows() {
  const q = useQuery({ queryKey: ["programs"], queryFn: api.programs, retry: false });
  const names = q.data?.programs ?? [];
  if (q.isLoading || q.error || !names.length) return null;
  return (
    <section data-testid="program-rows" style={{ marginBottom: 16 }}>
      <SectionHead>Programs</SectionHead>
      <div className="rows-card" style={rowsCard}>
        {names.map((n, i) => (
          <button key={n} data-testid={`program-row-${n}`}
            onClick={() => navigate(`govern/program/${encodeURIComponent(n)}`)}
            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
              borderTop: i ? rowLine : "none", padding: "12px 14px", cursor: "pointer", color: C.text,
              fontFamily: SANS, fontSize: 15, fontWeight: 600 }}>{n}</button>
        ))}
      </div>
    </section>
  );
}

function Gates({ v }: { v: ProgramView }) {
  return (
    <div className="rows-card" style={rowsCard} data-testid="program-gates">
      {(v.gates ?? []).map((g, i) => (
        <div key={g.id} data-testid={`program-gate-${g.id}`} style={{ display: "flex", gap: 12,
          alignItems: "center", borderTop: i ? rowLine : "none", padding: "10px 14px", fontSize: 13.5 }}>
          <span style={{ flex: 1, minWidth: 0 }}><b>{g.id}</b>
            {g.after.length > 0 && <span style={{ color: C.mut }}> after {g.after.join(", ")}</span>}
            {g.seen?.verdict && !(g.reached && g.seen.verdict === "off_course") && DRIFT[g.seen.verdict] && (
              <span data-testid={`program-gate-drift-${g.id}`} style={{ display: "block", fontSize: 12.5,
                color: C.text, marginTop: 2 }}>{DRIFT[g.seen.verdict]}</span>)}
            {(g.seen?.misread ?? []).map((m, k) => (
              <span key={k} data-testid={`program-gate-misread-${g.id}-${k}`} style={{ display: "block", fontSize: 12.5,
                color: C.amber, marginTop: 2, overflowWrap: "anywhere" }}>Asked the agent: {m}</span>))}
            {g.seen?.saw && (
              <span data-testid={`program-gate-saw-${g.id}`} style={{ display: "block", fontSize: 12.5,
                color: g.seen.reached ? C.mut : C.red, marginTop: 2, overflowWrap: "anywhere" }}>
                last check: {g.seen.saw}</span>)}</span>
          {g.reached ? <><span style={{ fontFamily: MONO, color: C.mut }}>{short(g.reached)}</span>
            <Pill tone="blue">reached</Pill></>
            : <Pill tone={g.open ? "amber" : "gray"}>{g.open ? "open" : "waits"}</Pill>}
        </div>
      ))}
    </div>
  );
}

function Workstreams({ v }: { v: ProgramView }) {
  return (
    <div className="rows-card" style={rowsCard} data-testid="program-workstreams">
      {(v.workstreams ?? []).map((w, i) => {
        const leg = w.legs[w.legs.length - 1];
        return (
          <div key={w.id} data-testid={`program-ws-${w.id}`} style={{ display: "flex", gap: 12,
            alignItems: "center", borderTop: i ? rowLine : "none", padding: "12px 14px" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{w.id}</span>
              <span style={{ display: "block", fontSize: 12.5, color: C.mut, marginTop: 2 }}>
                {w.paths.join(", ")} · {w.members.join(", ")}{w.fallback ? ` · falls back to ${w.fallback}` : ""}</span>
              {leg && (leg.history ?? []).length > 0 && (
                <span style={{ display: "block", fontSize: 12.5, color: C.mut, marginTop: 2 }}>
                  before: {(leg.history ?? []).map(([m, a, why]) => `${m} attempt ${a} (${why})`).join(" · ")}</span>)}
              {leg && (leg.refused ?? []).length > 0 && (
                <span style={{ display: "block", fontSize: 12.5, color: C.red, marginTop: 2 }}>
                  not merged: {(leg.refused ?? []).join("; ")}</span>)}
            </span>
            {leg ? <Pill tone={leg.status === "live" ? "blue" : leg.status === "done" ? "gray" : "amber"}>
              {leg.member} · attempt {leg.attempt} · {leg.status}</Pill>
              : <Pill tone="gray">not assigned</Pill>}
          </div>
        );
      })}
    </div>
  );
}

function Members({ v }: { v: ProgramView }) {
  return (
    <div className="rows-card" style={rowsCard} data-testid="program-members">
      {(v.members ?? []).map((m, i) => {
        const [tone, word] = STATE[m.state ?? ""] ?? ["gray", "not reported"];
        return (
          <div key={m.id} data-testid={`program-member-${m.id}`} style={{ display: "flex", gap: 12,
            alignItems: "center", borderTop: i ? rowLine : "none", padding: "12px 14px" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{m.id}</span>
              <span style={{ display: "block", fontSize: 12.5, color: C.mut, marginTop: 2 }}>
                {m.capacity ?? `mode ${m.mode}`} · {m.workstreams.join(", ")}
                {" · signed: "}{Object.entries(m.caps).map(([k, n]) => `${k} ${n}`).join(", ") || "no caps"}
                {m.spend != null ? ` · $${m.spend.toFixed(2)} spent` : ""}
                {m.refusal_rate != null ? ` · ${Math.round(m.refusal_rate * 100)}% refused` : ""}</span>
            </span>
            {m.breaker ? <Pill tone="red">quarantined: {m.breaker}</Pill> : <Pill tone={tone}>{word}</Pill>}
          </div>
        );
      })}
    </div>
  );
}

/** Running, stopped or quiet: from the last report and the Stop. */
/** All its work is in the program's branch: what is left is the pull request. */
function allIn(v: ProgramView): boolean {
  const reached = new Set(v.gates?.filter((g) => g.reached).map((g) => g.id));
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
  return (
    <div data-testid="program-finish" style={{ ...rowsCard, padding: 14, marginTop: 14, fontSize: 14 }}>
      {f?.state === "opened" ? <>Every check passed again and the pull request is open: <a href={f.url} target="_blank" rel="noreferrer"
          style={{ color: C.steel }}>{f.url}</a></>
        : <>
          {f?.state === "checking" && <p style={{ margin: "0 0 8px" }}>Your computer runs every check again at{" "}
            <span style={{ fontFamily: MONO }}>{short(f.head)}</span>, then opens the pull request.</p>}
          {f?.state === "refused" && <p style={{ margin: "0 0 8px", color: C.red, whiteSpace: "pre-wrap" }}>The pull request was not opened: {f.why}</p>}
          {!f && !asked && <p style={{ margin: "0 0 8px" }}>All the work is in. Your computer runs every check once more, then opens the pull request to main.</p>}
          {asked && !f ? <>
            <p style={{ margin: "0 0 8px" }}>Waiting for your signature in axor Keys</p>
            <SignOnLaptop key={asked} swarm={program} request={asked} />
            <p style={{ margin: "10px 0 0", color: C.mut, fontSize: 13 }}>Or, on that computer: <code style={{ fontFamily: MONO }}>axor-wrap keys sign {program} {asked}</code></p>
          </> : <button data-testid="program-finish-ask" style={btnPrimary()} onClick={ask}>{f ? "Try again" : "Check and open the pull request"}</button>}
        </>}
      {error && <p style={{ color: C.red, margin: "8px 0 0" }}>{error}</p>}
    </div>
  );
}

function runState(v: ProgramView): [Tone, string] {
  const stopped = v.stopped_at != null;
  if (allIn(v)) return ["green", "done"];
  if (v.reported_ago == null) return stopped ? ["gray", "stopped"] : ["amber", "waiting for your computer"];
  if (stopped && v.reported_ago > 90) return ["gray", "stopped"];
  if (stopped) return ["amber", "stopping"];
  return v.reported_ago <= 90 ? ["blue", "running"] : ["red", `no word for ${Math.round(v.reported_ago / 60)} min`];
}

export function ProgramLive({ program }: { program: string }) {
  const back = useBack();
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
  return (
    <div data-testid="program-live" style={{ maxWidth: 920, fontFamily: SANS }}>
      <button style={btnSecondary()} onClick={() => navigate(back.to)}><ChevronLeft size={14} /> {back.label}</button>
      {q.error && <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>}
      {v && !v.program && <p style={{ color: C.mut }}>{v.refused ?? "No program yet."}</p>}
      {v?.program && <>
        <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "14px 0 2px" }}>
          <h2 style={{ margin: 0, flex: 1 }}>{v.program.feature}</h2>
          {(() => { const [tone, word] = runState(v); return <Pill tone={tone}><span data-testid="program-state">{word}</span></Pill>; })()}
          {v.stopped_at == null && !allIn(v) && <button data-testid="program-stop" style={btnSecondary()} onClick={stop}>Stop</button>}
        </div>
        {stopError && <p style={{ color: C.red, fontSize: 13.5 }}>{stopError}</p>}
        <p style={{ color: C.mut, fontSize: 13.5, margin: 0 }}>
          {v.program.repo} · <span style={{ fontFamily: MONO }}>{v.program.branch}</span> at{" "}
          <span style={{ fontFamily: MONO }}>{short(v.integration_head)}</span> · version {v.program.seq}
          {v.reported_ago != null ? ` · reported ${v.reported_ago}s ago` : " · no report yet"}</p>
        {allIn(v) && <Finish key={v.finish?.at ?? 0} program={program} v={v} />}
        <SectionHead>Route</SectionHead><Gates v={v} />
        <SectionHead>Workstreams</SectionHead><Workstreams v={v} />
        <SectionHead>Members</SectionHead><Members v={v} />
        {(v.reviews ?? []).length > 0 && <>
          <SectionHead>Reviews</SectionHead>
          <ul data-testid="program-reviews" style={{ fontSize: 13.5 }}>
            {v.reviews!.map((r) => <li key={`${r.author}-${r.reviewer}`}>{r.reviewer} reviewed {r.author} · {r.count}</li>)}
          </ul>
        </>}
      </>}
    </div>
  );
}
