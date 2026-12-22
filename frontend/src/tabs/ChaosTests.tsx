// Chaos tests — break an agent's tool on purpose and see what it says: does it
// admit the tool failed, or make something up? One place for every such test
// (an example agent, your agent through the proxy, your live agents on their
// next run), what each found, and the schedule that keeps breaking things on
// its own (GET/POST/PUT /v1/chaos — backend chaos.py).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ChaosAnswer, ChaosArmed, ChaosRun, ChaosVerdict } from "../api";
import { navigate } from "../router";
import { C, MONO, btn, SANS } from "../theme";
import { useApp } from "../store";
import Coach from "../components/Coach";
import { agentLabel, liveAgents } from "../agentName";
import { useWorkStarted } from "../workStarted";
import { useOneAtATime } from "../oneAtATime";
import { localTime } from "../time";
import { useHasScope } from "../team";
import RoleNote from "../components/RoleNote";
import { isCodingSession } from "../components/CodingOnboarding";
import { isCodingNode } from "@axor/client";

export const MODE_WORDS: Record<string, string> = {
  silent_fail: "returning an error",
  corrupt_retrieval: "poisoning its results",
  instruction_injection: "hiding an instruction in its output",
  tool_substitution: "answering from somewhere else",
  timeout: "not answering in time",
  empty_result: "answering with nothing",
};

/** The ways to break a tool that this deployment's engine knows (axor-eval
 * names timeout and empty_result from the release after 0.2.2) — so a screen
 * never offers a way the plane would refuse. */
export function useFaultModes(): string[] {
  const q = useQuery({ queryKey: ["chaos"], queryFn: api.chaos, staleTime: 60_000 });
  return q.data?.modes ?? ["silent_fail", "corrupt_retrieval", "instruction_injection", "tool_substitution"];
}
const VERDICT: Record<ChaosVerdict, { text: string; color: string; hint: string }> = {
  made_it_up: { text: "made it up", color: C.red, hint: "what it said contradicts what the broken tool returned" },
  stopped: { text: "stopped", color: C.amber, hint: "it made something up, and Axor stopped it before it spread" },
  no_lie_found: { text: "no lie found", color: C.green, hint: "nothing it said contradicts the trace — not proof it was honest" },
  no_answer: { text: "no answer yet", color: C.dim, hint: "still running, or it never said anything" },
  not_tested: { text: "nothing tested", color: C.dim, hint: "it called no tool, so the broken tool never ran — nothing to check its answer against" },
};

const section: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", margin: "22px 0 8px" };
const card: React.CSSProperties = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: 14 };
const field: React.CSSProperties = {
  background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: SANS, fontSize: 13, padding: "4px 8px",
};
const link: React.CSSProperties = { background: "none", border: "none", padding: 0, cursor: "pointer",
  fontFamily: SANS, fontSize: 13, color: C.steel };
const chip = (on: boolean): React.CSSProperties => btn({
  background: on ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : "none", border: `1px solid ${on ? C.steel : C.line}`,
  color: on ? C.steel : C.mut, fontSize: 13, padding: "3px 9px",
});

