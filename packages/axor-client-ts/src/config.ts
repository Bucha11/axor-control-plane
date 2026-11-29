// The config builder's model (the web's Policy → build): a row per tool (a
// "sink"), declared peers, and the axor-config/1 document built from them —
// and read back from one an operator edited by hand. Rendering is the UI's.
import type { Consequence, ToolClass, WrapTool } from "./types/index.ts";

export const TOOL_TYPES = ["READ", "WRITE", "EXPORT", "EXEC"] as const;
export type ToolType = (typeof TOOL_TYPES)[number];
/** "?": not classified yet — left out of the config, so denied. */
export type SinkType = ToolType | "?";

// "max tool calls per run": a whole number, 1 to RUN_CAP_MAX; anything else is null
export const RUN_CAP_MAX = 1_000_000;
// what the plane keeps of a tool's name (policy_api: str(name)[:200])
export const TOOL_NAME_MAX = 200;
export const runCapOf = (text: string): number | null => {
  const t = text.trim();
  return /^\d{1,7}$/.test(t) && Number(t) >= 1 && Number(t) <= RUN_CAP_MAX ? Number(t) : null;
};

export interface ArgAllow {
  arg: string;
  set: string[];
}

export interface Sink {
  name: string;
  src?: string;
  endpoint?: string;
  type: SinkType;
  critical: boolean;
  // the arguments that decide where it acts / what it does — the taint check
  // narrows to them — each with the values always fine (empty = no list)
  args: ArgAllow[];
  // how bad it is if it goes wrong; unset = as the kernel judges it
  consequence?: Consequence;
  // brings in outside text (web, email, documents): what it returns is what
  // a later send / write / run is checked against
  outside: boolean;
  // which fields of its answer are that outside text; empty = all of it
  outsideFields?: string[];
  // The scanner's effect guess (shown under the name): heuristic, never final.
  guess?: { confidence: string; reason: string };
}

export type PeerLevel = "L0" | "L1" | "L2";

// Inter-federation peers are declared like sinks (spec v2 Ch.1 §3):
// identity (pubkey), level, allowed message classes; undeclared = L0.
export interface PeerDecl {
  peer_id: string;
  pubkey: string;
  level: PeerLevel;
  classes: string;      // comma-separated message classes (L2 discount scope)
  attested: boolean;    // governance_attested (kernel+config-hash signature)
}

// A scanned tool becomes a sink row: the guess pre-fills the class (UNKNOWN
// stays "?" — the existing classify-by-hand UX was designed for exactly that),
// and the guessed driving args seed the allowlist editor (empty sets = still
// fully tainted, the safe default).
export const toSink = (t: WrapTool): Sink => ({
  name: t.id,
  src: t.source,
  type: t.guess.default_class === "UNKNOWN" ? "?" : t.guess.default_class,
  critical: false,
  args: t.guess.driving_args.map((a) => ({ arg: a, set: [] })),
  outside: t.guess.untrusted_fields.length > 0,
  guess: { confidence: t.guess.confidence, reason: t.guess.reason },
});

// A tool already in Policy (decided on Connect, in Replay, or here before)
// becomes a row with everything decided about it.
export const fromPolicy = (name: string, c: ToolClass, src?: string): Sink => ({
  name, src: src ?? c.source ?? c.url, type: c.klass, critical: false, outside: c.outside,
  outsideFields: c.outsideFields,
  args: (c.driving ?? []).map((a) => ({ arg: a, set: c.trusted?.[a] ?? [] })),
  consequence: c.consequence,
});

// what the tool policy keeps of a row
export const toPolicy = (s: Sink): Partial<ToolClass> => ({
  outsideFields: s.outsideFields,
  driving: s.args.map((a) => a.arg),
  trusted: Object.fromEntries(s.args.filter((a) => a.set.length).map((a) => [a.arg, a.set])),
  consequence: s.consequence,
});

/** The arguments a row could name: the tool's schema's, and those it names. */
export function argCandidates(sink: Sink, schema?: Record<string, unknown>): string[] {
  const props = (schema?.properties ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(props), ...sink.args.map((a) => a.arg)])];
}

/** axor.config.json (axor-config/1) from the classified rows, the run cap and
 *  the declared peers. */
export function buildConfig(sinks: Sink[], budgetCapCalls: number | null, peers: PeerDecl[]) {
  return {
    version: "axor-config/1",
    sinks: Object.fromEntries(sinks.filter((s) => s.type !== "?").map((s) => [s.name, {
      consequence_class: s.type,
      ...(s.critical ? { criticality: "critical" } : {}),
      ...(s.args.length ? { driving_args: s.args.map((a) => a.arg) } : {}),
      ...(s.args.some((a) => a.set.length) ? { trusted_sets: Object.fromEntries(s.args.filter((a) => a.set.length).map((a) => [a.arg, a.set])) } : {}),
      ...(s.consequence ? { consequence: s.consequence } : {}),
      // for the wrap and for you: its answers are outside text (the kernel
      // reads taint from the recorded run, not from this key)
      ...(s.outside ? { outside_text: true } : {}),
    }])),
    default: "DENY",
    ...(budgetCapCalls !== null ? { budget_cap_calls: budgetCapCalls } : {}),
    ...(peers.length ? {
      peers: Object.fromEntries(peers.map((p) => [p.peer_id, {
        pubkey: p.pubkey,
        level: p.level.toLowerCase(),
        message_classes: p.classes.split(",").map((c) => c.trim()).filter(Boolean),
        ...(p.attested ? { governance_attested: true } : {}),
      }])),
    } : {}),
  };
}

/** A hand-edited config (one the plane accepted), back into the form: each
 *  tool keeps what the config does not say (where it was found, the scanner's
 *  guess) from `prevSinks`. */
export function configToForm(cfg: Record<string, unknown>, prevSinks: Sink[]):
    { sinks: Sink[]; budgetCapCalls: number | null; capText: string; peers: PeerDecl[] } {
  const raw = (cfg.sinks ?? {}) as Record<string, Record<string, unknown>>;
  const sinks: Sink[] = Object.entries(raw).map(([name, r]) => {
    const prev = prevSinks.find((x) => x.name === name);
    const driving = Array.isArray(r.driving_args) ? (r.driving_args as string[]) : [];
    const trusted = (r.trusted_sets ?? {}) as Record<string, unknown[]>;
    const argNames = [...new Set([...driving, ...Object.keys(trusted)])];
    return {
      ...(prev ?? { name, critical: false, outside: false, args: [] }),
      name,
      type: (r.consequence_class as SinkType) ?? "?",
      critical: r.criticality === "critical",
      outside: typeof r.outside_text === "boolean" ? r.outside_text : prev?.outside ?? false,
      args: argNames.map((a) => ({ arg: a, set: (trusted[a] ?? []).map(String) })),
      consequence: r.consequence as Consequence | undefined,
    };
  });
  const rawPeers = (cfg.peers ?? {}) as Record<string, Record<string, unknown>>;
  return {
    sinks,
    budgetCapCalls: typeof cfg.budget_cap_calls === "number" ? cfg.budget_cap_calls : null,
    capText: typeof cfg.budget_cap_calls === "number" ? String(cfg.budget_cap_calls) : "",
    peers: Object.entries(rawPeers).map(([peer_id, p]) => ({
      peer_id, pubkey: String(p.pubkey ?? ""), level: String(p.level ?? "l0").toUpperCase() as PeerLevel,
      classes: Array.isArray(p.message_classes) ? p.message_classes.join(", ") : "",
      attested: p.governance_attested === true,
    })),
  };
}
