// Mass swarms (docs/swarm-fleet-v0.1.md §10): hundreds of interchangeable
// agents held in slots by a controller, steered by lane, not by agent.
//
// Launching a swarm, a new spec version, and every narrowing command are
// signed HERE, with this browser's operator key (opKey.signSwarm; the private
// half never leaves the browser). The plane only carries what is signed: the
// client's signer, its hosts and its gate runner verify each document against
// the operator keys pinned on them (`--operator <this browser's public key>`).
// A command can only narrow; widening is a new spec version (§5).
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { askConfirm, askPrompt } from "../components/Ask";
import { api, type Machine, type MachineJob, type SignedDoc, type Swarm, type SwarmCheck, type SwarmCohorts, type SwarmEntry, type SwarmLane, type SwarmExfil, type SwarmMain, type SwarmPeers, type SwarmSources, type SwarmSpend, type SwarmCommands } from "../api";
import * as opKey from "../opKey";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { checkSpec, command, laneRuntime, runtimeWords, templateSpec, type Doc } from "../swarmSpec";
import { C, MONO, btn } from "../theme";

const LIVE_MS = 5000;

function Shell({ children }: { children: React.ReactNode }) {
  return <div style={{ maxWidth: 1200, margin: "0 auto", fontFamily: MONO, fontSize: 12.5 }}>{children}</div>;
}

const cell: React.CSSProperties = { padding: "6px 10px", borderBottom: `1px solid ${C.line}`, textAlign: "left" };
const small = (extra: React.CSSProperties = {}) => btn({ padding: "3px 8px", fontSize: 11, display: "inline-flex", ...extra });

export default function Swarms({ swarm, action }: { swarm?: string; action?: string }) {
  if (swarm === "new") return <SpecEditor />;
  if (swarm && action === "spec") return <SpecEditor swarm={swarm} />;
  return swarm ? <SwarmView swarm={swarm} /> : <SwarmList />;
}

/** This browser's key, and what the swarm's machines need to trust it. */
function KeyNote() {
  const key = useQuery({ queryKey: ["op-key-local"], queryFn: () => opKey.load() });
  if (key.isLoading) return null;
  if (!key.data) {
    return (
      <p style={{ color: C.amber }}>
        This browser has no operator key, so it cannot sign a swarm.{" "}
        <button style={small()} onClick={() => navigate("settings", { tab: "workspace" })}>make one in Settings</button>
      </p>
    );
  }
  return (
    <p style={{ color: C.dim }}>
      Signs as <span style={{ color: C.text }}>{key.data.pubHex.slice(0, 16)}…</span> — the signer, hosts
      and gate trust it when started with{" "}
      <code style={{ color: C.mut, userSelect: "all" }}>--operator {key.data.pubHex}</code>
    </p>
  );
}

