// A swarm's checkpoints on its work's page (docs/swarm-restore-plan.md, Э6).
//
// What its computer walks: the version its owner signed, each checkpoint's
// state, what code saw there, the questions put to copies of the agents at it
// and what each answered. The questions and their answers are the owner's:
// no agent reads this page, and none is shown them anywhere.
//
// "Change the checkpoints" writes a new version. The page signs nothing: it
// asks axor Keys, which shows the version with its questions and signs it
// over the one walked. Until then, and if it does not hold, the swarm walks
// the version it has.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Machine, type RouteCheck, type RouteGate, type RouteQuestion, type RouteView } from "../api";
import { errorWords, machineWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, rowLine, rowsCard, type Tone } from "./Look";
import { SignOnLaptop } from "./SignOnLaptop";
import { tokens } from "../swarm/model";

const STATE: Record<RouteView["gates"][number]["state"], [Tone, string]> = {
  reached: ["green", "reached"], open: ["blue", "next"], ahead: ["gray", "ahead"],
};

const CHECKS: Record<RouteCheck["kind"], { words: string; arg?: string; hint?: string }> = {
  tests_pass: { words: "the project's check passes" },
  test_fails_at_base: { words: "a test fails on the code the work began from", arg: "test", hint: "tests/test_x.py::test_y or $out.<name>" },
  file_exists: { words: "a file is there", arg: "path", hint: "docs/x.md or $out.<name>" },
};

const SCHEMAS: Record<RouteQuestion["schema"], string> = { yesno: "yes or no", number: "a number", path: "a path", enum: "one of a list" };

export function checkWords(c: RouteCheck): string {
  const arg = CHECKS[c.kind]?.arg, v = arg ? c.args?.[arg] ?? "" : "";
  const named = v.startsWith("$out.") ? `its output ${v.slice(5)}` : v;
  return c.kind === "tests_pass" ? CHECKS.tests_pass.words
    : c.kind === "test_fails_at_base" ? `the test ${named} fails on the code the work began from` : `${named} is there`;
}

export function RouteLive({ program, route, live, repo, task }: { program: string; route: RouteView; live: boolean;
  /** owner/name, and the task: for a suggestion on a computer that serves it */
  repo: string; task: string }) {
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  return (
    <div data-testid="route-live">
      {route.refused && (
        <p data-testid="route-refused" style={{ ...rowsCard, padding: "10px 14px", margin: "0 0 10px", color: C.red, fontSize: 14, overflowWrap: "anywhere" }}>
          Version {route.refused.version} of its checkpoints did not hold: {route.refused.why}. It walks version {route.version}.</p>)}
      <div style={{ ...rowsCard, padding: 0 }}>
        {route.gates.map((g, i) => <GateRow key={g.id} g={g} first={i === 0} answers={route.answers} />)}
      </div>
      <p data-testid="route-sums" style={{ fontSize: 13, color: C.mut, margin: "8px 2px 0" }}>
        Version {route.version}, signed by you
        {route.again ? ` · ${route.again} ${route.again === 1 ? "piece" : "pieces"} went again for a confirmed point` : ""}
        {` · asking the copies took ${tokens(route.tokens)} tokens`}</p>
      {!!route.misled.length && (
        <details data-testid="route-misled" style={{ marginTop: 8, fontSize: 14 }}>
          <summary style={{ cursor: "pointer", color: C.mut }}>Wrong answers ({route.misled.length})</summary>
          {route.misled.map((m, i) => <p key={i} style={{ margin: "6px 0 0", overflowWrap: "anywhere" }}>{m}</p>)}
        </details>)}
      {asked ? (
        <div style={{ ...rowsCard, padding: 14, marginTop: 12 }}>
          <p style={{ margin: "0 0 6px", fontSize: 14 }}>Sign the new version on your computer: until then it walks version {route.version}.</p>
          <SignOnLaptop key={asked} swarm={program} request={asked} onDone={() => setAsked(null)} />
        </div>)
        : editing ? <RouteEdit program={program} start={route.gates} repo={repo} task={task} onAsked={(id) => { setAsked(id); setEditing(false); }} onCancel={() => setEditing(false)} />
        : live && <button data-testid="route-change" style={btnSecondary({ marginTop: 12 })} onClick={() => setEditing(true)}>Change the checkpoints</button>}
    </div>
  );
}

