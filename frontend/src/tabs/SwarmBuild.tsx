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
import { ChevronLeft, Plus, X } from "lucide-react";
import { api, type SwarmSpecBody } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { SectionHead, rowsCard } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";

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

const EMPTY: Draft = { lanes: [{ name: "answers", variants: [{ name: "default", n: 2 }], focus: "", rest: {} }],
  template: "", version: "", pools: "", rest: {} };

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
  return {
    ...d.rest,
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

const input: React.CSSProperties = { background: C.panel, color: C.text, border: `1px solid ${C.line}`,
  borderRadius: 8, padding: "6px 8px", fontFamily: SANS, fontSize: 14 };

type Stream = { id: string; paths: string; after: string };
const names = (s: string) => s.split(",").map((p) => p.trim()).filter(Boolean);
type Work = { feature: string; repo: string; checkout: string; check: string;
  streams: Stream[] };
const NO_WORK: Work = { feature: "", repo: "", checkout: "", check: "",
  streams: [{ id: "", paths: "", after: "" }] };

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
  if (spec && !problem) problem = specProblem(name, spec);

  const setLane = (i: number, l: Lane) => setDraft({ ...draft, lanes: draft.lanes.map((x, k) => k === i ? l : x) });

  const send = () => {
    if (!spec || problem) return;
    setError("");
    api.swarmAsk(name, { kind: "spec", spec }).then((r) => setSent(r.id), (e: Error) => setError(errorWords(e.message)));
  };
  const wProblem = problem ?? workProblem(work);
  const touched = JSON.stringify(work) !== JSON.stringify(NO_WORK);
  const said = problem ?? (touched ? wProblem : null);
  const start = () => {
    if (!spec || wProblem) return;
    setError("");
    api.swarmAsk(name, { kind: "launch", spec, checkout: work.checkout.trim(), check: work.check.trim(),
      program: { feature: work.feature.trim(), repo: work.repo.trim(),
        workstreams: Object.fromEntries(work.streams.map((s) => [s.id,
          names(s.paths)])),
        after: Object.fromEntries(work.streams.filter((s) => names(s.after).length)
          .map((s) => [s.id, names(s.after)])) } })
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
            {launched ? "On the computer that will run it, run this. Keys shows the work, the swarm and where it runs, then signs it; that computer starts the swarm."
              : "On your computer, run this. Keys shows the change against the version in force, then signs it."}</p>
          <code style={{ fontFamily: MONO, fontSize: 13 }}>axor-wrap keys sign {name} {sent}</code>
          <SignOnLaptop key={sent} swarm={name} request={sent} />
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
            else if (spec) { setDraft(fromSpec(spec)); setJson(null); }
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
                    onChange={(e) => setLane(i, { ...l, variants: l.variants.map((x, m) => m === k ? { ...x, name: e.target.value } : x) })} />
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
      </>}
      {!swarm && <>
        <div style={{ height: 16 }} />
        <SectionHead>Work</SectionHead>
        <div data-testid="swarm-build-work" style={{ ...rowsCard, padding: 12, display: "grid", gap: 8, fontSize: 13.5, color: C.mut }}>
          <input data-testid="swarm-build-feature" style={{ ...input, width: "100%" }} value={work.feature}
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
            <div key={i} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input aria-label="workstream" data-testid={`swarm-build-ws-${i}`} style={input} value={st.id}
                onChange={(e) => setStream(i, { ...st, id: e.target.value })} placeholder="api" />
              <input aria-label="paths" data-testid={`swarm-build-ws-paths-${i}`} style={{ ...input, flex: 1 }} value={st.paths}
                onChange={(e) => setStream(i, { ...st, paths: e.target.value })} placeholder="server/**, tests/server/**" />
              {(work.streams.length > 1 || st.after) && <input aria-label="starts after" data-testid={`swarm-build-ws-after-${i}`} style={input} value={st.after}
                onChange={(e) => setStream(i, { ...st, after: e.target.value })} placeholder="after (optional): api" />}
              {work.streams.length > 1 && <button aria-label="remove workstream" style={btnSecondary()}
                onClick={() => setWork({ ...work, streams: work.streams.filter((_, k) => k !== i) })}><X size={14} /></button>}
            </div>
          ))}
          <div><button style={btnSecondary()} data-testid="swarm-build-add-ws"
            onClick={() => setWork({ ...work, streams: [...work.streams, { id: "", paths: "", after: "" }] })}>
            <Plus size={14} /> workstream</button></div>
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

function Page({ swarm, children }: { swarm?: string; children: React.ReactNode }) {
  return (
    <div data-testid="swarm-build" style={{ maxWidth: 900, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <button onClick={() => navigate(swarm ? `govern/swarm/live/${encodeURIComponent(swarm)}` : "govern")}
        style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", fontFamily: SANS, fontSize: 13.5,
          padding: 0, display: "inline-flex", alignItems: "center", gap: 2, marginBottom: 10 }}>
        <ChevronLeft size={16} /> {swarm ?? "Agents"}</button>
      <h2 style={{ margin: "0 0 14px", fontSize: 22 }}>{swarm ? `New version of ${swarm}` : "New swarm"}</h2>
      {children}
    </div>
  );
}
