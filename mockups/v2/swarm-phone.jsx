// Mockup 5 of docs/ui-swarm-route-v0.1.md §11 — the phone: the Inbox with
// "the lead proposes to change the route", and the run as a route top to
// bottom with the problem under its gate. No route builder on a phone.
import { useState } from "react";
import { Inbox, Terminal, Bot, AlertTriangle, MoreHorizontal } from "lucide-react";

const C = {
  bg: "#0F1115", panel: "#171A21", line: "#262B36", row: "#20242D",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", green: "#4CC38A", accent: "#7C9CFF", steel: "#9DB4FF",
};
const SANS = "Inter, system-ui, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const card = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: 16 };
const primary = { background: C.text, color: C.bg, border: "none", borderRadius: 12, padding: "10px 16px", fontWeight: 600, fontSize: 14.5 };
const secondary = { background: "none", color: C.text, border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 16px",
  fontWeight: 600, fontSize: 14.5 };

function InboxScreen() {
  return (
    <>
      <h1 style={{ fontSize: 28, fontWeight: 700, margin: 0 }}>Inbox</h1>
      <div style={{ fontSize: 14.5, color: C.mut, marginTop: 4 }}>2 things wait for you</div>
      <div style={{ fontSize: 12, fontWeight: 600, color: C.dim, letterSpacing: "0.06em", margin: "18px 4px 10px" }}>WAITING FOR YOU</div>
      <div style={{ ...card, borderColor: C.amber }}>
        <div style={{ fontSize: 15, fontWeight: 600, lineHeight: 1.4 }}>
          The lead proposes to change the route: add “Refunds still work” before “All green”</div>
        <div style={{ fontSize: 12.5, color: C.mut, marginTop: 4 }}>Payments retry twice on a declined card · swarm</div>
        <div style={{ fontSize: 13, color: C.amber, marginTop: 8 }}>
          The lead read outside content before this — check where the proposal comes from.</div>
        <div style={{ fontFamily: MONO, fontSize: 13, marginTop: 8 }}>
          <div style={{ color: C.dim }}>  Fix</div>
          <div style={{ color: C.green }}>+ Refunds still work</div>
          <div style={{ color: C.dim }}>  All green</div>
        </div>
        <div style={{ fontSize: 12.5, color: C.dim, marginTop: 6 }}>The swarm goes on along the old route until you sign.</div>
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button style={primary}>Accept</button><button style={secondary}>Decline</button>
          <span style={{ color: C.steel, fontSize: 13.5, alignSelf: "center" }}>the gate →</span>
        </div>
        <div style={{ fontSize: 12, color: C.dim, marginTop: 8 }}>Accept signs with this phone's key and asks for a reason.</div>
      </div>
      <div style={{ ...card, marginTop: 10 }}>
        <div style={{ fontSize: 15, fontWeight: 600 }}>Stop not confirmed: 1 node does not answer</div>
        <div style={{ fontSize: 12.5, color: C.mut, marginTop: 4 }}>edit-x2 on laptop-dana · not shown as stopped</div>
      </div>
      <div style={{ fontSize: 12.5, color: C.dim, marginTop: 12 }}>
        Pushed by default: only what stops a swarm (the retry guard, a stop not confirmed). The rest waits here quietly.</div>
    </>
  );
}

const ROUTE = [
  ["Reproduce", "passed"], ["Failing test", "passed"],
  ["Fix", "shared", "3 nodes share one wrong belief — it came from node plan-x"],
  ["All green", "now"], ["Review", "ahead"],
];