function SwarmList() {
  const list = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, refetchInterval: LIVE_MS });
  return (
    <Shell>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h2 style={{ fontSize: 15, color: C.text }}>Swarms</h2>
        <button style={btn()} onClick={() => navigate("swarms/new")}>New swarm</button>
      </div>
      <p style={{ color: C.mut, maxWidth: 720 }}>
        A swarm is one signed spec; a controller holds its slots, and agents never spawn agents.
        Your machines run <code>axor-wrap swarm signer</code>, <code>host</code> and <code>gate</code>.
      </p>
      <KeyNote />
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

// ── launch and new versions ──────────────────────────────────────────────────

function Seen({ label, online, ago }: { label: string; online: boolean; ago: number | null }) {
  return (
    <span style={{ marginRight: 14, color: online ? C.green : C.amber }}>
      {label} {online ? "●" : "○"} <span style={{ color: C.dim }}>{ago === null ? "never polled" : `${ago}s ago`}</span>
    </span>
  );
}

/** What a gate signed about main, checked here against the spec's gate_key:
 *  the plane only carried it. */
function GateMain({ gate, signed, gateKey }: { gate: string; signed: SignedDoc; gateKey: string }) {
  const [valid, setValid] = useState<boolean | null>(null);
  useEffect(() => { void opKey.verifySwarm(opKey.GATE_TAG, signed, gateKey).then(setValid); }, [signed, gateKey]);
  const doc = signed.doc as { main_sha?: string; invariants?: number; invariants_failed?: string[] };
  const failed = doc.invariants_failed ?? [];
  if (valid === false) {
    return <div style={{ color: C.red }}>{gate}: a "main" report not signed by the spec's gate_key — ignored</div>;
  }
  return (
    <div style={{ color: failed.length ? C.red : C.green }}>
      {gate}: main {String(doc.main_sha ?? "").slice(0, 10)} —{" "}
      {failed.length
        ? `invariants fail on main: ${failed.join(", ")} — every PR will be refused until a fix lands`
        : `${doc.invariants ?? 0} invariants hold`}
      {valid && <span style={{ color: C.dim }}> (signed by the pinned gate key)</span>}
    </div>
  );
}

function MachineCheck({ check, gateKey }: { check: SwarmCheck; gateKey: string }) {
  const short = check.capacity_online < check.replicas;
  const mains = Object.entries(check.main ?? {});
  return (
    <div style={{ margin: "12px 0", lineHeight: 1.9 }}>
      <div><Seen label="signer" online={check.signer.online} ago={check.signer.seen_seconds_ago} /></div>
      <div>hosts: {Object.entries(check.hosts).map(([h, s]) => <Seen key={h} label={h} online={s.online} ago={s.seen_seconds_ago} />)}</div>
      <div>gates: {Object.entries(check.gates).map(([h, s]) => <Seen key={h} label={h} online={s.online} ago={s.seen_seconds_ago} />)}</div>
      <div style={{ color: short ? C.amber : C.mut }}>
        {check.replicas} agents asked; the pools hold {check.capacity}, {check.capacity_online} on machines online now
      </div>
      {mains.length === 0
        ? <div style={{ color: C.amber }}>no gate has checked main yet — start `axor-wrap swarm gate --swarm …` on a gate host</div>
        : mains.map(([g, signed]) => <GateMain key={g} gate={g} signed={signed} gateKey={gateKey} />)}
    </div>
  );
}

function SpecEditor({ swarm }: { swarm?: string }) {
  const qc = useQueryClient();
  const current = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm!), enabled: !!swarm });
  const running = current.data?.spec.doc ?? null;
  const [text, setText] = useState<string | null>(null);
  const initial = useMemo(() => {
    if (!swarm) return JSON.stringify(templateSpec("my-swarm"), null, 2);
    if (!running) return null;
    return JSON.stringify({ ...running, version: Number(running.version ?? 0) + 1 }, null, 2);
  }, [swarm, running]);
  const value = text ?? initial ?? "";
  const parsed = useMemo((): { doc: Doc | null; error: string | null } => {
    try { return { doc: JSON.parse(value) as Doc, error: null }; } catch (e) { return { doc: null, error: (e as Error).message }; }
  }, [value]);
  const verdict = parsed.doc ? checkSpec(parsed.doc, running) : { errors: [`not JSON: ${parsed.error}`], warnings: [] };
  const name = typeof parsed.doc?.swarm === "string" ? parsed.doc.swarm : "";
  const [check, setCheck] = useState<SwarmCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkMachines = useMutation({
    mutationFn: () => api.checkSwarm(name, parsed.doc!),
    onSuccess: (c) => { setCheck(c); setError(null); },
    onError: (e: Error) => setError(errorWords(e.message)),
  });
  const launch = useMutation({
    mutationFn: async () => {
      const signed = await opKey.signSwarm("spec", parsed.doc!);
      if (!signed) throw new Error("This browser has no operator key — make one in Settings.");
      return api.launchSwarm(name, signed);
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["swarms"] });
      void qc.invalidateQueries({ queryKey: ["swarm", r.swarm] });
      navigate(`swarms/${encodeURIComponent(r.swarm)}`);
    },
    onError: (e: Error) => setError(errorWords(e.message)),
  });
  if (swarm && swarm !== name && parsed.doc && running) verdict.errors.push(`this is swarm ${swarm}`);
  const go = async () => {
    const widen = !running ? "start it" : "replace the running spec (a new version may widen: more replicas, money, hosts)";
    if (await askConfirm(`Sign spec v${String(parsed.doc?.version)} of ${name} with this browser's key and ${widen}?`)) launch.mutate();
  };
  return (
    <Shell>
      <button onClick={() => navigate(swarm ? `swarms/${encodeURIComponent(swarm)}` : "swarms")}
        style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", padding: 0, fontFamily: MONO }}>
        ← {swarm ?? "swarms"}
      </button>
      <h2 style={{ fontSize: 15, color: C.text }}>{swarm ? `New spec version for ${swarm}` : "New swarm"}</h2>
      <KeyNote />
      <textarea aria-label="swarm spec" value={value} onChange={(e) => setText(e.target.value)} spellCheck={false}
        style={{ width: "100%", minHeight: 380, background: C.panel, color: C.text, border: `1px solid ${C.line}`,
          borderRadius: 5, fontFamily: MONO, fontSize: 12, padding: 10, boxSizing: "border-box" }} />
      <ul style={{ paddingLeft: 18 }}>
        {verdict.errors.map((e) => <li key={e} style={{ color: C.red }}>{e}</li>)}
        {verdict.warnings.map((w) => <li key={w} style={{ color: C.amber }}>{w}</li>)}
        {!verdict.errors.length && !verdict.warnings.length && <li style={{ color: C.green }}>the spec reads right</li>}
      </ul>
      {parsed.doc && <SpecMachines doc={parsed.doc} edit={(d) => setText(JSON.stringify(d, null, 2))} />}
      {check && <MachineCheck check={check} gateKey={String(parsed.doc?.gate_key ?? "")} />}
      {error && <p style={{ color: C.red }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <button style={btn()} disabled={!parsed.doc || !name || checkMachines.isPending}
          onClick={() => checkMachines.mutate()}>Check machines</button>
        <button style={btn({ color: verdict.errors.length ? C.dim : C.text })}
          disabled={verdict.errors.length > 0 || launch.isPending} onClick={() => void go()}>
          {launch.isPending ? "Signing…" : swarm ? "Sign new version" : "Sign and launch"}
        </button>
      </div>
    </Shell>
  );
}

// ── hosts on the workspace's machines ───────────────────────────────────────

const hostsOf = (doc: Doc): string[] =>
  (Array.isArray(doc.pools) ? doc.pools : []).flatMap((p) =>
    p && typeof p === "object" && Array.isArray((p as Doc).hosts) ? ((p as Doc).hosts as unknown[]).map(String) : []);
const lanesOf = (doc: Doc): Doc[] =>
  (Array.isArray(doc.lanes) ? doc.lanes : []).filter((l): l is Doc => !!l && typeof l === "object");
// the provider an agent's own sign-in is (axor_wrap.swarm.spend.SIGN_IN)
const SIGN_IN: Record<string, string> = { "claude-code": "anthropic", codex: "openai", "qwen-code": "qwen" };
const canHost = (m: Machine) => m.usable !== false && (m.jobs ?? []).includes("swarm_host") && !!m.swarm_key;

/** The providers a machine's accounts start an agent on ("qwen" for Qwen Code…). */
function servesOn(m: Machine, agent: string, provider: string): boolean {
  return (m.accounts ?? []).some((a) => a.provider?.id === provider && (a.state ?? "ready") === "ready"
    && !a.refused && (a.agents ?? [a.agent]).includes(agent as never));
}

/** Each runtime the lanes ask for that no machine in the pools can start. */
function unserved(doc: Doc, machines: Machine[]): string[] {
  const pooled = machines.filter((m) => hostsOf(doc).includes(m.machine_id));
  if (!pooled.length) return [];
  const out: string[] = [];
  for (const ln of lanesOf(doc)) {
    const base = laneRuntime(ln);
    for (const [r, what] of [[base, ""], [laneRuntime(ln, "cohort_", base ?? undefined), " (cohort)"]] as const) {
      if (!r?.agent) continue;
      const own = SIGN_IN[r.agent];
      const provider = r.provider || own;
      if (pooled.some((m) => servesOn(m, r.agent, provider))) continue;
      if (provider === own && pooled.some((m) => (m.accounts ?? []).some((a) => a.agent === r.agent && !a.provider)))
        continue;
      out.push(provider === own
        ? `lane ${String(ln.name)}${what}: no machine in the pools is signed in to ${r.agent}`
        : `lane ${String(ln.name)}${what}: no machine in the pools has a ready ${provider} account for ${r.agent}`);
    }
  }
  return out;
}

/** The workspace's machines that can host a swarm, to put in a pool and pin. */
function SpecMachines({ doc, edit }: { doc: Doc; edit: (d: Doc) => void }) {
  const q = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const machines = (q.data?.machines ?? []).filter(canHost);
  if (!machines.length) return (
    <p style={{ color: C.dim }}>No machine of yours hosts swarms yet: an <code>axor-wrap worker</code> with
      axor-wrap that runs swarm hosts reports a swarm key here.</p>
  );
  const pools = Array.isArray(doc.pools) ? (doc.pools as Doc[]) : [];
  const keys = (doc.host_keys && typeof doc.host_keys === "object" ? doc.host_keys : {}) as Record<string, string>;
  const add = (m: Machine) => {
    const first = pools[0] ?? { name: "build", hosts: [], slots_per_host: 4 };
    const hosts = Array.isArray(first.hosts) ? (first.hosts as unknown[]).map(String) : [];
    const next = [{ ...first, hosts: hosts.includes(m.machine_id) ? hosts : [...hosts, m.machine_id] }, ...pools.slice(1)];
    edit({ ...doc, pools: next, host_keys: { ...keys, [m.machine_id]: m.swarm_key! } });
  };
  const pooled = new Set(hostsOf(doc));
  return (
    <div style={{ margin: "10px 0" }}>
      <div style={{ color: C.mut, marginBottom: 4 }}>Machines that can host it — a lane picks an agent (on the machine's sign-in), or a provider (one of its accounts), and a model:</div>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <tbody>{machines.map((m) => {
          const pinned = keys[m.machine_id];
          const accounts = (m.accounts ?? []).filter((a) => a.provider && (a.state ?? "ready") === "ready" && !a.refused);
          return (
            <tr key={m.machine_id}>
              <td style={cell}><span style={{ color: m.online ? C.green : C.dim }}>●</span> {m.host || m.machine_id}
                <span style={{ color: C.dim }}> {m.machine_id}</span></td>
              <td style={cell}>{accounts.length
                ? accounts.map((a) => `${a.provider!.id} (${(a.agents ?? [a.agent]).join(", ")})`).join(" · ")
                : <span style={{ color: C.dim }}>no provider accounts — lanes run on its sign-ins ({(m.agents ?? []).join(", ") || "none"})</span>}</td>
              <td style={cell}>
                {pooled.has(m.machine_id) && pinned === m.swarm_key
                  ? <span style={{ color: C.green }}>in a pool, key pinned</span>
                  : <button style={small()} onClick={() => add(m)}>
                    {pooled.has(m.machine_id) ? "pin its key" : `add to pool ${String(pools[0]?.name ?? "build")}`}</button>}
                {pinned && pinned !== m.swarm_key && <span style={{ color: C.red }}> pins another key than it reports</span>}
              </td>
            </tr>
          );
        })}</tbody>
      </table>
      {unserved(doc, q.data?.machines ?? []).map((w) => <div key={w} style={{ color: C.amber }}>{w}</div>)}
    </div>
  );
}

