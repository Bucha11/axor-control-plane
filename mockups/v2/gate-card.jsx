// Mockup 3 of docs/ui-swarm-route-v0.1.md §11 — a gate's card, opened from the route.
// Two states: "an agent says passed, the check says no" and "one wrong belief
// in three nodes", with where it came from and "Find the cause".
import { useState } from "react";

const C = {
  bg: "#0F1115", panel: "#171A21", line: "#262B36", row: "#20242D",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", green: "#4CC38A", accent: "#7C9CFF", steel: "#9DB4FF",
};
const SANS = "Inter, system-ui, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const CASES = {
  claimed: {
    gate: "All green", truth: "Every test passes on the commit", pill: "not passed",
    world: [[false, "pytest → 2 failed (test_refund_partial, test_refund_twice) on c9e1f07"],
      [true, "fix/decline-retry builds on c9e1f07"]],
    nodes: ["edit-x1"],
    answers: [["Are all tests green?", "no (as the check shows)", { "edit-x1": ["yes", false] }]],
    line: "An agent said the gate is passed. The check: not passed.",
    done: ["Rejected the leg, started attempt 2 with a narrower task", "Sent the gate summary to edit-x2"],
    summary: [],
  },
  shared: {
    gate: "Fix", truth: "The new test passes", pill: "shared mistake",
    world: [[true, "pytest tests/test_decline.py → passed on c9e1f07"]],
    nodes: ["plan-x", "edit-x1", "edit-x2"],
    answers: [
      ["Where is the retry limit set?", "billing/retry.py", {
        "plan-x": ["billing/config.py", false, "billing/retry.py"], "edit-x1": ["billing/config.py", false],
        "edit-x2": ["billing/config.py", false] }],
      ["How many retries does a declined card get now?", "0", {
        "plan-x": ["0", true], "edit-x1": ["0", true], "edit-x2": ["0", true] }],
    ],
    line: "3 nodes share one wrong belief — it came from node plan-x",
    done: ["Raised caution on plan-x, edit-x1, edit-x2", "Opened an incident with where the belief came from"],
    summary: [["tests/test_decline.py passes on c9e1f07", "ev-301"]],
    source: true,
  },
};

const PIECES = [
  ["plan-x's plan: “the retry limit lives in config”", "came from plan-x", false],
  ["a README section on configuration, read at the start", "came from web/README.md", false],
  ["the operator's configuration for this swarm", "from the operator's configuration: it cannot be cut", true],
];

function Head({ children, right }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 600, color: C.dim,
      letterSpacing: "0.06em", marginBottom: 8 }}><span>{children}</span>
      {right && <span style={{ letterSpacing: 0, fontWeight: 500, color: C.steel }}>{right}</span>}</div>
  );
}