function GateRow({ g, first, answers }: { g: RouteView["gates"][number]; first: boolean; answers: RouteView["answers"] }) {
  const [tone, word] = STATE[g.state] ?? ["gray", g.state];
  return (
    <div data-testid={`route-gate-${g.id}`} style={{ padding: "12px 16px", borderTop: first ? "none" : rowLine }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <span style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 15, overflowWrap: "anywhere" }}>{g.goal}</span>
        <Pill tone={tone}>{word}</Pill>
      </div>
      <p style={{ margin: "4px 0 0", fontSize: 13, color: C.mut, overflowWrap: "anywhere" }}>
        <span style={{ fontFamily: MONO }}>{g.id}</span> · {g.world.map(checkWords).join("; ")}
        {g.outputs.length ? ` · names ${g.outputs.map((o) => `${o.name} (${o.kind})`).join(", ")}` : ""}</p>
      {g.saw && <p style={{ margin: "4px 0 0", fontSize: 13, overflowWrap: "anywhere" }}>Code saw: {g.saw}</p>}
      {!!g.questions.length && (g.ask === false
        ? <p style={{ margin: "6px 0 0", fontSize: 13, color: C.mut }}>Only looked at: nobody is asked its {g.questions.length === 1 ? "question" : "questions"}.</p>
        : g.questions.map((q) => {
          const got = answers.filter((a) => a.key === `${g.id}.${q.id}`);
          return (
            <div key={q.id} data-testid={`route-question-${g.id}-${q.id}`} style={{ marginTop: 8, fontSize: 14 }}>
              <div style={{ overflowWrap: "anywhere" }}>{q.text} <b>{q.expected}</b>
                <span style={{ color: C.mut, fontSize: 12 }}> · hidden from the agents{q.sure ? " · confirmed: a wrong answer holds the piece" : ""}</span></div>
              {!!got.length && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                {got.map((a, i) => <Pill key={i} tone={a.right ? "green" : "red"}>{a.who}: {a.said ?? "no answer"}</Pill>)}</div>}
            </div>);
        }))}
      {g.ask !== false && !!g.questions.length && <p style={{ margin: "6px 0 0", fontSize: 12, color: C.mut }}>
        A piece goes again at most {g.attempts ?? 2} {(g.attempts ?? 2) === 1 ? "time" : "times"} for a confirmed point its agent had wrong.</p>}
    </div>
  );
}

const field: React.CSSProperties = { background: C.panel, color: C.text, border: `1px solid ${C.line}`, borderRadius: 8,
  padding: "6px 8px", fontSize: 14, fontFamily: SANS, minWidth: 0 };

const plain = (g: RouteGate): RouteGate => ({ id: g.id, goal: g.goal, world: g.world.map((w) => ({ kind: w.kind, args: { ...w.args } })),
  outputs: g.outputs.map((o) => ({ ...o })), attempts: g.attempts ?? 2, ...(g.ask === false ? { ask: false } : {}),
  questions: g.questions.map((q) => ({ text: q.text, schema: q.schema, expected: q.expected,
    ...(q.schema === "enum" ? { choices: [...(q.choices ?? [])] } : {}), ...(q.sure ? { sure: true } : {}) })) });