const SIGNER_KEY = (swarm: string) => `axor.swarm.signer.${swarm}`;
const LIVE_JOB = ["queued", "running"];

/** Start or stop the swarm's hosts on the machines in its pools: each a
 *  `swarm_host` job its worker runs until stopped. */
function MachineHosts({ swarm, doc }: { swarm: string; doc: Doc }) {
  const qc = useQueryClient();
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: LIVE_MS });
  const jobs = useQuery({ queryKey: ["swarm-hosts", swarm], queryFn: () => api.swarmHostJobs(swarm), refetchInterval: LIVE_MS });
  const key = useQuery({ queryKey: ["op-key-local"], queryFn: () => opKey.load() });
  const [signer, setSigner] = useState(() => { try { return localStorage.getItem(SIGNER_KEY(swarm)) ?? ""; } catch { return ""; } });
  const [origin, setOrigin] = useState("");
  const [said, setSaid] = useState<string | null>(null);
  const pooled = hostsOf(doc);
  const ours = (machines.data?.machines ?? []).filter((m) => pooled.includes(m.machine_id));
  const jobOf = (m: Machine): MachineJob | undefined => (jobs.data?.jobs ?? [])
    .find((j) => j.machine_id === m.machine_id);   // newest first
  const start = useMutation({
    mutationFn: (m: Machine) => {
      if (!/^[0-9a-f]{64}$/i.test(signer)) throw new Error("the signer's public key: 64 hex chars (`axor-wrap swarm keygen` printed it)");
      if (!key.data) throw new Error("This browser has no operator key — make one in Settings.");
      try { localStorage.setItem(SIGNER_KEY(swarm), signer); } catch { /* remembered for now only */ }
      return api.queueSwarmHost(m.machine_id, { swarm, federation: signer.toLowerCase(), operators: [key.data.pubHex],
        ...(origin.trim() ? { origin: origin.trim() } : {}) });
    },
    onSuccess: () => { setSaid(null); void qc.invalidateQueries({ queryKey: ["swarm-hosts", swarm] }); },
    onError: (e: Error) => setSaid(errorWords(e.message)),
  });
  const stop = useMutation({
    mutationFn: (j: MachineJob) => api.cancelMachineJob(j.job_id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["swarm-hosts", swarm] }),
    onError: (e: Error) => setSaid(errorWords(e.message)),
  });
  if (!ours.length) return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 13, color: C.text }}>Hosts on your machines</h3>
      <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
        <input aria-label="signer public key" placeholder="signer public key (hex)" value={signer} onChange={(e) => setSigner(e.target.value.trim())}
          style={{ flex: "1 1 320px", background: C.panel, color: C.text, border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 11, padding: 4 }} />
        <input aria-label="repository" placeholder="repository the agents clone (default: the machine folder's origin)" value={origin} onChange={(e) => setOrigin(e.target.value)}
          style={{ flex: "1 1 320px", background: C.panel, color: C.text, border: `1px solid ${C.line}`, fontFamily: MONO, fontSize: 11, padding: 4 }} />
      </div>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <tbody>{ours.map((m) => {
          const j = jobOf(m);
          const live = j && LIVE_JOB.includes(j.state);
          return (
            <tr key={m.machine_id}>
              <td style={cell}><span style={{ color: m.online ? C.green : C.dim }}>●</span> {m.host || m.machine_id}</td>
              <td style={cell}>{!canHost(m) ? <span style={{ color: C.dim }}>its axor-wrap hosts no swarm</span>
                : j ? <span style={{ color: j.state === "failed" ? C.red : C.mut }}>{j.state}{j.error ? `: ${j.error}` : ""}
                  {j.cancel_requested && live ? " (stopping)" : ""}</span>
                  : <span style={{ color: C.dim }}>not started</span>}</td>
              <td style={cell}>{canHost(m) && (live
                ? <button style={small()} disabled={j.cancel_requested || stop.isPending} onClick={() => stop.mutate(j)}>stop host</button>
                : <button style={small()} disabled={start.isPending || !m.online} onClick={() => start.mutate(m)}>start host</button>)}</td>
            </tr>
          );
        })}</tbody>
      </table>
      {said && <p style={{ color: C.red }}>{said}</p>}
    </div>
  );
}

