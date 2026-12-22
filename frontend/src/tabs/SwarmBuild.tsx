// A swarm's spec, composed here and signed in axor Keys (plans U0, U5).
//
// The page edits lanes (agents per variant), the template and the pools; the
// whole document is one click away as JSON. It checks the spec with the same
// rules core's parse_spec uses, then sends it to the plane as a signing
// request. Nothing here is authority: `axor-wrap keys sign` shows the change in
// its own words, against the version in force it fetched itself, and signs.
//
// #/govern/swarm/build: a new swarm. #/govern/swarm/live/<swarm>/edit: a new
// version of a running one, starting from the version in force.
//
// Start: a new swarm can also be given its work — the feature, the parts of
// the repository each workstream owns, the check its gate runs. Keys on your
// computer signs it as a program of the swarm's own and the computer runs it
// (program/<name>, reviewed by another lane, main only by your PR).
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, Plus, X } from "lucide-react";
import { api, type ProgramAsk, type ProgramPlan, type SwarmSpecBody } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { SectionHead, rowsCard } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_LANES = 256;          // core kernel/swarm.py
const MAX_REPLICAS = 10_000;
// core RUNTIME_PROVIDERS (plan H2): the providers each runtime can drive
const RUNTIME_PROVIDERS: Record<string, string[]> = {
  "claude-code": ["anthropic"], codex: ["openai"],
  "qwen-code": ["qwen", "openrouter", "deepseek", "openai-compatible"],
};

// a lane's other fields (open_prs, …) ride along untouched in ``rest``
type Lane = { name: string; variants: { name: string; n: number }[]; focus: string; rest: Record<string, unknown> };
type Draft = { lanes: Lane[]; template: string; version: string; pools: string; rest: Partial<SwarmSpecBody> };

type Variant = NonNullable<SwarmSpecBody["variants"]>[string];
const CLAUDE: Variant = { runtime: "claude-code", provider: "anthropic" };
const LOCAL = ["claude-code", "codex"];      // the CLIs a computer's Start runs (axor-wrap RUNTIMES)
const EMPTY: Draft = { lanes: [{ name: "answers", variants: [{ name: "default", n: 2 }], focus: "", rest: {} }],
  template: "worker", version: "1", pools: "laptop", rest: { variants: { default: CLAUDE } } };

/** The variants the lanes name, each with what runs it; undeclared ones run
 *  Claude Code. None when the spec declares none (its hosts run one command). */
function variantsOf(d: Draft): Record<string, Variant> | undefined {
  const held = d.rest.variants;
  if (!held || !Object.keys(held).length) return undefined;
  const used = [...new Set(d.lanes.flatMap((l) => l.variants.map((v) => v.name)))];
  return Object.fromEntries(used.map((n) => [n, held[n] ?? CLAUDE]));
}

function fromSpec(s: SwarmSpecBody): Draft {
  const { lanes, template, pools, ...rest } = s;
  return {
    lanes: Object.entries(lanes).map(([name, { replicas, focus, ...laneRest }]) => ({
      name, focus: focus ?? "", rest: laneRest,
      variants: typeof replicas === "number" ? [{ name: "default", n: replicas }]
        : Object.entries(replicas).map(([v, n]) => ({ name: v, n })),
    })),
    template: template.id, version: template.version, pools: pools.join(", "),
    rest,
  };
}

function toSpec(d: Draft): SwarmSpecBody {
  const variants = variantsOf(d);
  return {
    ...d.rest,
    ...(variants ? { variants } : {}),
    lanes: Object.fromEntries(d.lanes.map((l) => [l.name, {
      ...l.rest,
      replicas: Object.fromEntries(l.variants.map((v) => [v.name, v.n])),
      ...(l.focus ? { focus: l.focus } : {}),
    }])),
    template: { id: d.template.trim(), version: d.version.trim() },
    pools: d.pools.split(",").map((p) => p.trim()).filter(Boolean),
  };
}

/** What parse_spec would refuse, in its words, or null. The machines check
 * again: this only saves a round trip. */