function RunScreen() {
  return (
    <>
      <div style={{ color: C.mut, fontSize: 13.5 }}>‹ Agents</div>
      <h1 style={{ fontSize: 24, fontWeight: 700, margin: "8px 0 0", lineHeight: 1.25 }}>Payments retry twice on a declined card</h1>
      <div style={{ fontSize: 13, color: C.mut, marginTop: 4 }}>Swarm · acme/billing · started 2 h ago</div>
      <section style={{ ...card, marginTop: 14 }}>
        {ROUTE.map(([name, s, line], i) => {
          const passed = s === "passed";
          const col = s === "shared" ? C.red : s === "now" ? C.accent : C.dim;
          return (
            <div key={name} style={{ display: "flex", gap: 12 }}>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                <span style={{ width: 14, height: 14, borderRadius: "50%", boxSizing: "border-box", marginTop: 3,
                  border: `2px solid ${passed ? C.dim : col}`,
                  background: s === "now" ? `linear-gradient(90deg, ${col} 50%, transparent 50%)` : passed ? C.dim : s === "shared" ? col : "transparent" }} />
                {i < ROUTE.length - 1 && <span style={{ flex: 1, minHeight: 14, borderLeft: `2px ${passed ? "solid" : "dotted"} ${passed ? C.dim : C.line}` }} />}
              </span>
              <div style={{ flex: 1, paddingBottom: 14 }}>
                <div style={{ display: "flex" }}>
                  <span style={{ flex: 1, fontSize: 14.5, fontWeight: 500, color: passed || s === "ahead" ? C.mut : C.text }}>{name}</span>
                  {s === "now" && <span style={{ fontSize: 12.5, color: C.accent }}>now here</span>}
                  {s === "shared" && <span style={{ fontSize: 12.5, color: C.red }}>shared mistake</span>}
                </div>
                {line && <div style={{ fontSize: 13, color: C.red, marginTop: 2 }}>{line}</div>}
              </div>
            </div>
          );
        })}
      </section>
      <div style={{ ...card, marginTop: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: C.dim, letterSpacing: "0.06em" }}>FIX · WORLD</div>
        <div style={{ fontSize: 13.5, marginTop: 8 }}><span style={{ color: C.green }}>✓</span> pytest tests/test_decline.py → passed</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: C.red, marginTop: 10 }}>3 nodes share one wrong belief — it came from node plan-x</div>
        <div style={{ fontSize: 13.5, color: C.steel, marginTop: 8 }}>The agents' answers (3 nodes) ▸</div>
      </div>
    </>
  );
}

export default function App() {
  const [screen, setScreen] = useState("inbox");
  return (
    <div style={{ minHeight: "100vh", background: "#0A0B0E", display: "flex", flexDirection: "column", alignItems: "center",
      padding: 24, fontFamily: SANS }}>
      <div style={{ display: "flex", gap: 4, marginBottom: 14, fontSize: 12.5 }}>
        {[["inbox", "Inbox"], ["run", "the run"]].map(([v, l]) => (
          <button key={v} onClick={() => setScreen(v)} style={{ background: screen === v ? "#2A2F3A" : C.panel,
            border: `1px solid ${C.line}`, color: C.text, borderRadius: 8, padding: "4px 10px", cursor: "pointer" }}>{l}</button>
        ))}
      </div>
      <div style={{ width: 390, minHeight: 844, background: C.bg, color: C.text, borderRadius: 36, border: `1px solid ${C.line}`,
        overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div style={{ flex: 1, padding: "28px 18px 18px", overflowY: "auto" }}>
          {screen === "inbox" ? <InboxScreen /> : <RunScreen />}
        </div>
        <nav style={{ display: "flex", justifyContent: "space-around", borderTop: `1px solid ${C.line}`, padding: "10px 0 22px",
          fontSize: 11.5, color: C.dim }}>
          {[[Inbox, "Inbox"], [Terminal, "Sessions"], [Bot, "Agents"], [AlertTriangle, "Incidents"], [MoreHorizontal, "More"]].map(([I, l]) => {
            const on = (screen === "inbox" && l === "Inbox") || (screen === "run" && l === "Agents");
            return <span key={l} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3, color: on ? C.text : C.dim }}>
              <I size={18} />{l}</span>;
          })}
        </nav>
      </div>
    </div>
  );
}