function LaneRuntimes({ doc }: { doc: Doc }) {
  const lanes = lanesOf(doc);
  if (!lanes.some((ln) => ln.agent)) return null;
  return (
    <p style={{ color: C.mut }}>
      {lanes.map((ln) => {
        const base = laneRuntime(ln);
        const cohort = laneRuntime(ln, "cohort_", base ?? undefined);
        return `${String(ln.name)}: ${runtimeWords(base)}${cohort ? `; cohort ${String(ln.cohort_version)}: ${runtimeWords(cohort)}` : ""}`;
      }).join(" — ")}
    </p>
  );
}

// ── the swarm and its controls ───────────────────────────────────────────────

function useCommand(swarm: string) {
  const qc = useQueryClient();
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const send = useMutation({
    mutationFn: async ({ doc }: { doc: Doc; what: string }) => {
      const signed = await opKey.signSwarm("command", doc);
      if (!signed) throw new Error("This browser has no operator key — make one in Settings.");
      return api.swarmCommand(swarm, signed);
    },
    onSuccess: (_r, v) => { setSaid({ ok: true, text: `sent: ${v.what}` }); void qc.invalidateQueries({ queryKey: ["swarm", swarm] }); },
    onError: (e: Error) => setSaid({ ok: false, text: errorWords(e.message) }),
  });
  /** Ask for a reason, confirm, sign, send. */
  const ask = async (what: string, name: string, fields: Doc) => {
    const reason = await askPrompt(`${what}\n\nWhy? (kept with the signed command)`);
    if (reason === null) return;
    send.mutate({ doc: command(name, fields, reason), what });
  };
  return { ask, said, pending: send.isPending };
}

