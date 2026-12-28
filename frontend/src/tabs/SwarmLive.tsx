// A swarm the hosted controller runs (plans U7, U8).
//
// What it shows comes from the plane (routers/swarms_api):
// - of a swarm that an agent leads: its lanes, with who runs in each and the
//   tokens it took (its computer's report on the work);
// - of any other: lanes, declared against live;
// - each slot's attempt and what holds it;
// - hosts and their free capacity;
// - the signer's refusals;
// - each gate result, check by check.
//
// The page signs nothing. Its command bar composes a narrowing command (chips
// select lanes and variants; it shows how many running agents that reaches) and
// sends it to axor Keys as a signing request, as the builder does a new spec
// version (U0, U4). Keys shows each in its own words and signs it. Opened from
// its row on Swarms (#/govern/swarm/live/<swarm>).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lanes as L } from "@axor/client";
import { api, type ComposedView, type SwarmGate, type SwarmLane, type SwarmRequest, type SwarmSlot, type SwarmView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { Composed } from "../components/Lanes";
import { ResetName } from "../components/ResetName";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { useBack } from "../backLink";
import { BackLink, factoryIssue, titleOf, workState } from "./ProgramLive";
import { tokens } from "../swarm/model";

const LIVE_MS = 5000;

const SLOT_WORD: Record<SwarmSlot["state"], [Tone, string]> = {
  signed: ["blue", "ready"],
  ordered: ["amber", "waiting"],
  fenced: ["gray", "ended"],
  refused: ["red", "refused"],
  silent: ["red", "no word from its computer"],
};

function laneHold(l: SwarmLane): [Tone, string] | null {
  if (l.stopped) return ["red", "stopped"];
  if (l.paused) return ["amber", "paused"];
  if (l.draining) return ["amber", "draining"];
  if (l.quarantined) return ["amber", "quarantined"];
  return null;
}

function short(sha: string): string {
  return sha ? sha.slice(0, 10) : "—";
}

/** The swarms that only carry the factory's settings to be signed. */
export const FACTORY = "factory-";

/** What works, as rows: the factory's (an
 *  issue each) or the swarms' own. */
export function useWork(factory: boolean) {
  const swarms = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false, refetchInterval: 15_000 });
  const programs = useQuery({ queryKey: ["programs"], queryFn: api.programs, retry: false, refetchInterval: 15_000 });
  const work = programs.data?.rows ?? [], has = new Set(programs.data?.programs ?? []);
  const told = new Set(work.map((r) => r.id));
  const number = factoryIssue;
  const rows = [
    ...work.map((r) => ({ id: r.id, testId: `program-row-${r.id}`, to: `govern/program/${encodeURIComponent(r.id)}`, title: titleOf(r.feature),
      sub: `${r.repo}${number(r.id) ? ` · #${number(r.id)}` : ""}${r.parts > 1 ? ` · ${r.parts_in} of ${r.parts} parts in` : ""}`,
      state: workState({ ...r, allIn: r.parts > 0 && r.parts_in === r.parts }) as [Tone, string] | null })),
    // the plane names these and says no more (an older one, a long list)
    ...[...has].filter((n) => !told.has(n)).map((n) => ({ id: n, testId: `program-row-${n}`,
      to: `govern/program/${encodeURIComponent(n)}`, title: n, sub: "", state: null })),
    ...(swarms.data?.swarms ?? []).filter((n) => !has.has(n) && !number(n) && !n.startsWith(FACTORY)).map((n) => ({
      id: n, testId: `swarm-live-row-${n}`, to: `govern/swarm/live/${encodeURIComponent(n)}`, title: n,
      sub: programs.data ? "no work yet" : "", state: null }))].filter((r) => !!number(r.id) === factory);
  return { rows, ready: !swarms.isLoading && !programs.isLoading && !(swarms.error && programs.error) };
}

export function WorkRows({ rows }: { rows: ReturnType<typeof useWork>["rows"] }) {
  if (!rows.length) return null;
  return (
    <div className="rows-card" style={rowsCard}>
      {rows.map((r, i) => (
        <button key={r.testId} data-testid={r.testId} onClick={() => navigate(r.to)}
          style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", background: "none", border: "none",
            borderTop: i ? rowLine : "none", padding: "13px 16px", cursor: "pointer", color: C.text, fontFamily: SANS }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 15, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</span>
            <span style={{ display: "block", fontSize: 13, color: C.mut, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.sub}</span>
          </span>
          {r.state && <Pill tone={r.state[0]}>{r.state[1]}</Pill>}
        </button>
      ))}
    </div>
  );
}

