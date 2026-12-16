// The route before a swarm starts (docs/ui-swarm-route-v0.1.md §2): which
// gates the work must pass. A gate is checked in the world — picked from a
// menu, never free text — and may ask the agents questions they never see.
// "Check the route" runs the checks on the repository as it is now; "Start"
// signs the route. Large screens only: a phone starts a swarm from a template.
import { useMemo, useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { navigate } from "../router";
import { C, MONO, SANS, btn, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine } from "../components/Look";
import { useNarrow } from "../useNarrow";
import { ExampleNote } from "./Swarm";
import { FIX_A_BUG, exampleRun } from "../swarm/demo";
import {
  ANSWER_WORDS, ASK_WORDS, CHECK_WORDS, tokens,
  type AnswerType, type CheckKind, type Gate, type Question,
} from "../swarm/model";

/** The Policy's ceiling for one swarm (example). */
const CEILING = 1_000_000;

type Source = "template" | "lead" | "scratch";

const TEMPLATES: Record<string, Gate[]> = {
  "Fix a bug": FIX_A_BUG,
  "A feature": [
    { id: "spec", name: "Agreed behaviour", truth: "A test describes the feature and fails", variants: 1, attempts: 3,
      checks: [{ kind: "tests", target: "tests/test_feature.py fails" }], questions: [], budget: { tokens: 150_000, minutes: 20 } },
    { id: "build", name: "Built", truth: "The feature's tests pass", variants: 2, attempts: 3,
      checks: [{ kind: "tests", target: "tests/test_feature.py" }], questions: [], budget: { tokens: 500_000, minutes: 60 } },
    { id: "green", name: "All green", truth: "Every test passes on the commit", variants: 1, attempts: 3,
      checks: [{ kind: "tests", target: "all tests" }], questions: [], budget: { tokens: 120_000, minutes: 20 } },
  ],
  "A migration": [
    { id: "plan", name: "Plan", truth: "The migration file exists", variants: 1, attempts: 2,
      checks: [{ kind: "exists", target: "migrations/0042_*.py" }], questions: [], budget: { tokens: 100_000, minutes: 15 } },
    { id: "apply", name: "Applies", truth: "The migration applies and rolls back", variants: 1, attempts: 3,
      checks: [{ kind: "command", target: "make migrate-check → exit 0" }], questions: [], budget: { tokens: 200_000, minutes: 30 } },
  ],
  "Refactor, same behaviour": [
    { id: "pin", name: "Behaviour pinned", truth: "Tests cover the code to move", variants: 1, attempts: 2,
      checks: [{ kind: "tests", target: "all tests" }], questions: [], budget: { tokens: 100_000, minutes: 15 } },
    { id: "move", name: "Moved", truth: "The old module is gone, tests still pass", variants: 2, attempts: 3,
      checks: [{ kind: "absent", target: "src/legacy/utils.py" }, { kind: "tests", target: "all tests" }], questions: [],
      budget: { tokens: 400_000, minutes: 50 } },
  ],
};

/** What the lead drafted from the task: no questions (the lead never sees them). */
const LEAD_DRAFT: Gate[] = FIX_A_BUG.map((g) => ({ ...g, questions: [], proposed: true, accepted: false }));

/** The repository as it is now (example): which checks already hold. */
const HOLDS_NOW = new Set(["all tests", "fix/login-timeout builds"]);

interface Problem { gate: string; level: "warn" | "error"; text: string }

function checkRoute(gates: Gate[], task: string): Problem[] {
  const out: Problem[] = [];
  for (const g of gates) {
    if (!g.checks.length || g.checks.some((c) => !c.target.trim())) {
      out.push({ gate: g.id, level: "error", text: "A gate must check something in the world. Questions to the agents alone are not enough: they check what an agent understood, not what was done." });
    } else if (g.checks.every((c) => HOLDS_NOW.has(c.target.trim()))) {
      out.push({ gate: g.id, level: "warn", text: "This gate measures nothing: it already holds before the start." });
    }
    for (const c of g.checks) {
      if (c.kind === "script" && !c.target.startsWith(".axor/checks/")) {
        out.push({ gate: g.id, level: "error", text: `The check script must be under .axor/checks/ (agents cannot change it there): ${c.target}` });
      }
    }
    for (const q of g.questions) {
      const words = q.text.trim().toLowerCase();
      if (words && task.toLowerCase().includes(words)) {
        out.push({ gate: g.id, level: "error", text: `The question “${q.text}” is in the task: the agents can see it, so it checks nothing. Change it to save.` });
      }
    }
  }
  const sum = gates.reduce((s, g) => s + g.budget.tokens, 0);
  if (sum > CEILING) {
    out.push({ gate: "", level: "error", text: `The legs' budgets add up to ${tokens(sum)}; the Policy allows ${tokens(CEILING)} for one swarm.` });
  }
  return out;
}

function routeHash(gates: Gate[]): string {
  let h = 0;
  for (const ch of JSON.stringify(gates.map(({ proposed, accepted, ...g }) => g))) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `route:${h.toString(16).padStart(8, "0").slice(0, 6)}`;
}

const field: React.CSSProperties = {
  background: "#0F1115", border: `1px solid ${C.line}`, borderRadius: 8, color: C.text, fontFamily: SANS,
  fontSize: 13.5, padding: "6px 8px", minWidth: 0,
};
const label: React.CSSProperties = { fontSize: 12, color: C.dim, display: "block", marginBottom: 4 };

function GateEditor({ g, set, problems, index, remove, locked }: {
  g: Gate; set: (g: Gate) => void; problems: Problem[]; index: number; remove: () => void; locked: boolean;
}) {
  const [open, setOpen] = useState(index === 0 || problems.length > 0);
  const err = problems.some((p) => p.level === "error");
  const warn = problems.some((p) => p.level === "warn");
  const q = (i: number, patch: Partial<Question>) =>
    set({ ...g, questions: g.questions.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <li data-testid={`builder-gate-${g.id}`} style={{ listStyle: "none", background: C.panel, borderRadius: 14, marginBottom: 10,
      border: `1px solid ${err ? C.red : warn ? C.amber : g.proposed && !g.accepted ? C.steel : C.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px" }}>
        <span style={{ width: 22, height: 22, borderRadius: "50%", border: `1px solid ${C.line}`, display: "grid",
          placeItems: "center", fontSize: 12, color: C.mut, flex: "none" }}>{index + 1}</span>
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open}
          style={{ flex: 1, minWidth: 0, background: "none", border: "none", textAlign: "left", cursor: "pointer",
            color: C.text, fontFamily: SANS, padding: 0 }}>
          <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{g.name || "Untitled gate"}</span>
          <span style={{ display: "block", fontSize: 13, color: C.mut }}>{g.truth}</span>
        </button>
        {locked && <Pill tone="gray">passed</Pill>}
        {g.proposed && !g.accepted && (
          <>
            <Pill tone="blue">proposed by an agent</Pill>
            <button data-testid={`accept-${g.id}`} onClick={() => set({ ...g, accepted: true })}
              style={btnSecondary({ padding: "4px 10px", fontSize: 12.5 })}>Accept</button>
          </>
        )}
        <ChevronDown size={16} style={{ color: C.dim, transform: open ? "rotate(180deg)" : "none", flex: "none" }} />
      </div>
      {problems.map((p, i) => (
        <p key={i} data-testid={`builder-problem-${g.id}`} data-level={p.level}
          style={{ margin: "0 14px 10px", fontSize: 13, color: p.level === "error" ? C.red : C.amber }}>{p.text}</p>
      ))}
      {open && (
        <fieldset disabled={locked} style={{ border: "none", margin: 0, padding: "0 14px 14px", borderTop: rowLine }}>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "1fr 2fr", marginTop: 12 }}>
            <label><span style={label}>Name</span>
              <input data-testid="gate-name" value={g.name} onChange={(e) => set({ ...g, name: e.target.value })} style={{ ...field, width: "100%" }} /></label>
            <label><span style={label}>What must be true</span>
              <input value={g.truth} onChange={(e) => set({ ...g, truth: e.target.value })} style={{ ...field, width: "100%" }} /></label>
          </div>

          <SectionHead style={{ margin: "16px 0 8px", padding: 0 }}>Checked in the world</SectionHead>
          {g.checks.map((c, i) => (
            <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              <select data-testid="check-kind" value={c.kind} style={field}
                onChange={(e) => set({ ...g, checks: g.checks.map((x, j) => (j === i ? { ...x, kind: e.target.value as CheckKind } : x)) })}>
                {(Object.keys(CHECK_WORDS) as CheckKind[]).map((k) => <option key={k} value={k}>{CHECK_WORDS[k]}</option>)}
              </select>
              <input data-testid="check-target" value={c.target} placeholder={c.kind === "script" ? ".axor/checks/…" : "what exactly"}
                onChange={(e) => set({ ...g, checks: g.checks.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)) })}
                style={{ ...field, flex: 1, fontFamily: MONO, fontSize: 12.5 }} />
              {c.hash && <span style={{ fontFamily: MONO, fontSize: 12, color: C.dim, alignSelf: "center" }}>{c.hash}</span>}
              <button aria-label="remove check" onClick={() => set({ ...g, checks: g.checks.filter((_, j) => j !== i) })}
                style={btn({ padding: "4px 8px" })}><Trash2 size={13} /></button>
            </div>
          ))}
          <button data-testid="add-check" onClick={() => set({ ...g, checks: [...g.checks, { kind: "tests", target: "" }] })}
            style={btn({ padding: "4px 10px", fontSize: 12.5 })}><Plus size={12} /> a check</button>

          <SectionHead style={{ margin: "16px 0 8px", padding: 0 }} right="The agents never see these questions">
            Asked of the agents</SectionHead>
          {!g.questions.length && <p style={{ fontSize: 13, color: C.dim, margin: "0 0 6px" }}>
            No questions: this gate checks only the world, and the run screen says so.</p>}
          {g.questions.map((x, i) => (
            <div key={x.id} data-testid="question" style={{ display: "grid", gap: 6, padding: "8px 0", borderTop: i ? rowLine : "none",
              gridTemplateColumns: "2fr 1fr 1.3fr 1fr auto", alignItems: "end" }}>
              <label><span style={label}>Question</span>
                <input value={x.text} onChange={(e) => q(i, { text: e.target.value })} style={{ ...field, width: "100%" }} /></label>
              <label><span style={label}>Answer is</span>
                <select value={x.type} onChange={(e) => q(i, { type: e.target.value as AnswerType })} style={{ ...field, width: "100%" }}>
                  {(Object.keys(ANSWER_WORDS) as AnswerType[]).map((k) => <option key={k} value={k}>{ANSWER_WORDS[k]}</option>)}
                </select></label>
              <label><span style={label}>Expected</span>
                <input value={x.expected} placeholder="as the check shows" onChange={(e) => q(i, { expected: e.target.value })}
                  style={{ ...field, width: "100%" }} /></label>
              <label><span style={label}>Ask</span>
                <select value={x.ask} onChange={(e) => q(i, { ask: e.target.value as Question["ask"] })} style={{ ...field, width: "100%" }}>
                  {(Object.keys(ASK_WORDS) as Question["ask"][]).map((k) => <option key={k} value={k}>{ASK_WORDS[k]}</option>)}
                </select></label>
              <button aria-label="remove question" onClick={() => set({ ...g, questions: g.questions.filter((_, j) => j !== i) })}
                style={btn({ padding: "6px 8px" })}><Trash2 size={13} /></button>
            </div>
          ))}
          <button data-testid="add-question" onClick={() => set({ ...g, questions: [...g.questions,
            { id: `q${Date.now()}`, text: "", type: "yesno", expected: "", ask: "leg" }] })}
            style={btn({ padding: "4px 10px", fontSize: 12.5, marginTop: 4 })}><Plus size={12} /> a question</button>

          <SectionHead style={{ margin: "16px 0 8px", padding: 0 }}>The leg up to this gate</SectionHead>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {([["Tokens", "tokens"], ["Minutes", "minutes"]] as const).map(([l, k]) => (
              <label key={k}><span style={label}>{l}</span>
                <input type="number" min={1} value={g.budget[k]} style={{ ...field, width: 120 }}
                  onChange={(e) => set({ ...g, budget: { ...g.budget, [k]: Number(e.target.value) || 0 } })} /></label>
            ))}
            <label><span style={label}>Variants side by side</span>
              <input type="number" min={1} max={5} value={g.variants} style={{ ...field, width: 90 }}
                onChange={(e) => set({ ...g, variants: Math.max(1, Number(e.target.value) || 1) })} /></label>
            <label><span style={label}>Attempts at most</span>
              <input type="number" min={1} max={5} value={g.attempts} style={{ ...field, width: 90 }}
                onChange={(e) => set({ ...g, attempts: Math.max(1, Number(e.target.value) || 1) })} /></label>
            <button onClick={remove} style={{ ...btn({ padding: "6px 10px", fontSize: 12.5, color: C.red }), alignSelf: "end",
              marginLeft: "auto" }}>Remove the gate</button>
          </div>
        </fieldset>
      )}
    </li>
  );
}

export default function RouteBuilder({ from, task: asked }: { from?: string; task?: string }) {
  const narrow = useNarrow();
  const base = from ? exampleRun(from) : undefined;
  const [source, setSource] = useState<Source>(base ? "template" : "template");
  const [template, setTemplate] = useState("Fix a bug");
  const [task, setTask] = useState(base?.task ?? asked ?? "Login times out for slow users");
  const [gates, setGates] = useState<Gate[]>(() => (base ? base.route : FIX_A_BUG).map((g) => ({ ...g })));
  const [checked, setChecked] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [started, setStarted] = useState(false);
  const passedIds = new Set(base?.results.filter((r) => r.state === "passed" || r.state === "passed_unasked").map((r) => r.gate));
  const problems = useMemo(() => (checked ? checkRoute(gates, task) : []), [checked, gates, task]);
  const unaccepted = gates.filter((g) => g.proposed && !g.accepted).length;
  const blocking = problems.filter((p) => p.level === "error").length;
  const pick = (s: Source, name = template) => {
    setSource(s); setChecked(false); setConfirm(false);
    setGates(s === "template" ? (TEMPLATES[name] ?? []).map((g) => ({ ...g }))
      : s === "lead" ? LEAD_DRAFT.map((g) => ({ ...g }))
        : [{ id: `g${Date.now()}`, name: "", truth: "", checks: [{ kind: "tests", target: "" }], questions: [],
          budget: { tokens: 100_000, minutes: 15 }, variants: 1, attempts: 3 }]);
  };

  if (narrow) {
    return (
      <div style={{ fontFamily: SANS, color: C.text }}>
        <ExampleNote />
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: 0 }}>New swarm</h1>
        <p data-testid="builder-phone" style={{ fontSize: 14, color: C.mut }}>
          Gates are edited on a large screen. From here, start a swarm from a ready template:</p>
        {Object.keys(TEMPLATES).map((t) => (
          <div key={t} style={{ display: "flex", alignItems: "center", padding: "10px 0", borderTop: rowLine }}>
            <span style={{ flex: 1 }}>{t}<span style={{ display: "block", fontSize: 12.5, color: C.dim }}>
              {TEMPLATES[t].map((g) => g.name).join(" → ")}</span></span>
          </div>
        ))}
      </div>
    );
  }

  const sum = gates.reduce((s, g) => s + g.budget.tokens, 0);
  const qs = gates.reduce((s, g) => s + g.questions.length, 0);
  return (
    <div data-testid="route-builder" style={{ maxWidth: 900, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <button onClick={() => navigate(base ? `govern/swarm/${encodeURIComponent(base.id)}` : "govern")}
        style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontSize: 13.5, padding: 0, marginBottom: 10 }}>
        ‹ {base ? base.task : "Agents"}</button>
      <ExampleNote />
      <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>{base ? "Change the route" : "New swarm"}</h1>
      <p style={{ fontSize: 14, color: C.mut, margin: "4px 0 16px" }}>Which points must the work pass?</p>

      {!base && (
        <>
          <label style={{ display: "block", marginBottom: 12 }}><span style={label}>Task</span>
            <input data-testid="builder-task" value={task} onChange={(e) => { setTask(e.target.value); setChecked(false); }}
              style={{ ...field, width: "100%", fontSize: 14.5 }} /></label>
          <div role="group" aria-label="where the route comes from" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
            {([["template", "A template"], ["lead", "The lead drafts it"], ["scratch", "From scratch"]] as [Source, string][]).map(([s, l]) => (
              <button key={s} data-testid={`source-${s}`} aria-pressed={source === s} onClick={() => pick(s)}
                style={btn({ padding: "6px 12px", color: source === s ? C.text : C.mut,
                  background: source === s ? "#2A2F3A" : C.panel })}>{l}</button>
            ))}
            {source === "template" && (
              <select data-testid="template" value={template} style={field}
                onChange={(e) => { setTemplate(e.target.value); pick("template", e.target.value); }}>
                {Object.keys(TEMPLATES).map((t) => <option key={t}>{t}</option>)}
              </select>
            )}
          </div>
          {source === "lead" && <p data-testid="lead-note" style={{ fontSize: 13, color: C.mut, margin: "-4px 0 12px" }}>
            Drafted by the lead from the task. Accept each gate by hand. The lead never sees the questions to the agents:
            add them yourself.</p>}
        </>
      )}

      <ol style={{ padding: 0, margin: 0 }}>
        {gates.map((g, i) => (
          <GateEditor key={g.id} g={g} index={i} locked={passedIds.has(g.id)}
            problems={problems.filter((p) => p.gate === g.id)}
            set={(n) => { setGates(gates.map((x) => (x.id === g.id ? n : x))); setConfirm(false); }}
            remove={() => setGates(gates.filter((x) => x.id !== g.id))} />
        ))}
      </ol>
      <button data-testid="add-gate" onClick={() => setGates([...gates, { id: `g${Date.now()}`, name: "", truth: "",
        checks: [{ kind: "tests", target: "" }], questions: [], budget: { tokens: 100_000, minutes: 15 }, variants: 1, attempts: 3 }])}
        style={btn({ padding: "6px 12px" })}><Plus size={13} /> a gate</button>

      {problems.filter((p) => !p.gate).map((p, i) => (
        <p key={i} data-testid="builder-problem-route" style={{ color: C.red, fontSize: 13.5 }}>{p.text}</p>
      ))}
      {checked && !problems.length && <p data-testid="builder-ok" style={{ color: C.green, fontSize: 13.5 }}>
        Every check runs, none holds before the start, the budget fits.</p>}

      <div style={{ display: "flex", gap: 8, marginTop: 18, alignItems: "center", flexWrap: "wrap" }}>
        <button data-testid="check-route" onClick={() => setChecked(true)} style={btnSecondary()}>Check the route</button>
        <button data-testid="start-swarm" disabled={!checked || blocking > 0 || unaccepted > 0 || !gates.length}
          onClick={() => setConfirm(true)}
          style={btnPrimary({ opacity: !checked || blocking || unaccepted || !gates.length ? 0.5 : 1 })}>
          {base ? "Sign the new route" : "Start"}</button>
        <span style={{ fontSize: 12.5, color: C.dim }}>
          {unaccepted ? `${unaccepted} gate${unaccepted === 1 ? "" : "s"} to accept` : !checked ? "check the route first"
            : blocking ? `${blocking} to fix` : ""}</span>
      </div>

      {confirm && !started && (
        <section data-testid="start-summary" style={{ background: C.panel, border: `1px solid ${C.steel}`, borderRadius: 14,
          padding: 16, marginTop: 14, fontSize: 14 }}>
          <div>{gates.length} gates · {qs} question{qs === 1 ? "" : "s"} · budget {tokens(sum)} · on team runner build-1</div>
          <div style={{ fontFamily: MONO, fontSize: 12.5, color: C.dim, marginTop: 4 }}>{routeHash(gates)}</div>
          <p style={{ fontSize: 13, color: C.mut, margin: "8px 0 12px" }}>
            Starting signs this route. After that it changes only through “Change the route”.</p>
          <button data-testid="start-confirm" onClick={() => setStarted(true)} style={btnPrimary()}>Sign and start</button>
        </section>
      )}
      {started && (
        <p data-testid="start-done" style={{ fontSize: 14, color: C.mut, marginTop: 14 }}>
          The route is signed. Swarms do not run on the plane yet, so nothing started: open an example run to see where it would go.{" "}
          <button onClick={() => navigate("govern/swarm/swarm-login-timeout")} style={{ background: "none", border: "none",
            color: C.steel, cursor: "pointer", padding: 0, fontSize: 14 }}>Example run →</button></p>
      )}
    </div>
  );
}
