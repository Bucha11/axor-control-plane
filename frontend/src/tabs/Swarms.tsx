// Mass swarms (docs/swarm-fleet-v0.1.md §10): hundreds of interchangeable
// agents held in slots by a controller, steered by lane, not by agent. This
// screen shows what the controller reported — lanes against their replicas,
// tripped breakers, exceptions, the inbox (spec proposals from agents,
// breakers, orders the client's signer refused) — and the signed spec.
//
// It launches and commands nothing: a spec and a command are signed with an
// operator key (`axor-wrap swarm sign`), and the client's signer and hosts
// verify them, not the plane.
import { useQuery } from "@tanstack/react-query";
import { api, type Swarm, type SwarmEntry, type SwarmLane } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO } from "../theme";

const LIVE_MS = 5000;

function Shell({ children }: { children: React.ReactNode }) {
  return <div style={{ maxWidth: 1200, margin: "0 auto", fontFamily: MONO, fontSize: 12.5 }}>{children}</div>;
}

const cell: React.CSSProperties = { padding: "6px 10px", borderBottom: `1px solid ${C.line}`, textAlign: "left" };

export default function Swarms({ swarm }: { swarm?: string }) {
  return swarm ? <SwarmView swarm={swarm} /> : <SwarmList />;
}

function SwarmList() {
  const list = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, refetchInterval: LIVE_MS });
  return (
    <Shell>
      <h2 style={{ fontSize: 15, color: C.text }}>Swarms</h2>
      <p style={{ color: C.mut, maxWidth: 720 }}>
        A swarm is described by one signed spec; a controller holds its slots, and agents
        never spawn agents. Launch one with <code>axor-wrap swarm sign</code> and{" "}
        <code>axor-wrap swarm launch</code>.
      </p>
      {list.error && <p style={{ color: C.red }}>{errorWords(list.error.message)}</p>}
      {list.data && list.data.swarms.length === 0 && <p style={{ color: C.dim }}>No swarms yet.</p>}
      {list.data && list.data.swarms.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr><th style={cell}>swarm</th><th style={cell}>spec</th><th style={cell}>updated</th></tr></thead>
          <tbody>
            {list.data.swarms.map((s) => (
              <tr key={s.swarm} onClick={() => navigate(`swarms/${encodeURIComponent(s.swarm)}`)}
                style={{ cursor: "pointer" }}>
                <td style={{ ...cell, color: C.text }}>{s.swarm}</td>
                <td style={cell}>v{s.spec_version}</td>
                <td style={{ ...cell, color: C.dim }}>{s.updated_ts}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Shell>
  );
}

function LaneRow({ name, lane }: { name: string; lane: SwarmLane }) {
  const short = (lane.slots ?? 0) < (lane.replicas ?? 0);
  const tripped = lane.tripped ?? [];
  const off = Object.entries(lane.levels ?? {}).filter(([level]) => level !== "NORMAL");
  return (
    <tr>
      <td style={{ ...cell, color: C.text }}>{name}</td>
      <td style={{ ...cell, color: short ? C.amber : C.text }}>{lane.slots ?? 0} / {lane.replicas ?? 0}</td>
      <td style={cell}>{lane.agents}</td>
      <td style={cell}>{lane.tokens.toLocaleString()}</td>
      <td style={{ ...cell, color: off.length ? C.amber : C.dim }}>
        {off.length ? off.map(([l, n]) => `${n} ${l}`).join(", ") : "—"}
      </td>
      <td style={{ ...cell, color: tripped.length ? C.red : C.dim }}>
        {tripped.length ? tripped.join(", ") : "—"}
      </td>
    </tr>
  );
}

function Entry({ e }: { e: SwarmEntry }) {
  const { kind, ts, ...rest } = e;
  const text = kind === "spec_proposal"
    ? `an agent asks: ${JSON.stringify(rest.diff)} — changes nothing until you sign a spec version`
    : kind === "breaker" ? `lane ${String(rest.lane)}: ${String(rest.breaker)} at ${String(rest.value)} `
      + `(threshold ${String(rest.threshold)}) — the lane opens no new attempts until you lift it`
      : kind === "signer_refused" ? `your signer refused: ${String(rest.reason)}`
        : `${kind}: ${String(rest.reason ?? JSON.stringify(rest))}`;
  return (
    <li style={{ padding: "4px 0", color: kind === "signer_refused" || kind === "breaker" ? C.amber : C.text }}>
      <span style={{ color: C.dim }}>{ts?.slice(11, 19)} </span>{text}
    </li>
  );
}

function SwarmView({ swarm }: { swarm: string }) {
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm), refetchInterval: LIVE_MS });
  if (q.error) return <Shell><p style={{ color: C.red }}>{errorWords(q.error.message)}</p></Shell>;
  const s: Swarm | undefined = q.data;
  if (!s) return <Shell><p style={{ color: C.dim }}>Loading…</p></Shell>;
  const lanes = Object.entries(s.state?.lanes ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const slots = Object.values(s.state?.slots ?? {});
  const hosts = new Map<string, number>();
  for (const sl of slots) if (sl.live && sl.host) hosts.set(sl.host, (hosts.get(sl.host) ?? 0) + 1);
  const behind = s.state?.controller_spec_version !== undefined && s.state.controller_spec_version < s.spec_version;
  return (
    <Shell>
      <button onClick={() => navigate("swarms")} style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", padding: 0, fontFamily: MONO }}>
        ← swarms
      </button>
      <h2 style={{ fontSize: 15, color: C.text }}>{s.swarm} <span style={{ color: C.dim }}>spec v{s.spec_version}</span></h2>
      {!s.state && <p style={{ color: C.dim }}>The controller has not reported yet.</p>}
      {behind && <p style={{ color: C.amber }}>The controller still runs spec v{s.state?.controller_spec_version}.</p>}
      {s.state?.reported_ts && <p style={{ color: C.dim }}>last report {s.state.reported_ts}</p>}
      {lanes.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 24 }}>
          <thead><tr>
            <th style={cell}>lane</th><th style={cell}>slots / replicas</th><th style={cell}>reporting</th>
            <th style={cell}>tokens</th><th style={cell}>not normal</th><th style={cell}>breakers</th>
          </tr></thead>
          <tbody>{lanes.map(([name, lane]) => <LaneRow key={name} name={name} lane={lane} />)}</tbody>
        </table>
      )}
      {hosts.size > 0 && (
        <p style={{ color: C.mut }}>
          hosts: {[...hosts.entries()].sort().map(([h, n]) => `${h} (${n})`).join(", ")}
        </p>
      )}
      <h3 style={{ fontSize: 13, color: C.text }}>Inbox</h3>
      {(s.state?.inbox ?? []).length === 0
        ? <p style={{ color: C.dim }}>Nothing waits for you.</p>
        : <ul style={{ listStyle: "none", padding: 0 }}>{[...(s.state?.inbox ?? [])].reverse().map((e, i) => <Entry key={i} e={e} />)}</ul>}
      <h3 style={{ fontSize: 13, color: C.text }}>Exceptions</h3>
      {(s.state?.exceptions ?? []).length === 0
        ? <p style={{ color: C.dim }}>None.</p>
        : <ul style={{ listStyle: "none", padding: 0 }}>{[...(s.state?.exceptions ?? [])].reverse().slice(0, 50).map((e, i) => <Entry key={i} e={e} />)}</ul>}
      <details style={{ marginTop: 24 }}>
        <summary style={{ cursor: "pointer", color: C.mut }}>signed spec (signed by {s.spec.pubkey.slice(0, 16)}…)</summary>
        <pre style={{ color: C.text, whiteSpace: "pre-wrap" }}>{JSON.stringify(s.spec.doc, null, 2)}</pre>
      </details>
    </Shell>
  );
}