export function specProblem(swarm: string, s: SwarmSpecBody): string | null {
  if (!NAME.test(swarm)) return "the swarm's name is lowercase letters, digits, . _ -";
  const lanes = Object.entries(s.lanes ?? {});
  if (!lanes.length || lanes.length > MAX_LANES) return `a swarm has 1 to ${MAX_LANES} lanes`;
  for (const [name, l] of lanes) {
    if (!NAME.test(name)) return `lane "${name}" is not a name`;
    const reps = typeof l.replicas === "number" ? { default: l.replicas } : l.replicas;
    if (!Object.keys(reps).length) return `lane ${name} has no variant`;
    if ((l.focus ?? "").length > 2000) return `lane ${name}: its focus is at most 2000 characters`;
    for (const [v, n] of Object.entries(reps)) {
      if (!NAME.test(v)) return `lane ${name}: variant "${v}" is not a name`;
      if (!Number.isInteger(n) || n < 0 || n > MAX_REPLICAS) return `lane ${name}: ${v} is 0 to ${MAX_REPLICAS} agents`;
    }
  }
  const declared = s.variants;
  for (const [v, d] of Object.entries(declared ?? {})) {
    if (!NAME.test(v)) return `variant "${v}" is not a name`;
    const drives = RUNTIME_PROVIDERS[d?.runtime];
    if (!drives) return `variant ${v}: runtime is one of ${Object.keys(RUNTIME_PROVIDERS).join(", ")}`;
    if (!drives.includes(d.provider)) return `variant ${v}: ${d.runtime} cannot drive provider "${d.provider}" (it drives ${drives.join(", ")})`;
    if (d.account_class && !["subscription", "api"].includes(d.account_class)) return `variant ${v}: account_class is subscription or api`;
  }
  if (declared && Object.keys(declared).length) {
    for (const [name, l] of lanes) {
      const reps = typeof l.replicas === "number" ? { default: l.replicas } : l.replicas;
      const missing = Object.keys(reps).filter((v) => !(v in declared));
      if (missing.length) return `lane ${name}: no variant ${missing.join(", ")}`;
    }
  }
  if (!NAME.test(s.template?.id ?? "") || !s.template?.version) return "the template is an id and a version";
  if (!s.pools?.length || !s.pools.every((p) => NAME.test(p))) return "name at least one pool of machines";
  return null;
}

const input: React.CSSProperties = { maxWidth: "100%", boxSizing: "border-box", background: C.panel, color: C.text, border: `1px solid ${C.line}`,
  borderRadius: 8, padding: "6px 8px", fontFamily: SANS, fontSize: 14 };

// checks: a command a line; asks: "question => answer" a line
type Stream = { id: string; paths: string; after: string; checks: string; asks: string };
const NO_STREAM: Stream = { id: "", paths: "", after: "", checks: "", asks: "" };
const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const toAsk = (l: string): ProgramAsk => {
  const i = l.lastIndexOf("=>");
  return i < 0 ? { q: l, a: "" } : { q: l.slice(0, i).trim(), a: l.slice(i + 2).trim() };
};
/** Workstream -> what it says, the ones that say nothing left out. */
const byStream = <T,>(w: Work, of: (s: Stream) => T[]): Record<string, T[]> =>
  Object.fromEntries(w.streams.map((s) => [s.id, of(s)] as const).filter(([, v]) => v.length));
const names = (s: string) => s.split(",").map((p) => p.trim()).filter(Boolean);
const RUNNING = new Set(["queued", "running"]);
const area: React.CSSProperties = { ...input, width: "100%", resize: "vertical" };
type Work = { feature: string; repo: string; checkout: string; check: string;
  streams: Stream[] };
const NO_WORK: Work = { feature: "", repo: "", checkout: "", check: "",
  streams: [NO_STREAM] };

/** What the plane would refuse in a Start, or null. */
export function workProblem(w: Work): string | null {
  if (!w.feature.trim()) return "say what the swarm builds";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(w.repo.trim())) return "the repository is owner/name";
  if (!w.checkout.trim()) return "where the repository is on your computer";
  if (!w.check.trim()) return "the check each change must pass, e.g. pytest -q";
  if (!w.streams.length) return "at least one workstream";
  for (const s of w.streams) {
    if (!NAME.test(s.id)) return "a workstream's name is lowercase letters, digits, . _ -";
    if (s.id === "ship") return "ship is the last gate: call the workstream something else";
    if (w.streams.filter((x) => x.id === s.id).length > 1) return `two workstreams are called ${s.id}`;
    if (!names(s.paths).length) return `workstream ${s.id}: which paths it owns, e.g. src/api/**`;
    const lost = names(s.after).find((a) => a === s.id || !w.streams.some((x) => x.id === a));
    if (lost) return `workstream ${s.id} waits for ${lost}: name another workstream`;
    const open = lines(s.asks).map(toAsk).find((x) => !x.q || !x.a);
    if (open) return `workstream ${s.id}: a question is "question => expected answer"`;
  }
  return null;
}