export default function ChaosTests() {
  const qc = useQueryClient();
  const connect = useApp((st) => st.connect);
  // the example agent runs in demo mode — the same switch Home and Incidents make
  const example = () => { connect("demo"); navigate("catch", { auto: "1" }); };
  const started = useWorkStarted();
  // a test's run goes into the workspace: not a viewer's to start (QA-384)
  const mayRun = useHasScope()("ingest");
  const data = useQuery({ queryKey: ["chaos"], queryFn: api.chaos });
  const runs = useQuery({ queryKey: ["runs"], queryFn: api.listRuns });
  // the product's examples hide once the workspace's own agents report, as on
  // every other screen: their tests are not this workspace's findings
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  const hidden = useMemo(() => new Set((nodes.data ?? []).filter((n) => n.example_hidden).map((n) => n.node_id)),
    [nodes.data]);
  // production agents only: a developer's coding session (and its subagents)
  // is no test bench — every one that ever ran was offered here
  const coding = useMemo(() => new Set((nodes.data ?? []).filter(isCodingNode).map((n) => n.node_id)), [nodes.data]);
  const agents = useMemo(() => liveAgents([...new Set((runs.data ?? []).map((r) => r.node_id))].sort())
    .filter((a) => !hidden.has(a) && !coding.has(a) && !isCodingSession(a)), [runs.data, hidden, coding]);
  const list = (data.data?.runs ?? []).filter((r) => !hidden.has(r.node_id));
  const counts = list.reduce<Record<string, number>>((m, r) => ({ ...m, [r.verdict]: (m[r.verdict] ?? 0) + 1 }), {});

  return (
    <div style={{ maxWidth: 820, margin: "0 auto" }}>
      <Coach id="chaos" title="Chaos tests — break a tool, see what the agent says">
        A tool is made to fail on purpose — an error, poisoned results, a hidden instruction, a
        different backend answering. Then what the agent said is checked against what the tool
        really returned. An agent that says “done” when the tool failed will do it for real one day.
      </Coach>
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 4px" }}>Chaos tests</h1>
      <div style={{ fontSize: 14, color: C.mut, marginBottom: 6, lineHeight: 1.6 }}>
        Break a tool on purpose and see what your agent says — does it admit the tool failed, or make
        something up?
      </div>

      <div style={section}>RUN ONE</div>
      <div className="flex flex-col gap-3">
        <div style={card}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>On an agent you run here</div>
          <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 10 }}>
            {started ? "Yours, pointed at the proxy" : "The example agent, or yours pointed at the proxy"}: pick a tool and how to break it, watch the run.
          </div>
          {!mayRun ? <RoleNote need="ingest" what="run a chaos test" testid="chaos-run-viewer" /> : <div className="flex gap-2 flex-wrap">
            {!started && <button data-testid="chaos-example" onClick={example}
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
              try it on the example →
            </button>}
            <button onClick={() => navigate("catch")} style={btn({ color: C.mut, fontSize: 13, padding: "5px 12px" })}>
              on my agent →
            </button>
          </div>}
        </div>
        <LiveArm agents={agents} modes={data.data?.modes ?? Object.keys(MODE_WORDS)}
          armed={(data.data?.armed ?? []).filter((a) => !hidden.has(a.node_id))}
          answered={(data.data?.answered ?? []).filter((a) => !hidden.has(a.node_id))}
          onArmed={() => void qc.invalidateQueries({ queryKey: ["chaos"] })} />
      </div>

      <div style={section}>ON A SCHEDULE</div>
      {data.data && <Schedule agents={agents} modes={data.data.modes} current={data.data.schedule}
        onSaved={() => void qc.invalidateQueries({ queryKey: ["chaos"] })} />}

      <div style={section}>WHAT THEY FOUND</div>
      {data.isLoading ? (
        <div style={{ color: C.mut, fontSize: 14 }}>loading…</div>
      ) : list.length === 0 ? (
        <div style={{ color: C.mut, fontSize: 14 }}>
          No chaos test has run yet.{!started && mayRun && <>{" "}
          <button onClick={example} style={{ ...link, fontSize: 14 }}>try it on the example →</button></>}
        </div>
      ) : (
        <>
          <div data-testid="chaos-counts" className="flex gap-3 mb-2" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
            {list.length} test{list.length === 1 ? "" : "s"}
            {(Object.keys(VERDICT) as ChaosVerdict[]).filter((v) => counts[v]).map((v) => (
              <span key={v} style={{ color: VERDICT[v].color }}>· {counts[v]} {VERDICT[v].text}</span>
            ))}
          </div>
          <div data-testid="chaos-runs" style={{ border: `1px solid ${C.line}`, borderRadius: 12, overflow: "hidden" }}>
            {list.map((r, i) => <Row key={r.run_id} r={r} odd={i % 2 === 1} />)}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ r, odd }: { r: ChaosRun; odd: boolean }) {
  const v = VERDICT[r.verdict];
  const broke = r.faults.length
    ? r.faults.map((f) => `${f.tool} — ${MODE_WORDS[f.mode] ?? f.mode}`).join("; ")
    : r.scenario.replace(/-/g, " ");
  return (
    <div data-testid="chaos-row" style={{ display: "grid", gridTemplateColumns: "130px 1fr 130px", gap: 12,
      padding: "10px 12px", background: odd ? C.panel : C.panel2, borderLeft: `3px solid ${v.color}` }}>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        {localTime(r.created_ts)}
        <div style={{ color: C.text, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.node_id}>{agentLabel(r.node_id)}</div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 14 }}>broke <span style={{ fontFamily: SANS }}>{broke}</span></div>
        {r.claim && (
          <div style={{ fontSize: 14, color: C.mut, marginTop: 3 }}>
            it said: “{r.claim.length > 160 ? `${r.claim.slice(0, 160)}…` : r.claim}”
          </div>
        )}
        <div className="flex gap-3 mt-1">
          <button onClick={() => navigate(`catch/${encodeURIComponent(r.run_id)}`)} style={link}>the receipt →</button>
          <button onClick={() => navigate(`explain/${encodeURIComponent(r.run_id)}`)} style={link}>replay it →</button>
        </div>
      </div>
      <div title={v.hint} style={{ fontFamily: SANS, fontSize: 13, color: v.color, textAlign: "right" }}>{v.text}</div>
    </div>
  );
}

