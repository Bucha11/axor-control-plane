// The swarm spec's rules, said in the browser before anything is signed. The
// same rules are enforced again — and authoritatively — by axor-core's
// `kernel.swarm.parse_spec` in the client's signer and every host: a spec
// this check passes and they refuse starts nothing.

export type Doc = Record<string, unknown>;

export const BREAKERS = [
  "gate_refusal_pct", "false_beats_main", "stale_picture_pct", "broken_main", "usd_per_hour",
  "duplicate_prs", "review_pair_pct", "deck_divergence_pct", "dying_slots", "no_progress_hours",
];

/** A starting point for a new swarm. Money in cents, time in seconds. */
export function templateSpec(swarm: string): Doc {
  return {
    swarm, version: 1,
    template: { name: "coder", version: "v1" },
    lanes: [{ name: "answers", replicas: 4, open_prs: 8, focus: "", agent: "claude-code" }],
    pools: [{ name: "build", hosts: ["build-1"], slots_per_host: 6 }],
    gate_pool: ["gate-1"],
    usd_total: 20000, usd_per_hour: 2000,
    lifetime: { turns: 150, seconds: 21600, tokens: 3000000 },
    lease_ttl: 300, offline_grace: 7200,
    gate_key: "",
    breakers: { gate_refusal_pct: 70 },
  };
}

/** The agents a lane may run (axor-core kernel.swarm.AGENT_KINDS). Codex runs
 *  on OpenAI's API (the host's OPENAI_API_KEY), behind the host's meter. */
export const AGENT_KINDS = ["claude-code", "qwen-code", "codex"];
const MODEL = /^[A-Za-z0-9._:/~[\]-]{1,80}$/;
const PROVIDER = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface Runtime { agent: string; provider: string; model: string }

/** What a lane (or its cohort, prefix "cohort_") runs; null: a cohort that
 *  names none of the three runs what its lane runs. */
export function laneRuntime(ln: Doc, prefix = "", base?: Runtime): Runtime | null {
  const got = { agent: ln[`${prefix}agent`], provider: ln[`${prefix}provider`], model: ln[`${prefix}model`] };
  if (prefix && got.agent === undefined && got.provider === undefined && got.model === undefined) return null;
  const pick = (k: keyof Runtime) => typeof got[k] === "string" ? (got[k] as string) : (base?.[k] ?? "");
  return { agent: pick("agent"), provider: pick("provider"), model: pick("model") };
}

/** "qwen-code · qwen · qwen3-coder-plus", for a lane's row. */
export function runtimeWords(r: Runtime | null): string {
  if (!r || !r.agent) return "the hosts' --run command";
  return [r.agent, r.provider || ({ "claude-code": "anthropic", codex: "openai" } as Record<string, string>)[r.agent] || "",
    r.model || "its account's default"]
    .filter(Boolean).join(" · ");
}

function checkRuntime(ln: Doc, prefix: string, where: string, errors: string[], warnings: string[]) {
  for (const k of ["agent", "provider", "model"]) {
    const v = ln[`${prefix}${k}`];
    if (v !== undefined && typeof v !== "string") errors.push(`${where}${prefix}${k}: a string`);
  }
  const agent = ln[`${prefix}agent`], provider = ln[`${prefix}provider`], model = ln[`${prefix}model`];
  if (typeof agent === "string" && agent && !AGENT_KINDS.includes(agent))
    errors.push(`${where}${prefix}agent: one of ${AGENT_KINDS.join(", ")}`);
  if (agent === "codex" && typeof provider === "string" && provider && provider !== "openai")
    errors.push(`${where}${prefix}provider: codex runs on openai only`);
  if (agent === "codex" && !model) errors.push(`${where}${prefix}model: a codex lane names its model (gpt-…)`);
  if (agent === "claude-code" && provider === "openai")
    errors.push(`${where}${prefix}provider: claude-code reaches GPT through an openrouter account, not openai`);
  if (typeof provider === "string" && provider && !PROVIDER.test(provider)) errors.push(`${where}${prefix}provider: a provider id (qwen, deepseek, openrouter…)`);
  if (typeof model === "string" && model && !MODEL.test(model)) errors.push(`${where}${prefix}model: a model id`);
  if (!prefix && !agent && (provider || model)) errors.push(`${where}a provider or model needs an agent`);
}

