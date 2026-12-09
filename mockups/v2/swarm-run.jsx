// Mockup 2 of docs/ui-swarm-route-v0.1.md §11 — the swarm run screen.
// A route of 5 gates; the leg in flight to "Fix" with three variants, one dropped.
// Toggle "healthy / trouble" to see how a problem earns its place on the screen.
import { useState } from "react";
import { ChevronLeft, ChevronDown } from "lucide-react";

const C = {
  bg: "#0F1115", panel: "#171A21", line: "#262B36", row: "#20242D",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", green: "#4CC38A", accent: "#7C9CFF", steel: "#9DB4FF",
};
const SANS = "Inter, system-ui, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const GATES = ["Reproduce", "Failing test", "Fix", "All green", "Review"];

// state per gate: passed | unasked | now | ahead | claimed | shared
const HEALTHY = ["passed", "passed", "now", "ahead", "ahead"];
const TROUBLE = ["passed", "unasked", "shared", "claimed", "ahead"];
const LINES = {
  shared: "3 nodes share one wrong belief — it came from node plan-x",
  claimed: "An agent said the gate is passed. The check: not passed.",
};
const COLOR = { passed: C.dim, unasked: C.dim, now: C.accent, ahead: C.dim, claimed: C.red, shared: C.red };

function Pill({ color, bg, children }) {
  return <span style={{ fontSize: 12, fontWeight: 600, padding: "4px 9px", borderRadius: 999, color,
    background: bg, whiteSpace: "nowrap" }}>{children}</span>;
}