/** What does not hold yet, in words; "" when it may be signed. */
export function routeProblem(gates: RouteGate[]): string {
  if (!gates.length) return "a route has at least one checkpoint";
  const ids = new Set<string>(), outs = new Set<string>();
  for (const g of gates) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(g.id) || ids.has(g.id)) return "each checkpoint has its own short id: letters, digits, - and _";
    ids.add(g.id);
    if (!g.goal.trim()) return `${g.id}: say what holds there`;
    g.outputs.forEach((o) => outs.add(o.name));
    for (const w of g.world) {
      const arg = CHECKS[w.kind].arg, v = arg ? (w.args[arg] ?? "").trim() : "x";
      if (!v) return `${g.id}: ${CHECKS[w.kind].words}: which?`;
      if (v.startsWith("$out.") && !outs.has(v.slice(5))) return `${g.id}: ${v} is no output of it or of one before it`;
    }
    for (const q of g.questions) {
      if (!q.text.trim() || !q.expected.trim()) return `${g.id}: a question and the answer you expect`;
      if (q.schema === "enum" && !(q.choices ?? []).includes(q.expected)) return `${g.id}: the answer is one of the choices`;
      if (q.schema === "number" && Number.isNaN(Number(q.expected))) return `${g.id}: the answer is a number`;
      if (q.schema === "yesno" && !["yes", "no"].includes(q.expected)) return `${g.id}: the answer is yes or no`;
    }
  }
  return "";
}

function RouteEdit({ program, start, repo, task, onAsked, onCancel }: { program: string; start: RouteGate[]; repo: string; task: string;
  onAsked: (id: string) => void; onCancel: () => void }) {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines ?? [];
  const at = machines.filter((m) => m.yours).flatMap((m) => (m.repos ?? []).filter((r) => r.label.toLowerCase() === repo.toLowerCase())
    .map((r) => ({ machine: m, path: r.path })))[0];
  const [gates, setGates] = useState<RouteGate[]>(() => start.map(plain));
  const [error, setError] = useState("");
  const problem = routeProblem(gates);
  const send = () => {
    setError("");
    api.swarmAsk(program, { kind: "route", gates }).then((r) => onAsked(r.id), (e: Error) => setError(errorWords(e.message)));
  };
  return (
    <div data-testid="route-edit" style={{ ...rowsCard, padding: 14, marginTop: 12, fontSize: 14 }}>
      <RouteFields gates={gates} onChange={setGates} />
      <SuggestRoute machine={at?.machine} repo={at?.path ?? ""} task={task} onRoute={setGates} />
      <p style={{ fontSize: 13, color: C.mut, margin: "12px 0 0" }}>Your computer shows the new version with its questions and answers before it signs it.
        The agents hear the new goals, never the questions.</p>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 10 }}>
        <span data-testid="route-edit-problem" style={{ flex: "1 1 200px", color: problem ? C.red : C.mut }}>{problem}</span>
        <button style={btnSecondary()} onClick={onCancel}>Cancel</button>
        <button data-testid="route-edit-send" style={btnPrimary()} disabled={!!problem} onClick={send}>Ask to sign it</button>
      </div>
      {error && <p style={{ color: C.red, margin: "8px 0 0" }}>{error}</p>}
    </div>
  );
}

/** A new checkpoint, to write. */
export const NEW_GATE = (n: number): RouteGate => ({ id: `gate-${n}`, goal: "", world: [{ kind: "tests_pass", args: {} }], outputs: [], questions: [], attempts: 2 });

