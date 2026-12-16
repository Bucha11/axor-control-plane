// A swarm the hosted controller runs (plans U7, U8): read-only.
//
// What it shows comes from the plane (routers/swarms_api):
// - lanes, declared against live;
// - each slot's attempt and what holds it;
// - hosts and their free capacity;
// - the signer's refusals;
// - each gate result, check by check.
//
// The page signs nothing. Commands and spec versions are signed in axor Keys
// (U0), which is not built yet, so the page says that and offers no button that
// would pretend otherwise. Opened from its row on Agents (#/govern/swarm/live/<swarm>).
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { api, type SwarmGate, type SwarmLane, type SwarmSlot, type SwarmView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";

const LIVE_MS = 5000;

const SLOT_WORD: Record<SwarmSlot["state"], [Tone, string]> = {
  signed: ["blue", "running"],
  ordered: ["amber", "waits for the signer"],
  fenced: ["gray", "fenced"],
  refused: ["red", "refused by the signer"],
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

/** Real swarms as rows on Agents, above the examples. Nothing when there are none. */
export function SwarmLiveRows() {
  const q = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false });
  const names = q.data?.swarms ?? [];
  if (!names.length) return null;
  return (
    <section data-testid="swarm-live-rows" style={{ marginBottom: 16 }}>
      <SectionHead>Swarms</SectionHead>
      <div className="rows-card" style={rowsCard}>
        {names.map((n, i) => (
          <button key={n} data-testid={`swarm-live-row-${n}`}
            onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(n)}`)}
            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
              borderTop: i ? rowLine : "none", padding: "12px 14px", cursor: "pointer", color: C.text,
              fontFamily: SANS, fontSize: 15, fontWeight: 600 }}>{n}</button>
        ))}
      </div>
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
                {live} of {declared} running{waiting ? ` · ${waiting} waiting for the signer` : ""}
                {" · "}{Object.entries(l.replicas).map(([k, n]) => `${k} ${n}`).join(", ")}
                {" · "}{l.open_prs} open PR{l.open_prs === 1 ? "" : "s"} at once</span>
            </span>
            {hold ? <Pill tone={hold[0]}>{hold[1]}</Pill>
              : live < declared ? <Pill tone="amber">short</Pill> : <Pill tone="blue">full</Pill>}
          </div>
        );
      })}
    </div>
  );
}

function Slots({ slots }: { slots: SwarmSlot[] }) {
  if (!slots.length) return <p style={{ color: C.mut, fontSize: 13.5 }}>No slot yet: no host has room in the spec's pools.</p>;
  return (
    <div className="rows-card" style={rowsCard} data-testid="swarm-live-slots">
      {slots.map((s, i) => {
        const [tone, word] = SLOT_WORD[s.state];
        return (
          <div key={s.slot} data-testid={`swarm-live-slot-${s.slot}`} style={{ display: "flex", gap: 12,
            alignItems: "center", borderTop: i ? rowLine : "none", padding: "10px 14px", fontSize: 13.5 }}>
            <span style={{ fontFamily: MONO, flex: 1, minWidth: 0 }}>{s.slot}</span>
            <span style={{ color: C.mut }}>attempt {s.attempt} · {s.host} · {s.turns} turns</span>
            <Pill tone={tone}>{word}</Pill>
          </div>
        );
      })}
    </div>
  );
}

function Gates({ gates }: { gates: SwarmGate[] }) {
  if (!gates.length) return <p style={{ color: C.mut, fontSize: 13.5 }}>No gate result yet.</p>;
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
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm),
    refetchInterval: LIVE_MS, retry: false });
  return (
    <div style={{ maxWidth: 1100, margin: "0 auto", fontFamily: SANS, color: C.text }} data-testid="swarm-live">
      <button onClick={() => navigate("govern")} style={{ background: "none", border: "none", color: C.mut,
        cursor: "pointer", fontFamily: SANS, fontSize: 13.5, padding: 0, display: "inline-flex",
        alignItems: "center", gap: 2, marginBottom: 10 }}><ChevronLeft size={16} /> Agents</button>
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>{swarm}</h2>
      {q.error ? <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>
        : !q.data ? <p style={{ color: C.mut }}>Loading…</p>
        : <SwarmBody v={q.data} />}
    </div>
  );
}

function SwarmBody({ v }: { v: SwarmView }) {
  return (
    <>
      <p style={{ color: C.mut, fontSize: 13.5, margin: "0 0 14px" }}>
        {v.spec_seq == null ? "No spec yet." : `Spec version ${v.spec_seq}.`}
        {v.merge_halted ? " Merging is halted." : ""}
        {v.pending ? ` ${v.pending} order${v.pending === 1 ? "" : "s"} waiting for your signer.` : ""}
      </p>
      <p data-testid="swarm-live-keys" style={{ fontSize: 13, color: C.mut, margin: "0 0 16px" }}>
        Read-only. Commands and new spec versions are signed in axor Keys, which is not available yet.
      </p>
      <SectionHead>Lanes</SectionHead>
      <Lanes v={v} />
      <div style={{ height: 16 }} />
      <SectionHead>Slots</SectionHead>
      <Slots slots={v.slots} />
      <div style={{ height: 16 }} />
      <SectionHead>Gate results</SectionHead>
      <Gates gates={v.gates} />
      <div style={{ height: 16 }} />
      <SectionHead>Hosts</SectionHead>
      <div className="rows-card" style={rowsCard} data-testid="swarm-live-hosts">
        {v.hosts.map((h, i) => (
          <div key={h.host} style={{ display: "flex", gap: 12, borderTop: i ? rowLine : "none",
            padding: "10px 14px", fontSize: 13.5 }}>
            <span style={{ flex: 1 }}>{h.host} <span style={{ color: C.mut }}>· {h.pool} · {h.free} free</span></span>
            {h.gate && <Pill tone="gray">gate</Pill>}
            {h.stale && <Pill tone="amber">silent</Pill>}
          </div>
        ))}
      </div>
      {v.refusals.length > 0 && <>
        <div style={{ height: 16 }} />
        <SectionHead>Refused by your signer</SectionHead>
        <ul data-testid="swarm-live-refusals" style={{ fontSize: 13, color: C.mut, paddingLeft: 18 }}>
          {v.refusals.slice().reverse().map((r) => <li key={r.n}>{r.kind.replace("_", " ")}: {r.why}</li>)}
        </ul>
      </>}
    </>
  );
}