function Lanes({ v }: { v: SwarmView }) {
  const lanes = Object.entries(v.lanes);
  return (
    <div className="rows-card" style={rowsCard} data-testid="swarm-live-lanes">
      {lanes.map(([name, l], i) => {
        const declared = Object.values(l.replicas).reduce((a, b) => a + b, 0);
        const live = v.slots.filter((s) => s.lane === name && s.state === "signed").length;
        const waiting = v.slots.filter((s) => s.lane === name && s.state === "ordered").length;
        const hold = laneHold(l);
        return (
          <div key={name} data-testid={`swarm-live-lane-${name}`} style={{ display: "flex", gap: 12,
            alignItems: "center", borderTop: i ? rowLine : "none", padding: "12px 14px" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{name}</span>
              <span style={{ display: "block", fontSize: 12.5, color: C.mut, marginTop: 2 }}>
                {live} of {declared} agents ready{waiting ? ` · ${waiting} waiting for your computer` : ""}
                {Object.keys(l.replicas).length > 1 ? ` · ${Object.entries(l.replicas).map(([k, n]) => `${k} ${n}`).join(", ")}` : ""}
                {l.open_prs ? ` · up to ${l.open_prs} open PR${l.open_prs === 1 ? "" : "s"}` : ""}</span>
            </span>
            {hold ? <Pill tone={hold[0]}>{hold[1]}</Pill>
              : live < declared ? <Pill tone="amber">short</Pill> : <Pill tone="green">all here</Pill>}
          </div>
        );
      })}
    </div>
  );
}

/** "answers/default/0" as a person says it: "answers 1", its variant named when its lane mixes them. */
function slotName(s: SwarmSlot, all: SwarmSlot[]): string {
  const n = Number(s.slot.split("/").pop());
  const mixed = new Set(all.filter((x) => x.lane === s.lane).map((x) => x.variant)).size > 1;
  return `${s.lane}${mixed ? ` · ${s.variant}` : ""} ${Number.isFinite(n) ? n + 1 : ""}`.trim();
}

function Slots({ slots }: { slots: SwarmSlot[] }) {
  if (!slots.length) return <p style={{ color: C.mut, fontSize: 13.5 }}>No agent yet: they start when a machine in the spec's pools takes them.</p>;
  return (
    <div className="rows-card" style={rowsCard} data-testid="swarm-live-slots">
      {slots.map((s, i) => {
        const [tone, word] = SLOT_WORD[s.state];
        return (
          <div key={s.slot} data-testid={`swarm-live-slot-${s.slot}`} style={{ display: "flex", gap: 10,
            alignItems: "center", borderTop: i ? rowLine : "none", padding: "12px 16px" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{slotName(s, slots)}</span>
              <span style={{ display: "block", fontSize: 13, color: C.mut, marginTop: 2 }}>
                {s.host === "local" ? "your computer" : s.host}{s.attempt > 1 ? ` · started ${s.attempt} times` : ""}{s.turns ? ` · ${s.turns} turns` : ""}</span>
            </span>
            <Pill tone={tone}>{word}</Pill>
          </div>
        );
      })}
    </div>
  );
}

function Gates({ gates }: { gates: SwarmGate[] }) {
  return (
    <div className="rows-card" style={rowsCard} data-testid="swarm-live-gates">
      {gates.map((g, i) => {
        const failed = g.checks.filter((c) => !c.holds);
        return (
          <div key={g.doc_id} data-testid={`swarm-live-gate-${g.doc_id}`}
            style={{ borderTop: i ? rowLine : "none", padding: "12px 14px" }}>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>
                <span style={{ fontFamily: MONO }}>{short(g.head_sha)}</span>
                <span style={{ color: C.mut }}> on main {short(g.base_sha)} · {g.lane ?? "no lane"}
                  {g.isolation === "same_user" ? " · ran without a sandbox" : ""}</span>
              </span>
              <Pill tone={g.verdict === "pass" ? "blue" : "red"}>{g.verdict === "pass" ? "passed" : "refused"}</Pill>
            </div>
            {failed.length > 0 && (
              <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 13, color: C.red }}>
                {failed.map((c, k) => <li key={k}><b>{c.kind}</b>: {c.reason}</li>)}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function SwarmLive({ swarm }: { swarm: string }) {
  const back = useBack();
  const work = useQuery({ queryKey: ["programs"], queryFn: api.programs, retry: false }).data?.programs.includes(swarm);
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm),
    refetchInterval: LIVE_MS, retry: false });
  return (
    <div style={{ maxWidth: 720, margin: "0 auto", fontFamily: SANS, color: C.text }} data-testid="swarm-live">
      {work ? <BackLink onClick={() => navigate(`govern/program/${encodeURIComponent(swarm)}`)}>The work</BackLink>
        : <BackLink onClick={() => navigate(back.to)}>{back.label}</BackLink>}
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{swarm}</h1>
      {q.error && <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>}
      {q.data ? <SwarmBody swarm={swarm} v={q.data} work={!!work} /> : !q.error && <p style={{ color: C.mut }}>Loading…</p>}
    </div>
  );
}

function Requests({ swarm, requests }: { swarm: string; requests: SwarmRequest[] }) {
  if (!requests.length) return null;
  return (
    <div data-testid="swarm-live-requests" style={{ ...rowsCard, padding: "10px 14px", marginBottom: 16 }}>
      <p style={{ margin: "0 0 6px", fontWeight: 600, fontSize: 14 }}>Waiting for your signature</p>
      {requests.map((r) => (
        <div key={r.id} data-testid={`swarm-live-request-${r.id}`} style={{ fontSize: 13, color: C.mut, marginTop: 4 }}>
          {r.kind === "spec" ? "a new spec version" : r.kind === "launch" ? `start: ${titleOf(r.program.feature)}`
            : r.kind === "factory" ? (r.on ? `work on the issues of ${r.repo}` : `stop working on the issues of ${r.repo}`)
            : r.kind === "go" ? ("item" in r ? `let ${r.item} of ${r.repo} begin` : `let ${r.repo}#${r.issue} go on`)
            : r.kind === "finish" ? "check the work and open its pull request"
            : r.kind === "route" ? `a new version of its checkpoints: ${r.gates.map((g) => g.goal).join(" → ")}`
            : lowersWords(r.params) ? `${selectorWords(r.selector)}: down to ${lowersWords(r.params)}`
            : `${actionWords(r.action)} on ${selectorWords(r.selector)}`}
          <SignOnLaptop swarm={swarm} request={r.id}
            onDone={(signed) => { if (signed && r.kind === "launch") navigate(`govern/program/${encodeURIComponent(swarm)}`); }} />
        </div>
      ))}
    </div>
  );
}

function selectorWords(sel: Record<string, string>): string {
  const parts = Object.entries(sel).map(([k, v]) => `${k}=${v}`);
  return parts.length ? parts.join(", ") : "the whole swarm";
}

/** Narrowing only (core's closed set, without floor). Widening is a new spec version. */
const ACTION_WORDS: Record<string, string> = { drain: "finish, then stop", recycle: "restart",
  scale_down: "fewer agents", halt_merge_train: "stop merging" };
const actionWords = (a: string) => ACTION_WORDS[a] ?? a.replace(/_/g, " ");
const ACTIONS = ["pause", "drain", "stop", "quarantine", "recycle", "scale_down", "halt_merge_train"] as const;
const LANE_WIDE = new Set(["scale_down"]);

/** What a command lowers in the lanes, in words; "" when it does something else. */
const LOWERS: Record<string, (n: number) => string> = { agents: (n) => `${n} agents at once`, spawns_total: (n) => `${n} starts`,
  run_tokens: (n) => `${L.sayTokens(n)} tokens`, share: (n) => `${n}% of the agents`, min: (n) => `at least ${n}`, tokens: (n) => `${n}% of the tokens` };
function lowersWords(params?: Record<string, number | string[]>): string {
  return Object.entries(params ?? {}).map(([k, x]) => Array.isArray(x) ? `${k} ${x.join(", ")}` : LOWERS[k]?.(x) ?? "").filter(Boolean).join(", ");
}

function chip(on: boolean): React.CSSProperties {
  return { border: `1px solid ${on ? C.accent : C.line}`, background: on ? C.accent : "transparent",
    color: on ? "#fff" : C.text, borderRadius: 999, padding: "7px 13px", fontSize: 14, cursor: "pointer", fontFamily: SANS };
}

function CommandBar({ swarm, v }: { swarm: string; v: SwarmView }) {
  const qc = useQueryClient();
  const [lane, setLane] = useState("");
  const [variant, setVariant] = useState("");
  const [action, setAction] = useState<(typeof ACTIONS)[number]>("pause");
  const [replicas, setReplicas] = useState(0);
  const [note, setNote] = useState("");
  const selector: Record<string, string> = action === "halt_merge_train" ? {}
    : { ...(lane ? { lane } : {}), ...(lane && variant && !LANE_WIDE.has(action) ? { variant } : {}) };
  const running = v.slots.filter((s) => s.state === "signed");
  const hit = running.filter((s) => Object.entries(selector).every(([k, x]) => (s.labels ?? {})[k] === x));
  const variants = lane ? Object.keys(v.lanes[lane]?.replicas ?? {}) : [];
  const problem = action === "scale_down" && !lane ? "pick the lane to make smaller" : "";
  const send = () => {
    setNote("");
    const params = action === "scale_down" ? { replicas } : undefined;
    api.swarmAsk(swarm, { kind: "command", action, selector, ...(params ? { params } : {}) }).then(
      () => { setNote("Sent. Sign it at the top of this page."); void qc.invalidateQueries({ queryKey: ["swarm", swarm] }); },
      (e: Error) => setNote(errorWords(e.message)));
  };
  return (
    <details data-testid="swarm-command-bar" style={{ ...rowsCard, padding: "12px 16px", marginTop: 12 }}>
      <summary data-testid="swarm-command-open" style={{ cursor: "pointer", fontSize: 15, fontWeight: 600 }}>Pause, stop or shrink it</summary>
      <div style={{ height: 12 }} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 13, color: C.mut }}>On</span>
        <button style={chip(!lane)} onClick={() => { setLane(""); setVariant(""); }}>whole swarm</button>
        {Object.keys(v.lanes).map((n) => (
          <button key={n} data-testid={`swarm-chip-lane-${n}`} style={chip(lane === n)}
            onClick={() => { setLane(n); setVariant(""); }}>{n}</button>
        ))}
        {variants.length > 1 && variants.map((n) => (
          <button key={n} data-testid={`swarm-chip-variant-${n}`} style={chip(variant === n)}
            onClick={() => setVariant(variant === n ? "" : n)}>{n}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        {ACTIONS.map((a) => (
          <button key={a} data-testid={`swarm-action-${a}`} style={chip(action === a)} onClick={() => setAction(a)}>
            {actionWords(a)}</button>
        ))}
        {action === "scale_down" && <label style={{ fontSize: 13, color: C.mut }}> to{" "}
          <input data-testid="swarm-scale-to" type="number" min={0} value={replicas}
            onChange={(e) => setReplicas(Number(e.target.value))}
            style={{ width: 64, background: C.panel, color: C.text, border: `1px solid ${C.line}`, borderRadius: 8, padding: "3px 6px" }} />
          {" "}per variant</label>}
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
        <span data-testid="swarm-command-reach" style={{ flex: "1 1 200px", fontSize: 14 }}>
          {problem || (action === "halt_merge_train" ? "stops merging for the whole swarm"
            : `${actionWords(action)} on ${selectorWords(selector)}: ${hit.length} of ${running.length} agents`)}
        </span>
        <button data-testid="swarm-command-send" style={btnPrimary()} disabled={!!problem} onClick={send}>Ask to sign it</button>
      </div>
      {note && <p data-testid="swarm-command-note" style={{ fontSize: 13, color: C.mut, margin: "8px 0 0" }}>{note}</p>}
    </details>
  );
}

const HOLDS = [["pause", "Pause", "nobody new starts, who works goes on"], ["stop", "Stop", "its agents are ended"], ["lower", "Lower", ""],
  ["halt_merge_train", "Stop merging", "work goes on, nothing goes in"]] as const;

/** The same for a swarm that an agent leads: the whole or one lane, held or
 *  made smaller. Making it bigger, and going on after a pause, is a new version. */
function LaneCommands({ swarm, c }: { swarm: string; c: ComposedView }) {
  const qc = useQueryClient();
  const [name, setLane] = useState(""), [action, setAction] = useState<(typeof HOLDS)[number][0]>("pause");
  const [agents, setAgents] = useState(""), [spend, setSpend] = useState("");
  const [note, setNote] = useState("");
  const lane = action === "halt_merge_train" ? undefined : c.lanes.find((l) => l.name === name);
  const n = Number(agents), t = lane ? Number(spend) : L.readTokens(spend);
  const good = (x: number, most: number) => Number.isInteger(x) && x >= 0 && x <= most;
  const problem = action !== "lower" ? "" : !agents && !spend ? "say how far down"
    : agents && !good(n, lane ? lane.share ?? 100 : c.agents) ? `agents: ${lane ? `0 to ${lane.share} %` : `0 to ${c.agents}`}`
    : spend && !good(t, lane ? lane.part ?? 100 : c.run_tokens) ? `tokens: ${lane ? `0 to ${lane.part} %` : `up to ${L.sayTokens(c.run_tokens)}`}` : "";
  const fits = lane && agents && !problem ? Math.floor((n * c.agents) / 100) : null;
  const send = () => {
    setNote("");
    const selector: Record<string, string> = lane ? { lane: lane.name } : {};
    const asks = action !== "lower" ? [{ action: action as string, params: undefined }] : [
      ...(agents ? [{ action: "scale_down", params: lane ? { share: n, min: Math.min(lane.min ?? 0, fits ?? 0) } : { agents: n } as Record<string, number> }] : []),
      ...(spend ? [{ action: "throttle", params: (lane ? { tokens: t } : { run_tokens: t }) as Record<string, number> }] : [])];
    asks.reduce((before, a) => before.then(() => api.swarmAsk(swarm, { kind: "command", action: a.action, selector, ...(a.params ? { params: a.params } : {}) })), Promise.resolve<unknown>(null))
      .then(() => setNote("Sent. Sign it at the top of this page."), (e: Error) => setNote(errorWords(e.message)))
      .finally(() => void qc.invalidateQueries({ queryKey: ["swarm", swarm] }));
  };
  const field: React.CSSProperties = { display: "block", marginTop: 4, width: "100%", boxSizing: "border-box", background: C.panel, color: C.text, border: `1px solid ${C.line}`, borderRadius: 10, padding: "9px 11px", fontSize: 16 };
  return (
    <details data-testid="swarm-command-bar" style={{ ...rowsCard, padding: "12px 16px", marginTop: 12 }}>
      <summary data-testid="swarm-command-open" style={{ cursor: "pointer", fontSize: 15, fontWeight: 600 }}>Pause, stop or shrink it</summary>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
        {HOLDS.map(([a, title]) => <button key={a} data-testid={`swarm-action-${a}`} style={chip(action === a)} onClick={() => setAction(a)}>{title}</button>)}</div>
      {action !== "halt_merge_train" && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        <button style={chip(!lane)} onClick={() => { setLane(""); setAgents(""); setSpend(""); }}>the whole swarm</button>
        {c.lanes.map((l) => <button key={l.name} data-testid={`swarm-chip-lane-${l.name}`} style={chip(name === l.name)} onClick={() => { setLane(l.name); setAgents(""); setSpend(""); }}>{l.name}</button>)}</div>}
      {action === "lower" && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginTop: 10, fontSize: 13, color: C.mut }}>
        <label>{lane ? "Share of agents, %" : "Agents at once"}<input data-testid="swarm-lower-agents" inputMode="numeric" style={field} value={agents} placeholder={String(lane ? lane.share : c.agents)} onChange={(e) => setAgents(e.target.value.trim())} /></label>
        <label>{lane ? "Share of tokens, %" : "Tokens in all"}<input data-testid="swarm-lower-tokens" style={field} value={spend} placeholder={lane ? String(lane.part) : L.sayTokens(c.run_tokens)} onChange={(e) => setSpend(e.target.value.trim())} /></label></div>}
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
        <span data-testid="swarm-command-reach" style={{ flex: "1 1 200px", fontSize: 14, lineHeight: 1.45 }}>
          {problem || (action === "lower" ? `${lane ? `Lane ${lane.name}` : "The whole"}: ${[fits === null ? (agents ? `up to ${n} agents at once` : "") : `up to ${fits} at once`, spend ? `${lane ? `${t}%` : L.sayTokens(t)} of tokens` : ""].filter(Boolean).join(", ")}. Who works finishes.`
            : `${action === "halt_merge_train" ? "The whole swarm" : lane ? `Lane ${lane.name}` : "The whole swarm"}: ${HOLDS.find(([a]) => a === action)![2]}`)}</span>
        <button data-testid="swarm-command-send" style={btnPrimary()} disabled={!!problem} onClick={send}>Ask to sign it</button>
      </div>
      <p style={{ fontSize: 13, color: C.mut, margin: "8px 0 0", lineHeight: 1.45 }}>To make it bigger, or to let it go on, press Change: that is a new version, and it ends what was signed here.</p>
      {note && <p data-testid="swarm-command-note" style={{ fontSize: 13, color: C.mut, margin: "8px 0 0" }}>{note}</p>}
    </details>
  );
}

/** What its agents took against its limits, once they took anything. */
function Took({ t }: { t: SwarmView["tokens"] }) {
  if (!t || (!t.total && !t.limits?.hour && !t.limits?.total)) return null;
  const of = (n: number, limit?: number) => `${tokens(n)}${limit ? ` of ${tokens(limit)}` : ""}`;
  return (
    <p data-testid="swarm-live-tokens" style={{ color: t.reached ? C.amber : C.mut, fontSize: 13.5, margin: "-8px 0 14px" }}>
      Tokens: {of(t.hour, t.limits?.hour)} in the last hour, {of(t.total, t.limits?.total)} in all
      {t.reached ? `. ${t.reached === "hour" ? "The hour's limit" : "Its limit"} is reached: what runs is finished, nothing new begins.` : ""}
    </p>
  );
}

function SwarmBody({ swarm, v, work }: { swarm: string; v: SwarmView; work: boolean }) {
  const p = useQuery({ queryKey: ["program", swarm], queryFn: () => api.program(swarm), refetchInterval: LIVE_MS, retry: false, enabled: work && !!v.composition }).data;
  // the lanes in force are the plane's; who runs in them its computer told last
  const told = p?.composition, now = new Map((told?.lanes ?? []).map((l) => [l.name, l]));
  const c = v.composition && { ...v.composition, ...(told ? { live: told.live, starts: told.starts, used: told.used, decided: told.decided } : {}),
    lanes: v.composition.lanes.map((l) => ({ ...l, live: now.get(l.name)?.live, used: now.get(l.name)?.used })) };
  return (
    <>
      <p style={{ color: C.mut, fontSize: 13.5, margin: "0 0 14px" }}>
        {v.spec_seq == null ? "Not signed yet." : `Its agents and controls · version ${v.spec_seq}`}
        {v.merge_halted ? " · merging is halted" : ""}
        {v.pending ? ` · ${v.pending} order${v.pending === 1 ? "" : "s"} waiting for your computer` : ""}
      </p>
      <Took t={v.tokens} />
      <Requests swarm={swarm} requests={v.requests ?? []} />
      {(v.spec_seq != null || !(v.requests ?? []).length) && <>
      <SectionHead right={v.spec_seq != null && <button data-testid="swarm-live-edit" style={btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 })}
        onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(swarm)}/edit`)}>
        Change</button>}>Lanes</SectionHead>
      {c ? <Composed c={c} live={p?.stopped_at == null} /> : <Lanes v={v} />}
      {v.spec_seq != null && (c ? <LaneCommands swarm={swarm} c={c} /> : <CommandBar swarm={swarm} v={v} />)}
      <SectionHead style={{ marginTop: 22 }}>{c ? "The lead" : "Agents"}</SectionHead>
      <Slots slots={v.slots} />
      {v.gates.length > 0 && <><SectionHead style={{ marginTop: 22 }}>Checks</SectionHead><Gates gates={v.gates} /></>}
      <SectionHead style={{ marginTop: 22 }}>Computers</SectionHead>
      <div className="rows-card" style={rowsCard} data-testid="swarm-live-hosts">
        {v.hosts.map((h, i) => (
          <div key={h.host} style={{ display: "flex", gap: 12, borderTop: i ? rowLine : "none",
            padding: "10px 14px", fontSize: 13.5 }}>
            <span style={{ flex: 1 }}>{h.host === "local" ? "your computer" : h.host}{" "}
              <span style={{ color: C.mut }}>· room for {h.free} more</span></span>
            {h.gate && <Pill tone="gray">gate</Pill>}
            {h.stale && <Pill tone="amber">silent</Pill>}
          </div>
        ))}
      </div>
      {v.refusals.length > 0 && <>
        <div style={{ height: 16 }} />
        <SectionHead>Refused by your computer</SectionHead>
        <ul data-testid="swarm-live-refusals" style={{ fontSize: 13, color: C.mut, paddingLeft: 18 }}>
          {/* the same refusal again and again is one line with its count, the latest first */}
          {[...v.refusals.slice().reverse().reduce((m, r) => {
            const line = `${r.kind.replace("_", " ")}: ${r.why}`;
            return m.set(line, (m.get(line) ?? 0) + 1);
          }, new Map<string, number>())].map(([line, n]) => <li key={line}>{line}{n > 1 ? ` (${n} times)` : ""}</li>)}
        </ul>
      </>}
      </>}
      {v.spec_seq != null && <ResetName name={swarm} what="swarm" reset={api.swarmReset} />}
    </>
  );
}