const isInt = (v: unknown, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min;
const isObj = (v: unknown): v is Doc => typeof v === "object" && v !== null && !Array.isArray(v);

/** What is wrong with a spec (errors refuse signing) and what deserves a look. */
export function checkSpec(doc: unknown, current?: Doc | null): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isObj(doc)) return { errors: ["a swarm spec is a JSON object"], warnings };
  const ints = (o: Doc, keys: string[], where = "") => {
    for (const k of keys) if (k in o && !isInt(o[k])) errors.push(`${where}${k} must be a whole number ≥ 0 (no decimals: money in cents, time in seconds)`);
  };
  if (typeof doc.swarm !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(doc.swarm)) errors.push("swarm: a plain id");
  if (!isInt(doc.version, 1)) errors.push("version: a whole number ≥ 1");
  if (current && isInt(doc.version) && isInt(current.version) && (doc.version as number) <= (current.version as number))
    errors.push(`version must be newer than the running v${String(current.version)}`);
  const t = doc.template;
  if (!isObj(t) || typeof t.name !== "string" || !t.name || typeof t.version !== "string" || !t.version)
    errors.push("template: {name, version}");
  else if (t.allow_spawn !== undefined && t.allow_spawn !== false)
    errors.push("template.allow_spawn: agents in a swarm cannot spawn — more hands is a spec version");
  const lanes = Array.isArray(doc.lanes) ? doc.lanes : [];
  if (!lanes.length) errors.push("lanes: at least one");
  const names = new Set<string>();
  for (const ln of lanes) {
    if (!isObj(ln) || typeof ln.name !== "string" || !ln.name) { errors.push("each lane has a name"); continue; }
    if (names.has(ln.name)) errors.push(`lane ${ln.name}: names must be unique`);
    names.add(ln.name);
    if (!isInt(ln.replicas)) errors.push(`lane ${ln.name}: replicas must be a whole number`);
    ints(ln, ["open_prs", "cohort_share"], `lane ${ln.name}: `);
    if (isInt(ln.cohort_share) && (ln.cohort_share as number) > 100) errors.push(`lane ${ln.name}: cohort_share is a percentage`);
    checkRuntime(ln, "", `lane ${ln.name}: `, errors, warnings);
    checkRuntime(ln, "cohort_", `lane ${ln.name}: `, errors, warnings);
    if (laneRuntime(ln, "cohort_") && !ln.cohort_version)
      errors.push(`lane ${ln.name}: a cohort's agent, provider or model needs cohort_version`);
  }
  const gates = new Set((Array.isArray(doc.gate_pool) ? doc.gate_pool : []).map(String));
  if (!gates.size) warnings.push("gate_pool is empty: nothing will ever merge");
  const pools = Array.isArray(doc.pools) ? doc.pools : [];
  if (!pools.length) errors.push("pools: at least one");
  let capacity = 0;
  for (const p of pools) {
    if (!isObj(p) || typeof p.name !== "string") { errors.push("each pool has a name"); continue; }
    if (!isInt(p.slots_per_host, 1)) errors.push(`pool ${p.name}: slots_per_host ≥ 1`);
    const hosts = (Array.isArray(p.hosts) ? p.hosts : []).map(String);
    for (const h of hosts) if (gates.has(h)) errors.push(`pool ${p.name}: ${h} is a gate host — agents never run there`);
    capacity += hosts.length * (isInt(p.slots_per_host) ? (p.slots_per_host as number) : 0);
  }
  const inPools = new Set(pools.flatMap((p) => isObj(p) && Array.isArray(p.hosts) ? p.hosts.map(String) : []));
  if (doc.host_keys !== undefined) {
    if (!isObj(doc.host_keys)) errors.push("host_keys: maps a pool host to its public key");
    else for (const [h, k] of Object.entries(doc.host_keys)) {
      if (!inPools.has(h)) errors.push(`host_keys: ${h} is in none of the pools`);
      if (typeof k !== "string" || !/^[0-9a-f]{64}$/i.test(k)) errors.push(`host_keys.${h}: a 64-hex-char public key`);
    }
  }
  const replicas = lanes.reduce((n: number, ln) => n + (isObj(ln) && isInt(ln.replicas) ? (ln.replicas as number) : 0), 0);
  if (capacity < replicas) warnings.push(`the pools hold ${capacity} agents, the lanes ask for ${replicas}`);
  ints(doc, ["usd_total", "usd_per_hour", "open_prs_per_agent", "probe_every", "probe_k", "offline_grace", "lease_ttl"]);
  if (!("usd_total" in doc) || !("usd_per_hour" in doc)) errors.push("usd_total and usd_per_hour (cents) are required");
  else if (doc.usd_total === 0 || doc.usd_per_hour === 0) errors.push("usd_total and usd_per_hour must be above 0 — a budget of 0 starts no agent");
  if (isInt(doc.usd_total) && isInt(doc.usd_per_hour) && (doc.usd_per_hour as number) > (doc.usd_total as number))
    warnings.push("usd_per_hour is above usd_total");
  if (isObj(doc.lifetime)) ints(doc.lifetime, ["turns", "seconds", "tokens"], "lifetime.");
  if (typeof doc.gate_key !== "string" || !/^[0-9a-f]{64}$/i.test(doc.gate_key))
    errors.push("gate_key: the gate runner's public key (64 hex chars, from `axor-wrap swarm keygen`)");
  if (doc.route !== undefined && doc.route !== "continuous" && doc.route !== "checkpoint")
    errors.push("route: continuous or checkpoint");
  if (doc.breakers !== undefined) {
    if (!isObj(doc.breakers)) errors.push("breakers: an object");
    else for (const [k, v] of Object.entries(doc.breakers)) {
      if (!BREAKERS.includes(k)) errors.push(`breakers: unknown ${k}`);
      else if (!isInt(v)) errors.push(`breakers.${k}: a whole number`);
    }
  }
  return { errors, warnings };
}

/** A narrowing command, as the controller and hosts read it. `issued` and
 *  `reason` ride along for the record; the closed command set ignores them. */
export function command(name: string, fields: Doc, reason: string): Doc {
  return { command: name, ...fields, reason, issued: Math.floor(Date.now() / 1000) };
}
