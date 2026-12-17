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
import { useEffect, useState } from "react";
import { ChevronLeft, Plus, X } from "lucide-react";
import { api, type SwarmSpecBody } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { SectionHead, rowsCard } from "../components/Look";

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

export function SwarmBuild({ swarm }: { swarm?: string }) {
  const [name, setName] = useState(swarm ?? "");
  const [draft, setDraft] = useState<Draft | null>(swarm ? null : EMPTY);
  const [json, setJson] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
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

  if (sent) {
    return (
      <Page swarm={swarm}>
        <div data-testid="swarm-build-sent" style={{ ...rowsCard, padding: 16 }}>
          <p style={{ margin: "0 0 8px", fontWeight: 600 }}>Waiting for your signature in axor Keys</p>
          <p style={{ margin: "0 0 8px", color: C.mut, fontSize: 13.5 }}>
            On your computer, run this. Keys shows the change against the version in force, then signs it.</p>
          <code style={{ fontFamily: MONO, fontSize: 13 }}>axor-wrap keys sign {name} {sent}</code>
          <div style={{ marginTop: 12 }}>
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
      <div style={{ marginTop: 18, display: "flex", gap: 12, alignItems: "center" }}>
        <button data-testid="swarm-build-send" style={btnPrimary()} disabled={!!problem} onClick={send}>Send to axor Keys</button>
        <span data-testid="swarm-build-problem" style={{ fontSize: 13, color: problem ? C.amber : C.mut }}>
          {problem ?? "Keys shows the change in words before you sign it."}</span>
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
