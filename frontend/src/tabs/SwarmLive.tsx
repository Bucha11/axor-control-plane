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
import { ChevronLeft } from "lucide-react";
import { api, type SwarmGate, type SwarmLane, type SwarmRequest, type SwarmSlot, type SwarmView } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { useBack } from "../backLink";

const LIVE_MS = 5000;

const SLOT_WORD: Record<SwarmSlot["state"], [Tone, string]> = {
  signed: ["blue", "running"],
  ordered: ["amber", "waits for the signer"],
  fenced: ["gray", "fenced"],
  refused: ["red", "refused by the signer"],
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

/** Real swarms as rows on Agents, above the examples. Nothing when there are none. */
export function SwarmLiveRows() {
  const q = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false });
  const names = q.data?.swarms ?? [];
  if (q.isLoading || q.error) return null;
  return (
    <section data-testid="swarm-live-rows" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <span style={{ flex: 1 }}><SectionHead>Swarms</SectionHead></span>
        <button data-testid="swarm-new" style={btnSecondary()} onClick={() => navigate("govern/swarm/build")}>New swarm</button>
      </div>
      {names.length > 0 && <div className="rows-card" style={rowsCard}>
        {names.map((n, i) => (
          <button key={n} data-testid={`swarm-live-row-${n}`}
            onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(n)}`)}
            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
              borderTop: i ? rowLine : "none", padding: "12px 14px", cursor: "pointer", color: C.text,
              fontFamily: SANS, fontSize: 15, fontWeight: 600 }}>{n}</button>
        ))}
      </div>}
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
  if (!slots.length) return <p style={{ color: C.mut, fontSize: 13.5 }}>No agent yet: they start when a machine in the spec's pools takes them.</p>;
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
  const back = useBack();
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm),
    refetchInterval: LIVE_MS, retry: false });
  return (
    <div style={{ maxWidth: 1100, margin: "0 auto", fontFamily: SANS, color: C.text }} data-testid="swarm-live">
      <button onClick={() => navigate(back.to)} style={{ background: "none", border: "none", color: C.mut,
        cursor: "pointer", fontFamily: SANS, fontSize: 13.5, padding: 0, display: "inline-flex",
        alignItems: "center", gap: 2, marginBottom: 10 }}><ChevronLeft size={16} /> {back.label}</button>
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>{swarm}</h2>
      {q.error && <p style={{ color: C.red }}>{errorWords((q.error as Error).message)}</p>}
      {q.data ? <SwarmBody swarm={swarm} v={q.data} /> : !q.error && <p style={{ color: C.mut }}>Loading…</p>}
    </div>
  );
}

function Requests({ swarm, requests }: { swarm: string; requests: SwarmRequest[] }) {
  if (!requests.length) return null;
  return (
    <div data-testid="swarm-live-requests" style={{ ...rowsCard, padding: "10px 14px", marginBottom: 16 }}>
      <p style={{ margin: "0 0 6px", fontWeight: 600, fontSize: 14 }}>Waiting for your signature in axor Keys</p>
      {requests.map((r) => (
        <div key={r.id} data-testid={`swarm-live-request-${r.id}`} style={{ fontSize: 13, color: C.mut, marginTop: 4 }}>
          {r.kind === "spec" ? "a new spec version" : r.kind === "launch" ? `start: ${r.program.feature}`
            : r.kind === "finish" ? "check the work and open its pull request"
            : `${r.action.replace(/_/g, " ")} on ${selectorWords(r.selector)}`}
          {" · "}<code style={{ fontFamily: MONO }}>axor-wrap keys sign {swarm} {r.id}</code>
          <SignOnLaptop swarm={swarm} request={r.id} />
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
const ACTIONS = ["pause", "drain", "stop", "quarantine", "recycle", "scale_down", "halt_merge_train"] as const;
const LANE_WIDE = new Set(["scale_down"]);

function chip(on: boolean): React.CSSProperties {
  return { border: `1px solid ${on ? C.accent : C.line}`, background: on ? C.accent : "transparent",
    color: on ? "#fff" : C.text, borderRadius: 999, padding: "4px 10px", fontSize: 13, cursor: "pointer", fontFamily: SANS };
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
  const problem = action === "scale_down" && !lane ? "scale down picks a lane" : "";
  const send = () => {
    setNote("");
    const params = action === "scale_down" ? { replicas } : undefined;
    api.swarmAsk(swarm, { kind: "command", action, selector, ...(params ? { params } : {}) }).then(
      (r) => { setNote(`sent: axor-wrap keys sign ${swarm} ${r.id}`); void qc.invalidateQueries({ queryKey: ["swarm", swarm] }); },
      (e: Error) => setNote(errorWords(e.message)));
  };
  return (
    <div data-testid="swarm-command-bar" style={{ ...rowsCard, padding: 12, marginTop: 10 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 13, color: C.mut }}>Select</span>
        <button style={chip(!lane)} onClick={() => { setLane(""); setVariant(""); }}>whole swarm</button>
        {Object.keys(v.lanes).map((n) => (
          <button key={n} data-testid={`swarm-chip-lane-${n}`} style={chip(lane === n)}
            onClick={() => { setLane(n); setVariant(""); }}>lane={n}</button>
        ))}
        {variants.length > 1 && variants.map((n) => (
          <button key={n} data-testid={`swarm-chip-variant-${n}`} style={chip(variant === n)}
            onClick={() => setVariant(variant === n ? "" : n)}>variant={n}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        {ACTIONS.map((a) => (
          <button key={a} data-testid={`swarm-action-${a}`} style={chip(action === a)} onClick={() => setAction(a)}>
            {a.replace(/_/g, " ")}</button>
        ))}
        {action === "scale_down" && <label style={{ fontSize: 13, color: C.mut }}> to{" "}
          <input data-testid="swarm-scale-to" type="number" min={0} value={replicas}
            onChange={(e) => setReplicas(Number(e.target.value))}
            style={{ width: 64, background: C.panel, color: C.text, border: `1px solid ${C.line}`, borderRadius: 8, padding: "3px 6px" }} />
          {" "}per variant</label>}
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 10 }}>
        <span data-testid="swarm-command-reach" style={{ flex: 1, fontSize: 13.5 }}>
          {problem || (action === "halt_merge_train" ? "halts merging for the whole swarm"
            : `${action.replace(/_/g, " ")} on ${selectorWords(selector)}: reaches ${hit.length} of ${running.length} running`)}
        </span>
        <button data-testid="swarm-command-send" style={btnPrimary()} disabled={!!problem} onClick={send}>Send to axor Keys</button>
      </div>
      {note && <p data-testid="swarm-command-note" style={{ fontSize: 13, color: C.mut, margin: "8px 0 0" }}>{note}</p>}
    </div>
  );
}

function SwarmBody({ swarm, v }: { swarm: string; v: SwarmView }) {
  return (
    <>
      <p style={{ color: C.mut, fontSize: 13.5, margin: "0 0 14px" }}>
        {v.spec_seq == null ? "No spec yet." : `Spec version ${v.spec_seq}.`}
        {v.merge_halted ? " Merging is halted." : ""}
        {v.pending ? ` ${v.pending} order${v.pending === 1 ? "" : "s"} waiting for your signer.` : ""}
      </p>
      <Requests swarm={swarm} requests={v.requests ?? []} />
      <div style={{ display: "flex", alignItems: "center" }}>
        <span style={{ flex: 1 }}><SectionHead>Lanes</SectionHead></span>
        <button data-testid="swarm-live-edit" style={btnSecondary()}
          onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(swarm)}/edit`)}>
          {v.spec_seq == null ? "Write the spec" : "New version"}</button>
      </div>
      <Lanes v={v} />
      {v.spec_seq != null && <CommandBar swarm={swarm} v={v} />}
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
          {/* the same refusal again and again is one line with its count, the latest first */}
          {[...v.refusals.slice().reverse().reduce((m, r) => {
            const line = `${r.kind.replace("_", " ")}: ${r.why}`;
            return m.set(line, (m.get(line) ?? 0) + 1);
          }, new Map<string, number>())].map(([line, n]) => <li key={line}>{line}{n > 1 ? ` (${n} times)` : ""}</li>)}
        </ul>
      </>}
    </>
  );
}
