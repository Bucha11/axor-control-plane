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
// (program/<name>, main only by your PR). Unless its owner says otherwise, one
// agent leads: it cuts the work, starts the others, and another reviews the
// whole (axor-wrap's agents/lead_run). No factory and no issue is needed.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { api, type ProgramAsk, type ProgramPlan, type SwarmSpecBody } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { SectionHead, rowsCard } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";
import { BackLink } from "./ProgramLive";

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
export const EMPTY: Draft = { lanes: [{ name: "answers", variants: [{ name: "default", n: 5 }], focus: "", rest: {} }],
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

export function toSpec(d: Draft): SwarmSpecBody {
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

export const input: React.CSSProperties = { width: "100%", maxWidth: "100%", boxSizing: "border-box", background: C.panel, color: C.text,
  border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 12px", minHeight: 44, fontFamily: SANS, fontSize: 16 };
// what is typed is code (a name, a path, a command): no keyboard capitalises or corrects it
export const RAW = { autoCapitalize: "none", autoCorrect: "off", autoComplete: "off", spellCheck: false } as const;

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label style={{ display: "block", marginTop: 16 }}>
      <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 6 }}>{label}</span>
      {children}
      {hint && <span style={{ overflowWrap: "anywhere", display: "block", fontSize: 13, color: C.mut, marginTop: 5, lineHeight: 1.45 }}>{hint}</span>}
    </label>
  );
}

/** A swarm's name from what it builds: its first words, one no swarm here has. */
export function nameFrom(feature: string, taken: string[]): string {
  const words = feature.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim().split(" ")
    .filter((w) => w && !["a", "an", "the", "of", "to", "in", "and", "for", "with", "that", "is"].includes(w));
  const base = words.slice(0, 3).join("-").slice(0, 40).replace(/-+$/, "") || (feature.trim() ? "swarm" : "");
  if (!base) return "";
  for (let n = 1; ; n++) { const name = n > 1 ? `${base}-${n}` : base; if (!taken.includes(name)) return name; }
}

const CHECKS = "axor-swarm-checks";        // folder -> the check last given for it, on this device
function rememberedCheck(path: string): string {
  try { return String((JSON.parse(localStorage.getItem(CHECKS) ?? "{}") as Record<string, string>)[path] ?? ""); } catch { return ""; }
}
export function rememberCheck(path: string, check: string): void {
  try { localStorage.setItem(CHECKS, JSON.stringify({ ...JSON.parse(localStorage.getItem(CHECKS) ?? "{}"), [path]: check })); } catch { /* not kept */ }
}

// checks: a command a line; asks: "question => answer" a line
type Stream = { id: string; paths: string; after: string; checks: string; asks: string };
const NO_STREAM: Stream = { id: "", paths: "", after: "", checks: "", asks: "" };
// one part is the whole of it: any file, and nothing to name
const WHOLE: Stream = { ...NO_STREAM, id: "work", paths: "**" };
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
export type Work = { feature: string; repo: string; checkout: string; check: string;
  streams: Stream[] };
export const NO_WORK: Work = { feature: "", repo: "", checkout: "", check: "",
  streams: [WHOLE] };