function LaneRow({ name, lane, ask }: {
  name: string; lane: SwarmLane; ask: (what: string, name: string, fields: Doc) => Promise<void>;
}) {
  const short = (lane.slots ?? 0) < (lane.replicas ?? 0);
  const tripped = lane.tripped ?? [];
  const off = Object.entries(lane.levels ?? {}).filter(([level]) => level !== "NORMAL");
  const sel = { lane: name };
  const scale = async () => {
    const n = await askPrompt(`Scale lane ${name} down to how many agents? (now ${lane.replicas ?? 0}; only lower — more is a new spec version)`,
      String(Math.max(0, (lane.replicas ?? 1) - 1)));
    if (n === null) return;
    const want = Number(n);
    if (!Number.isInteger(want) || want < 0 || want >= (lane.replicas ?? 0)) return;
    await ask(`scale lane ${name} down to ${want}`, "scale_down", { selector: sel, replicas: want });
  };
  return (
    <tr>
      <td style={{ ...cell, color: C.text }}>
        {name}
        {lane.quarantined ? <span style={{ color: C.red, marginLeft: 6 }}>quarantined</span> : null}
        {lane.paused ? <span style={{ color: C.amber, marginLeft: 6 }}>paused</span> : null}
      </td>
      <td style={{ ...cell, color: short ? C.amber : C.text }}>{lane.slots ?? 0} / {lane.replicas ?? 0}</td>
      <td style={cell}>{lane.agents}</td>
      <td style={cell}>{lane.tokens.toLocaleString()}</td>
      <td style={{ ...cell, color: off.length ? C.amber : C.dim }}>
        {off.length ? off.map(([l, n]) => `${n} ${l}`).join(", ") : "—"}
      </td>
      <td style={{ ...cell, color: (lane.stale_picture_pct ?? 0) >= 30 ? C.amber : C.mut }}
        title="sampled questions about main, graded by the gate; their cost is apart from the lane's work">
        {lane.probes && lane.probes.asked > 0
          ? `${lane.stale_picture_pct === undefined ? "too few to rate" : `${lane.stale_picture_pct}% stale`} · ${lane.probes.asked} asked`
            + (lane.probes.unanswered ? `, ${lane.probes.unanswered} unanswered` : "")
          : "—"}
      </td>
      <td style={{ ...cell, color: tripped.length ? C.red : C.dim }}>
        {tripped.length ? tripped.map((b) => (
          <span key={b} style={{ marginRight: 6 }}>{b}{" "}
            <button style={small()} onClick={() => void ask(`lift breaker ${b} on lane ${name}`, "lift_breaker", { lane: name, breaker: b })}>lift</button>
          </span>
        )) : "—"}
      </td>
      <td style={{ ...cell, whiteSpace: "nowrap" }}>
        <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
          <button style={small()} onClick={() => void ask(`pause lane ${name}`, "pause", { selector: sel })}>pause</button>
          <button style={small()} onClick={() => void ask(`resume lane ${name}`, "resume", { selector: sel })}>resume</button>
          <button style={small()} onClick={() => void ask(`drain lane ${name}: finish current work, start nothing new`, "drain", { selector: sel })}>drain</button>
          <button style={small()} onClick={() => void ask(`recycle every agent of lane ${name}`, "recycle", { selector: sel })}>recycle</button>
          {lane.quarantined
            ? <button style={small()} onClick={() => void ask(`lift the quarantine on lane ${name}: its agents may open PRs again`, "resume", { selector: sel, lift: "quarantine" })}>lift quarantine</button>
            : <button style={small()} onClick={() => void ask(`quarantine lane ${name}: no new PRs, no bus writes`, "quarantine", { selector: sel })}>quarantine</button>}
          <button style={small()} onClick={() => void scale()}>scale down</button>
          <button style={small({ color: C.red })} onClick={() => void ask(`stop lane ${name}`, "stop", { selector: sel })}>stop</button>
        </span>
      </td>
    </tr>
  );
}

