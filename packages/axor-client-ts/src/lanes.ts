// The lanes of a swarm that an agent leads, as the console composes them. The
// lead says what is done and in which lane; the lanes say who does it, on whose
// computer, how many at once and for how many tokens. axor-core's
// kernel/composition.py reads them strictly and decides; the numbers and the
// words here only save a round trip.
import { canonicalize } from "./jcs.ts";
import type { AgentTemplate, ComposedView, CompositionBody, LaneSpec } from "./types/api.ts";

export const SELF = "self";                 // the computer the lead runs on
export const MAX_AGENTS = 64;
export const MIN_SLICE = 10_000;            // tokens: an agent with less only reads its task
export const PROVIDER: Record<string, string> = { "claude-code": "anthropic", codex: "openai" };
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const agent = (runtime: string, model = ""): AgentTemplate => ({ runtime, provider: PROVIDER[runtime] ?? "", ...(model ? { model } : {}) });
const percent = (x: number | string | undefined) => Number(String(x ?? 0).replace("%", "")) || 0;

export interface Lane { template: string; share: number; tokens: number; min: number; paths: string[]; hosts: string[]; spawn_into: string[]; max_depth: number; pool: string }
/** A composition with every choice spelled out, as the editor holds it. */
export interface Draft { agents: number; spawns_total: number | "auto"; run_tokens: number; lead: string; review: string;
  templates: Record<string, AgentTemplate>; lanes: Record<string, Lane>; assign: { paths: string[]; lane: string }[]; rest: Pick<CompositionBody, "pools" | "peers" | "egress"> }

export const isComposed = (s: object | undefined | null): s is CompositionBody => !!s && "run_tokens" in s && "lead" in s;

export function draftOf(s: CompositionBody): Draft {
  const { agents, spawns_total = "auto", run_tokens, lead, review = "", templates, lanes, assign = [], pools, peers, egress } = s;
  return { agents, spawns_total, run_tokens, lead, review, templates, assign, rest: { ...(pools ? { pools } : {}), ...(peers ? { peers } : {}), ...(egress ? { egress } : {}) },
    lanes: Object.fromEntries(Object.entries(lanes).map(([k, l]) => [k, { template: l.template, share: percent(l.share), tokens: percent(l.tokens), min: l.min ?? 0,
      paths: l.paths ?? ["**"], hosts: l.hosts ?? [SELF], spawn_into: l.spawn_into ?? [], max_depth: l.spawn_into?.length ? l.max_depth ?? 1 : 0, pool: l.pool ?? "" }])) };
}

export function specOf(d: Draft): CompositionBody {
  const used = new Set([d.lead, ...Object.values(d.lanes).map((l) => l.template)]);
  return { pools: ["laptop"], ...d.rest, agents: d.agents, ...(d.spawns_total === "auto" ? {} : { spawns_total: d.spawns_total }), run_tokens: d.run_tokens,
    lead: d.lead, ...(d.review ? { review: d.review } : {}), ...(d.assign.length ? { assign: d.assign } : {}),
    templates: Object.fromEntries(Object.entries(d.templates).filter(([k]) => used.has(k))),
    lanes: Object.fromEntries(Object.entries(d.lanes).map(([k, l]): [string, LaneSpec] => [k, { template: l.template, share: l.share, tokens: l.tokens,
      ...(l.min ? { min: l.min } : {}), paths: l.paths, hosts: l.hosts, ...(l.spawn_into.length ? { spawn_into: l.spawn_into, max_depth: l.max_depth } : {}),
      ...(l.pool ? { pool: l.pool } : {}) }])) };
}

/** The same swarm? A plane's database may give an object's keys back in another order. */
export const sameSpec = (a: CompositionBody, b: CompositionBody): boolean => canonicalize(specOf(draftOf(a))) === canonicalize(specOf(draftOf(b)));

/** The lanes when nothing else is said: one for each kind of agent that writes,
 *  one for those that lead a part, one that only reads (as axor-wrap's
 *  agents/factory_settings: lanes). The tokens they leave are the lead's own. */
