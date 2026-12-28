// The spec of a running swarm, changed here and signed in axor Keys.
//
// The page edits lanes (agents per variant), the template and the pools; the
// whole document is one click away as JSON. It checks the spec with the same
// rules core's parse_spec uses, then sends it to the plane as a signing
// request. Nothing here is authority: `axor-wrap keys sign` shows the change in
// its own words, against the version in force it fetched itself, and signs.
//
// #/govern/swarm/live/<swarm>/edit: starts from the version in force. A new
// swarm is given its work instead (SwarmBuild).
import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { api, type SwarmSpecBody } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, btnPrimary, btnSecondary } from "../theme";
import { SectionHead, rowsCard } from "../components/Look";
import { Field, NAME, Page, RAW, RUNTIME_PROVIDERS, Sent, input } from "./SwarmBuild";

const MAX_LANES = 256;          // core kernel/swarm.py
const MAX_REPLICAS = 10_000;

// a lane's other fields (open_prs, …) ride along untouched in ``rest``
type Lane = { name: string; variants: { name: string; n: number }[]; focus: string; rest: Record<string, unknown> };
type Draft = { lanes: Lane[]; template: string; version: string; pools: string; rest: Partial<SwarmSpecBody> };

type Variant = NonNullable<SwarmSpecBody["variants"]>[string];
const CLAUDE: Variant = { runtime: "claude-code", provider: "anthropic" };
const EMPTY: Draft = { lanes: [{ name: "answers", variants: [{ name: "default", n: 5 }], focus: "", rest: {} }],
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
function specProblem(swarm: string, s: SwarmSpecBody): string | null {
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

export function SwarmEdit({ swarm }: { swarm: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const [sent, setSent] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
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

  const heading = `Change ${swarm}`, back = { label: swarm, to: `govern/swarm/live/${encodeURIComponent(swarm)}` };
  if (!draft) return <Page title={heading} back={back}>{error ? <p style={{ color: C.red }}>{error}</p> : <p style={{ color: C.mut }}>Loading…</p>}</Page>;
  if (sent) return <Page title={heading} back={back}><Sent swarm={swarm} id={sent} words="Your computer shows what changes, in its own words. Say yes, and it signs." open="Open the swarm" to={back.to} /></Page>;

  let spec: SwarmSpecBody | null = null;
  let problem: string | null = null;
  if (json !== null) {
    try { spec = JSON.parse(json) as SwarmSpecBody; } catch { problem = "the JSON does not parse"; }
  } else spec = toSpec(draft);
  if (spec && !problem) {
    try { problem = specProblem(swarm, spec); } catch { problem = "the JSON is not a swarm's spec yet"; }
  }

  const setLane = (i: number, l: Lane) => setDraft({ ...draft, lanes: draft.lanes.map((x, k) => k === i ? l : x) });

  const send = () => {
    if (!spec || problem) return;
    setError("");
    api.swarmAsk(swarm, { kind: "spec", spec }).then((r) => setSent(r.id), (e: Error) => setError(errorWords(e.message)));
  };

  return (
    <Page title={heading} back={back}>
      {json === null && <Field label="Agents">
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
      </Field>}
      <div style={{ height: 20 }} />
      {json !== null ? (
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
  </>}
    <button style={btnSecondary({ marginTop: 14 })} data-testid="swarm-build-json"
      onClick={() => {
        if (json === null) setJson(JSON.stringify(toSpec(draft), null, 2));
        else if (spec) { try { setDraft(fromSpec(spec)); setJson(null); } catch { /* the line below says what is wrong */ } }
      }}>{json === null ? "Edit it as JSON" : "Back to the form"}</button>
      <div style={{ marginTop: 22 }}>
        <p data-testid="swarm-build-problem" style={{ fontSize: 14, color: problem ? C.amber : C.mut, margin: "0 0 10px", lineHeight: 1.45 }}>
          {problem ?? "Your computer shows it to you once more before it signs."}</p>
        <button data-testid="swarm-build-send" className="kit-page-action" style={btnPrimary()} disabled={!!problem} onClick={send}>Ask to sign it</button></div>
      {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </Page>
  );
}