/** The spec of a swarm one agent leads: a single place, in which it starts the others. */
export function leadSpec(s: SwarmSpecBody, reviewer: string): SwarmSpecBody {
  const [lane] = Object.values(s.lanes), of = typeof lane.replicas === "number" ? "default" : Object.keys(lane.replicas)[0];
  return { ...s, lanes: { work: { replicas: { default: 1 } } }, template: { id: "lead", version: "1" },
    variants: { default: s.variants?.[of] ?? CLAUDE,
      ...(reviewer ? { reviewer: { runtime: reviewer, provider: RUNTIME_PROVIDERS[reviewer][0] } } : {}) } };
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** What the plane would refuse in a Start, or null. */
export function workProblem(w: Work): string | null {
  if (!w.feature.trim()) return "say what to build";
  if (!w.repo.trim() && !w.checkout.trim()) return "pick the repository";
  if (!REPO.test(w.repo.trim())) return "the repository is owner/name";
  if (!w.checkout.trim()) return "where the repository is on your computer";
  if (!w.check.trim()) return "give the check each change must pass, e.g. pytest -q";
  if (!w.streams.length) return "at least one part";
  for (const s of w.streams) {
    if (!NAME.test(s.id)) return "a part's name is lowercase letters, digits, . _ -";
    if (s.id === "ship") return "ship is the last gate: call the part something else";
    if (w.streams.filter((x) => x.id === s.id).length > 1) return `two parts are called ${s.id}`;
    if (!names(s.paths).length) return `part ${s.id}: which files it may change, e.g. src/api/**`;
    const lost = names(s.after).find((a) => a === s.id || !w.streams.some((x) => x.id === a));
    if (lost) return `part ${s.id} waits for ${lost}: no such part`;
    const open = lines(s.asks).map(toAsk).find((x) => !x.q || !x.a);
    if (open) return `part ${s.id}: a question is "question => expected answer"`;
  }
  return null;
}

/** ``from``: a program to start again, its task and parts filled in. */
export function SwarmBuild({ swarm, from }: { swarm?: string; from?: string }) {
  const [ownName, setName] = useState<string | null>(swarm ?? from ?? null);      // null: made from what it builds
  const [draft, setDraft] = useState<Draft | null>(swarm ? null : EMPTY);
  const [json, setJson] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; name: string } | null>(null);     // the name it was sent with
  const [work, setWork] = useState<Work>(NO_WORK);
  const [launched, setLaunched] = useState(false);
  const [led, setLed] = useState(!swarm);              // an agent cuts the work and leads the others
  const [reviewer, setReviewer] = useState("");         // of a led swarm's whole work; "": the same agent as writes
  const [most, setMost] = useState("");                 // a led swarm's agents at once; "": the computer's own number
  const [error, setError] = useState("");

  useEffect(() => {
    if (!swarm) return;
    api.swarmDocuments(swarm).then((d) => {
      const body = d.spec?.doc.body;
      if (body) {
        const { seq: _seq, ...rest } = body as unknown as Record<string, unknown>;
        const spec = Object.fromEntries(Object.entries(rest).filter(([k]) =>
          ["lanes", "template", "pools", "budgets", "lifetime", "variants", "peers", "egress"].includes(k))) as unknown as SwarmSpecBody;
        // limits of an older version that held nobody back: they are not signed again
        const held = Object.entries(spec.budgets ?? {}).filter(([k]) => !k.startsWith("usd_"));
        if (held.length) spec.budgets = Object.fromEntries(held); else delete spec.budgets;
        setDraft(fromSpec(spec));
      } else setDraft(EMPTY);
    }, (e: Error) => setError(errorWords(e.message)));
  }, [swarm]);

  useEffect(() => {
    if (!from) return;
    Promise.all([api.program(from), api.machines(), api.swarmDocuments(from).catch(() => null)]).then(([v, m, d]) => {
      if (!v.program) return;
      const here = m.machines.filter((x) => x.yours).flatMap((x) => x.repos ?? [])
        .find((r) => r.label.toLowerCase() === v.program!.repo.toLowerCase());
      const after = (w: { gates: string[] }) => (v.gates ?? []).filter((g) => w.gates.includes(g.id)).flatMap((g) => g.after);
      setWork({ ...NO_WORK, feature: v.program.feature, repo: v.program.repo, checkout: here?.path ?? "",
        check: here ? rememberedCheck(here.path) || here.factory?.check || "" : "",
        streams: (v.workstreams ?? []).map((w) => ({ ...NO_STREAM, id: w.id, paths: w.paths.join(", "), after: after(w).join(", ") })) });
      const body = d?.spec?.doc.body;
      if (body) {
        const { lanes, variants, template } = body as unknown as SwarmSpecBody, lead = template?.id === "lead";
        setLed(lead);
        if (lead) setReviewer(variants?.reviewer?.runtime ?? "");
        setDraft(fromSpec({ ...toSpec(EMPTY), ...(lead ? { variants: { default: variants?.default ?? CLAUDE } } : { lanes, ...(variants ? { variants } : {}) }) }));
      } else setLed(false);
    }, (e: Error) => setError(errorWords(e.message)));
  }, [from]);

  const taken = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false, enabled: !swarm }).data?.swarms;
  // made only against the names that are taken: another swarm must not get this work
  const name = ownName ?? (taken ? nameFrom(work.feature, taken) : "");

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
    api.swarmAsk(name, { kind: "spec", spec }).then((r) => setSent({ id: r.id, name }), (e: Error) => setError(errorWords(e.message)));
  };
  const wProblem = problem ?? workProblem(work)
    ?? (led && spec && Object.values(leadSpec(spec, reviewer).variants!).some((v) => !["claude-code", "codex"].includes(v.runtime)) ? "an agent leads on Claude Code or Codex only" : null)
    ?? (led && work.feature.length > 14_000 ? "an agent that leads reads 14000 characters of the task: put the rest in a file of the repository" : null)
    ?? (led && most && !(Number.isInteger(Number(most)) && Number(most) >= 2 && Number(most) <= 64) ? "agents at once: 2 to 64, the lead counted" : null)
    ?? (Object.values(spec?.variants ?? {}).some((v) => LOCAL.includes(v.runtime)) ? null
      : "say which agent the lanes run: Claude Code or Codex");
  const touched = JSON.stringify(work) !== JSON.stringify(NO_WORK);
  // the name follows what it builds, so that is asked for first; and nothing before anything is written
  const begun = !!swarm || touched || ownName !== null || json !== null;
  const said = !begun ? null : swarm ? problem : !work.feature.trim() && ownName === null ? "say what to build"
    : !name ? "give it a name, under More" : wProblem;
  const start = () => {
    if (!spec || wProblem) return;
    setError("");
    rememberCheck(work.checkout.trim(), work.check.trim());
    api.swarmAsk(name, { kind: "launch", spec: led ? leadSpec(spec, reviewer) : spec, ...(led && most ? { slots: Number(most) } : {}), checkout: work.checkout.trim(), check: work.check.trim(),
      program: { feature: work.feature.trim(), repo: work.repo.trim(),
        workstreams: byStream(work, (s) => names(s.paths)), after: byStream(work, (s) => names(s.after)),
        checks: byStream(work, (s) => lines(s.checks)),
        asks: byStream(work, (s) => lines(s.asks).map(toAsk)) } })
      .then((r) => { setLaunched(true); setSent({ id: r.id, name }); }, (e: Error) => setError(errorWords(e.message)));
  };
  const setStream = (i: number, v: Stream) =>
    setWork({ ...work, streams: work.streams.map((x, k) => k === i ? v : x) });

  if (sent) {
    return (
      <Page swarm={swarm}>
        <div data-testid="swarm-build-sent" style={{ ...rowsCard, padding: 16, marginTop: 18 }}>
          <p style={{ margin: "0 0 6px", fontSize: 17, fontWeight: 600 }}>One signature to go</p>
          <p style={{ margin: "0 0 14px", color: C.mut, fontSize: 14, lineHeight: 1.5 }}>
            {launched ? "Your computer shows what it will run, in its own words. Say yes, and it signs and starts."
              : "Your computer shows what changes, in its own words. Say yes, and it signs."}</p>
          <SignOnLaptop key={sent.id} swarm={sent.name} request={sent.id} />
          <button style={btnSecondary({ marginTop: 14 })} data-testid={launched ? "swarm-build-open-program" : "swarm-build-open-swarm"}
            onClick={() => navigate(launched ? `govern/program/${encodeURIComponent(sent.name)}` : `govern/swarm/live/${encodeURIComponent(sent.name)}`)}>
            {launched ? "Open the work" : "Open the swarm"}</button>
        </div>
      </Page>
    );
  }

  const jsonButton = (
    <button style={btnSecondary({ marginTop: 14 })} data-testid="swarm-build-json"
      onClick={() => {
        if (json === null) setJson(JSON.stringify(toSpec(draft), null, 2));
        else if (spec) { try { setDraft(fromSpec(spec)); setJson(null); } catch { /* the line below says what is wrong */ } }
      }}>{json === null ? "Edit it as JSON" : "Back to the form"}</button>
  );
  const agentsForm = json !== null ? (
    <textarea {...RAW} data-testid="swarm-build-json-text" aria-label="the swarm as JSON" value={json} onChange={(e) => setJson(e.target.value)}
      style={{ ...input, minHeight: 320, fontFamily: MONO, fontSize: 14 }} />
  ) : <>
        <SectionHead>Lanes</SectionHead>
        <div style={{ display: "grid", gap: 10 }}>
          {draft.lanes.map((l, i) => (
            <div key={i} data-testid={`swarm-build-lane-${i}`} style={{ ...rowsCard, padding: 12 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
                <input {...RAW} aria-label="lane name" style={{ ...input, fontWeight: 600 }} value={l.name}
                  onChange={(e) => setLane(i, { ...l, name: e.target.value })} />
                <span style={{ flex: 1 }} />
                {draft.lanes.length > 1 && <button aria-label="remove lane" style={btnSecondary()}
                  onClick={() => setDraft({ ...draft, lanes: draft.lanes.filter((_, k) => k !== i) })}><X size={14} /></button>}
              </div>
              {l.variants.map((v, k) => (
                <div key={k} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                  <input {...RAW} aria-label="variant" style={input} value={v.name}
                    onChange={(e) => {
                      const held = variantsOf(draft), name = e.target.value;      // what runs it keeps its choice
                      setDraft({ ...draft, rest: held ? { ...draft.rest, variants: { [name]: held[v.name], ...held } } : draft.rest,
                        lanes: draft.lanes.map((y, j) => j === i ? { ...l, variants: l.variants.map((x, m) => m === k ? { ...x, name } : x) } : y) });
                    }} />
                  <input {...RAW} aria-label="agents" type="number" min={0} style={{ ...input, width: 80 }} value={v.n}
                    onChange={(e) => setLane(i, { ...l, variants: l.variants.map((x, m) => m === k ? { ...x, n: Number(e.target.value) } : x) })} />
                  <span style={{ color: C.mut, fontSize: 14 }}>agents</span>
                  {l.variants.length > 1 && <button aria-label="remove variant" style={btnSecondary()}
                    onClick={() => setLane(i, { ...l, variants: l.variants.filter((_, m) => m !== k) })}><X size={14} /></button>}
                </div>
              ))}
              <button style={btnSecondary()} onClick={() => setLane(i, { ...l, variants: [...l.variants, { name: "", n: 1 }] })}>
                <Plus size={14} /> variant</button>
              <input {...RAW} aria-label="focus" placeholder="focus (what this lane works on)" style={{ ...input, width: "100%", marginTop: 8 }}
                value={l.focus} onChange={(e) => setLane(i, { ...l, focus: e.target.value })} />
            </div>
          ))}
        </div>
        <button style={btnSecondary({ marginTop: 8 })} data-testid="swarm-build-add-lane"
          onClick={() => setDraft({ ...draft, lanes: [...draft.lanes, { name: "", variants: [{ name: "default", n: 1 }], focus: "", rest: {} }] })}>
          <Plus size={14} /> lane</button>
        <div style={{ height: 16 }} />
        <SectionHead>Agents and machines</SectionHead>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, fontSize: 14, color: C.mut }}>
          <label>Template <input {...RAW} data-testid="swarm-build-template" style={input} value={draft.template}
            onChange={(e) => setDraft({ ...draft, template: e.target.value })} placeholder="worker" /></label>
          <label>Version <input {...RAW} data-testid="swarm-build-version" style={input} value={draft.version}
            onChange={(e) => setDraft({ ...draft, version: e.target.value })} placeholder="1" /></label>
          <label>Pools <input {...RAW} data-testid="swarm-build-pools" style={input} value={draft.pools}
            onChange={(e) => setDraft({ ...draft, pools: e.target.value })} placeholder="laptops" /></label>
        </div>
  </>;
  const runs = (
    <div style={{ display: "grid", gap: 8 }}>
      {Object.entries(variantsOf(draft) ?? {}).map(([v, d], _i, all) => {
        const set = (next: Variant) => setDraft({ ...draft, rest: { ...draft.rest, variants: { ...variantsOf(draft), [v]: next } } });
        return (
          <div key={v} data-testid={`swarm-build-runs-${v}`} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8 }}>
            {all.length > 1 && <span style={{ gridColumn: "1 / -1", fontSize: 13, color: C.mut }}>{v || "variant"}</span>}
            <select aria-label={`${v} runs`} style={input} value={d.runtime}
              onChange={(e) => set({ runtime: e.target.value, provider: RUNTIME_PROVIDERS[e.target.value][0] })}>
              <option value="claude-code">Claude Code</option><option value="codex">Codex</option><option value="qwen-code">Qwen Code</option>
            </select>
            <input {...RAW} aria-label={`${v} model`} style={input} value={d.model ?? ""} placeholder="its usual model"
              onChange={(e) => { const { model: _m, ...rest } = d; set(e.target.value ? { ...rest, model: e.target.value } : rest); }} />
          </div>
        );
      })}
    </div>
  );
  const line = (
    <p data-testid="swarm-build-problem" style={{ fontSize: 14, color: said ? C.amber : C.mut, margin: "0 0 10px", lineHeight: 1.45 }}>
      {said ?? "Your computer shows it to you once more before it signs."}</p>
  );

  if (swarm) {
    return (
      <Page swarm={swarm}>
        {json === null && <Field label="Agents">{runs}</Field>}
        <div style={{ height: 20 }} />
        {agentsForm}
        {jsonButton}
        <div style={{ marginTop: 22 }}>{line}
          <button data-testid="swarm-build-send" className="kit-page-action" style={btnPrimary()} disabled={!!problem} onClick={send}>Ask to sign it</button></div>
        {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 14 }}>{error}</p>}
      </Page>
    );
  }

  const whole = work.streams.length === 1 && work.streams[0].id === WHOLE.id
    && work.streams[0].paths.trim() === WHOLE.paths && !work.streams[0].after.trim();
  return (
    <Page swarm={swarm}>
      <div data-testid="swarm-build-work">
        {from && <p style={{ margin: "14px 0 0", fontSize: 14, color: C.mut, lineHeight: 1.5 }}>
          With the same task text, the parts that are in stay in. If you change the text, every part starts anew. Hidden checks and questions to authors are not copied: add them again under More.</p>}
        <Field label="What to build">
          <textarea data-testid="swarm-build-feature" style={{ ...area, resize: "none" }} value={work.feature}
            rows={Math.min(12, Math.max(4, work.feature.split("\n").reduce((n, l) => n + 1 + Math.floor(l.length / 42), 0)))}
            onChange={(e) => setWork({ ...work, feature: e.target.value })}
            placeholder="Say it as you would to a colleague: what changes, what must stay, what counts as done." />
        </Field>
        <Where work={work} onChange={(next) => setWork((w) => ({ ...w, ...next }))} />
        <Check testId="swarm-build-check" work={work} onChange={(check) => setWork((w) => ({ ...w, check }))} />
        {json === null ? <Field label="Who works on it">{runs}</Field>
          : <p style={{ margin: "16px 0 0", fontSize: 14, color: C.mut }}>Who works on it is set in the JSON, under More.</p>}

        <Field label="How it is worked on" hint={led ? "The lead cuts the work, starts the others and answers them. Your check decides what goes in, and another agent reviews the whole." : undefined}>
          <select data-testid="swarm-build-way" style={input} value={led ? "lead" : whole ? "one" : "parts"} onChange={(e) => {
            const s = work.streams[0], to = e.target.value;
            setLed(to === "lead");
            if (to === "lead") setJson(null);
            setWork({ ...work, streams: to === "parts" ? [{ ...s, id: "", paths: "" }] : [{ ...WHOLE, checks: s.checks, asks: to === "lead" ? "" : s.asks }] });
          }}>
            <option value="lead">An agent leads and starts others</option><option value="one">One agent writes, another reviews</option>
            <option value="parts">In parts that I name</option>
          </select></Field>
        {led && <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8 }}>
          <Field label="Who reviews the whole"><select data-testid="swarm-build-reviewer" style={input} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
            <option value="">Same as above</option><option value="claude-code">Claude Code</option><option value="codex">Codex</option></select></Field>
          <Field label="Agents at once"><input {...RAW} data-testid="swarm-build-most" inputMode="numeric" style={input} value={most} placeholder="up to 8"
            onChange={(e) => setMost(e.target.value.trim())} /></Field></div>}
        {!whole && <p style={{ margin: "4px 0 0", fontSize: 13, color: C.mut, lineHeight: 1.45 }}>Each goes to an agent of its own, another agent reviews it. Two parts at once must not change the same files.</p>}
        {!whole && work.streams.map((st, i) => (
          <div key={i} style={{ ...rowsCard, padding: "4px 14px 14px", marginTop: 10 }}>
            <Field label="Name"><div style={{ display: "flex", gap: 8 }}>
              <input {...RAW} aria-label="workstream" data-testid={`swarm-build-ws-${i}`} style={{ ...input, flex: 1, minWidth: 0 }} value={st.id}
                onChange={(e) => setStream(i, { ...st, id: e.target.value.toLowerCase() })} placeholder="api" />
              <button aria-label="remove workstream" style={btnSecondary({ padding: "0 12px" })}
                onClick={() => setWork({ ...work, streams: work.streams.length > 1 ? work.streams.filter((_, k) => k !== i) : [{ ...WHOLE, checks: st.checks, asks: st.asks }] })}><X size={16} /></button></div></Field>
            <Field label="Files it may change">
              <input {...RAW} aria-label="paths" data-testid={`swarm-build-ws-paths-${i}`} style={input} value={st.paths}
                onChange={(e) => setStream(i, { ...st, paths: e.target.value })} placeholder="server/**, tests/server/**" /></Field>
            {(work.streams.length > 1 || st.after) && <Field label="Starts after">
              <input {...RAW} aria-label="starts after" data-testid={`swarm-build-ws-after-${i}`} style={input} value={st.after}
                onChange={(e) => setStream(i, { ...st, after: e.target.value.toLowerCase() })} placeholder="at once" /></Field>}
          </div>
        ))}
        {!whole && <button style={btnSecondary({ marginTop: 10 })} data-testid="swarm-build-add-ws"
          onClick={() => setWork({ ...work, streams: [...work.streams, NO_STREAM] })}>
          <Plus size={16} /> Another part</button>}

        <details data-testid="swarm-build-more" style={{ marginTop: 22 }}>
          <summary style={{ cursor: "pointer", fontSize: 15, fontWeight: 600, padding: "8px 0" }}>More</summary>
          <Field label="Name" hint="The branch is program/ and this name.">
            <input {...RAW} data-testid="swarm-build-name" style={input} value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))} placeholder="made from what it builds" /></Field>
          {!led && <div style={{ marginTop: 18 }}>
            <SuggestPlan work={work} blocked={workProblem(work)} onPlan={(p) => setWork((w) => ({ ...w,
              streams: w.streams.map((s) => ({ ...s,
                checks: s.checks.trim() ? s.checks : p.checks[s.id]?.join("\n") ?? "",
                asks: s.asks.trim() ? s.asks : p.asks[s.id]?.map((x) => `${x.q} => ${x.a}`).join("\n") ?? "" })) }))} /></div>}
          {work.streams.map((st, i) => (
            <div key={i}>
              <Field label={`Hidden checks${whole ? "" : ` of ${st.id || "a part"}`}`} hint="Its author never sees them. One command a line.">
                <textarea {...RAW} aria-label="its own checks" data-testid={`swarm-build-ws-checks-${i}`} value={st.checks} rows={Math.max(2, lines(st.checks).length)}
                  onChange={(e) => setStream(i, { ...st, checks: e.target.value })} style={{ ...area, fontFamily: MONO, fontSize: 14 }} /></Field>
              {!led && <Field label={`Questions to its author${whole ? "" : ` (${st.id || "a part"})`}`} hint="Asked after the work: question => expected answer, one a line.">
                <textarea aria-label="questions to its author" data-testid={`swarm-build-ws-asks-${i}`} value={st.asks} rows={Math.max(2, lines(st.asks).length)}
                  onChange={(e) => setStream(i, { ...st, asks: e.target.value })} style={area} /></Field>}
            </div>
          ))}
          {!led && <><div style={{ height: 22 }} />
          {agentsForm}
          {jsonButton}
          <div><button data-testid="swarm-build-send" style={btnSecondary({ marginTop: 14 })} disabled={!!problem} onClick={send}>Only make the swarm, no work</button>
            {problem && <p style={{ margin: "6px 0 0", fontSize: 13, color: C.amber }}>{name ? problem : "give it a name first"}</p>}</div></>}
        </details>
      </div>
      <div style={{ marginTop: 24 }}>{line}
        <button data-testid="swarm-build-start" className="kit-page-action" style={btnPrimary()} disabled={!!wProblem} onClick={start}>Start on my computer</button></div>
      {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </Page>
  );
}