export function usual({ writers, lead, reviewer, agents, tokens, near }: { writers: AgentTemplate[]; lead: AgentTemplate; reviewer: AgentTemplate; agents: number; tokens: number; near: string[] }): Draft {
  const names = writers.map((w) => w.runtime), hosts = [SELF, ...near];
  const lane = (l: Partial<Lane> & { template: string }): Lane => ({ share: 25, min: 1, tokens: 15, paths: ["**"], hosts: [SELF], spawn_into: [], max_depth: 0, pool: "", ...l });
  return { agents, spawns_total: "auto", run_tokens: tokens, lead: "lead@1", review: "review", assign: [], rest: {},
    templates: { "lead@1": lead, "review@1": reviewer, ...Object.fromEntries(writers.map((w) => [`${w.runtime}@1`, w])) },
    lanes: { ...Object.fromEntries(names.map((n) => [n, lane({ template: `${n}@1`, share: 100, min: 0, tokens: Math.floor(60 / names.length), hosts })])),
      parts: lane({ template: "lead@1", hosts, spawn_into: names, max_depth: 1 }), review: lane({ template: "review@1" }) } };
}

export const capOf = (l: Lane, agents: number) => Math.min(agents, Math.max(l.min, Math.floor((l.share * agents) / 100)));
export const tokensOf = (l: Lane, run: number) => Math.floor((l.tokens * run) / 100);
/** Levels one of a lane's agents may have below it, when each of those lanes is as it is. */
export const depthOf = (d: Draft, into: string[]) => into.length ? Math.min(3, 1 + Math.max(0, ...into.map((k) => d.lanes[k]?.max_depth ?? 0))) : 0;

/** ``lane`` ("": the lead) runs ``what``. A template once signed keeps its
 *  meaning: another choice is its next version. ``signed``: those in force. */
export function runs(d: Draft, lane: string, what: AgentTemplate, signed: Record<string, AgentTemplate> = {}): Draft {
  const same = (a?: AgentTemplate) => !!a && a.runtime === what.runtime && a.provider === what.provider && (a.model ?? "") === (what.model ?? "") && a.account_class === what.account_class;
  const base = (lane || "lead").replace(/[^a-z0-9._-]/g, "-"), others = Object.entries(d.lanes).filter(([k]) => k !== lane).map(([, l]) => l.template);
  const taken = (key: string) => (key in signed && !same(signed[key])) || ((others.includes(key) || (lane !== "" && d.lead === key)) && !same(d.templates[key]));
  let n = 1;
  while (taken(`${base}@${n}`)) n++;
  const key = `${base}@${n}`, templates = { ...d.templates, [key]: what };
  return lane ? { ...d, templates, lanes: { ...d.lanes, [lane]: { ...d.lanes[lane], template: key } } } : { ...d, templates, lead: key };
}

/** A lane under another name, wherever it is named. */
export function renamed(d: Draft, was: string, now: string): Draft {
  const to = (k: string) => k === was ? now : k;
  return { ...d, review: to(d.review), assign: d.assign.map((a) => ({ ...a, lane: to(a.lane) })),
    lanes: Object.fromEntries(Object.entries(d.lanes).map(([k, l]) => [to(k), { ...l, spawn_into: l.spawn_into.map(to) }])) };
}

export function without(d: Draft, lane: string): Draft {
  const { [lane]: _gone, ...lanes } = d.lanes;
  const next: Draft = { ...d, review: d.review === lane ? "" : d.review, assign: d.assign.filter((a) => a.lane !== lane),
    lanes: Object.fromEntries(Object.entries(lanes).map(([k, l]) => [k, { ...l, spawn_into: l.spawn_into.filter((x) => x !== lane) }])) };
  return { ...next, lanes: Object.fromEntries(Object.entries(next.lanes).map(([k, l]) => [k, { ...l, max_depth: depthOf(next, l.spawn_into) }])) };
}

/** Colleagues' computers were ticked or unticked: one that went is in no lane
 *  any more, a new one is in those whose agents work (the reader stays here). */
