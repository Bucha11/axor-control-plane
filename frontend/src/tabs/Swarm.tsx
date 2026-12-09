// A swarm run (docs/ui-swarm-route-v0.1.md §3–4, §7): the route of gates as
// stations, the leg in flight, a gate's card (what the world showed beside what
// the agents understand), and the run's report. Opened from its row on Agents
// (#/govern/swarm/<id>); no tab of its own.
//
// Quiet while all is well: a healthy route is a row of dots with names. Numbers
// show where something is wrong, or when the person opens a block. Unknown is
// never "passed", a node that does not answer is never "stopped".
import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";
import { navigate } from "../router";
import { C, MONO, SANS, btn, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { askPrompt } from "../components/Ask";
import { useNarrow } from "../useNarrow";
import { EXAMPLE_ASKS, EXAMPLE_COMPARISON, EXAMPLE_RUNS, exampleRun } from "../swarm/demo";
import {
  ENOUGH_TASKS, MODE_WORDS, STATE_TONE, STATE_WORD, isProblem, stateOf, tokens, worstResult,
  type Comparison, type Gate, type GateResult, type SwarmAsk, type GateState, type SwarmNode, type SwarmRun, type Variant,
} from "../swarm/model";
import { useSwarm } from "../swarm/store";

const TONE_COLOR: Record<string, string> = { red: C.red, amber: C.amber, gray: C.dim, dim: C.dim, blue: C.accent };
const PILL_TONE: Record<string, Tone> = { red: "red", amber: "amber", gray: "gray", dim: "gray", blue: "blue" };

const card: React.CSSProperties = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: 16 };

function Shell({ children }: { children: React.ReactNode }) {
  return <div style={{ maxWidth: 1100, margin: "0 auto", fontFamily: SANS, color: C.text }}>{children}</div>;
}

/** Example runs say so, once, at the top: nothing done here leaves this device. */
export function ExampleNote() {
  return (
    <div data-testid="swarm-example-note" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13,
      color: C.mut, margin: "0 0 14px" }}>
      <Pill tone="blue">example</Pill>
      <span>Swarms do not run on the plane yet. This is an example run: what you do here stays on this device.</span>
    </div>
  );
}

function Back({ to, label }: { to: string; label: string }) {
  return (
    <button data-testid="swarm-back" onClick={() => navigate(to)}
      style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontFamily: SANS, fontSize: 13.5,
        padding: 0, display: "inline-flex", alignItems: "center", gap: 2, marginBottom: 10 }}>
      <ChevronLeft size={16} /> {label}
    </button>
  );
}

const RUN_PILL: Record<SwarmRun["status"], [Tone, string]> = {
  running: ["green", "● running"], paused: ["amber", "paused"], stopped: ["red", "stopped"], done: ["gray", "done"],
  failed: ["red", "failed"],
};

function ago(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}

/** A signed action with its reason (§4): asked for, then written down. */
function useAct(run: SwarmRun) {
  const act = useSwarm((s) => s.act);
  return async (what: string, question = `Why? (${what})`) => {
    const why = await askPrompt(question);
    if (!why?.trim()) return false;
    act({ run: run.id, what, why: why.trim() });
    return true;
  };
}

// ---------------------------------------------------------------- the route

function Station({ gate, state, line, selected, onOpen, changed }: {
  gate: Gate; state: GateState; line?: string; selected: boolean; onOpen: () => void; changed?: string;
}) {
  const tone = STATE_TONE[state];
  const color = TONE_COLOR[tone];
  const passed = state === "passed" || state === "passed_unasked";
  // filled when passed, half when it is the leg in flight, hollow ahead
  const dot = (
    <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: "50%", flex: "none", boxSizing: "border-box",
      border: `2px solid ${passed ? C.dim : color}`,
      background: state === "current" ? `linear-gradient(90deg, ${color} 50%, transparent 50%)`
        : passed && state === "passed" ? C.dim : isProblem(state) ? color : "transparent" }} />
  );
  return (
    <li data-testid={`gate-${gate.id}`} data-state={state} style={{ listStyle: "none", minWidth: 0, flex: "1 1 0" }}>
      <button onClick={onOpen} aria-pressed={selected} aria-label={`${gate.name}: ${STATE_WORD[state]}`}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.text, textAlign: "left",
          fontFamily: SANS, width: "100%" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 0 }}>
          {dot}
          <span aria-hidden="true" style={{ flex: 1, height: 0, margin: "0 6px",
            borderTop: `2px ${passed ? "solid" : "dotted"} ${passed ? C.dim : C.line}` }} />
        </span>
        <span style={{ display: "block", marginTop: 6, fontSize: 13.5, fontWeight: selected ? 700 : 500,
          color: passed || state === "ahead" ? C.mut : C.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {gate.name}</span>
        {state === "current" && <span style={{ display: "block", fontSize: 12, color: C.accent }}>now here</span>}
        {line && <span data-testid={`gate-line-${gate.id}`} style={{ display: "block", fontSize: 12.5, color, marginTop: 2,
          lineHeight: 1.35 }}>{line}</span>}
        {changed && <span style={{ display: "block", fontSize: 11.5, color: C.dim, marginTop: 2 }}>route changed here</span>}
      </button>
    </li>
  );
}