function Station({ name, state, last, changed }) {
  const passed = state === "passed" || state === "unasked";
  const col = COLOR[state];
  const fill = state === "now" ? `linear-gradient(90deg, ${col} 50%, transparent 50%)`
    : state === "passed" ? C.dim : LINES[state] ? col : "transparent";
  return (
    <li style={{ listStyle: "none", flex: "1 1 0", minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <span style={{ width: 16, height: 16, borderRadius: "50%", boxSizing: "border-box", flex: "none",
          border: `2px solid ${passed ? C.dim : col}`, background: fill }} />
        {!last && <span style={{ flex: 1, margin: "0 6px", borderTop: `2px ${passed ? "solid" : "dotted"} ${passed ? C.dim : C.line}` }} />}
      </div>
      <div style={{ marginTop: 6, fontSize: 13.5, fontWeight: 500, color: passed || state === "ahead" ? C.mut : C.text }}>{name}</div>
      {state === "now" && <div style={{ fontSize: 12, color: C.accent }}>now here · 2 variants</div>}
      {LINES[state] && <div style={{ fontSize: 12.5, color: col, marginTop: 2, lineHeight: 1.35, paddingRight: 10 }}>{LINES[state]}</div>}
      {changed && <div style={{ fontSize: 11.5, color: C.dim, marginTop: 2 }}>route changed here · dana</div>}
    </li>
  );
}

function Lane({ name, roles, spent, dropped, why, nodes }) {
  const [open, setOpen] = useState(false);
  if (dropped) {
    return (
      <div style={{ display: "flex", gap: 10, padding: "10px 14px", borderTop: `1px solid ${C.row}`, fontSize: 13.5, color: C.dim }}>
        <span style={{ width: 76 }}>{name}</span><span style={{ flex: 1 }}>{why}</span>
        <span style={{ color: C.steel, cursor: "pointer" }}>why</span>
      </div>
    );
  }
  return (
    <div style={{ borderTop: `1px solid ${C.row}` }}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", gap: 10, alignItems: "center", padding: "10px 14px",
        fontSize: 13.5, cursor: "pointer" }}>
        <span style={{ width: 76, fontWeight: 600 }}>{name}</span>
        <span style={{ flex: 1, color: C.mut }}>{roles}</span>
        <span title={`${Math.round(spent * 400)}k of 400k tokens`} style={{ width: 90, height: 6, borderRadius: 3, background: C.row, overflow: "hidden" }}>
          <span style={{ display: "block", height: "100%", width: `${spent * 100}%`, background: spent > 0.8 ? C.amber : C.accent }} />
        </span>
        <span style={{ fontSize: 12.5, color: C.dim, width: 40 }}>going</span>
        <ChevronDown size={14} color={C.dim} style={{ transform: open ? "rotate(180deg)" : "none" }} />
      </div>
      {open && (
        <div style={{ padding: "0 14px 10px 100px" }}>
          {nodes.map(([id, model, notes]) => (
            <div key={id} style={{ display: "flex", gap: 10, padding: "4px 0", fontSize: 13, flexWrap: "wrap" }}>
              <span style={{ fontFamily: MONO, fontSize: 12.5 }}>{id}</span>
              <span style={{ color: C.dim }}>{model}</span>
              {notes.map(([t, c]) => <span key={t} style={{ color: c }}>{t}</span>)}
            </div>
          ))}
          <div style={{ fontSize: 12.5, color: C.steel, marginTop: 4 }}>who started whom → Agent trees</div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [trouble, setTrouble] = useState(false);
  const states = trouble ? TROUBLE : HEALTHY;
  const card = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16 };
  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: SANS, padding: "28px 24px" }}>
      <div style={{ maxWidth: 1000, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
          <span style={{ color: C.mut, fontSize: 13.5, display: "flex", alignItems: "center" }}><ChevronLeft size={16} /> Agents</span>
          <span style={{ display: "flex", gap: 4, fontSize: 12.5 }}>
            {[["healthy", false], ["trouble", true]].map(([l, v]) => (
              <button key={l} onClick={() => setTrouble(v)} style={{ background: trouble === v ? "#2A2F3A" : C.panel,
                border: `1px solid ${C.line}`, color: C.text, borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>{l}</button>
            ))}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          <div style={{ flex: 1 }}>
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>
              {trouble ? "Payments retry twice on a declined card" : "Login times out for slow users"}</h1>
            <div style={{ fontSize: 13, color: C.mut, marginTop: 4 }}>
              Swarm · {trouble ? "acme/billing · team runner build-2 · started 2 h ago" : "acme/web · team runner build-1 · started 38 min ago"}</div>
          </div>
          <Pill color={C.green} bg="rgba(76,195,138,.12)">● running</Pill>
          {trouble && <Pill color={C.mut} bg={C.row}>with a person's hand</Pill>}
        </div>

        {trouble && (
          <div style={{ ...card, borderColor: C.amber, marginTop: 14, padding: "10px 14px", fontSize: 13.5 }}>
            <span style={{ color: C.amber }}>Stop not confirmed:</span> 1 node does not answer — edit-x2. Not shown as stopped.
          </div>
        )}

        {/* the one main element: the route */}
        <section style={{ ...card, marginTop: 16, padding: "20px 18px" }}>
          <ol style={{ display: "flex", padding: 0, margin: 0 }}>
            {GATES.map((g, i) => <Station key={g} name={g} state={states[i]} last={i === GATES.length - 1}
              changed={trouble && i === 1} />)}
          </ol>
          <div style={{ marginTop: 14, borderTop: `1px solid ${C.row}`, paddingTop: 12, fontSize: 14,
            color: trouble ? C.red : C.dim }}>
            {trouble ? <>Fix: 3 nodes share one wrong belief — it came from node plan-x
              <span style={{ color: C.steel, fontSize: 13 }}> · open the gate →</span></>
              : "All is on course. Nothing needs you."}
          </div>
        </section>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 600, color: C.dim,
          letterSpacing: "0.06em", margin: "20px 4px 10px" }}>
          <span>VARIANTS</span><span style={{ letterSpacing: 0, fontWeight: 500 }}>to “Fix”</span>
        </div>
        <div style={{ ...card, overflow: "hidden" }}>
          <div style={{ marginTop: -1 }}>
            <Lane name="Variant A" roles="plan, edit×2" spent={0.62} nodes={[
              ["plan-a", "opus", []], ["edit-a1", "sonnet", []],
              ["edit-a2", "gpt-5 · on build-2", [["may act for 3 more min", C.mut], ["edits src/auth/session.py with edit-a1", C.amber]]]]} />
            <Lane name="Variant B" roles="plan, edit" spent={0.44} nodes={[
              ["plan-b", "opus", []], ["edit-b1", "sonnet", [["attempt 2 of 3", C.mut]]]]} />
            <Lane name="Variant C" dropped why="dropped at “Failing test”: the test did not fail before the fix" />
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
          {["Pause", "Stop", "Change the route"].map((b) => (
            <button key={b} style={{ background: "none", border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 18px",
              color: b === "Stop" ? C.red : C.text, fontSize: 14.5, fontWeight: 600 }}>{b}</button>
          ))}
          <span style={{ marginLeft: "auto", color: C.steel, fontSize: 13.5 }}>Report so far →</span>
        </div>
        <p style={{ fontSize: 12.5, color: C.dim, marginTop: 10 }}>
          Every button asks for a reason, signs the command and marks the run “with a person's hand”.</p>
      </div>
    </div>
  );
}