export function SwarmBuild({ swarm }: { swarm?: string }) {
  const [name, setName] = useState(swarm ?? "");
  const [draft, setDraft] = useState<Draft | null>(swarm ? null : EMPTY);
  const [json, setJson] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [work, setWork] = useState<Work>(NO_WORK);
  const [launched, setLaunched] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!swarm) return;
    api.swarmDocuments(swarm).then((d) => {
      const body = d.spec?.doc.body;
      if (body) {
        const { seq: _seq, ...rest } = body as unknown as Record<string, unknown>;
        const spec = Object.fromEntries(Object.entries(rest).filter(([k]) =>
          ["lanes", "template", "pools", "budgets", "lifetime", "route_mode", "probe_rate", "flow", "variants", "peers", "egress"].includes(k))) as unknown as SwarmSpecBody;
        setDraft(fromSpec(spec));
      } else setDraft(EMPTY);
    }, (e: Error) => setError(errorWords(e.message)));
  }, [swarm]);

  if (!draft) return <Page swarm={swarm}>{error ? <p style={{ color: C.red }}>{error}</p> : <p style={{ color: C.mut }}>Loading…</p>}</Page>;

  let spec: SwarmSpecBody | null = null;
  let problem: string | null = null;
  if (json !== null) {
    try { spec = JSON.parse(json) as SwarmSpecBody; } catch { problem = "the JSON does not parse"; }
  } else spec = toSpec(draft);
  if (spec && !problem) {
    try { problem = specProblem(name, spec); } catch { problem = "the JSON is not a swarm's spec yet"; }
  }

  const setLane = (i: number, l: Lane) => setDraft({ ...draft, lanes: draft.lanes.map((x, k) => k === i ? l : x) });

  const send = () => {
    if (!spec || problem) return;
    setError("");
    api.swarmAsk(name, { kind: "spec", spec }).then((r) => setSent(r.id), (e: Error) => setError(errorWords(e.message)));
  };
  const wProblem = problem ?? workProblem(work)
    ?? (Object.values(spec?.variants ?? {}).some((v) => LOCAL.includes(v.runtime)) ? null
      : "say which agent the lanes run: Claude Code or Codex");
  const touched = JSON.stringify(work) !== JSON.stringify(NO_WORK);
  const said = problem ?? (touched ? wProblem : null);
  const start = () => {
    if (!spec || wProblem) return;
    setError("");
    api.swarmAsk(name, { kind: "launch", spec, checkout: work.checkout.trim(), check: work.check.trim(),
      program: { feature: work.feature.trim(), repo: work.repo.trim(),
        workstreams: byStream(work, (s) => names(s.paths)), after: byStream(work, (s) => names(s.after)),
        checks: byStream(work, (s) => lines(s.checks)),
        asks: byStream(work, (s) => lines(s.asks).map(toAsk)) } })
      .then((r) => { setLaunched(true); setSent(r.id); }, (e: Error) => setError(errorWords(e.message)));
  };
  const setStream = (i: number, v: Stream) =>
    setWork({ ...work, streams: work.streams.map((x, k) => k === i ? v : x) });

  if (sent) {
    return (
      <Page swarm={swarm}>
        <div data-testid="swarm-build-sent" style={{ ...rowsCard, padding: 16 }}>
          <p style={{ margin: "0 0 8px", fontWeight: 600 }}>Waiting for your signature in axor Keys</p>
          <p style={{ margin: "0 0 8px", color: C.mut, fontSize: 13.5 }}>
            {launched ? "Keys on the computer that will run it shows the work, the swarm and where it runs, then signs it; that computer starts the swarm."
              : "Keys on your computer shows the change against the version in force, then signs it."}</p>
          <SignOnLaptop key={sent} swarm={name} request={sent} />
          <p style={{ margin: "10px 0 4px", color: C.mut, fontSize: 13.5 }}>Or, on that computer, run:</p>
          <code style={{ fontFamily: MONO, fontSize: 13 }}>axor-wrap keys sign {name} {sent}</code>
          <div style={{ marginTop: 12, display: "flex", gap: 8 }}>
            {launched && <button style={btnPrimary()} data-testid="swarm-build-open-program"
              onClick={() => navigate(`govern/program/${encodeURIComponent(name)}`)}>Open the work</button>}
            <button style={btnSecondary()} onClick={() => navigate(`govern/swarm/live/${encodeURIComponent(name)}`)}>Open the swarm</button>
          </div>
        </div>
      </Page>
    );
  }

  return (
    <Page swarm={swarm}>
      {!swarm && (
        <label style={{ display: "block", marginBottom: 14, fontSize: 13.5, color: C.mut }}>Name{" "}
          <input data-testid="swarm-build-name" style={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="bot" />
        </label>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
        <button style={btnSecondary()} data-testid="swarm-build-json"
          onClick={() => {
            if (json === null) setJson(JSON.stringify(toSpec(draft), null, 2));
            else if (spec) { try { setDraft(fromSpec(spec)); setJson(null); } catch { /* the line below says what is wrong */ } }
          }}>{json === null ? "JSON" : "Form"}</button>
      </div>
      {json !== null ? (
        <textarea data-testid="swarm-build-json-text" value={json} onChange={(e) => setJson(e.target.value)}
          style={{ ...input, width: "100%", minHeight: 320, fontFamily: MONO, fontSize: 13 }} />
      ) : <>
        <SectionHead>Lanes</SectionHead>
        <div style={{ display: "grid", gap: 10 }}>
          {draft.lanes.map((l, i) => (
            <div key={i} data-testid={`swarm-build-lane-${i}`} style={{ ...rowsCard, padding: 12 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
                <input aria-label="lane name" style={{ ...input, fontWeight: 600 }} value={l.name}
                  onChange={(e) => setLane(i, { ...l, name: e.target.value })} />
                <span style={{ flex: 1 }} />
                {draft.lanes.length > 1 && <button aria-label="remove lane" style={btnSecondary()}
                  onClick={() => setDraft({ ...draft, lanes: draft.lanes.filter((_, k) => k !== i) })}><X size={14} /></button>}
              </div>
              {l.variants.map((v, k) => (
                <div key={k} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                  <input aria-label="variant" style={input} value={v.name}
                    onChange={(e) => {
                      const held = variantsOf(draft), name = e.target.value;      // what runs it keeps its choice
                      setDraft({ ...draft, rest: held ? { ...draft.rest, variants: { [name]: held[v.name], ...held } } : draft.rest,
                        lanes: draft.lanes.map((y, j) => j === i ? { ...l, variants: l.variants.map((x, m) => m === k ? { ...x, name } : x) } : y) });
                    }} />
                  <input aria-label="agents" type="number" min={0} style={{ ...input, width: 80 }} value={v.n}
                    onChange={(e) => setLane(i, { ...l, variants: l.variants.map((x, m) => m === k ? { ...x, n: Number(e.target.value) } : x) })} />
                  <span style={{ color: C.mut, fontSize: 13 }}>agents</span>
                  {l.variants.length > 1 && <button aria-label="remove variant" style={btnSecondary()}
                    onClick={() => setLane(i, { ...l, variants: l.variants.filter((_, m) => m !== k) })}><X size={14} /></button>}
                </div>
              ))}
              <button style={btnSecondary()} onClick={() => setLane(i, { ...l, variants: [...l.variants, { name: "", n: 1 }] })}>
                <Plus size={14} /> variant</button>
              <input aria-label="focus" placeholder="focus (what this lane works on)" style={{ ...input, width: "100%", marginTop: 8 }}
                value={l.focus} onChange={(e) => setLane(i, { ...l, focus: e.target.value })} />
            </div>
          ))}
        </div>
        <button style={btnSecondary({ marginTop: 8 })} data-testid="swarm-build-add-lane"
          onClick={() => setDraft({ ...draft, lanes: [...draft.lanes, { name: "", variants: [{ name: "default", n: 1 }], focus: "", rest: {} }] })}>
          <Plus size={14} /> lane</button>
        <div style={{ height: 16 }} />
        <SectionHead>Agents and machines</SectionHead>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 13.5, color: C.mut }}>
          <label>Template <input data-testid="swarm-build-template" style={input} value={draft.template}
            onChange={(e) => setDraft({ ...draft, template: e.target.value })} placeholder="worker" /></label>
          <label>Version <input data-testid="swarm-build-version" style={{ ...input, width: 80 }} value={draft.version}
            onChange={(e) => setDraft({ ...draft, version: e.target.value })} placeholder="1" /></label>
          <label>Pools <input data-testid="swarm-build-pools" style={input} value={draft.pools}
            onChange={(e) => setDraft({ ...draft, pools: e.target.value })} placeholder="laptops" /></label>
        </div>
        {Object.entries(variantsOf(draft) ?? {}).map(([v, d]) => {
          const set = (next: Variant) => setDraft({ ...draft, rest: { ...draft.rest, variants: { ...variantsOf(draft), [v]: next } } });
          return (
            <div key={v} data-testid={`swarm-build-runs-${v}`} style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center",
              fontSize: 13.5, color: C.mut, marginTop: 8 }}>
              <span>{v || "variant"} runs</span>
              <select aria-label={`${v} runs`} style={input} value={d.runtime}
                onChange={(e) => set({ runtime: e.target.value, provider: RUNTIME_PROVIDERS[e.target.value][0] })}>
                <option value="claude-code">Claude Code</option><option value="codex">Codex</option><option value="qwen-code">Qwen Code</option>
              </select>
              <input aria-label={`${v} model`} style={input} value={d.model ?? ""} placeholder="model (optional)"
                onChange={(e) => { const { model: _m, ...rest } = d; set(e.target.value ? { ...rest, model: e.target.value } : rest); }} />
            </div>
          );
        })}
      </>}
      {!swarm && <>
        <div style={{ height: 16 }} />
        <SectionHead>Work</SectionHead>
        <div data-testid="swarm-build-work" style={{ ...rowsCard, padding: 12, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 8, fontSize: 13.5, color: C.mut }}>
          <textarea data-testid="swarm-build-feature" style={area} value={work.feature} rows={Math.min(14, Math.max(2, work.feature.split("\n").length))}
            onChange={(e) => setWork({ ...work, feature: e.target.value })} placeholder="what the swarm builds, e.g. SSO login" />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <label>Repository <input data-testid="swarm-build-repo" style={input} value={work.repo}
              onChange={(e) => setWork({ ...work, repo: e.target.value })} placeholder="acme/app" /></label>
            <label>On your computer <input data-testid="swarm-build-checkout" style={{ ...input, width: 260 }} value={work.checkout}
              onChange={(e) => setWork({ ...work, checkout: e.target.value })} placeholder="/home/you/app" /></label>
            <label>Check <input data-testid="swarm-build-check" style={input} value={work.check}
              onChange={(e) => setWork({ ...work, check: e.target.value })} placeholder="pytest -q" /></label>
          </div>
          {work.streams.map((st, i) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6 }}><div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input aria-label="workstream" data-testid={`swarm-build-ws-${i}`} style={input} value={st.id}
                onChange={(e) => setStream(i, { ...st, id: e.target.value })} placeholder="api" />
              <input aria-label="paths" data-testid={`swarm-build-ws-paths-${i}`} style={{ ...input, flex: "1 1 180px", minWidth: 0 }} value={st.paths}
                onChange={(e) => setStream(i, { ...st, paths: e.target.value })} placeholder="server/**, tests/server/**" />
              {(work.streams.length > 1 || st.after) && <input aria-label="starts after" data-testid={`swarm-build-ws-after-${i}`} style={input} value={st.after}
                onChange={(e) => setStream(i, { ...st, after: e.target.value })} placeholder="after (optional): api" />}
              {work.streams.length > 1 && <button aria-label="remove workstream" style={btnSecondary()}
                onClick={() => setWork({ ...work, streams: work.streams.filter((_, k) => k !== i) })}><X size={14} /></button>}
              </div>
              <textarea aria-label="its own checks" data-testid={`swarm-build-ws-checks-${i}`} value={st.checks} rows={Math.max(1, lines(st.checks).length)}
                onChange={(e) => setStream(i, { ...st, checks: e.target.value })} style={{ ...area, fontFamily: MONO, fontSize: 12.5 }}
                placeholder="its own checks, hidden from its author (optional): one command a line" />
              <textarea aria-label="questions to its author" data-testid={`swarm-build-ws-asks-${i}`} value={st.asks} rows={Math.max(1, lines(st.asks).length)}
                onChange={(e) => setStream(i, { ...st, asks: e.target.value })} style={area}
                placeholder="asked after the work (optional): question => expected answer" />
            </div>
          ))}
          <div><button style={btnSecondary()} data-testid="swarm-build-add-ws"
            onClick={() => setWork({ ...work, streams: [...work.streams, NO_STREAM] })}>
            <Plus size={14} /> workstream</button></div>
          <SuggestPlan work={work} blocked={workProblem(work)} onPlan={(p) => setWork((w) => ({ ...w,
            streams: w.streams.map((s) => ({ ...s,
              checks: s.checks.trim() ? s.checks : p.checks[s.id]?.join("\n") ?? "",
              asks: s.asks.trim() ? s.asks : p.asks[s.id]?.map((x) => `${x.q} => ${x.a}`).join("\n") ?? "" })) }))} />
          <span>Each workstream goes to an agent; another lane reviews its change; the check runs on the
            merged result, sandboxed. Everything lands on program/{name || "<name>"}; main only by your PR.</span>
        </div>
      </>}
      <div style={{ marginTop: 18, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        {!swarm && <button data-testid="swarm-build-start" style={btnPrimary()} disabled={!!wProblem} onClick={start}>Start on my computer</button>}
        <button data-testid="swarm-build-send" style={swarm ? btnPrimary() : btnSecondary()} disabled={!!problem} onClick={send}>
          {swarm ? "Send to axor Keys" : "Only the swarm, no work"}</button>
        <span data-testid="swarm-build-problem" style={{ fontSize: 13, color: said ? C.amber : C.mut }}>
          {said ?? "Keys shows the change in words before you sign it."}</span>
      </div>
      {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 13.5 }}>{error}</p>}
    </Page>
  );
}