/** Which repository, on which computer: picked among those your computers
 *  serve, which fills both names; or typed. */
export function Where({ work, onChange }: { work: Work; onChange: (next: Partial<Work>) => void }) {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const [typed, setTyped] = useState(false);
  const found = (machines.data?.machines ?? []).filter((m) => m.online && m.yours)
    .flatMap((m) => (m.repos ?? []).filter((r) => REPO.test(r.label)).map((r) => ({ ...r, host: m.host })));
  const many = new Set(found.map((r) => r.host)).size > 1;
  const pick = (path: string) => {
    const r = found.find((x) => x.path === path);
    if (r) onChange({ repo: r.label, checkout: r.path,
      check: rememberedCheck(r.path) || r.checks?.[0]?.run || "" });
  };
  if (machines.isLoading) {
    return <Field label="Repository"><select style={input} disabled><option>Asking your computer…</option></select></Field>;
  }
  if (found.length && !typed) {
    return (
      <Field label="Repository" hint={work.checkout || undefined}>
        <select data-testid="swarm-build-pick" aria-label="repository" style={input} value={found.some((r) => r.path === work.checkout) ? work.checkout : ""}
          onChange={(e) => e.target.value === "\0" ? setTyped(true) : pick(e.target.value)}>
          <option value="" disabled>Pick one of your computer's</option>
          {found.map((r) => <option key={`${r.host}${r.path}`} value={r.path}>{r.label}{many ? ` · ${r.host}` : ""}</option>)}
          <option value={"\0"}>Another folder…</option>
        </select>
      </Field>
    );
  }
  return <>
    <Field label="Repository on GitHub"><input {...RAW} data-testid="swarm-build-repo" style={input} value={work.repo}
      onChange={(e) => onChange({ repo: e.target.value })} placeholder="acme/app" /></Field>
    <Field label="Its folder on your computer"><input {...RAW} data-testid="swarm-build-checkout" style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.checkout}
      onChange={(e) => onChange({ checkout: e.target.value })} placeholder="/home/you/app" /></Field>
    {found.length > 0 && <button style={btnSecondary({ marginTop: 10 })} onClick={() => setTyped(false)}>Pick from a list</button>}
  </>;
}