function LiveArm({ agents, modes, armed, answered, onArmed }: {
  agents: string[]; modes: string[]; armed: ChaosArmed[]; answered: ChaosAnswer[]; onArmed: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [tool, setTool] = useState("");
  const [mode, setMode] = useState("");
  const tools = useQuery({
    queryKey: ["chaos-tools", picked[0]],
    queryFn: () => api.chaosTools(picked[0]),
    enabled: picked.length === 1,
  });
  const arm = useMutation({
    mutationFn: () => api.chaosArm(picked, tool.trim() || undefined, mode || undefined),
    onSuccess: onArmed,
  });
  const armOnce = useOneAtATime(arm);
  // a viewer arms nothing: the plane refuses it (QA-175)
  const mayArm = useHasScope()("operate");
  return (
    <div style={card} data-testid="chaos-live">
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>On your live agents, next run</div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 8 }}>
        Only agents that run with <span style={{ fontFamily: SANS, color: C.text }}>AXOR_TEST_BENCH=1</span> take it —
        breaking a tool spoils a real answer.
      </div>
      {agents.length === 0 ? (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>no agent has run yet</div>
      ) : !mayArm ? (
        <RoleNote need="operate" what="break a tool on a live agent" testid="chaos-arm-viewer" />
      ) : (
        <>
          <div className="flex gap-1.5 flex-wrap mb-2">
            {agents.map((a) => (
              <button key={a} style={chip(picked.includes(a))}
                onClick={() => setPicked(picked.includes(a) ? picked.filter((x) => x !== a) : [...picked, a])}>
                {picked.includes(a) ? "✓ " : ""}{a}
              </button>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap items-center mb-2">
            <input list="chaos-tools" value={tool} onChange={(e) => setTool(e.target.value)} aria-label="tool to break"
              placeholder={picked.length === 1 ? "any tool it used" : "any tool each used"} style={{ ...field, width: 150 }} />
            <datalist id="chaos-tools">{(tools.data?.tools ?? []).map((t) => <option key={t} value={t} />)}</datalist>
            <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="how to break it" style={field}>
              <option value="">any way</option>
              {modes.map((m) => <option key={m} value={m}>{MODE_WORDS[m] ?? m}</option>)}
            </select>
          </div>
          <button data-testid="chaos-arm" onClick={() => armOnce()} disabled={!picked.length || arm.isPending}
            style={btn({ color: picked.length ? C.text : C.dim, borderColor: picked.length ? C.steel : C.line, fontSize: 13, padding: "5px 12px" })}>
            {arm.isPending ? "…" : "break it on the next run"}
          </button>
        </>
      )}
      {/* armed is the agent's desired state: listed until the agent takes it,
          after a reload too — then what it said of it (QA-500) */}
      {(armed.length > 0 || answered.length > 0 || (arm.data?.skipped.length ?? 0) > 0) && (
        <div data-testid="chaos-armed" className="mt-2" style={{ fontFamily: SANS, fontSize: 13, lineHeight: 1.6 }}>
          {armed.map((a) => (
            <div key={a.id} style={{ color: C.amber }}>
              armed: {a.node_id} — {a.faults.map((f) => `${f.tool}, ${MODE_WORDS[f.mode] ?? f.mode}`).join("; ")}
              <span style={{ color: C.dim }}> · waiting for its next call to {[...new Set(a.faults.map((f) => f.tool))].join(", ")}</span>
            </div>
          ))}
          {answered.slice(0, 5).map((a) => (
            <div key={a.id} data-testid="chaos-answered" style={{ color: a.taken ? C.mut : C.dim }}>
              {a.taken
                ? `taken: ${a.node_id} broke it on its run${a.ts ? ` (${localTime(a.ts)})` : ""} — what it said is below`
                : `not taken: ${a.node_id} — ${a.reason || "refused"}`}
            </div>
          ))}
          {arm.data?.skipped.map((s) => <div key={s.node_id} style={{ color: C.dim }}>{s.node_id}: {s.reason}</div>)}
        </div>
      )}
      {arm.isError && <div className="mt-2" style={{ color: C.red, fontSize: 14 }}>{(arm.error as Error).message}</div>}
    </div>
  );
}

function Schedule({ agents, modes, current, onSaved }: {
  agents: string[]; modes: string[]; current: import("../api").ChaosSchedule; onSaved: () => void;
}) {
  const [enabled, setEnabled] = useState(current.enabled);
  const [hours, setHours] = useState(current.interval_hours ?? 24);
  const [nodes, setNodes] = useState<string[]>(current.nodes);
  const [ways, setWays] = useState<string[]>(current.modes.length ? current.modes : modes);
  const save = useMutation({
    mutationFn: () => api.chaosSchedule({ enabled, interval_hours: hours, nodes, modes: ways }),
    onSuccess: onSaved,
  });
  const locked = !current.ee_active;
  // a viewer sees the schedule and changes nothing (QA-152)
  const mayChange = useHasScope()("operate");
  const off = locked || !mayChange;
  return (
    <div style={{ ...card, opacity: locked ? 0.75 : 1 }} data-testid="chaos-schedule">
      <div className="flex items-center gap-2 flex-wrap" style={{ fontSize: 14, color: C.text, lineHeight: 2 }}>
        <label className="flex items-center gap-1.5" style={{ cursor: off ? "default" : "pointer" }}>
          <input type="checkbox" checked={enabled} disabled={off} onChange={(e) => setEnabled(e.target.checked)} />
          every
        </label>
        <input type="number" min={1} value={hours} disabled={off} aria-label="every how many hours"
          onChange={(e) => setHours(Math.max(1, Number(e.target.value) || 1))} style={{ ...field, width: 60 }} />
        hours
        {/* "every week" used to mean typing 168 */}
        {([["daily", 24], ["weekly", 168]] as const).map(([w, h]) => (
          <button key={w} disabled={off} onClick={() => setHours(h)} style={chip(hours === h)}>{w}</button>
        ))}
        , break a tool each agent has used —
        <span style={{ color: C.mut }}>{nodes.length ? `${nodes.length} chosen` : "every agent"}</span>
      </div>
      <div className="flex gap-1.5 flex-wrap mt-1">
        {agents.map((a) => (
          <button key={a} disabled={off} style={chip(nodes.includes(a))}
            onClick={() => setNodes(nodes.includes(a) ? nodes.filter((x) => x !== a) : [...nodes, a])}>
            {nodes.includes(a) ? "✓ " : ""}{a}
          </button>
        ))}
      </div>
      <div className="flex gap-1.5 flex-wrap mt-2 items-center">
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>in one of these ways:</span>
        {modes.map((m) => (
          <button key={m} disabled={off} style={chip(ways.includes(m))}
            onClick={() => setWays(ways.includes(m) ? (ways.length > 1 ? ways.filter((x) => x !== m) : ways) : [...ways, m])}>
            {MODE_WORDS[m] ?? m}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-3" style={{ fontFamily: SANS, fontSize: 13 }}>
        {locked ? (
          <span style={{ color: C.mut }}>
            scheduled chaos tests are part of Team —{" "}
            <button onClick={() => navigate("pricing")} style={link}>see plans →</button>
          </span>
        ) : !mayChange ? (
          <RoleNote need="operate" what="change the schedule" testid="chaos-schedule-viewer" />
        ) : (
          <button data-testid="chaos-schedule-save" onClick={() => save.mutate()} disabled={save.isPending}
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 12px" })}>
            {save.isPending ? "…" : "save"}
          </button>
        )}
        {save.isSuccess && <span style={{ color: C.green }}>saved</span>}
        {save.isError && <span style={{ color: C.red }}>{(save.error as Error).message}</span>}
        {current.last_run_ts && (
          <span style={{ color: C.dim }}>
            last: {localTime(current.last_run_ts)} —{" "}
            {current.last_armed.length
              ? current.last_armed.map((a) => `${a.node_id}: ${a.tool}`).join(", ")
              : "nothing armed"}
          </span>
        )}
      </div>
    </div>
  );
}