/** Checkpoints proposed by the agent of the computer that holds the checkout
 *  (a program_plan job); its owner changes them in the form and signs them. */
function SuggestPlan({ work, blocked, onPlan }: { work: Work; blocked: string | null; onPlan: (p: ProgramPlan) => void }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const repo = work.checkout.trim();
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const here = (machines.data?.machines ?? []).filter((m) => m.online && m.repos?.some((r) => r.path === repo));
  const machine = here.find((m) => m.jobs?.includes("program_plan"));
  const agent = !machine || machine.agents.includes("claude-code") ? "claude-code" : machine.agents[0];
  const queue = useMutation({
    mutationFn: () => api.queueProgramPlan(machine!.machine_id, { repo, feature: work.feature.trim(),
      workstreams: byStream(work, (s) => names(s.paths)), after: byStream(work, (s) => names(s.after)),
      check: work.check.trim(), agent }),
    onSuccess: (job) => setJobId(job.job_id),
  });
  const job = useQuery({ queryKey: ["machine-job", jobId], queryFn: () => api.machineJob(jobId!), enabled: !!jobId,
    refetchInterval: (q) => (!q.state.data || RUNNING.has(q.state.data.state) ? 2000 : false) });
  const state = job.data?.state;
  const plan = state === "done" ? job.data?.progress.result as unknown as ProgramPlan | undefined : undefined;
  useEffect(() => {
    if (plan) onPlan(plan);
    // once per finished job
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, !!plan]);
  const busy = queue.isPending || (!!jobId && (!state || RUNNING.has(state)));
  const failed = queue.isError ? errorWords((queue.error as Error).message)
    : state && !RUNNING.has(state) && state !== "done" ? job.data?.error || `the plan ${state}` : "";
  const why = blocked ? "" : !repo || machines.isLoading || machine ? ""
    : here.length ? `update axor-wrap on ${here[0].host || "that computer"} to suggest checkpoints`
      : "no computer online that serves this folder: open it with axor-wrap there to suggest checkpoints";
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <button style={btnSecondary()} data-testid="swarm-build-suggest" disabled={!!blocked || !machine || busy}
        onClick={() => queue.mutate()}>{busy ? "Reading the repository…" : "Suggest checks and questions"}</button>
      <span data-testid="swarm-build-suggest-said" style={{ color: failed ? C.red : C.mut }}>
        {failed || why || (plan ? "Filled in the empty fields above: change what is wrong, a wrong check stops good work."
          : "An agent on your computer reads the repository and proposes them.")}</span>
    </div>
  );
}

function Page({ swarm, children }: { swarm?: string; children: React.ReactNode }) {
  const back = useBack();
  return (
    <div data-testid="swarm-build" style={{ maxWidth: 900, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <button onClick={() => navigate(swarm ? `govern/swarm/live/${encodeURIComponent(swarm)}` : back.to)}
        style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontFamily: SANS, fontSize: 13.5,
          padding: 0, display: "inline-flex", alignItems: "center", gap: 2, marginBottom: 10 }}>
        <ChevronLeft size={16} /> {swarm ?? back.label}</button>
      <h2 style={{ margin: "0 0 14px", fontSize: 22 }}>{swarm ? `New version of ${swarm}` : "New swarm"}</h2>
      {children}
    </div>
  );
}