/** The check: one of those its computer found for the folder, or typed.
 *  finds: left empty, that computer finds it itself and sees it pass first. */
export function Check({ work, onChange, testId, finds }: { work: Work; onChange: (check: string) => void; testId: string; finds?: boolean }) {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const [typed, setTyped] = useState(false);
  const found = (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => m.repos ?? [])
    .find((r) => r.path === work.checkout.trim())?.checks ?? [];
  const label = "The check each change must pass";
  if ((found.length || finds) && !typed) {
    const own = !!work.check && !found.some((c) => c.run === work.check);
    const short = (run: string) => run.includes(" -m pytest") ? "pytest" : run.length > 40 ? `${run.slice(0, 39)}…` : run;
    return (
      <Field label={label} hint={work.check || (finds ? "In any language: it reads the build files, the docs and the CI, tries, and takes only a command it saw pass. A few minutes, once." : undefined)}>
        <select data-testid={testId} aria-label={label} style={input} value={work.check}
          onChange={(e) => { if (e.target.value === "\0") setTyped(true); else onChange(e.target.value); }}>
          {finds ? <option value="">Your computer finds it</option> : !work.check && <option value="" disabled>Pick one</option>}
          {own && <option value={work.check}>{short(work.check)} · in use</option>}
          {found.map((c) => <option key={c.run} value={c.run}>{short(c.run)}{c.note ? ` · ${c.note}` : ""}</option>)}
          <option value={"\0"}>Another command…</option>
        </select>
      </Field>
    );
  }
  return (
    <Field label={label} hint="Runs on a clean copy without a network. What gets the dependencies stands before ::">
      <input {...RAW} data-testid={testId} style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.check}
        onChange={(e) => onChange(e.target.value)} placeholder="npm ci :: npm test" />
    </Field>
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
    <div data-testid="swarm-build" style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <BackLink onClick={() => navigate(swarm ? `govern/swarm/live/${encodeURIComponent(swarm)}` : back.to)}>{swarm ?? back.label}</BackLink>
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>{swarm ? `Change ${swarm}` : "New swarm"}</h1>
      {!swarm && <p style={{ margin: 0, fontSize: 14, color: C.mut, lineHeight: 1.5 }}>Agents on your computer build it, review each other, and hand you a pull request.</p>}
      {children}
    </div>
  );
}
