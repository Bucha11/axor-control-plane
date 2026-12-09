// Mockup 1 of docs/ui-swarm-route-v0.1.md §11 — the route builder.
// The "Fix a bug" template, one gate open (its four parts), and the warning
// "this gate holds before the start" after "Check the route".
import { useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";

const C = {
  bg: "#0F1115", panel: "#171A21", field: "#0F1115", line: "#262B36", row: "#20242D",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", green: "#4CC38A", accent: "#7C9CFF", steel: "#9DB4FF",
};
const SANS = "Inter, system-ui, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const GATES = [
  ["Reproduce", "The bug shows on a command"],
  ["Failing test", "A new test fails before the fix"],
  ["Fix", "The new test passes"],
  ["All green", "Every test passes on the commit"],
  ["Review", "The change is reviewed"],
];

const field = { background: C.field, border: `1px solid ${C.line}`, borderRadius: 8, color: C.text, fontSize: 13.5,
  padding: "7px 9px", fontFamily: SANS, boxSizing: "border-box", width: "100%" };
const lab = { fontSize: 12, color: C.dim, display: "block", marginBottom: 4 };

function Head({ children, right }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 600, color: C.dim,
      letterSpacing: "0.06em", margin: "18px 0 8px" }}><span>{children}</span>
      {right && <span style={{ letterSpacing: 0, fontWeight: 500 }}>{right}</span>}</div>
  );
}