export function hostsNow(d: Draft, was: string[], now: string[]): Draft {
  const gone = was.filter((x) => !now.includes(x)), came = now.filter((x) => !was.includes(x));
  return { ...d, lanes: Object.fromEntries(Object.entries(d.lanes).map(([k, l]) => [k, { ...l,
    hosts: [...l.hosts.filter((h) => !gone.includes(h)), ...(k === d.review ? [] : came.filter((h) => !l.hosts.includes(h)))] }])) };
}

/** A draft as the page that shows a running one does. */
export function viewOf(d: Draft): ComposedView {
  return { agents: d.agents, spawns_total: d.spawns_total === "auto" ? Math.max(12, 6 * d.agents) : d.spawns_total, run_tokens: d.run_tokens,
    lanes: Object.entries(d.lanes).map(([name, l]) => ({ name, template: l.template, runs: d.templates[l.template]?.runtime ?? "", model: d.templates[l.template]?.model ?? "",
      cap: capOf(l, d.agents), tokens: tokensOf(l, d.run_tokens), hosts: l.hosts, paths: l.paths, into: l.spawn_into, reads: name === d.review, held: false })) };
}

/** What core would refuse, or null. */
export function lanesProblem(d: Draft): string | null {
  const lanes = Object.entries(d.lanes);
  if (!Number.isInteger(d.agents) || d.agents < 2 || d.agents > MAX_AGENTS) return `agents at once: 2 to ${MAX_AGENTS}, the lead counted`;
  if (!Number.isFinite(d.run_tokens) || d.run_tokens < MIN_SLICE) return "say how many tokens the whole may take, for example 4M";
  if (!lanes.length) return "a lead needs a lane to start agents in";
  if (!d.templates[d.lead]?.provider) return "say what the lead runs";
  for (const [k, l] of lanes) {
    if (!NAME.test(k) || k === "lead" || k === "root") return `lane "${k}": its name is lowercase letters, digits, . _ -, and not lead`;
    if (!d.templates[l.template]?.provider) return `lane ${k}: say what it runs`;
    if (![l.share, l.tokens].every((x) => Number.isInteger(x) && x >= 0 && x <= 100)) return `lane ${k}: its shares are 0 to 100 %`;
    if (!capOf(l, d.agents)) return `lane ${k}: ${l.share}% of ${d.agents} agents is none. Give it at least 1, or a larger share`;
    if (tokensOf(l, d.run_tokens) < MIN_SLICE) return `lane ${k}: ${l.tokens}% of the tokens is too little for one agent, which needs ${MIN_SLICE / 1000}k`;
    if (!l.paths.length) return `lane ${k}: say which files, or ** for all`;
    if (!l.hosts.length) return `lane ${k}: pick a computer`;
  }
  const sum = lanes.reduce((n, [, l]) => n + l.tokens, 0);
  if (sum > 100) return `the lanes' tokens come to ${sum}%: 100% at most`;
  for (const a of d.assign) {
    if (!a.paths.length || !d.lanes[a.lane]) return "a rule names files and their lane";
    if (d.lanes[a.lane].spawn_into.length || a.lane === d.review) return `the agents of lane ${a.lane} write nothing: files cannot be only theirs`;
  }
  return null;
}

/** Tokens as a person types them: 4M, 1.5m, 500k, 200000; NaN when it is none. */
export function readTokens(s: string): number {
  const m = /^\s*(\d[\d ,_]*(?:[.]\d+)?)\s*([kKmM]?)\s*$/.exec(s);
  return m ? Math.round(Number(m[1].replace(/[ ,_]/g, "")) * (m[2] ? (m[2].toLowerCase() === "k" ? 1e3 : 1e6) : 1)) : NaN;
}
export const sayTokens = (n: number) => n >= 1e6 ? `${+(n / 1e6).toFixed(n < 1e7 ? 2 : 1)}M` : n >= 1000 ? `${+(n / 1e3).toFixed(0)}k` : String(n);