/** The checkpoints, to write: each with what holds there, how code checks it, and the questions to copies of the agents. */
export function RouteFields({ gates, onChange: setGates }: { gates: RouteGate[]; onChange: (gates: RouteGate[]) => void }) {
  const set = (i: number, g: Partial<RouteGate>) => setGates(gates.map((x, j) => j === i ? { ...x, ...g } : x));
  const setQ = (i: number, k: number, q: Partial<RouteQuestion>) =>
    set(i, { questions: gates[i].questions.map((x, j) => j === k ? { ...x, ...q } : x) });
  return (
    <div data-testid="route-fields">
      {gates.map((g, i) => (
        <div key={i} data-testid={`route-edit-gate-${i}`} style={{ borderTop: i ? rowLine : "none", paddingTop: i ? 12 : 0, marginTop: i ? 12 : 0 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input aria-label="id" value={g.id} onChange={(e) => set(i, { id: e.target.value })} style={{ ...field, width: 110, fontFamily: MONO }} />
            <input aria-label="what holds there" data-testid={`route-edit-goal-${i}`} value={g.goal} placeholder="what holds there"
              onChange={(e) => set(i, { goal: e.target.value })} style={{ ...field, flex: "1 1 220px" }} />
            <button style={btnSecondary({ padding: "4px 10px" })}
              onClick={() => setGates(gates.filter((_, j) => j !== i))}>Remove</button>
          </div>
          {g.world.map((w, k) => (
            <div key={k} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6, alignItems: "center" }}>
              <span style={{ color: C.mut }}>checked:</span>
              <select aria-label="check" value={w.kind} style={field} onChange={(e) => set(i, { world: g.world.map((x, j) => j === k
                ? { kind: e.target.value as RouteCheck["kind"], args: {} } : x) })}>
                {Object.entries(CHECKS).map(([kind, c]) => <option key={kind} value={kind}>{c.words}</option>)}
              </select>
              {CHECKS[w.kind].arg && <input aria-label={CHECKS[w.kind].arg} value={w.args[CHECKS[w.kind].arg!] ?? ""} placeholder={CHECKS[w.kind].hint}
                onChange={(e) => set(i, { world: g.world.map((x, j) => j === k ? { kind: x.kind, args: { [CHECKS[x.kind].arg!]: e.target.value } } : x) })}
                style={{ ...field, flex: "1 1 200px", fontFamily: MONO }} />}
              {g.world.length > 1 && <button style={btnSecondary({ padding: "2px 8px" })} onClick={() => set(i, { world: g.world.filter((_, j) => j !== k) })}>×</button>}
            </div>))}
          {g.world.length < 4 && <button style={btnSecondary({ padding: "2px 10px", marginTop: 6 })}
            onClick={() => set(i, { world: [...g.world, { kind: "tests_pass", args: {} }] })}>Another check</button>}
          {g.questions.map((q, k) => (
            <div key={k} data-testid={`route-edit-question-${i}-${k}`} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
              <input aria-label="question" value={q.text} placeholder="a question on the task, hidden from the agents"
                onChange={(e) => setQ(i, k, { text: e.target.value })} style={{ ...field, flex: "1 1 260px" }} />
              <select aria-label="answered as" value={q.schema} style={field}
                onChange={(e) => setQ(i, k, { schema: e.target.value as RouteQuestion["schema"], expected: "", choices: e.target.value === "enum" ? [] : undefined })}>
                {Object.entries(SCHEMAS).map(([s, words]) => <option key={s} value={s}>{words}</option>)}
              </select>
              {q.schema === "enum" && <input aria-label="choices" value={(q.choices ?? []).join(", ")} placeholder="the answers there are, by commas"
                onChange={(e) => setQ(i, k, { choices: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} style={{ ...field, flex: "1 1 160px" }} />}
              <input aria-label="expected answer" value={q.expected} placeholder="the answer" onChange={(e) => setQ(i, k, { expected: e.target.value })}
                style={{ ...field, width: 120 }} />
              <label style={{ fontSize: 13, color: C.mut }}><input type="checkbox" checked={!!q.sure} onChange={(e) => setQ(i, k, { sure: e.target.checked })} /> confirmed</label>
              <button style={btnSecondary({ padding: "2px 8px" })} onClick={() => set(i, { questions: g.questions.filter((_, j) => j !== k) })}>×</button>
            </div>))}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
            {g.questions.length < 3 && <button data-testid={`route-edit-ask-${i}`} style={btnSecondary({ padding: "2px 10px" })}
              onClick={() => set(i, { questions: [...g.questions, { text: "", schema: "yesno", expected: "" }] })}>A question</button>}
            <label style={{ fontSize: 13, color: C.mut }}><input type="checkbox" checked={g.ask !== false}
              onChange={(e) => set(i, { ask: e.target.checked ? undefined : false })} /> ask the agents</label>
            <label style={{ fontSize: 13, color: C.mut }}>a piece goes again at most{" "}
              <input aria-label="attempts" type="number" min={1} max={10} value={g.attempts ?? 2}
                onChange={(e) => set(i, { attempts: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })} style={{ ...field, width: 56 }} /> times</label>
          </div>
        </div>))}
      {gates.length < 5 && <button data-testid="route-edit-add" style={btnSecondary({ marginTop: gates.length ? 12 : 0 })}
        onClick={() => setGates([...gates, NEW_GATE(gates.length + 1)])}>{gates.length ? "Another checkpoint" : "Write the checkpoints"}</button>}
    </div>
  );
}

const ACTIVE = new Set(["queued", "running"]);

/** Checkpoints suggested on the computer: its lead's planner reads the task and
 *  the code, and an agent of another kind, where there is one, reads the task
 *  again; a question both answer alike is confirmed. They fill the fields above. */
export function SuggestRoute({ machine, repo, task, onRoute }: { machine?: Machine; repo: string; task: string; onRoute: (gates: RouteGate[]) => void }) {
  const [job, setJob] = useState<string | null>(null);
  const [error, setError] = useState("");
  const agents = machine?.agents ?? [];
  const agent = agents.includes("claude-code") || !agents.length ? "claude-code" : agents[0];
  const reader = agents.find((a) => a !== agent && (a === "claude-code" || a === "codex")) ?? agent;
  const runs = !!machine?.online && !!machine.jobs?.includes("route_plan");
  const got = useQuery({ queryKey: ["machine-job", job], queryFn: () => api.machineJob(job!), enabled: !!job,
    refetchInterval: (q) => (!q.state.data || ACTIVE.has(q.state.data.state) ? 3000 : false) });
  const state = got.data?.state;
  const route = state === "done" ? (got.data?.progress.result as { route?: RouteGate[] } | undefined)?.route : undefined;
  useEffect(() => {
    if (route) onRoute(route.map(plain));
    // once per finished job
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job, !!route]);
  const busy = !!job && (!state || ACTIVE.has(state));
  const said = error || (state && !ACTIVE.has(state) && state !== "done" ? (got.data?.error ? machineWords(got.data.error) : `the suggestion ${state}`) : "")
    || (route && !route.length ? "Nothing was suggested: write them yourself, or leave them to its lead's planner." : "");
  const suggest = () => {
    setError(""); setJob(null);
    api.queueRoutePlan(machine!.machine_id, { repo, text: task.trim(), agent, reader })
      .then((j) => setJob(j.job_id), (e: Error) => setError(errorWords(e.message)));
  };
  return (
    <div data-testid="route-suggest" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 12, fontSize: 13 }}>
      <button data-testid="route-suggest-ask" style={btnSecondary({ padding: "4px 12px" })} disabled={!runs || !repo || !task.trim() || busy}
        onClick={suggest}>{busy ? "Suggesting…" : "Suggest"}</button>
      <span style={{ flex: "1 1 200px", color: said ? C.red : C.mut }}>
        {said || (!machine || !repo ? "Needs your computer that has the repository."
          : !machine.online ? `${machine.host || "That computer"} is not on.`
          : !runs ? `${machine.host || "That computer"} does not suggest checkpoints: update axor-wrap there.`
          : busy ? `On ${machine.host || "your computer"}: two agents read the task and the code, a few minutes.`
          : route ? "Filled in above: change what is wrong. A wrong check stops good work."
          : `Its lead's planner on ${machine.host || "your computer"} writes them${reader !== agent ? ", and an agent of another kind reads the task again" : ""}: a question both answer alike is confirmed.`)}</span>
    </div>
  );
}