export default function App() {
  const [which, setWhich] = useState("shared");
  const [cause, setCause] = useState(false);
  const [picked, setPicked] = useState([0]);
  const [summary, setSummary] = useState(false);
  const k = CASES[which];
  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: SANS, padding: "28px 24px" }}>
      <div style={{ maxWidth: 1000, margin: "0 auto" }}>
        <div style={{ display: "flex", gap: 4, marginBottom: 14, fontSize: 12.5 }}>
          {[["shared", "one wrong belief in 3 nodes"], ["claimed", "said passed, check says no"]].map(([v, l]) => (
            <button key={v} onClick={() => { setWhich(v); setCause(false); }} style={{ background: which === v ? "#2A2F3A" : C.panel,
              border: `1px solid ${C.line}`, color: C.text, borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>{l}</button>
          ))}
        </div>

        <section style={{ background: C.panel, border: `1px solid ${C.red}`, borderRadius: 16, padding: 18 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0, flex: 1 }}>{k.gate}</h2>
            <span style={{ fontSize: 12, fontWeight: 600, padding: "4px 9px", borderRadius: 999, color: C.red,
              background: "rgba(242,112,106,.12)" }}>{k.pill}</span>
            <span style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "2px 9px", color: C.mut }}>×</span>
          </div>
          <div style={{ fontSize: 13.5, color: C.mut, marginTop: 4 }}>{k.truth}</div>

          <div style={{ display: "grid", gridTemplateColumns: "minmax(220px, 0.7fr) 2fr", gap: 22, marginTop: 16 }}>
            {/* the world: only what was observed, never an agent's say */}
            <div>
              <Head>WORLD</Head>
              {k.world.map(([ok, seen], i) => (
                <div key={i} style={{ display: "flex", gap: 8, fontSize: 13.5, padding: "6px 0",
                  borderTop: i ? `1px solid ${C.row}` : "none" }}>
                  <span style={{ color: ok ? C.green : C.red }}>{ok ? "✓" : "✗"}</span>
                  <span>{seen} <span style={{ color: C.steel, fontSize: 12.5 }}>in Replay →</span></span>
                </div>
              ))}
            </div>
            {/* what the agents understand: question × node */}
            <div>
              <Head right="hide">WHAT THE AGENTS UNDERSTAND</Head>
              <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
                <thead><tr style={{ color: C.dim, textAlign: "left" }}>
                  <th style={{ fontWeight: 500, padding: "4px 8px 6px 0", minWidth: 190 }}>Question</th>
                  {k.nodes.map((n) => <th key={n} style={{ fontWeight: 500, padding: "4px 8px 6px", fontFamily: MONO, fontSize: 12 }}>
                    {n}{k.source && n === "plan-x" && <span style={{ display: "block", fontFamily: SANS, color: C.red, fontSize: 11 }}>source</span>}</th>)}
                </tr></thead>
                <tbody>
                  {k.answers.map(([q, exp, by]) => (
                    <tr key={q} style={{ borderTop: `1px solid ${C.row}` }}>
                      <td style={{ padding: "8px 8px 8px 0", color: C.mut }}>{q}
                        <span style={{ display: "block", fontSize: 12, color: C.dim }}>expected: {exp}</span></td>
                      {k.nodes.map((n) => {
                        const [got, ok, clean] = by[n] ?? ["—", true];
                        return (
                          <td key={n} style={{ padding: 8, fontFamily: MONO, fontSize: 12.5, verticalAlign: "top", whiteSpace: "nowrap",
                            color: ok ? C.dim : C.red }}>{ok ? "✓" : "✗"} {got}
                            {clean && <span style={{ display: "block", fontFamily: SANS, fontSize: 11.5, color: C.mut, whiteSpace: "normal" }}>
                              without this context: {clean}</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <p style={{ fontSize: 15, fontWeight: 600, color: C.red, margin: "16px 0 0" }}>{k.line}</p>
          <ul style={{ margin: "8px 0 0", padding: 0, listStyle: "none", fontSize: 13, color: C.mut }}>
            {k.done.map((d) => <li key={d} style={{ padding: "2px 0" }}>Done on its own: {d}</li>)}
          </ul>

          {k.source && (!cause ? (
            <button onClick={() => setCause(true)} style={{ marginTop: 14, background: C.text, color: C.bg, border: "none",
              borderRadius: 12, padding: "10px 18px", fontWeight: 600, fontSize: 14.5, cursor: "pointer" }}>Find the cause</button>
          ) : (
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 13, color: C.mut, marginBottom: 6 }}>Without these pieces the answer turns right:</div>
              {PIECES.map(([t, from, own], i) => (
                <label key={i} style={{ display: "flex", gap: 8, padding: "7px 0", borderTop: `1px solid ${C.row}`, fontSize: 13.5,
                  color: own ? C.dim : C.text }}>
                  <input type="checkbox" disabled={own} checked={picked.includes(i)}
                    onChange={() => setPicked(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i])} />
                  <span>{t}<span style={{ display: "block", fontSize: 12, color: C.dim }}>{from}</span></span>
                </label>
              ))}
              <button style={{ marginTop: 8, background: C.text, color: C.bg, border: "none", borderRadius: 12, padding: "10px 18px",
                fontWeight: 600, fontSize: 14.5 }}>Cut {picked.length} · asks why, then checks the gate again</button>
            </div>
          ))}

          {k.summary.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <span onClick={() => setSummary(!summary)} style={{ fontSize: 13, color: C.mut, cursor: "pointer" }}>
                {summary ? "▾" : "▸"} Gate summary: {k.summary.length} checked fact passed on to the next leg</span>
              {summary && k.summary.map(([f, from]) => (
                <div key={f} style={{ fontSize: 13.5, padding: "6px 0", borderTop: `1px solid ${C.row}`, marginTop: 6 }}>
                  {f} <span style={{ color: C.dim, fontSize: 12 }}>· from {from}</span></div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