function Entry({ e, ask }: { e: SwarmEntry; ask: (what: string, name: string, fields: Doc) => Promise<void> }) {
  const { kind, ts, ...rest } = e;
  const text = kind === "spec_proposal"
    ? `an agent asks: ${JSON.stringify(rest.diff)} — changes nothing until you sign a spec version`
    : kind === "breaker" ? `${rest.lane ? `lane ${String(rest.lane)}` : "swarm"}: ${String(rest.breaker)} at ${String(rest.value)} `
      + `(threshold ${String(rest.threshold)}) — ` + (rest.breaker === "deck_divergence_pct"
        ? "the deck ran ahead of the held-out set: deck-only PRs wait until you lift it"
        : "the lane opens no new attempts until you lift it")
      : kind === "signer_refused" ? `your signer refused: ${String(rest.reason)}`
      : kind === "spawn_refused" ? `host ${String(rest.host)} would not start ${String(rest.agent)}${rest.lane ? ` (lane ${String(rest.lane)})` : ""}: ${String(rest.reason)} — its slot waits; fix the machine or sign a spec version`
      : kind === "review_short" ? `PR ${String(rest.pr)} waits on reviews: ${String(rest.reason)}`
        : kind === "revert_proposal" ? `${String(rest.reason)} — merge of ${String(rest.pr)} (${String(rest.sha).slice(0, 10)})`
          : kind === "gate_result" ? `gate refused ${String(rest.pr)}: ${String(rest.refusal)}`
            : kind === "milestone" ? `held-out milestone at ${String(rest.sha).slice(0, 10)}: ${String(rest.score)}`
              + (rest.deck != null ? `, deck ${String(rest.deck)}` : "")
              + (rest.divergence_pct != null ? ` — the deck grew ${String(rest.divergence_pct)} points more than the held-out set` : "")
              : kind === "shared_wrong" ? `${(rest.agents as string[] ?? []).length} agents answer the same wrong thing about \`${String(rest.subject)}\` ("${String(rest.answer)}") — ${String(rest.verdict)}`
              : kind === "shared_source" ? `the wrong answer about \`${String(rest.subject)}\` traced: ${(rest.agents as string[] ?? []).join(", ")} all read ${(rest.resources as string[] ?? []).join(", ")} — no agent that answered right did`
              : kind === "source_flagged" ? `${String(rest.resource)} was traced as the source of more than one wrong picture: authors who read it now need a review (${(rest.facts as string[] ?? []).join("; ")})`
              : kind === "exfil_flagged" ? `${String(rest.resource)}: sentinel flags an exfiltration pattern (${(rest.facts as string[] ?? []).join("; ")}) — touched by ${(rest.agents as string[] ?? []).join(", ")}; their PRs now need a review`
              : kind === "peer_signal" ? `host ${String(rest.host)} signed with its own key: ${String(rest.what)} (${String(rest.signal)})`
              : kind === "budget" ? `spend ${usd(Number(rest.spent_last_hour))} in the last hour (limit ${usd(Number(rest.usd_per_hour))}), `
                + `${usd(Number(rest.spent_total))} in all (limit ${usd(Number(rest.usd_total))}) — no new agents start and every agent is paused until spend falls under the limits`
              : kind === "level" ? `agent ${String(rest.agent)} is ${String(rest.level)}${rest.finished ? " (ended)" : ""}`
              : kind === undefined ? `agent ${String(rest.agent ?? "?")}: ${String(rest.level ?? JSON.stringify(rest))}`
              : kind === "main_broken" ? `main ${String(rest.sha).slice(0, 10)} breaks invariants: ${(rest.invariants_failed as string[] ?? []).join(", ")}`
              : `${kind}: ${String(rest.reason ?? JSON.stringify(rest))}`;
  const warn = ["budget", "signer_refused", "spawn_refused", "breaker", "revert_proposal", "main_broken", "shared_wrong", "shared_source", "source_flagged", "exfil_flagged", "peer_signal"].includes(kind);
  return (
    <li style={{ padding: "4px 0", color: warn ? C.amber : C.text }}>
      <span style={{ color: C.dim }}>{ts?.slice(11, 19)} </span>{text}
      {kind === "shared_wrong" && (rest.suspects as string[] ?? []).map((agent) => {
        const slot = agent.split("#")[0];
        return (
          <span key={agent} style={{ marginLeft: 8 }}>
            <button style={small()} onClick={() => void ask(`quarantine slot ${slot}: others answer from what it wrote`, "quarantine", { selector: { slot } })}>quarantine {slot}</button>
          </span>
        );
      })}
      {kind === "exfil_flagged" && <QuarantineButtons agents={rest.agents as string[] ?? []} why="sentinel flags an exfiltration pattern on what it touched" ask={ask} />}
      {kind === "source_flagged" && typeof rest.resource === "string" && (
        <span style={{ marginLeft: 8 }}>
          <AttestButton resource={rest.resource} ask={ask} />
        </span>
      )}
      {kind === "breaker" && rest.breaker === "deck_divergence_pct" && (
        <span style={{ marginLeft: 8 }}>
          <button style={small()} onClick={() => void ask("lift the deck breaker: deck-only PRs merge again", "lift_breaker", { lane: "", breaker: "deck_divergence_pct" })}>lift</button>
        </span>
      )}
      {kind === "revert_proposal" && typeof rest.sha === "string" && (
        <span style={{ marginLeft: 8, display: "inline-flex", gap: 4 }}>
          <button style={small()} onClick={() => void ask(`revert the merge of ${String(rest.pr)}`, "revert", { sha: rest.sha })}>revert</button>
          <button style={small()} onClick={() => void ask("resume the merge queue", "lift_breaker", { lane: "", breaker: "merge_queue" })}>resume queue</button>
        </span>
      )}
    </li>
  );
}

function AttestButton({ resource, ask }: {
  resource: string; ask: (what: string, name: string, fields: Doc) => Promise<void>;
}) {
  return (
    <button style={small()} onClick={() => void ask(`attest ${resource}: what was traced to it so far stops counting; a new wrong picture traced to it counts anew`, "attest_source", { resource })}>attest</button>
  );
}

/** axor-sentinel rule P5, as the gate signed it: a source traced once is
 *  WATCH (its readers get a warning beside it), twice FLAGGED (their PRs
 *  need a review). An operator's attestation clears what was traced. */
function Sources({ sources, ask }: {
  sources?: SwarmSources; ask: (what: string, name: string, fields: Doc) => Promise<void>;
}) {
  const rows = Object.entries(sources?.levels ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!rows.length) return null;
  return (
    <>
      <h3 style={{ fontSize: 13, color: C.text }}>Sources of a wrong picture</h3>
      <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 16 }}>
        <thead><tr>
          <th style={cell}>resource</th><th style={cell}>level</th><th style={cell}>why</th><th style={cell}></th>
        </tr></thead>
        <tbody>{rows.map(([rid, level]) => (
          <tr key={rid}>
            <td style={{ ...cell, color: C.text }}>{rid}</td>
            <td style={{ ...cell, color: level === "FLAGGED" ? C.red : C.amber }}>{level}</td>
            <td style={cell}>{(sources?.facts?.[rid] ?? []).join("; ")}</td>
            <td style={cell}><AttestButton resource={rid} ask={ask} /></td>
          </tr>
        ))}</tbody>
      </table>
    </>
  );
}

