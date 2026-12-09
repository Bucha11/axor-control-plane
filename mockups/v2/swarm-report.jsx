// Mockup 4 of docs/ui-swarm-route-v0.1.md §11 — a run's report and the
// comparison page ("one agent / a swarm / a swarm with a route"), the latter
// in its "too little data" state: a table, no headline.
import { useState } from "react";

const C = {
  bg: "#0F1115", panel: "#171A21", line: "#262B36", row: "#20242D",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", green: "#4CC38A", accent: "#7C9CFF", steel: "#9DB4FF",
};
const SANS = "Inter, system-ui, sans-serif";

const LEGS = [
  ["Reproduce", "44k", "120k", "4 min", 1, 0, "0"],
  ["Failing test", "71k", "150k", "8 min", 1, 0, "0"],
  ["Fix", "260k", "400k", "31 min", 2, 2, "96k"],
  ["All green", "52k", "120k", "12 min", 1, 0, "0"],
  ["Review", "30k", "80k", "9 min", 1, 0, "0"],
];
const MODES = [
  ["One agent", 9, "5 of 9", "310k", "180k–520k", "34 min", "0"],
  ["Swarm, no route", 7, "4 of 7", "690k", "410k–1.2M", "29 min", "210k"],
  ["Swarm with a route", 6, "5 of 6", "540k", "380k–760k", "31 min", "140k"],
];

const th = { padding: "10px 12px", fontWeight: 500, color: C.dim, textAlign: "left", whiteSpace: "nowrap" };
const td = { padding: "10px 12px", borderTop: `1px solid ${C.row}` };
const card = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16 };

function Report() {
  return (
    <>
      <div style={{ color: C.mut, fontSize: 13.5, marginBottom: 10 }}>‹ CSV export drops the last row</div>
      <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Report</h1>
      <section style={{ ...card, padding: 16, marginTop: 14 }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: C.green }}>Reached the last gate</div>
        <div style={{ fontSize: 13.5, color: C.mut, marginTop: 4 }}>
          Confirmed by: all tests pass on 4be20a1 · .axor/checks/review_done.sh → exit 0</div>
      </section>
      <div style={{ fontSize: 12, fontWeight: 600, color: C.dim, letterSpacing: "0.06em", margin: "20px 4px 10px" }}>BY LEG</div>
      <div style={{ ...card, overflow: "hidden" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13.5 }}>
          <thead><tr>{["Leg to", "Spent / budget", "Time", "Attempts", "Variants dropped", "Spent on dropped"].map((h) =>
            <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>{LEGS.map(([g, s, b, t, a, d, dt]) => (
            <tr key={g}><td style={td}>{g}</td><td style={td}>{s} / {b}</td><td style={td}>{t}</td><td style={td}>{a}</td>
              <td style={td}>{d}</td><td style={{ ...td, color: dt === "0" ? C.dim : C.amber }}>{dt}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div style={{ display: "flex", gap: 20, fontSize: 13.5, color: C.mut, margin: "12px 4px 0" }}>
        <span>Spent in all: <b style={{ color: C.text }}>457k</b></span>
        <span>On dropped work: <b style={{ color: C.text }}>96k</b></span>
        <span>The checks cost: <b style={{ color: C.text }}>7k</b> (questions to the agents — the route's price, not hidden)</span>
      </div>
      <div style={{ fontSize: 12.5, color: C.dim, margin: "8px 4px 0" }}>
        A run a person stepped into is marked “with a person's hand” here and left out of the comparison.</div>
    </>
  );
}

function Compare() {
  return (
    <>
      <div style={{ color: C.mut, fontSize: 13.5, marginBottom: 10 }}>‹ Reports</div>
      <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Does the route pay off?</h1>
      <div style={{ fontSize: 13.5, color: C.mut, marginTop: 6 }}>
        The same tasks, three ways. Only runs nobody stepped into, with the same hidden checks.</div>
      {/* no headline until there is enough data: the screen never picks the metric where the route wins */}
      <div style={{ fontSize: 14, color: C.amber, marginTop: 14 }}>
        Too little data for a conclusion: 20 tasks per way are needed.</div>
      <div style={{ ...card, overflow: "hidden", marginTop: 14 }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13.5 }}>
          <thead><tr>{["", "Tasks", "Passed the hidden checks", "Tokens to a result", "Time", "Spent on dropped"].map((h) =>
            <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>{MODES.map(([m, n, p, tok, spread, t, dr]) => (
            <tr key={m}><td style={{ ...td, fontWeight: 600 }}>{m}</td><td style={{ ...td, color: C.amber }}>{n}</td>
              <td style={td}>{p}</td><td style={td}>{tok} <span style={{ color: C.dim, fontSize: 12 }}>({spread})</span></td>
              <td style={td}>{t}</td><td style={{ ...td, color: C.dim }}>{dr}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div style={{ fontSize: 12.5, color: C.dim, margin: "10px 4px 0" }}>
        With enough data, one line on top — and when the route costs more, it says so: “The route passed more tasks,
        and it was more expensive than a swarm without one.”</div>
    </>
  );
}

export default function App() {
  const [page, setPage] = useState("report");
  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: SANS, padding: "28px 24px" }}>
      <div style={{ maxWidth: 960, margin: "0 auto" }}>
        <div style={{ display: "flex", gap: 4, marginBottom: 14, fontSize: 12.5 }}>
          {[["report", "a run's report"], ["compare", "the comparison"]].map(([v, l]) => (
            <button key={v} onClick={() => setPage(v)} style={{ background: page === v ? "#2A2F3A" : C.panel,
              border: `1px solid ${C.line}`, color: C.text, borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>{l}</button>
          ))}
        </div>
        {page === "report" ? <Report /> : <Compare />}
      </div>
    </div>
  );
}
