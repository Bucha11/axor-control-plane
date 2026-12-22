// A swarm the hosted controller runs (plans U7, U8).
//
// What it shows comes from the plane (routers/swarms_api):
// - lanes, declared against live;
// - each slot's attempt and what holds it;
// - hosts and their free capacity;
// - the signer's refusals;
// - each gate result, check by check.
//
// The page signs nothing. Its command bar composes a narrowing command (chips
// select lanes and variants; it shows how many running agents that reaches) and
// sends it to axor Keys as a signing request, as the builder does a new spec
// version (U0, U4). Keys shows each in its own words and signs it. Opened from
// its row on Agents (#/govern/swarm/live/<swarm>).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api, type SwarmGate, type SwarmLane, type SwarmRequest, type SwarmSlot, type SwarmView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { useBack } from "../backLink";
import { BackLink, titleOf, workState } from "./ProgramLive";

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
export const MODE_WORDS: Record<string, string> = { single: "one agent", tree: "tree", swarm: "swarm" };

/** What works, and what waits for a signature, as rows: the factory's (an
 *  issue each) or the swarms' own. */
export function useWork(factory: boolean) {
  const swarms = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false, refetchInterval: 15_000 });
  const programs = useQuery({ queryKey: ["programs"], queryFn: api.programs, retry: false, refetchInterval: 15_000 });
  const work = programs.data?.rows ?? [], has = new Set(programs.data?.programs ?? []);
  const told = new Set(work.map((r) => r.id));
  const waiting = (swarms.data?.waiting ?? []).filter((r) => !has.has(r.id)), asked = new Set(waiting.map((r) => r.id));
  const number = (id: string) => /^issue-(\d+)-/.exec(id)?.[1];
  const rows = [
    ...waiting.map((r) => ({ id: r.id, testId: `swarm-live-row-${r.id}`, to: `govern/swarm/live/${encodeURIComponent(r.id)}`,
      title: titleOf(r.feature), sub: [r.repo, r.issue ? `#${r.issue}` : "", MODE_WORDS[r.mode] ?? ""].filter(Boolean).join(" · "),
      state: ["amber", "sign to start"] as [Tone, string] | null })),
    ...work.map((r) => ({ id: r.id, testId: `program-row-${r.id}`, to: `govern/program/${encodeURIComponent(r.id)}`, title: titleOf(r.feature),
      sub: `${r.repo}${number(r.id) ? ` · #${number(r.id)}` : ""}${r.parts > 1 ? ` · ${r.parts_in} of ${r.parts} parts in` : ""}`,
      state: workState({ ...r, allIn: r.parts > 0 && r.parts_in === r.parts }) })),
    // the plane names these and says no more (an older one, a long list)
    ...[...has].filter((n) => !told.has(n)).map((n) => ({ id: n, testId: `program-row-${n}`,
      to: `govern/program/${encodeURIComponent(n)}`, title: n, sub: "", state: null })),
    ...(swarms.data?.swarms ?? []).filter((n) => !has.has(n) && !asked.has(n) && !number(n) && !n.startsWith(FACTORY)).map((n) => ({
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

/** The swarms as one list: what each works on and where it is; one with no
 *  work of its own opens its agents. */
export function SwarmLiveRows() {
  const { rows, ready } = useWork(false);
  if (!ready) return null;
  return (
    <section data-testid="swarm-live-rows" style={{ marginBottom: 16 }}>
      <SectionHead right={<button data-testid="swarm-new" onClick={() => navigate("govern/swarm/build")}
        style={btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 })}><Plus size={15} /> New swarm</button>}>Swarms</SectionHead>
      <WorkRows rows={rows} />
    </section>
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
  const sessions = useBack(), back = /^issue-\d+-/.test(swarm) ? { to: "factory", label: "Factory" } : sessions;
  const work = useQuery({ queryKey: ["programs"], queryFn: api.programs, retry: false }).data?.programs.includes(swarm);
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm),
    refetchInterval: LIVE_MS, retry: false });
  return (
    <div style={{ maxWidth: 720, margin: "0 auto", fontFamily: SANS, color: C.text }} data-testid="swarm-live">
      {work ? <BackLink onClick={() => navigate(`govern/program/${encodeURIComponent(swarm)}`)}>The work</BackLink>
        : <BackLink onClick={() => navigate(back.to)}>{back.label}</BackLink>}
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{swarm}</h1>
      {q.error && <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>}
      {q.data ? <SwarmBody swarm={swarm} v={q.data} /> : !q.error && <p style={{ color: C.mut }}>Loading…</p>}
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
          {r.kind === "spec" ? "a new spec version" : r.kind === "launch" ? <><span style={{ display: "block", fontSize: 15, color: C.text, overflowWrap: "anywhere" }}>{titleOf(r.program.feature)}</span>
              {r.program.repo}{r.issue ? <> · <a href={`https://github.com/${r.program.repo}/issues/${r.issue}`} target="_blank" rel="noreferrer"
                style={{ color: C.steel }}>issue #{r.issue}</a></> : ""}
              {MODE_WORDS[r.spec.template.id] ? ` · ${MODE_WORDS[r.spec.template.id]}` : ""}</>
            : r.kind === "factory" ? (r.on ? `work on the issues of ${r.repo}` : `stop working on the issues of ${r.repo}`)
            : r.kind === "finish" ? "check the work and open its pull request"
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

function SwarmBody({ swarm, v }: { swarm: string; v: SwarmView }) {
  return (
    <>
      <p style={{ color: C.mut, fontSize: 13.5, margin: "0 0 14px" }}>
        {v.spec_seq == null ? "Not signed yet." : `Its agents and controls · version ${v.spec_seq}`}
        {v.merge_halted ? " · merging is halted" : ""}
        {v.pending ? ` · ${v.pending} order${v.pending === 1 ? "" : "s"} waiting for your computer` : ""}
      </p>
      <Requests swarm={swarm} requests={v.requests ?? []} />
      {(v.spec_seq != null || !(v.requests ?? []).length) && <>
      <SectionHead right={<button data-testid="swarm-live-edit" style={btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 })}
        onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(swarm)}/edit`)}>
        {v.spec_seq == null ? "Write the spec" : "Change"}</button>}>Lanes</SectionHead>
      <Lanes v={v} />
      {v.spec_seq != null && <CommandBar swarm={swarm} v={v} />}
      <SectionHead style={{ marginTop: 22 }}>Agents</SectionHead>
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
    </>
  );
}