function Select({ value, w }) {
  return <div style={{ ...field, width: w, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
    {value}<ChevronDown size={14} color={C.dim} /></div>;
}

function OpenGate() {
  return (
    <div style={{ padding: "0 16px 16px", borderTop: `1px solid ${C.row}` }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 10, marginTop: 14 }}>
        <label><span style={lab}>Name</span><div style={field}>Fix</div></label>
        <label><span style={lab}>What must be true</span><div style={field}>The new test passes</div></label>
      </div>

      <Head>1 · CHECKED IN THE WORLD</Head>
      <div style={{ display: "flex", gap: 8 }}>
        <Select value="Tests pass" w={220} />
        <div style={{ ...field, flex: 1, fontFamily: MONO, fontSize: 12.5 }}>tests/test_login_timeout.py</div>
        <span style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "6px 8px" }}><Trash2 size={13} color={C.mut} /></span>
      </div>
      <div style={{ fontSize: 12.5, color: C.dim, marginTop: 6 }}>
        Picked from a menu: tests pass · a file or symbol exists / is gone · a command exits with N · a commit is on the
        branch and builds · an own script under <span style={{ fontFamily: MONO }}>.axor/checks/</span> (path and hash shown)</div>

      <Head right={<span style={{ color: C.amber }}>The agents never see these questions</span>}>2 · ASKED OF THE AGENTS</Head>
      {[["Where is the retry limit set?", "a file path", "src/auth/retry.py", "this leg's nodes"],
        ["How many retries does login allow now?", "a number", "as the check shows", "every live node"]].map(([q, t, e, a], i) => (
        <div key={q} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1.3fr 1.2fr", gap: 8, padding: "8px 0",
          borderTop: i ? `1px solid ${C.row}` : "none" }}>
          <label><span style={lab}>Question</span><div style={field}>{q}</div></label>
          <label><span style={lab}>Answer is</span><Select value={t} /></label>
          <label><span style={lab}>Expected</span><div style={{ ...field, color: e.startsWith("as") ? C.dim : C.text }}>{e}</div></label>
          <label><span style={lab}>Ask</span><Select value={a} /></label>
        </div>
      ))}
      <div style={{ fontSize: 12.5, color: C.dim, marginTop: 4 }}>
        No free-text answers: code checks the answer, not a model.</div>

      <Head>3 · THE LEG UP TO THIS GATE</Head>
      <div style={{ display: "flex", gap: 10 }}>
        {[["Tokens", "400 000"], ["Minutes", "40"], ["Variants side by side", "3"], ["Attempts at most", "3"]].map(([l, v]) => (
          <label key={l}><span style={lab}>{l}</span><div style={{ ...field, width: 130 }}>{v}</div></label>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  const [checked, setChecked] = useState(true);
  const [source, setSource] = useState("template");
  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: SANS, padding: "28px 24px" }}>
      <div style={{ maxWidth: 880, margin: "0 auto" }}>
        <div style={{ color: C.mut, fontSize: 13.5, marginBottom: 12 }}>‹ Agents</div>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>New swarm</h1>
        <div style={{ fontSize: 14, color: C.mut, margin: "4px 0 16px" }}>Which points must the work pass?</div>

        <label><span style={lab}>Task</span><div style={{ ...field, fontSize: 14.5 }}>Login times out for slow users · acme/web</div></label>
        <div style={{ display: "flex", gap: 8, margin: "12px 0 6px" }}>
          {[["template", "A template"], ["lead", "The lead drafts it"], ["scratch", "From scratch"]].map(([v, l]) => (
            <button key={v} onClick={() => setSource(v)} style={{ background: source === v ? "#2A2F3A" : C.panel, color: source === v ? C.text : C.mut,
              border: `1px solid ${C.line}`, borderRadius: 10, padding: "7px 12px", fontSize: 13.5, cursor: "pointer" }}>{l}</button>
          ))}
          {source === "template" && <Select value="Fix a bug" w={200} />}
        </div>
        {source === "lead" && <div style={{ fontSize: 13, color: C.mut, marginBottom: 6 }}>
          Drafted by the lead from the task: each gate is marked “proposed by an agent” and accepted by hand.
          The lead never sees the questions to the agents.</div>}

        <ol style={{ padding: 0, margin: "14px 0 0" }}>
          {GATES.map(([name, truth], i) => {
            const open = i === 2;
            const warn = checked && i === 3;
            return (
              <li key={name} style={{ listStyle: "none", background: C.panel, borderRadius: 14, marginBottom: 10,
                border: `1px solid ${warn ? C.amber : source === "lead" ? C.steel : C.line}` }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px" }}>
                  <span style={{ width: 22, height: 22, borderRadius: "50%", border: `1px solid ${C.line}`, display: "grid",
                    placeItems: "center", fontSize: 12, color: C.mut }}>{i + 1}</span>
                  <span style={{ flex: 1 }}>
                    <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{name}</span>
                    <span style={{ display: "block", fontSize: 13, color: C.mut }}>{truth}</span>
                  </span>
                  {source === "lead" && <>
                    <span style={{ fontSize: 12, fontWeight: 600, padding: "4px 9px", borderRadius: 999, color: C.steel,
                      background: "rgba(124,156,255,.12)" }}>proposed by an agent</span>
                    <span style={{ border: `1px solid ${C.line}`, borderRadius: 10, padding: "4px 10px", fontSize: 12.5 }}>Accept</span>
                  </>}
                  <ChevronDown size={16} color={C.dim} style={{ transform: open ? "rotate(180deg)" : "none" }} />
                </div>
                {warn && <div style={{ margin: "0 16px 12px", fontSize: 13, color: C.amber }}>
                  This gate measures nothing: it already holds before the start (all tests pass on main right now).</div>}
                {open && <OpenGate />}
              </li>
            );
          })}
        </ol>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 4, border: `1px solid ${C.line}`, borderRadius: 10,
          padding: "6px 12px", fontSize: 13.5 }}><Plus size={13} /> a gate</span>

        <div style={{ marginTop: 18, fontSize: 13, color: C.mut }}>
          “Check the route” runs every check on the repository as it is now. It flags:
          a gate that already holds · a check that cannot run · budgets above the Policy's ceiling · a question the task or
          the repository shows (the agents would see it).</div>
        <div style={{ display: "flex", gap: 8, marginTop: 12, alignItems: "center" }}>
          <button onClick={() => setChecked(!checked)} style={{ background: "none", border: `1px solid ${C.line}`, borderRadius: 12,
            padding: "10px 18px", color: C.text, fontWeight: 600, fontSize: 14.5, cursor: "pointer" }}>Check the route</button>
          <button style={{ background: C.text, color: C.bg, border: "none", borderRadius: 12, padding: "10px 18px",
            fontWeight: 600, fontSize: 14.5 }}>Start</button>
          <span style={{ fontSize: 12.5, color: C.dim }}>5 gates · 5 questions · budget 870k · on team runner build-1 ·
            <span style={{ fontFamily: MONO }}> route:3a91c0</span> — Start signs the route</span>
        </div>
      </div>
    </div>
  );
}