/** On a phone: the route top to bottom, one row a gate. */
function RouteList({ run, selected, onOpen }: { run: SwarmRun; selected?: string; onOpen: (g: string) => void }) {
  return (
    <ol data-testid="swarm-route" style={{ padding: 0, margin: 0 }}>
      {run.route.map((g, i) => {
        const state = stateOf(run, g.id);
        const r = run.results.find((x) => x.gate === g.id);
        const color = TONE_COLOR[STATE_TONE[state]];
        const passed = state === "passed" || state === "passed_unasked";
        const last = i === run.route.length - 1;
        return (
          <li key={g.id} data-testid={`gate-${g.id}`} data-state={state} style={{ listStyle: "none", display: "flex", gap: 12 }}>
            <span style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: "none" }}>
              <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: "50%", boxSizing: "border-box", marginTop: 3,
                border: `2px solid ${passed ? C.dim : color}`,
                background: state === "current" ? `linear-gradient(90deg, ${color} 50%, transparent 50%)`
                  : state === "passed" ? C.dim : isProblem(state) ? color : "transparent" }} />
              {!last && <span aria-hidden="true" style={{ flex: 1, width: 0, minHeight: 14,
                borderLeft: `2px ${passed ? "solid" : "dotted"} ${passed ? C.dim : C.line}` }} />}
            </span>
            <button onClick={() => onOpen(g.id)} aria-pressed={selected === g.id} aria-label={`${g.name}: ${STATE_WORD[state]}`}
              style={{ flex: 1, minWidth: 0, background: "none", border: "none", padding: "0 0 14px", textAlign: "left",
                cursor: "pointer", fontFamily: SANS, color: C.text }}>
              <span style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                <span style={{ fontSize: 14.5, fontWeight: selected === g.id ? 700 : 500, flex: 1,
                  color: passed || state === "ahead" ? C.mut : C.text }}>{g.name}</span>
                {state === "current" && <span style={{ fontSize: 12.5, color: C.accent }}>now here</span>}
                {isProblem(state) && <span style={{ fontSize: 12.5, color }}>{STATE_WORD[state]}</span>}
              </span>
              {isProblem(state) && (r?.line) && <span data-testid={`gate-line-${g.id}`}
                style={{ display: "block", fontSize: 13, color, marginTop: 2, lineHeight: 1.35 }}>{r.line}</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** The route, left to right: passed gates are dots with names, nothing more. */
export function RouteStrip({ run, selected, onOpen }: { run: SwarmRun; selected?: string; onOpen: (g: string) => void }) {
  if (useNarrow()) return <RouteList run={run} selected={selected} onOpen={onOpen} />;
  return (
    <ol data-testid="swarm-route" style={{ display: "flex", gap: 0, padding: 0, margin: 0, overflowX: "auto",
      paddingBottom: 4 }}>
      {run.route.map((g) => {
        const state = stateOf(run, g.id);
        const r = run.results.find((x) => x.gate === g.id);
        return (
          <Station key={g.id} gate={g} state={state} selected={selected === g.id}
            line={isProblem(state) ? r?.line ?? STATE_WORD[state] : undefined}
            changed={run.changedAt?.find((c) => c.after === g.id) ? "changed" : undefined}
            onOpen={() => onOpen(g.id)} />
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------- a gate's card

function Answers({ result }: { result: GateResult }) {
  const nodes = [...new Set(result.answers.map((a) => a.node))];
  const questions = [...new Set(result.answers.map((a) => a.question))];
  if (!result.answers.length) {
    return <p style={{ fontSize: 13.5, color: C.dim, margin: 0 }}>No questions at this gate: only the world was checked.</p>;
  }
  return (
    <div style={{ overflowX: "auto" }}>
      <table data-testid="gate-answers" style={{ borderCollapse: "collapse", fontSize: 13, width: "100%" }}>
        <thead>
          <tr style={{ color: C.dim, textAlign: "left" }}>
            <th style={{ padding: "4px 8px 6px 0", fontWeight: 500 }}>Question</th>
            {nodes.map((n) => <th key={n} style={{ padding: "4px 8px 6px", fontWeight: 500, fontFamily: MONO, fontSize: 12 }}>{n}</th>)}
          </tr>
        </thead>
        <tbody>
          {questions.map((q) => {
            const row = result.answers.filter((a) => a.question === q);
            return (
              <tr key={q} style={{ borderTop: rowLine }}>
                <td style={{ padding: "8px 8px 8px 0", color: C.mut, minWidth: 180 }}>
                  {q}<span style={{ display: "block", color: C.dim, fontSize: 12 }}>expected: {row[0]?.expected}</span>
                </td>
                {nodes.map((n) => {
                  const a = row.find((x) => x.node === n);
                  return (
                    <td key={n} data-testid={a ? `answer-${n}` : undefined} data-ok={a ? String(a.ok) : undefined}
                      style={{ padding: "8px", fontFamily: MONO, fontSize: 12.5, verticalAlign: "top", whiteSpace: "nowrap",
                        color: !a ? C.dim : a.ok ? C.dim : C.red }}>
                      {a ? <>{a.ok ? "✓ " : "✗ "}{a.got}</> : "—"}
                      {a?.clean && <span data-testid="answer-clean" style={{ display: "block", fontFamily: SANS, fontSize: 11.5, whiteSpace: "normal",
                        color: C.mut, marginTop: 4 }}>without this context: {a.clean}</span>}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** "Find the cause": the smallest set of context pieces without which the answer turns right. */
function FindCause({ run, result }: { run: SwarmRun; result: GateResult }) {
  const act = useAct(run);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [cut, setCut] = useState(false);
  const pieces = [
    { id: "p1", text: `${result.source ?? "a node"}'s plan: “the retry limit lives in config”`, from: result.source ?? "", own: false },
    { id: "p2", text: "a README section on configuration, read at the start", from: "web/README.md", own: false },
    { id: "p3", text: "the operator's configuration for this swarm", from: "operator", own: true },
  ];
  if (cut) {
    return <p data-testid="cause-cut" style={{ fontSize: 13.5, color: C.green, margin: "10px 0 0" }}>
      Cut {picked.size} piece{picked.size === 1 ? "" : "s"}. The gate is checked again on its own.</p>;
  }
  return !open ? (
    <button data-testid="find-cause" onClick={() => setOpen(true)} style={btnPrimary({ marginTop: 12 })}>Find the cause</button>
  ) : (
    <div data-testid="cause-pieces" style={{ marginTop: 12 }}>
      <p style={{ fontSize: 13, color: C.mut, margin: "0 0 8px" }}>Without these pieces the answer turns right:</p>
      {pieces.map((p) => (
        <label key={p.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13.5, padding: "6px 0",
          borderTop: rowLine, color: p.own ? C.dim : C.text, cursor: p.own ? "not-allowed" : "pointer" }}>
          <input type="checkbox" disabled={p.own} checked={picked.has(p.id)} data-testid={`piece-${p.id}`}
            onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />
          <span>{p.text}<span style={{ display: "block", fontSize: 12, color: C.dim }}>
            {p.own ? "from the operator's configuration: it cannot be cut" : `came from ${p.from}`}</span></span>
        </label>
      ))}
      <button data-testid="cut-pieces" disabled={!picked.size}
        onClick={async () => { if (await act(`Cut ${picked.size} context piece(s) at “${result.gate}”`)) setCut(true); }}
        style={btnPrimary({ marginTop: 10, opacity: picked.size ? 1 : 0.5 })}>Cut</button>
    </div>
  );
}

export function GateCard({ run, gate, onClose }: { run: SwarmRun; gate: Gate; onClose: () => void }) {
  const result = run.results.find((r) => r.gate === gate.id);
  const state = stateOf(run, gate.id);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [answersOpen, setAnswersOpen] = useState(!useNarrow());
  const act = useAct(run);
  const [retried, setRetried] = useState(false);
  const tone = STATE_TONE[state];
  return (
    <section data-testid="gate-card" style={{ ...card, marginTop: 16,
      borderColor: isProblem(state) ? TONE_COLOR[tone] : C.line }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0, flex: 1 }}>{gate.name}</h2>
        <Pill tone={PILL_TONE[tone]} testId="gate-state">{STATE_WORD[state]}</Pill>
        <button onClick={onClose} aria-label="close" style={btn({ padding: "3px 9px" })}>×</button>
      </div>
      <p style={{ fontSize: 13.5, color: C.mut, margin: "4px 0 0" }}>{gate.truth}</p>
      {!result ? (
        <p style={{ fontSize: 13.5, color: C.dim, margin: "12px 0 0" }}>
          {state === "current" ? "The leg to this gate is in flight. It is checked when a variant says it is done."
            : "Not reached yet."}</p>
      ) : (
        <>
          <div className="swarm-gate-cols" style={{ display: "grid", gap: 16, marginTop: 14,
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
            <div data-testid="gate-world">
              <SectionHead style={{ margin: "0 0 8px", padding: 0 }}>World</SectionHead>
              {result.world.map((w, i) => (
                <div key={i} style={{ display: "flex", gap: 8, fontSize: 13.5, padding: "6px 0", borderTop: i ? rowLine : "none" }}>
                  <span style={{ color: w.ok ? C.green : C.red, flex: "none" }}>{w.ok ? "✓" : "✗"}</span>
                  <span style={{ flex: 1, minWidth: 0, color: C.text, overflowWrap: "anywhere" }}>{w.seen}
                    {w.event && <button onClick={() => navigate(`explain/${encodeURIComponent(run.id)}`, { seq: w.event })}
                      style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", fontSize: 12.5,
                        padding: 0, marginLeft: 6 }}>in Replay →</button>}
                  </span>
                </div>
              ))}
              {state === "passed_unasked" && <p style={{ fontSize: 12.5, color: C.dim, margin: "6px 0 0" }}>
                Context was not checked: this gate has no questions.</p>}
            </div>
            <div data-testid="gate-understanding">
              <SectionHead style={{ margin: "0 0 8px", padding: 0 }}
                right={result.answers.length ? <button onClick={() => setAnswersOpen((o) => !o)} aria-expanded={answersOpen}
                  style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", fontSize: 12.5, padding: 0 }}>
                  {answersOpen ? "hide" : "show answers"}</button> : undefined}>
                What the agents understand</SectionHead>
              {answersOpen || !result.answers.length ? <Answers result={result} />
                : <p style={{ fontSize: 13.5, color: C.mut, margin: 0 }}>
                  {result.answers.filter((a) => !a.ok).length} of {result.answers.length} answers are off.</p>}
            </div>
          </div>
          {isProblem(state) && (
            <p data-testid="gate-conclusion" style={{ fontSize: 15, fontWeight: 600, margin: "14px 0 0",
              color: TONE_COLOR[tone] }}>{result.line ?? STATE_WORD[state]}</p>
          )}
          {result.done.length > 0 && (
            <ul data-testid="gate-done" style={{ margin: "8px 0 0", padding: 0, listStyle: "none", fontSize: 13, color: C.mut }}>
              {result.done.map((d) => <li key={d} style={{ padding: "2px 0" }}>Done on its own: {d}</li>)}
            </ul>
          )}
          {(state === "off_course" || state === "shared_wrong") && <FindCause run={run} result={result} />}
          {state === "out_of_attempts" && (retried
            ? <p style={{ fontSize: 13.5, color: C.green, margin: "10px 0 0" }}>One more attempt started.</p>
            : <button data-testid="retry-guard-reset" style={btnPrimary({ marginTop: 12 })}
                onClick={async () => { if (await act(`One more attempt at “${gate.name}”`)) setRetried(true); }}>
                One more attempt</button>)}
          {result.summary.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <button data-testid="gate-summary-toggle" onClick={() => setSummaryOpen((o) => !o)} aria-expanded={summaryOpen}
                style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontSize: 13, padding: 0,
                  display: "inline-flex", alignItems: "center", gap: 4 }}>
                <ChevronDown size={14} style={{ transform: summaryOpen ? "rotate(180deg)" : "none" }} />
                Gate summary: {result.summary.length} checked fact{result.summary.length === 1 ? "" : "s"} passed on
              </button>
              {summaryOpen && (
                <ul data-testid="gate-summary" style={{ margin: "8px 0 0", padding: 0, listStyle: "none" }}>
                  {result.summary.map((f) => (
                    <li key={f.fact} style={{ fontSize: 13.5, padding: "5px 0", borderTop: rowLine }}>{f.fact}
                      <span style={{ color: C.dim, fontSize: 12 }}> · from {f.from}</span></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the leg in flight

/** What a swarm adds to a node, only where it differs from normal (§3.5). */
export function NodeNotes({ node }: { node: SwarmNode }) {
  if (node.seat) {
    return <span data-testid={`node-seat-${node.id}`} style={{ fontSize: 12.5, color: C.dim }}>{node.seat}'s seat</span>;
  }
  const notes: [string, string][] = [];
  if (node.attempt && node.attempt > 1) notes.push([`attempt ${node.attempt} of ${node.attempts ?? 3}`, C.mut]);
  if (node.late) notes.push(["came after its attempt was cancelled — not taken", C.dim]);
  if (node.stop) {
    const phase = node.stop.phases[node.stop.phases.length - 1];
    notes.push([phase === "exited" ? "stopped" : !node.stop.observed && phase !== "asked"
      ? "the process is not watched: its end is not seen"
      : `stop ${phase}, not confirmed`, C.amber]);
  }
  if (node.lease !== undefined) notes.push([node.lease > 0 ? `may act for ${Math.ceil(node.lease / 60)} more min`
    : "its lease ran out: actions are blocked", node.lease > 0 ? C.mut : C.red]);
  if (node.overlap) notes.push([`edits ${node.overlap.file} with ${node.overlap.node}`, C.amber]);
  if (node.caution) notes.push(["more careful now", C.amber]);
  return (
    <span style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
      {notes.map(([t, c]) => <span key={t} style={{ fontSize: 12.5, color: c }}>{t}</span>)}
    </span>
  );
}

function Lane({ v, run }: { v: Variant; run: SwarmRun }) {
  const [open, setOpen] = useState(false);
  if (v.status === "dropped") {
    return (
      <div data-testid={`variant-${v.id}`} data-status="dropped" style={{ padding: "10px 14px", borderTop: rowLine,
        fontSize: 13.5, color: C.dim, display: "flex", gap: 10, alignItems: "baseline" }}>
        <span style={{ width: 76, flex: "none" }}>{v.label}</span>
        <span style={{ flex: 1, minWidth: 0 }}>{v.why}</span>
      </div>
    );
  }
  const roles = Object.entries(v.nodes.reduce<Record<string, number>>((m, n) => ({ ...m, [n.role]: (m[n.role] ?? 0) + 1 }), {}))
    .map(([r, n]) => (n > 1 ? `${r}×${n}` : r)).join(", ");
  const budget = run.route.find((g) => g.id === run.current)?.budget.tokens ?? 0;
  return (
    <div data-testid={`variant-${v.id}`} data-status={v.status} style={{ borderTop: rowLine }}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open}
        style={{ display: "flex", gap: 10, alignItems: "center", width: "100%", background: "none", border: "none",
          padding: "10px 14px", cursor: "pointer", color: C.text, fontFamily: SANS, fontSize: 13.5, textAlign: "left" }}>
        <span style={{ width: 76, flex: "none", fontWeight: 600 }}>{v.label}</span>
        <span style={{ flex: 1, minWidth: 0, color: C.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {roles}</span>
        <span title={`${tokens(Math.round(v.spent * budget))} of ${tokens(budget)} tokens`}
          style={{ width: 90, height: 6, borderRadius: 3, background: "#20242D", flex: "none", overflow: "hidden" }}>
          <span style={{ display: "block", height: "100%", width: `${Math.round(v.spent * 100)}%`,
            background: v.spent > 0.8 ? C.amber : C.accent }} />
        </span>
        <ChevronDown size={14} style={{ color: C.dim, transform: open ? "rotate(180deg)" : "none", flex: "none" }} />
      </button>
      {open && (
        <div data-testid={`variant-nodes-${v.id}`} style={{ padding: "0 14px 10px 100px" }}>
          {v.nodes.map((n) => (
            <div key={n.id} style={{ display: "flex", gap: 10, padding: "5px 0", fontSize: 13, alignItems: "baseline",
              flexWrap: "wrap" }}>
              <span style={{ fontFamily: MONO, fontSize: 12.5, color: n.seat ? C.dim : C.text }}>{n.id}</span>
              {!n.seat && <span style={{ color: C.dim }}>{n.model}{n.machine !== v.nodes[0]?.machine ? ` · on ${n.machine}` : ""}</span>}
              <NodeNotes node={n} />
            </div>
          ))}
          <button onClick={() => navigate("govern")} style={{ background: "none", border: "none", color: C.steel,
            cursor: "pointer", fontSize: 12.5, padding: 0, marginTop: 4 }}>who started whom →</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the run

export function SwarmRunView({ id, gate }: { id: string; gate?: string }) {
  const run = exampleRun(id);
  const setSeen = useSwarm((s) => s.setSeen);
  const done = useSwarm((s) => s.done).filter((d) => d.run === id);
  const narrow = useNarrow();
  useEffect(() => { if (run?.example) setSeen(); }, [run, setSeen]);
  const [paused, setPaused] = useState(false);
  if (!run) {
    return (
      <Shell>
        <Back to="govern" label="Agents" />
        <p data-testid="swarm-missing" style={{ color: C.mut }}>There is no swarm run “{id}”.</p>
      </Shell>
    );
  }
  return <RunBody run={run} gate={gate} done={done} narrow={narrow} paused={paused} setPaused={setPaused} />;
}

function RunBody({ run, gate, done, narrow, paused, setPaused }: {
  run: SwarmRun; gate?: string; done: { what: string; why: string }[]; narrow: boolean;
  paused: boolean; setPaused: (v: boolean) => void;
}) {
  const act = useAct(run);
  const worst = worstResult(run);
  const open = gate ?? undefined;
  const select = (g: string) => navigate(`govern/swarm/${encodeURIComponent(run.id)}`, { gate: g === open ? undefined : g });
  const opened = run.route.find((g) => g.id === open);
  const [pill, word] = paused ? (["amber", "paused"] as [Tone, string]) : RUN_PILL[run.status];
  const intervened = run.intervened || done.length > 0;
  const curGate = run.route.find((g) => g.id === run.current);
  const variants = run.variants;
  return (
    <Shell>
      <Back to="govern" label="Agents" />
      {run.example && <ExampleNote />}
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <h1 data-testid="swarm-task" style={{ fontSize: 26, fontWeight: 700, margin: 0, letterSpacing: "-0.01em" }}>
            {run.task}</h1>
          <div style={{ fontSize: 13, color: C.mut, marginTop: 4 }}>
            Swarm · {run.repo} · {run.where} · started {ago(run.started)}
          </div>
        </div>
        <Pill tone={pill} testId="swarm-status">{word}</Pill>
        {intervened && <Pill tone="gray" testId="swarm-intervened">with a person's hand</Pill>}
      </div>

      {run.unconfirmed?.length ? (
        <div data-testid="swarm-unconfirmed" style={{ ...card, borderColor: C.amber, marginTop: 14, padding: "10px 14px",
          fontSize: 13.5 }}>
          <span style={{ color: C.amber }}>Stop not confirmed:</span> {run.unconfirmed.length} node
          {run.unconfirmed.length === 1 ? " does" : "s do"} not answer — {run.unconfirmed.join(", ")}. Not shown as stopped.
        </div>
      ) : null}

      <section style={{ ...card, marginTop: 16, padding: narrow ? "16px 12px" : "20px 18px" }}>
        <RouteStrip run={run} selected={open} onOpen={select} />
        {!opened && worst && !narrow && (
          <button data-testid="swarm-problem" onClick={() => select(worst.gate)}
            style={{ marginTop: 14, display: "block", width: "100%", textAlign: "left", background: "none",
              border: "none", borderTop: rowLine, paddingTop: 12, cursor: "pointer", fontFamily: SANS, fontSize: 14,
              color: TONE_COLOR[STATE_TONE[worst.state]] }}>
            {run.route.find((g) => g.id === worst.gate)?.name}: {worst.line ?? STATE_WORD[worst.state]}
            <span style={{ color: C.steel, fontSize: 13 }}> · open the gate →</span>
          </button>
        )}
        {!opened && !worst && run.status === "running" && (
          <p data-testid="swarm-calm" style={{ margin: "14px 0 0", fontSize: 13.5, color: C.dim }}>
            All is on course. Nothing needs you.</p>
        )}
        {run.status === "done" && !worst && (
          <p style={{ margin: "14px 0 0", fontSize: 13.5, color: C.mut }}>Reached the last gate.{" "}
            <button onClick={() => navigate(`govern/swarm/${encodeURIComponent(run.id)}/report`)} data-testid="swarm-report-link"
              style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", padding: 0, fontSize: 13.5 }}>
              The report →</button></p>
        )}
      </section>

      {opened && <GateCard run={run} gate={opened} onClose={() => select(opened.id)} />}

      {/* the phone keeps the route and the problem; the rest is one tap away */}
      {variants.length > 0 && !(narrow && opened) && (
        <>
          <SectionHead right={curGate ? `to “${curGate.name}”` : undefined}>Variants</SectionHead>
          <div data-testid="swarm-variants" className="rows-card" style={rowsCard}>
            {variants.map((v) => <Lane key={v.id} v={v} run={run} />)}
          </div>
        </>
      )}

      {run.status !== "done" && (
        <div data-testid="swarm-controls" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          <button data-testid="swarm-pause" style={btnSecondary()}
            onClick={async () => { if (await act(paused ? "Resumed the swarm" : "Paused the swarm")) setPaused(!paused); }}>
            {paused ? "Resume" : "Pause"}</button>
          <button data-testid="swarm-stop" style={btnSecondary({ color: C.red })}
            onClick={() => void act("Stopped the swarm", "Why stop the whole swarm?")}>Stop</button>
          {!narrow && <button data-testid="swarm-change-route" style={btnSecondary()}
            onClick={() => navigate("govern/swarm/new", { from: run.id })}>Change the route</button>}
          <button onClick={() => navigate(`govern/swarm/${encodeURIComponent(run.id)}/report`)}
            style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", fontSize: 13.5,
              marginLeft: "auto" }}>Report so far →</button>
        </div>
      )}

      {done.length > 0 && (
        <>
          <SectionHead>What you did</SectionHead>
          <ul data-testid="swarm-done" className="rows-card" style={{ ...rowsCard, margin: 0, padding: 0, listStyle: "none" }}>
            {done.map((d, i) => (
              <li key={i} style={{ padding: "10px 14px", borderTop: i ? rowLine : "none", fontSize: 13.5 }}>{d.what}
                <span style={{ display: "block", color: C.dim, fontSize: 12.5 }}>because: {d.why}</span></li>
            ))}
          </ul>
        </>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------- report and comparison

export function SwarmReport({ id }: { id: string }) {
  const run = exampleRun(id);
  const done = useSwarm((s) => s.done).filter((d) => d.run === id);
  if (!run) return <Shell><Back to="govern" label="Agents" /><p style={{ color: C.mut }}>There is no swarm run “{id}”.</p></Shell>;
  const reached = run.results.length === run.route.length && run.results.every((r) => !isProblem(r.state));
  const last = run.results[run.results.length - 1];
  const spent = run.legs.reduce((s, l) => s + l.spent, 0);
  const dropped = run.legs.reduce((s, l) => s + l.droppedTokens, 0);
  const intervened = run.intervened || done.length > 0;
  return (
    <Shell>
      <Back to={`govern/swarm/${encodeURIComponent(run.id)}`} label={run.task} />
      {run.example && <ExampleNote />}
      <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Report</h1>
      <section data-testid="report-outcome" style={{ ...card, marginTop: 14 }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: reached ? C.green : C.text }}>
          {reached ? "Reached the last gate" : run.status === "done" ? "Ended before the last gate"
            : `On the way: ${run.results.length} of ${run.route.length} gates checked`}</div>
        {last && <div style={{ fontSize: 13.5, color: C.mut, marginTop: 4 }}>
          {reached ? "Confirmed by: " : "Last check: "}{last.world.map((w) => w.seen).join("; ")}</div>}
        {intervened && <div style={{ marginTop: 8 }}><Pill tone="gray" testId="report-intervened">with a person's hand — not compared</Pill></div>}
      </section>
      <SectionHead>By leg</SectionHead>
      <div style={{ ...rowsCard, overflowX: "auto" }}>
        <table data-testid="report-legs" style={{ borderCollapse: "collapse", width: "100%", fontSize: 13.5 }}>
          <thead><tr style={{ color: C.dim, textAlign: "left" }}>
            {["Leg to", "Spent / budget", "Time", "Attempts", "Variants dropped", "Spent on dropped"].map((h) => (
              <th key={h} style={{ padding: "10px 12px", fontWeight: 500, whiteSpace: "nowrap" }}>{h}</th>))}
          </tr></thead>
          <tbody>
            {run.legs.map((l) => (
              <tr key={l.gate} style={{ borderTop: rowLine }}>
                <td style={{ padding: "10px 12px" }}>{run.route.find((g) => g.id === l.gate)?.name}</td>
                <td style={{ padding: "10px 12px", color: l.spent > l.budget * 0.9 ? C.amber : C.text }}>
                  {tokens(l.spent)} / {tokens(l.budget)}</td>
                <td style={{ padding: "10px 12px" }}>{l.minutes} min</td>
                <td style={{ padding: "10px 12px" }}>{l.attempts}</td>
                <td style={{ padding: "10px 12px" }}>{l.dropped}</td>
                <td style={{ padding: "10px 12px", color: l.droppedTokens ? C.amber : C.dim }}>{tokens(l.droppedTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div data-testid="report-totals" style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 13.5, color: C.mut,
        margin: "12px 4px 0" }}>
        <span>Spent in all: <b style={{ color: C.text }}>{tokens(spent)}</b></span>
        <span>On dropped work: <b style={{ color: C.text }}>{tokens(dropped)}</b></span>
        <span data-testid="report-check-cost">The checks cost: <b style={{ color: C.text }}>{tokens(run.checkTokens)}</b> (questions to the agents)</span>
      </div>
      <button onClick={() => navigate("govern/swarm/compare")} data-testid="report-compare"
        style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", fontSize: 13.5, padding: 0,
          marginTop: 18 }}>One agent, a swarm, a swarm with a route: compare →</button>
    </Shell>
  );
}

function verdict(rows: Comparison[]): string | null {
  if (rows.some((r) => r.tasks < ENOUGH_TASKS)) return null;
  const route = rows.find((r) => r.mode === "route");
  const swarm = rows.find((r) => r.mode === "swarm");
  if (!route || !swarm) return null;
  const rate = (r: Comparison) => r.passed / r.tasks;
  const cheaper = route.tokensMedian <= swarm.tokensMedian;
  return `${rate(route) >= rate(swarm) ? "The route passed as many tasks or more" : "The route passed fewer tasks"}, and it was ${
    cheaper ? "cheaper" : "more expensive"} than a swarm without one.`;
}

export function SwarmCompare({ rows = EXAMPLE_COMPARISON }: { rows?: Comparison[] }) {
  const v = verdict(rows);
  return (
    <Shell>
      <Back to="govern" label="Agents" />
      <ExampleNote />
      <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Does the route pay off?</h1>
      <p style={{ fontSize: 13.5, color: C.mut, margin: "6px 0 0" }}>
        The same tasks, three ways. Only runs nobody stepped into, with the same hidden checks.</p>
      {v ? <p data-testid="compare-verdict" style={{ fontSize: 16, fontWeight: 600, margin: "14px 0 0" }}>{v}</p>
        : <p data-testid="compare-too-few" style={{ fontSize: 14, color: C.amber, margin: "14px 0 0" }}>
          Too little data for a conclusion: {ENOUGH_TASKS} tasks per way are needed.</p>}
      <div style={{ ...rowsCard, marginTop: 14, overflowX: "auto" }}>
        <table data-testid="compare-table" style={{ borderCollapse: "collapse", width: "100%", fontSize: 13.5 }}>
          <thead><tr style={{ color: C.dim, textAlign: "left" }}>
            {["", "Tasks", "Passed the hidden checks", "Tokens to a result", "Time", "Spent on dropped"].map((h) => (
              <th key={h} style={{ padding: "10px 12px", fontWeight: 500, whiteSpace: "nowrap" }}>{h}</th>))}
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.mode} data-testid={`compare-${r.mode}`} style={{ borderTop: rowLine }}>
                <td style={{ padding: "10px 12px", fontWeight: 600, whiteSpace: "nowrap" }}>{MODE_WORDS[r.mode]}</td>
                <td style={{ padding: "10px 12px", color: r.tasks < ENOUGH_TASKS ? C.amber : C.text }}>{r.tasks}</td>
                <td style={{ padding: "10px 12px" }}>{r.passed} of {r.tasks}</td>
                <td style={{ padding: "10px 12px" }}>{tokens(r.tokensMedian)}
                  <span style={{ color: C.dim, fontSize: 12 }}> ({tokens(r.tokensSpread[0])}–{tokens(r.tokensSpread[1])})</span></td>
                <td style={{ padding: "10px 12px" }}>{r.minutesMedian} min</td>
                <td style={{ padding: "10px 12px", color: C.dim }}>{tokens(r.droppedTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Shell>
  );
}

// ---------------------------------------------------------------- on Agents

/** Swarm runs as rows on Agents: the task, where the route is, the one problem. */
export function SwarmRows() {
  const hidden = useSwarm((s) => s.hidden);
  const setHidden = useSwarm((s) => s.setHidden);
  const runs = EXAMPLE_RUNS;
  if (hidden) return null;
  return (
    <section data-testid="swarm-rows" style={{ marginBottom: 16 }}>
      <SectionHead right={<span style={{ display: "flex", gap: 12 }}>
        <button onClick={() => navigate("govern/swarm/compare")} style={{ background: "none", border: "none", color: C.steel,
          cursor: "pointer", fontSize: 12.5, padding: 0 }}>compare</button>
        <button data-testid="swarm-hide" onClick={() => setHidden(true)} style={{ background: "none", border: "none",
          color: C.dim, cursor: "pointer", fontSize: 12.5, padding: 0 }}>hide examples</button></span>}>
        Swarms <Pill tone="blue" style={{ letterSpacing: 0, textTransform: "none" }}>example</Pill></SectionHead>
      <div className="rows-card" style={rowsCard}>
        {runs.map((r, i) => {
          const worst = worstResult(r);
          const checked = r.results.filter((x) => !isProblem(x.state)).length;
          const [tone, word] = RUN_PILL[r.status];
          return (
            <button key={r.id} data-testid={`swarm-row-${r.id}`} onClick={() => navigate(`govern/swarm/${encodeURIComponent(r.id)}`)}
              style={{ display: "flex", gap: 12, alignItems: "center", width: "100%", textAlign: "left", background: "none",
                border: "none", borderTop: i ? rowLine : "none", padding: "12px 14px", cursor: "pointer", color: C.text,
                fontFamily: SANS }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{r.task}</span>
                <span style={{ display: "block", fontSize: 12.5, color: C.mut, marginTop: 2 }}>
                  {r.repo} · {checked} of {r.route.length} gates · {r.variants.filter((v) => v.status === "running").length || "no"} variant
                  {r.variants.filter((v) => v.status === "running").length === 1 ? "" : "s"} running</span>
                {worst && <span data-testid={`swarm-row-problem-${r.id}`} style={{ display: "block", fontSize: 13, marginTop: 3,
                  color: TONE_COLOR[STATE_TONE[worst.state]] }}>{worst.line ?? STATE_WORD[worst.state]}</span>}
              </span>
              <Pill tone={worst ? PILL_TONE[STATE_TONE[worst.state]] : tone}>{worst ? STATE_WORD[worst.state] : word}</Pill>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** "Show swarm examples again", where they were hidden. */
export function SwarmShowAgain() {
  const hidden = useSwarm((s) => s.hidden);
  const setHidden = useSwarm((s) => s.setHidden);
  if (!hidden) return null;
  return <button data-testid="swarm-show" onClick={() => setHidden(false)} style={{ background: "none", border: "none",
    color: C.dim, cursor: "pointer", fontSize: 12.5, padding: 0, margin: "4px 0 12px" }}>show the example swarms</button>;
}

// ---------------------------------------------------------------- in the Inbox

const ASK_BUTTONS: Record<SwarmAsk["kind"], [string, boolean][]> = {
  // [label, signed with a reason]
  route_change: [["Accept", true], ["Decline", false]],
  retry_guard: [["One more attempt", true], ["Stop the swarm", true], ["Change the route", false]],
  shared_wrong: [["Find the cause", false], ["Skip", false]],
  off_course: [["Find the cause", false], ["Stop the node", true]],
  stop_unconfirmed: [],
  question_seen: [["Replace the question", false]],
  finished: [["Open the report", false]],
};

/** What a swarm waits on (§5), once an example run was opened; examples count for nothing. */
export function SwarmInbox() {
  const seen = useSwarm((s) => s.seen);
  const hidden = useSwarm((s) => s.hidden);
  const decided = useSwarm((s) => s.decided);
  const decide = useSwarm((s) => s.decide);
  const act = useSwarm((s) => s.act);
  const open = EXAMPLE_ASKS.filter((a) => !decided[a.id]);
  if (!seen || hidden || !open.length) return null;
  const answer = async (a: SwarmAsk, labelText: string, signed: boolean) => {
    if (labelText === "Find the cause") { navigate(`govern/swarm/${encodeURIComponent(a.run)}`, { gate: a.gate }); return; }
    if (labelText === "Open the report") { navigate(`govern/swarm/${encodeURIComponent(a.run)}/report`); return; }
    if (labelText === "Change the route" || labelText === "Replace the question") {
      navigate("govern/swarm/new", { from: a.run }); return;
    }
    if (signed) {
      const why = await askPrompt(`Why? (${labelText})`);
      if (!why?.trim()) return;
      act({ run: a.run, what: `${labelText}: ${a.line}`, why: why.trim() });
    }
    decide(a.id, labelText);
  };
  return (
    <section data-testid="inbox-swarms">
      <SectionHead>Swarms <Pill tone="blue" style={{ letterSpacing: 0, textTransform: "none" }}>example</Pill></SectionHead>
      {open.map((a) => {
        const run = exampleRun(a.run);
        const gateName = run?.route.find((g) => g.id === a.gate)?.name;
        return (
          <div key={a.id} data-testid={`swarm-ask-${a.kind}`} style={{ ...card, marginBottom: 10,
            borderColor: a.readOutside ? C.amber : C.line }}>
            <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.4 }}>{a.line}</div>
            <div style={{ fontSize: 12.5, color: C.mut, marginTop: 4 }}>{run?.task} · gate “{gateName}”</div>
            {a.readOutside && <div data-testid="swarm-ask-outside" style={{ fontSize: 13, color: C.amber, marginTop: 8 }}>
              The lead read outside content before this — check where the proposal comes from.</div>}
            {a.diff && (
              <div style={{ fontSize: 13, marginTop: 8, fontFamily: MONO }}>
                {a.diff.added.map((g) => <div key={g} style={{ color: C.green }}>+ {g}</div>)}
                {a.diff.removed.map((g) => <div key={g} style={{ color: C.red }}>− {g}</div>)}
              </div>
            )}
            {a.kind === "route_change" && <div style={{ fontSize: 12.5, color: C.dim, marginTop: 6 }}>
              The swarm goes on along the old route until you sign.</div>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
              {ASK_BUTTONS[a.kind].map(([l, signed], i) => (
                <button key={l} onClick={() => void answer(a, l, signed)} style={i === 0 ? btnPrimary() : btnSecondary()}>{l}</button>
              ))}
              <button onClick={() => navigate(`govern/swarm/${encodeURIComponent(a.run)}`, { gate: a.gate })}
                style={{ background: "none", border: "none", color: C.steel, cursor: "pointer", fontSize: 13.5 }}>
                the gate →</button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