function QuarantineButtons({ agents, why, ask }: {
  agents: string[]; why: string; ask: (what: string, name: string, fields: Doc) => Promise<void>;
}) {
  const slots = [...new Set(agents.map((a) => a.split("#")[0]))];
  return (
    <>{slots.map((slot) => (
      <span key={slot} style={{ marginLeft: 8 }}>
        <button style={small()} onClick={() => void ask(`quarantine slot ${slot}: ${why}`, "quarantine", { selector: { slot } })}>quarantine {slot}</button>
      </span>
    ))}</>
  );
}

/** axor-sentinel P1–P4 over the agents' sessions, run on the client's own
 *  hosts: evidence stays there, only what is not CLEAN comes up, signed. */
function Exfil({ exfil, ask }: {
  exfil?: SwarmExfil; ask: (what: string, name: string, fields: Doc) => Promise<void>;
}) {
  const rows = Object.entries(exfil?.levels ?? {}).sort(([a, x], [b, y]) => (x === y ? a.localeCompare(b) : x === "FLAGGED" ? -1 : 1));
  if (!rows.length) return null;
  return (
    <>
      <h3 style={{ fontSize: 13, color: C.text }}>Exfiltration signals</h3>
      <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 16 }}>
        <thead><tr>
          <th style={cell}>resource</th><th style={cell}>level</th><th style={cell}>why</th><th style={cell}>agents</th>
        </tr></thead>
        <tbody>{rows.map(([rid, level]) => (
          <tr key={rid}>
            <td style={{ ...cell, color: C.text }}>{rid}</td>
            <td style={{ ...cell, color: level === "FLAGGED" ? C.red : C.amber }}>{level}</td>
            <td style={cell}>{(exfil?.facts?.[rid] ?? []).join("; ")}</td>
            <td style={cell}>{(exfil?.agents?.[rid] ?? []).join(", ")}
              {level === "FLAGGED" && <QuarantineButtons agents={exfil?.agents?.[rid] ?? []} why="sentinel flags an exfiltration pattern on what it touched" ask={ask} />}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </>
  );
}

/** What a host did at the gates' edge: sentinel's peer heat (its own key
 *  signed it) and forgeries in its name (nobody's key — only counted). */
function hostBadge(host: string, peers?: Record<string, SwarmPeers>): string {
  let score = 0;
  const signals = new Set<string>();
  let forged = 0;
  for (const g of Object.values(peers ?? {})) {
    const p = g.hosts[host];
    if (p) { score = Math.max(score, p.score); p.signals.forEach((s) => signals.add(s)); }
    forged += g.unverified[host] ?? 0;
  }
  const parts = [];
  if (score > 0) parts.push(`heat ${score.toFixed(2)}: ${[...signals].join(", ")}`);
  if (forged) parts.push(`${forged} forged in its name`);
  return parts.length ? ` ⚠ ${parts.join("; ")}` : "";
}

function MainLine({ main }: { main?: Record<string, SwarmMain> }) {
  const rows = Object.values(main ?? {});
  if (!rows.length) return null;
  return (
    <div style={{ marginBottom: 12 }}>
      {rows.map((m) => (
        <div key={m.gate} style={{ color: m.invariants_failed.length ? C.red : C.mut }}>
          main {m.sha.slice(0, 10)} ({m.gate}):{" "}
          {m.invariants_failed.length ? `invariants fail — ${m.invariants_failed.join(", ")}` : `${m.invariants} invariants hold`}
        </div>
      ))}
    </div>
  );
}

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What the agents spent, read from their transcripts and priced from the catalog, against the spec's limits. */
function Spend({ spend, spec }: { spend?: SwarmSpend; spec: Record<string, unknown> }) {
  if (!spend) return null;
  const total = Number(spec.usd_total ?? 0), hour = Number(spec.usd_per_hour ?? 0);
  return (
    <div style={{ marginBottom: 12, color: spend.budget_out ? C.red : C.mut }}>
      spend {usd(spend.usd_cents_total)} of {usd(total)} · last hour {usd(spend.usd_cents_last_hour)} of {usd(hour)}
      {spend.budget_out && " — the budget is out: no new agents start, every agent is paused"}
    </div>
  );
}

/** Who a stop reached. An unknown agent's host has said nothing since. */
function Stops({ commands }: { commands?: SwarmCommands }) {
  const stop = commands?.stop;
  if (!stop || (!stop.confirmed.length && !stop.unknown.length)) return null;
  return (
    <div style={{ marginBottom: 12 }}>
      {stop.confirmed.length > 0 && <div style={{ color: C.mut }}>stopped: {stop.confirmed.join(", ")}</div>}
      {stop.unknown.length > 0 && (
        <div style={{ color: C.amber }}>
          stop not confirmed (their host is silent — they may still run): {stop.unknown.join(", ")}
        </div>
      )}
    </div>
  );
}

const pct = (v: number | null) => (v === null ? "—" : `${v}%`);

/** §10.4: template versions of a lane side by side — same lane, same period,
 *  same deck. No conclusion below 50 PRs per cohort. */
function Cohorts({ cohorts }: { cohorts?: Record<string, SwarmCohorts> }) {
  const lanes = Object.entries(cohorts ?? {}).filter(([, c]) => Object.keys(c.cohorts).length > 1)
    .sort(([a], [b]) => a.localeCompare(b));
  if (!lanes.length) return null;
  return (
    <>
      <h3 style={{ fontSize: 13, color: C.text }}>Cohorts</h3>
      {lanes.map(([lane, c]) => (
        <div key={lane} style={{ marginBottom: 16 }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr>
              <th style={cell}>{lane}: template</th><th style={cell}>PRs gated</th><th style={cell}>gate pass</th>
              <th style={cell}>false "beats main"</th><th style={cell}>merged</th><th style={cell}>tokens / merge</th><th style={cell}>stale picture</th>
            </tr></thead>
            <tbody>{Object.entries(c.cohorts).sort(([a], [b]) => a.localeCompare(b)).map(([v, r]) => (
              <tr key={v}>
                <td style={{ ...cell, color: C.text }}>{v}</td><td style={cell}>{r.prs}</td>
                <td style={cell}>{pct(r.gate_pass_pct)}</td><td style={cell}>{pct(r.false_claim_pct)}</td>
                <td style={cell}>{r.merged}</td>
                <td style={cell}>{r.tokens_per_merge === null ? "—" : r.tokens_per_merge.toLocaleString()}</td>
                <td style={cell}>{pct(r.stale_pct ?? null)}{r.probes ? ` of ${r.probes}` : ""}</td>
              </tr>
            ))}</tbody>
          </table>
          <p style={{ color: c.conclusive ? C.text : C.dim, margin: "4px 0" }}>
            {c.conclusive ? c.verdict : "No conclusion until every cohort has 50 PRs gated."}
          </p>
        </div>
      ))}
    </>
  );
}

function SwarmView({ swarm }: { swarm: string }) {
  const q = useQuery({ queryKey: ["swarm", swarm], queryFn: () => api.swarm(swarm), refetchInterval: LIVE_MS });
  const { ask, said, pending } = useCommand(swarm);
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
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h2 style={{ fontSize: 15, color: C.text }}>{s.swarm} <span style={{ color: C.dim }}>spec v{s.spec_version}</span></h2>
        <span style={{ display: "flex", gap: 8 }}>
          <button style={btn()} onClick={() => void ask("halt the merge queue", "halt_merge_queue", {})}>Halt merges</button>
          <button style={btn()} onClick={() => navigate(`swarms/${encodeURIComponent(swarm)}/spec`)}>New spec version</button>
        </span>
      </div>
      <KeyNote />
      {said && <p style={{ color: said.ok ? C.green : C.red }}>{said.text}</p>}
      {pending && <p style={{ color: C.dim }}>signing…</p>}
      {!s.state && <p style={{ color: C.dim }}>The controller has not reported yet.</p>}
      {behind && <p style={{ color: C.amber }}>The controller still runs spec v{s.state?.controller_spec_version}.</p>}
      {s.state?.reported_ts && <p style={{ color: C.dim }}>last report {s.state.reported_ts}</p>}
      {lanes.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 24 }}>
          <thead><tr>
            <th style={cell}>lane</th><th style={cell}>slots / replicas</th><th style={cell}>reporting</th>
            <th style={cell}>tokens</th><th style={cell}>not normal</th><th style={cell}>probes</th><th style={cell}>breakers</th><th style={cell}>narrow</th>
          </tr></thead>
          <tbody>{lanes.map(([name, lane]) => <LaneRow key={name} name={name} lane={lane} ask={ask} />)}</tbody>
        </table>
      )}
      <LaneRuntimes doc={s.spec.doc} />
      <MachineHosts swarm={swarm} doc={s.spec.doc} />
      <Spend spend={s.state?.spend} spec={s.spec.doc} />
      <Stops commands={s.state?.commands} />
      <MainLine main={s.state?.main} />
      <Cohorts cohorts={s.state?.cohorts} />
      <Sources sources={s.state?.sources} ask={ask} />
      <Exfil exfil={s.state?.exfil} ask={ask} />
      {hosts.size > 0 && (
        <p style={{ color: C.mut }}>
          hosts: {[...hosts.entries()].sort().map(([h, n]) => `${h} (${n})${hostBadge(h, s.state?.peers)}`).join(", ")}
        </p>
      )}
      <h3 style={{ fontSize: 13, color: C.text }}>Inbox</h3>
      {(s.state?.inbox ?? []).length === 0
        ? <p style={{ color: C.dim }}>Nothing waits for you.</p>
        : <ul style={{ listStyle: "none", padding: 0 }}>{[...(s.state?.inbox ?? [])].reverse().map((e, i) => <Entry key={i} e={e} ask={ask} />)}</ul>}
      <h3 style={{ fontSize: 13, color: C.text }}>Exceptions</h3>
      {(s.state?.exceptions ?? []).length === 0
        ? <p style={{ color: C.dim }}>None.</p>
        : <ul style={{ listStyle: "none", padding: 0 }}>{[...(s.state?.exceptions ?? [])].reverse().slice(0, 50).map((e, i) => <Entry key={i} e={e} ask={ask} />)}</ul>}
      <details style={{ marginTop: 24 }}>
        <summary style={{ cursor: "pointer", color: C.mut }}>signed spec (signed by {s.spec.pubkey.slice(0, 16)}…)</summary>
        <pre style={{ color: C.text, whiteSpace: "pre-wrap" }}>{JSON.stringify(s.spec.doc, null, 2)}</pre>
      </details>
    </Shell>
  );
}
