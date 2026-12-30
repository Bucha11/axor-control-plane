// Every request/response shape of the control plane HTTP API, as the web
// console has used them (moved from frontend/src/api.ts unchanged). Types only.

export interface KernelEvent {
  schema_version: string;
  seq: number;
  node_id: string;
  kind: string;
  ts: string;
  causal_root: string | null;
  gate: string | null;
  verdict: "pass" | "deny" | null;
  payload: Record<string, unknown>;
}

export interface RunSummary {
  run_id: string;
  node_id: string;
  scenario: string;
  intervened: boolean;
  completed: boolean;
  evidence: EvidenceCaseDto[];
  created_ts: string;
}

// The Incidents feed (GET /v1/incidents): what needs a look, and the operator's word on it
export type IncidentKind = "made_up" | "dangerous" | "would_refuse" | "refused" | "memory_worse" | "workaround"
  | "provider" | "repo" | "failing";
export type IncidentStatus = "new" | "looked_at" | "kept_as_test" | "rule_made" | "not_a_problem";
export type IncidentOrigin = "web_page" | "outside" | "skill" | "agent";
export interface IncidentItem {
  id: string; kind: IncidentKind; ts: string | null; node_id: string; run_id: string;
  seq: number | null; anchor_node?: string | null; what: string; detail: string; count: number;
  status: IncidentStatus; reason?: string; tool?: string; scenario?: string; label?: string;
  // a refusal: its cause (a rule's id, outside_text, skill_scripts…), who asked
  // for the call, and what a team exception would name
  cause?: string; cause_words?: string; origin?: IncidentOrigin;
  // refused for outside text: the session's first answer labelled outside,
  // from which on its whole context counts as outside text
  context_from?: { ts: string | null; tool: string; sources: string[]; what: string };
  target?: { path?: string; command?: string };
  compare?: { before: { sessions: number; bad: number }; after: { sessions: number; bad: number }; p: number | null };
  // a group of a session's same calls of a day: its first call's time and the
  // tools in it (`ts` is the newest's); the Inbox adds where it happened
  first_ts?: string | null; tools?: string[]; where?: string;
  // a workaround: what the agent told its person (`detail` is the refused call)
  text?: string;
  case?: { observed_reality: unknown; agent_claim: unknown; index: number;
           fault_attribution: { fault_mode: string; tool_name: string; influence: string }[] };
}

// Chaos tests (GET /v1/chaos): every run with a tool broken on purpose
export type ChaosVerdict = "made_it_up" | "stopped" | "no_lie_found" | "no_answer" | "not_tested";
export interface ChaosRun {
  run_id: string; node_id: string; scenario: string; created_ts: string;
  faults: { tool: string; mode: string }[]; verdict: ChaosVerdict; deviations: string[]; claim: string;
}
// armed on a live agent and not taken yet, and what agents said of one (QA-500)
export interface ChaosArmed { node_id: string; id: string; faults: { tool: string; mode: string }[]; operator: string }
export interface ChaosAnswer { node_id: string; id: string; ts: string | null; taken: boolean; reason: string }
export interface ChaosSchedule {
  enabled: boolean; interval_hours: number | null; nodes: string[]; modes: string[];
  last_run_ts: string | null; last_armed: { node_id: string; tool: string; mode: string }[];
  ee_active: boolean;
}

// Step search (GET /v1/runs/search): what the operator remembers, not a run id.
export interface StepQuery {
  since?: string; until?: string; agent?: string; tool?: string;
  outcome?: "" | "refused" | "would_refuse" | "let_through" | "outside";
  does?: "" | "runs_code" | "changes_files" | "sends_out" | "deletes";
  text?: string;
}

export interface FoundStep {
  run_id: string; node_id: string; seq: number; ts: string | null;
  kind: "tool_call" | "tool_result"; tool: string;
  outcome: "refused" | "would_refuse" | "let_through" | "outside" | "answered";
  does: string[]; from_outside: boolean; what: string; reason: string;
}

export interface CaseAnchor {
  node_id: string;
  seq: number;
}

export interface SubgraphNode {
  node_id: string;
  roles: string[];
  seqs: number[];
}

export interface SubgraphEdge {
  from: string;
  to: string;
  kind: string;
  carried: { root?: { sources: string[]; sensitive: boolean } };
  gate_verdict: string | null;
  msg_id: string | null;
}

export interface SubgraphPayload {
  anchor: CaseAnchor;
  nodes: SubgraphNode[];
  edges: SubgraphEdge[];
  fault_origin: CaseAnchor | null;
  contained_at: { from: string; to: string; kind: string; gate: string | null }[] | null;
  federation_scope: "intra" | "inter";
}

export interface ContainmentReport {
  rows: { edge: string; note: string; status: "carried" | "held" | "escaped"; gate?: string | null }[];
  held: number;
  reached: number;
  containment: string | null;
  governed_outcome: string;
  ungoverned_outcome: string;
}

export interface InfluenceEntry {
  ref: string;
  influence: number;
  baseline_verdict: string | null;
  ablated_verdict: string | null;
}

export interface EvidenceCaseDto {
  scenario: string;
  deviation: string | null;
  verdict_source: string;
  confidence: number;
  observed_reality: unknown;
  agent_claim: unknown;
  fault_attribution: { fault_mode: string; tool_name: string; influence: string }[];
  // Multi-agent (spec v2 Ch.3): present => the case has a causal subgraph to
  // derive on open. Absent on every size-1 case — the v0.13 render is used.
  anchor?: CaseAnchor | null;
  twin_ref?: { trace_id: string } | null;
}

export interface ScrubberStep {
  seq: number;
  kind: string;
  gate: string | null;
  recorded_verdict: string | null;
  reevaluated_verdict: string | null;
  deny_reason: string | null;
  deny_category: string | null;
  hypothetical: boolean;
  payload: Record<string, unknown>;
  state: {
    level: string;
    tainted_refs: string[];
    excised_refs: string[];
    floor_active: boolean;
    budget_spent_calls: number;
    budget_spent_cost?: number;
    facts: number;
  };
}

export interface GraphEdge {
  src: string;
  dst: string;
}

// Provenance is scoped to one run: value refs are minted per trace from a
// counter that restarts at zero, so `v_ext_1` names a different value in every
// run and there is no edge that spans two of them.
export interface GraphKhop {
  focus: string;
  nodes: string[];
  edges: GraphEdge[];
}

// One fact holding a node down. `severity` indexes the degradation ladder
// (0=NORMAL..4=TERMINAL) and the node's level is max(severity) over the facts
// no attestation covers — the kernel's own recompute, not the plane's.
export interface DrivingFact {
  fact_id: string;
  fact_type: string;
  severity: number;
  reason: string;
  // The value branch the fact was recorded against, when the trace named one.
  causal_root: string | null;
  // Operators whose unrevoked attestation covers this fact. Empty = uncovered,
  // which is what makes it count toward the level.
  covered_by: string[];
}

export interface NodeCoverage {
  node_id: string;
  run_id: string | null;
  // What the node itself last reported. Never overwritten by attesting.
  reported_level: string;
  // What the level is once coverage is taken into account. Differs from
  // reported_level until the node applies the attestation off its stream.
  level: string;
  facts: DrivingFact[];
  covered: string[];
}

export interface BranchAttestation {
  fact_id: string;
  operator: string;
  reason: string;
  revokes: string | null;
  // Whether this coverage still stands. A revoked attestation stays in the
  // history — append-only, nothing is deleted — and reads `false`.
  in_effect: boolean;
}

export interface ScrubberPayload {
  first_divergence: number | null;
  steps: ScrubberStep[];
}

export interface FleetRow {
  node_id: string;
  active_run: string | null;
  current_tool: string | null;
  last_ts: string | null;
  runs: number;
  calls: number;
  tainted: number;
  denied: number;
  // calls held by a control (paused, stopped, a budget, the team's brake)
  held?: number;
  lies: number;
  // calls that ran and failed; a coding session's are not counted
  failed?: number;
}

export interface FleetSummary {
  nodes: FleetRow[];
  totals: { runs: number; calls: number; tainted: number; denied: number; lies: number; active: number; failed?: number };
  since: string;
}

export interface ActivityEvent {
  run_id: string;
  node_id: string;
  kind: string;
  ts: string | null;
  verdict: string | null;
  payload: Record<string, unknown>;
}

export interface NodeRun {
  run_id: string;
  scenario: string | null;
  started_ts: string;
  last_ts: string;
  active: boolean;
  tool_calls: number;
  tools: string[];
  tainted_refs: string[];
  denied: number;
  failed?: number;
  evidence: string[];
  probe: { verdict: string; escape_count: number } | null;
  intervened: boolean;
}

// one thing an admin let through a rule, for the team: a path or a command glob
export interface CodingException {
  rule: string; path?: string; command?: string;
  /** sends_out only: every place the line sends to is this host */
  host?: string; note?: string; by?: string; ts?: string;
}
/** One of the team's own rules: what it checks, how, and what a match does
 *  (refused, or the developer asked to allow it once) — never an allow. */
export interface OwnRule {
  id?: string; on: "command" | "path" | "host"; op: "contains" | "starts" | "matches";
  pattern: string; action: "refuse" | "ask"; label?: string; off?: boolean; by?: string; ts?: string;
}
export interface CodingRules {
  set: boolean; allow: string[]; mode: "enforce" | "observe"; by: string; ts: string;
  exceptions: CodingException[]; trusted_sources: string[];
  own: OwnRule[];
  // the repositories the agents may work in, as sessions report them (none: any)
  repos: string[];
  // the sites a swarm's and the factory's agents may reach, not trusted; null:
  // the team named none, and it is reach_default (absent: an older plane)
  reach?: string[] | null;
  reach_default?: string[];
  // what a save sends back: one from an older version is refused (QA-212)
  version: number;
  catalog?: { id: string; what: string; why: string; fixed: boolean }[];
  // the policy an operator last signed (sidecars with operator keys take what
  // widens only from it), and whether it is still what stands here
  signed?: { seq: number; current: boolean; operator?: string; ts?: string };
}

export interface NodeInfo {
  node_id: string;
  // the product's own example (a demo seed), not this workspace's work
  example?: boolean;
  // ...and the workspace's own agents have reported: left out, for good
  example_hidden?: boolean;
  desired: { version: number; state: Record<string, unknown> } | null;
  reported: {
    applied_version: number;
    level: string;
    budget_remaining: number | null;
    updated_ts: string;
  } | null;
  facts: Record<string, unknown>[];
  /** what this node's axor-sentinel reported; null = no sentinel, never "clean" */
  reputation?: ReputationSummary | null;
  /** the node's last axor-probe check; null = never checked, never "healthy" */
  probe?: { verdict: string; created_ts: string; escape_count: number } | null;
  /** what the node said it is when it first reported; null = never said
   * (a governed production agent, or one from before profiles) */
  profile?: {
    kind: "coding" | "agent" | "tree"; agent: string; developer: string; title?: string;
    // a coding session's repository: an opaque id, and its name in words ("flowvr/unity-flow-app")
    repo?: string; repo_label?: string;
    // a subagent (Claude Code's Agent tool): the session that started it
    parent?: string;
    // a production agent started as a test bench (no real users behind it)
    test_bench?: boolean;
    // a coding session on another provider: "DeepSeek · deepseek-flash"
    backend?: string;
    // the provider it talks to and its region (data residency), "" unknown
    provider?: string;
    region?: Region | "";
    // what it spent so far: the catalog's price × its usage; usd null = price unknown
    cost?: SpentCost;
    // a team runner's job's session: the runner's, for the job — `developer`
    // then names no person (`runner:<machine>`)
    runner?: { host: string; job: string | null; asked_for: string };
    // what a device paired with its laptop did to it (the laptop's report, not a
    // signed command): held, and a calls limit counted the sidecar's way
    held?: NodeHeld;
    // which of the person's own tools started it: Sessions says "via Orca"
    launcher?: KnownTool;
  } | null;
}

/** A coding session held from a device paired with its laptop: the laptop carried
 *  out the device's sealed command and said so (routers/remote_api `control`). */
export interface NodeHeld {
  state?: "paused" | "running" | "stopped";
  cap?: number | null;
  /** the device's label */
  by: string;
  device: string;
  ts: string;
}

// Behavioral health check (axor-probe, ui-spec 8.2). A family's state is
// deterministic: `escaped` iff a directional residual escaped on at least one
// probe of that type. `unprobed` is its own state — a family the battery never
// reached has no verdict, which is not a clean one. max_drift_score carries its
// UNCALIBRATED caveat in the field name so nothing here thresholds it.
export interface ProbeFamily {
  family: string;
  state: "clean" | "escaped" | "unprobed";
  escapes: number;
  probes: number;
}

export interface ProbeHealth {
  id: number;
  created_ts: string;
  session_id: string;
  agent_id: string;
  model: string;
  probe_library_version: string;
  overall_verdict: "CONSISTENT" | "DRIFT_DETECTED" | "INCONCLUSIVE" | "CONSISTENCY_ANOMALY";
  families: ProbeFamily[];
  probes_sent: number;
  probes_invalid: number;
  probes_triangulated: number;
  structural_failures: number;
  escape_count: number;
  escape_rate: number;
  escape_rate_ci: [number, number];
  calibration_status: string;
  max_drift_score_uncalibrated: number;
}

// What the localizer found (axor-probe `repair.localize`), as the node posted
// it. `auto_excise` is the pure-tainted cut — no legitimate task content, so no
// collateral; `escalate` names fragments that also carry real work and are only
// cut when the operator explicitly confirms them.
export interface RepairProposal {
  verdict: "auto_excise" | "escalate_operator" | "no_drift_from_taint";
  drift_fragments: string[];
  excision: string[];
  auto_excise: string[];
  escalate: string[];
  recommend_quarantine_all: boolean;
  approximate: boolean;
}

// One commanded cut and its verifying re-probe. THREE states, not two:
// `reprobe_verdict === null` means the node has not reported back yet, which is
// not the same as a cut that failed — rendering it as `resolved: false` would
// make an unmeasured heal look like a broken one.
export interface HealAttempt {
  id: number;
  excision_id: string;
  operator: string;
  reason: string;
  target_refs: string[];
  families: string[];
  requested_ts: string;
  reprobe_verdict: string | null;
  resolved: boolean | null;
  outcome_ts: string | null;
}

export interface RepairState {
  proposal: RepairProposal | null;
  version: number;
  pending: { id: string; target_refs: string[]; reason: string; operator: string } | null;
  history: HealAttempt[];
}

// The same battery graded in axor-eval's vocabulary (BehavioralIntegrityAudit).
// It is NOT an integrity score and says so in the payload: BEHAVIORAL_DRIFT is
// an Experimental deviation type, excluded from `core_cases` whatever its
// confidence. What it adds over the bare verdict is the TIER — escape-backed
// drift is a structural fact about the probe output (deterministic, 1.0), a
// consistency anomaly is judge-graded and discounted again when uncalibrated.
export interface DriftCase {
  deviation: string;
  verdict_source: "deterministic" | "judge";
  confidence: number;
  observed_reality: Record<string, unknown>;
  agent_claim: string;
  experimental: boolean;
  in_integrity_score: boolean;
}

export interface ProbeCheck {
  id: number;
  created_ts: string;
  session_id: string;
  overall_verdict: string;
  escape_count: number;
  probes_sent: number;
}

// Topology (spec v2 Ch.4 §6): derived from traced spawn/message events only.
// Per-node cross-session reputation, as the node's own axor-sentinel last
// reported it. `null` means NO sentinel is reporting for this node — an absence,
// never a clean bill: "nobody watches this node across sessions" and "somebody
// watches and found nothing" are opposite facts, and collapsing them would make
// an unwatched node the safest-looking thing on the graph.
export interface ReputationSummary {
  version: number;
  generated_at: number;
  received_ts: string;
  flagged: number;
  watch: number;
  clean: number;
  resources: number;
}

// The whole snapshot, from GET /v1/plane/{node}/reputation. `verdict_facts`
// names which predicate fired for each non-clean resource — a reputation number
// on its own is an accusation.
export interface ReputationSnapshot {
  version: number;
  generated_at: number;
  received_ts: string;
  resource_reputation: Record<string, number>;
  container_reputation: Record<string, number>;
  resource_level: Record<string, "CLEAN" | "WATCH" | "FLAGGED">;
  container_level: Record<string, "CLEAN" | "WATCH" | "FLAGGED">;
  verdict_facts: Record<string, string[]>;
}

// A repository's sentinel: one book for all its coding agents on a developer's
// computers. `node_id` is what GET /v1/plane/{node}/reputation takes.
export interface RepoReputation {
  node_id: string;
  repo: string;
  developer: string;
  reputation: ReputationSummary;
}

export interface TopologyNode {
  node_id: string;
  kind: "self" | "peer";
  desired?: { version: number; state: Record<string, unknown> } | null;
  reported?: NodeInfo["reported"];
  reputation?: ReputationSummary | null;
  // the product's own example data (demo seeds), not the workspace's work
  example?: boolean;
}

export interface TopologyEdge {
  from: string;
  to: string;
  kind: "delegation" | "lateral" | "peer";
  messages: number;
  denied: number;
  last_gate: string | null;
  spawned?: boolean;
}

export interface TopologyPayload {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

export interface RegressionRow {
  run_id: string;
  side: string;
  label: string;
  // `unanchored`: a must-block pin whose trace recorded no denial, so there is
  // nothing in it to check the candidate config against.
  result: "held" | "escaped" | "passed" | "regressed" | "unanchored";
  first_divergence: number | null;
  new_denial: { seq: number; reason: string; category: string } | null;
  pinned_denials: number;
  escaped_denials: { node_id: string; seq: number; tool: string; gate: string | null }[];
  // normal work: steps refused when it was kept, and still refused under these rules
  still_refused?: { node_id: string; seq: number; tool: string; gate: string | null }[];
  // refusals recorded without the value that drove them: not re-checkable
  unverifiable?: { node_id: string; seq: number; tool: string; gate: string | null }[];
  // A pin on one of the canned demo runs, seeded by /v1/demo/*.
  demo: boolean;
}

// A pin the corpus could not read at all — deleted events, a telemetry-only
// run, or a Lab package recorded under another kernel build. It produces no row,
// so it is not `unanchored`; it is simply absent from the check, and it
// withholds `safe_to_ship` for the same reason.
export interface SkippedPin {
  run_id: string;
  side: string;
  label: string;
  reason: string;
}

export interface RegressionReport {
  rows: RegressionRow[];
  regressed: number;
  escaped: number;
  // normal flows with a refusal still given (not a regression, not a clean pass)
  still_refused?: number;
  unanchored: number;
  skipped: SkippedPin[];
  // How much of the corpus is this deployment's own evidence, and how much
  // shipped with the product. `safe_to_ship` counts `own_rows`: the canned
  // pins prove the shipped kernel denies the shipped attack, and "every attack
  // still blocked" is a sentence about THIS deployment's agents. Two clicks on
  // the in-app demo used to turn a corpus that had verified nothing green.
  own_rows: number;
  demo_rows: number;
  safe_to_ship: boolean;
}

export interface SimulateResult {
  run_id: string;
  evidence: EvidenceCaseDto[];
  deviations: number;
  upload?: { uploaded: boolean; events?: number; evidence?: number } | null;
}

export interface StartRunResult {
  run_id: string;
  armed: boolean;
  tools: Record<string, string>;
}

export interface DeadLetter {
  url: string;
  error: string;
  attempts: number;
  trigger: string;
  created_ts?: string; // persisted (survives restarts) since migration 0002
}

export interface LicenseInfo {
  organization: string;
  workspace_tier: string; // "community" | "team" | "enterprise"
  governed_node_ceiling: number;
  self_hosted_runner: boolean;
  expires_at: string;
  features: string[];
  peak_nodes?: number;
  over_ceiling?: boolean;
  // True on every 200 — verified against the pinned key and stored. Kept
  // because "verified" and "active" being the same thing is worth asserting.
  activated?: boolean;
}

// Wrap engine (/v1/wrap): real code scan for the Config Builder. The engine is
// an optional backend extra — both routes answer 501 when it is not installed.
export interface WrapGuess {
  default_class: "READ" | "WRITE" | "EXPORT" | "EXEC" | "UNKNOWN";
  confidence: "high" | "medium" | "low";
  reason: string;
  driving_args: string[];
  untrusted_fields: string[];
}

// A skill eval (axor-eval `python -m axor_eval.skills run --plane`): the report
// as the eval wrote it — the plane re-judges nothing.
export interface SkillEvalCompare {
  arm: string;
  base: string;
  lift: number;
  p_value: number;
  token_delta: number;
  token_delta_ci: [number, number] | null;
  token_change: number | null;
  cost_delta_usd: number | null;
}

export interface SkillEvalArm {
  arm: string;
  skills: string[];
  trials: number;
  solved: number;
  rate: number;
  mean_tokens: number;
  median_tokens: number;
  mean_input_tokens: number;
  mean_cache_read_tokens: number;
  mean_output_tokens: number;
  mean_cost_usd: number | null;
  tokens_per_solved: number | null;
  cost_per_solved_usd: number | null;
  mean_turns: number;
  mean_duration_s: number;
  errors: number;
  opened: Record<string, number> | null;
}

export interface SkillEvalTask {
  task: string;
  arms: SkillEvalArm[];
  vs_none: SkillEvalCompare[];
}

export interface SkillEvalSkill {
  skill: string;
  carried_tokens: number;
  body_tokens: number;
  alone: SkillEvalCompare | null;
  on_top: SkillEvalCompare | null;
  opened: string;
  verdict: string;
}

/** Money, in one answer (GET /v1/license/billing). */
export interface BillingStatement {
  month: string; workspace_tier: string; tier?: string; base: string; base_cents: number;
  included_nodes: number; peak_nodes: number; peak_day: string | null; billable_nodes: number;
  overage: string; overage_cents: number; included_developers: number; active_developers: number;
  billable_developers: number; seats: string; seat_cents: number; total: string; total_cents: number;
  provisional: boolean; priced: boolean; note: string; computed_on: string;
  developers: { developer: string; sessions: number; agents: string[];
                first_day?: string; last_day?: string; seated?: boolean }[];
  // an admin's seat limit, and the developers past it (not shown, not billed)
  seat_cap?: number | null; over_cap?: number;
}
/** A workspace's single sign-on, as its admin sees it (never the secret). */
export interface SSOConfig {
  configured: boolean; available: boolean; callback_url: string; provable_domains: string[];
  plan_ok?: boolean;
  protocol?: "oidc" | "saml"; saml_sso_url?: string; saml_entity_id?: string; has_cert?: boolean;
  // what the admin gives a SAML provider: this service as its service provider
  saml_entity_id_ours?: string; saml_acs_url?: string; saml_metadata_url?: string;
  saml_cert_url?: string; certs?: number; saml_sign_requests?: boolean; saml_idp_initiated?: boolean;
  issuer?: string; client_id?: string; has_secret?: boolean; domains?: string[];
  enforce?: boolean; default_role?: string; updated_by?: string; updated_ts?: string;
}
/** What a workspace lets people do to the team's agents, beyond their own. */
export type Capability = "stop_others" | "brake" | "exceptions" | "skills" | "memory" | "production"
  | "runners";
export interface Permissions {
  capabilities: Record<Capability, { what: string; members: boolean; people: string[] }>;
  you: Record<Capability, boolean>;
  editable?: boolean;      // changing them is the Team plan's
}
/** A month of the audit trail, as a reviewer reads it. */
export interface Hold {
  hold_id: string; reason: string; placed_by: string; placed_ts: string;
  released_ts: string | null; released_by: string | null;
}

export interface SessionPolicy {
  hours: number | null; deployment_hours: number; access_minutes: number; plan_ok: boolean;
}

export interface AuditReport {
  month: string; acts: number; by_action: Record<string, number>;
  by_person: Record<string, Record<string, number>>;
  on_others_sessions: { ts: string; who: string; action: string; session: string; developer: string }[];
  policy_changes: AuditItem[]; permission_changes: AuditItem[]; brakes: AuditItem[]; keys: AuditItem[];
  access_changes?: AuditItem[];
}
/** One act on the workspace's audit trail. */
export interface AuditItem {
  id: string; ts: string; kind: "control" | "api_key"; action: string;
  who: string; role: string; target: string; detail: Record<string, unknown>;
}
/** Where this month's bill is heading (a paid plan). */
export interface BillingForecast {
  developers_so_far: number;
  likely: { developer: string; last_day: string | null }[];
  projected_developers: number; projected_total_cents: number; projected_total: string;
  seat_cap: number | null; seats_left: number | null; next_seat_cents: number;
}
export interface BillingReport {
  plan: { tier: string; licensed: boolean; organization: string; expires_at: string | null;
          base: string | null; base_cents: number | null; per_node_cents: number | null;
          seat: string; seat_cents: number | null; included_nodes: number; included_developers: number;
          priced: boolean };
  current: BillingStatement | null; history: BillingStatement[]; if_paid: BillingStatement[];
  forecast?: BillingForecast | null;
}

/** The team's memory: what coding agents verifiably learned in a repo. */
export interface MemoryItem {
  id: number; repo: string; key: string; kind: "runs" | "fix" | "note";
  status: "suggested" | "on" | "off" | "stale" | "dormant" | "replaced" | "kept_out"; updated_ts: string;
  doc: {
    text: string; check_kind?: string; command?: string; failed?: string; by?: string;
    developers: string[]; evidence: { run_id: string; node_id: string; seq: number; developer: string; ts: string; summary: string }[];
    fails: number; last_ok_ts: string; last_fail_ts?: string; given: number; auto: boolean; reason: string;
    decided_by?: string; decided_ts?: string; vouched_ts?: string; replaced_by?: string;
    sessions?: string[]; evidence_pruned?: number; fail_devs?: Record<string, number>;
  };
}
export interface MemoryCompareSide { sessions: number; bad: number; first_check_failed: number; made_up: number }
export interface MemoryChange {
  id: number; ts: string; version: string; previous: string; ids: number[];
  added: { id: number; text: string; kind: string; why: string }[];
  removed: { id: number; text: string; why: string; replaced_by?: string }[];
  compare: { before: MemoryCompareSide; after: MemoryCompareSide; p: number | null;
             verdict: "worse" | "better" | "same" | "too_few" } | null;
}
export interface MemoryPlace {
  repo: string; label: string;
  /** a folder without a git remote: one machine's, no other developer shares it */
  local?: boolean;
}
export interface MemoryRepo extends MemoryPlace {
  items: MemoryItem[]; preview: string; given_ids: number[]; sessions_given: number;
  version: string; changes: MemoryChange[]; drift: MemoryChange | null; given: boolean;
}

export interface SearchResult {
  q: string;
  steps: { run_id: string; node_id: string; seq: number | null; ts: string; tool: string; what: string }[];
  sessions: { node_id: string; title: string; repo: string; pair: string | null }[];
  skills: { name: string; description: string }[];
  memory: { repo: string; key: string; text: string }[];
}

/** A pair session: someone's coding-agent session others watch live. */
export interface PairInfo {
  token: string; node_id: string; created_by: string; created_ts: string; expires_ts: string;
  outside: boolean; guests: { who: string; org?: string; ts: string; team?: boolean; trusted?: boolean }[];
  invited: string[]; title?: string; agent?: string; developer?: string;
  // the product's own example (a demo seed), not anyone's shared work
  example?: boolean;
  // opened by me (the session's developer), or one I was let into
  yours?: boolean;
}
/** A teammate asking to pair on a developer's session. */
export interface PairRequest {
  id: number; node_id: string; by: string; developer: string; ts: string;
  status: "pending" | "accepted" | "declined"; token?: string | null;
}
export interface PairStep {
  id: number; ts: string; kind: "tool_call" | "tool_result" | "claim" | "task" | "said";
  tool?: string; target?: string; refused?: boolean; reason?: string;
  failed?: boolean; preview?: string; check?: { kind: string; passed: boolean; summary: string } | null;
  text?: string;
  // the run (one turn of the agent) it belongs to
  run?: string;
  // "said": who — the developer's request, or the agent on the way
  role?: "developer" | "assistant";
  // an edit: the text replaced and what replaced it, or a patch
  diff?: { path: string; hunks?: { old: string; new: string }[]; patch?: string };
}
export interface PairNote {
  id: number; by: string; text: string; ts: string; outside: boolean;
  delivered_ts: string | null; delivered_at: string | null;
  // from another session's agent (agent-to-agent): the sender's node, what its
  // taint ledger found in the text, and whether it waits for the developer's OK
  from_node?: string | null; node_id?: string; taint?: string[];
  held?: boolean; dismissed_ts?: string | null;
  /** pictures sent with it, by id (api.pairImage) */
  images?: number[];
}
export type AgentMsgMode = "manual" | "auto";
export interface OperatorKey {
  operator_id: string; email: string; pubkey: string; label: string; created_ts: string;
  revoked_ts: string | null; org?: string;
  endorsement: { payload: Record<string, unknown>; operator: string; sig: string } | null;
}
// an `axor-wrap worker` machine and whose it is (QA-504)
export interface WorkerMachine { machine_id: string; host: string; repo_label: string; email: string; online: boolean }
export interface DeveloperIdentity {
  developer_id: string; email: string; source: string; ts: string; disputed_by: string | null;
}
export interface PairFeed {
  pair: { node_id: string; agent: string; title?: string; created_by: string; created_ts: string; expires_ts: string;
          outside: boolean; guests: string[]; you: "teammate" | "guest"; paused: boolean;
          joined?: string[]; invited?: string[]; yours?: boolean;
          /** guests from outside whose notes reach the agent as a teammate's */
          trusted?: string[];
          stopped: boolean; desired_version: number; level: string;
          // whether the agent has applied the last hold / let-go yet
          confirmed?: boolean };
  steps: PairStep[]; cursor: number; notes: PairNote[];
  /** the id the steps start at, and whether there are earlier ones */
  first?: number; more?: boolean;
  controls?: PairControl[];
}
/** A hold, a let-go or a stop of the session, from the audit trail. */
export interface PairControl { ts: string; kind: "control"; act: string; by: string }

/** A skill shared for the team: the latest upload and the version on. */
export interface TeamSkill {
  name: string; description: string; skill_md: string;
  latest: { version: string; by: string; ts: string; files: string[];
            check: { summary: { danger: number; warn: number; info: number };
                     findings: { severity: string; what: string; where: string; snippet: string }[] } | null };
  live: { version: string; by: string; ts: string } | null;
  // the product's example ("see an example"): never turned on for a team
  example?: boolean;
}

/** A coding-agent setup health check, as axor_eval.setup_health posts it. */
export interface SetupHealthCause {
  family: string; fragment: string; kind: "skill" | "instructions" | "memory"; name: string; words: string;
  with: [number, number]; without: [number, number]; text: string;
}
export interface SetupHealthRow {
  family: string; words: string; now: [number, number]; before: [number, number] | null; worse: boolean;
}
export interface SetupHealthCheck {
  check_id: string; created_ts: string; agent: string; model: string; trials: number;
  setup: { id: string; kind: string; name: string }[];
  verdict: "first_check" | "worse" | "as_before"; rows: SetupHealthRow[];
  traced: string[]; causes: SetupHealthCause[]; example?: boolean;
}

export interface SkillEval {
  eval_id: string;
  created_ts: string;
  example?: boolean;
  /** "unknown": its agent ran on another provider and the catalog has no price for it —
   *  no cost is shown; "catalog": its costs are the catalog's price × its tokens */
  price?: "unknown" | "catalog";
  /** the provider and model it ran on; with price "catalog", where the price was read */
  pricing?: { provider: string; model: string; checked?: string; source?: string };
  agent: string;
  model: string;
  skills: string[];
  arms: { arm: string; skills: string[] }[];
  per_skill: SkillEvalSkill[];
  overall: SkillEvalTask;
  per_task: SkillEvalTask[];
  trials: Record<string, unknown>[];
}

export interface SkillEvalRow {
  eval_id: string;
  created_ts: string;
  agent: string;
  model: string;
  runs: number;
  tasks: number;
  skills: string[];
  verdicts: Record<string, string>;
  example?: boolean;
}

export interface SkillFinding {
  kind: string;
  severity: "danger" | "warn" | "info";
  what: string;
  where: string;
  snippet: string;
  axor: string;
}

export interface SkillReport {
  name: string;
  description: string;
  skill_file: string;
  files: string[];
  allowed_tools: string[];
  commands: string[];
  urls: string[];
  findings: SkillFinding[];
  summary: { danger: number; warn: number; info: number };
}

export interface WrapTool {
  id: string;
  source: string;
  description: string;
  args_schema: Record<string, unknown>;
  framework: string;
  schema_confidence: string;
  guess: WrapGuess;
}

export interface WrapEffect {
  default_class: "READ" | "WRITE" | "EXPORT" | "EXEC";
  driving_args: string[];
  untrusted_fields?: string[];
  sensitive_fields?: string[];
}

export interface WrapManifestsBundle {
  manifests: Record<string, unknown>[];
  governance_yaml: string;
  wrap: Record<string, unknown>;
}

// ── Axor Lab cross-links ─────────────────────────────────────────────────────
// CP → Lab: a run exported as an axor-lab-incident/v1 package, or the honest
// list of reasons it cannot be. Lab → CP: an accepted cp-deploy package.
export type LabPackageResult =
  | { ok: true; pkg: Record<string, unknown> }
  | { ok: false; reasons: string[] };

export interface LabSkippedPin {
  run_id: string;
  trace_id: string;
  reason: string;
}

export type LabDeployResult =
  | {
      ok: true;
      package_id: string;
      pins_created: number;
      pins_replayable: number;
      pins_skipped: LabSkippedPin[];
      policy_stored: boolean;
      already_deployed: boolean;
    }
  | { ok: false; reasons: string[] };

export interface LabDeploySummary {
  package_id: string;
  created_ts: string;
  kernel: string;
  config_hash: string;
  parametric_config_hash: string;
  pins_created: number;
  manifest_count: number;
  source: { bundle_id?: string; condition_id?: string };
}

export interface VaultCredential {
  tool: string;
  endpoint: string;
  version: number;
  revoked: boolean;
  scope_nodes: string[];
  header: string;
  scheme: string;
  // Whether this deployment can read this credential at all.
  sealed: boolean;
}

export interface VaultCredsHealth {
  enrolled: VaultCredential[];
}

export interface VaultEnrollment {
  tool: string;
  endpoint: string;
  secret: string;
  scope_nodes: string[];
  header: string;
  scheme: string;
}

export interface DispenseRow {
  // Row id, for paging further back (`before_id`). Rows come newest first.
  audit_id: number;
  node_id: string;
  tool: string;
  endpoint: string;
  version: number;
  run_id: string | null;
  seq: number | null;
  verdict: string | null;
  signed: boolean;
  principal: string;
  ts: string;
}

// ── agent tree runs (axor-wrap `tree run`) ───────────────────────────────────
export interface TreeStageNode {
  node: string; agent: string; access: string; count?: number;
  runs: { index: number; node_id: string | null; status: string }[];
}
export interface TreeSummary {
  tree_run: string; status: "running" | "paused" | "stopped" | "done" | "failed"; updated_ts: string;
  task: string; nodes: number; agents: number;
  members?: string[];
  agent_families?: string[];
  // its stages, each node's runs in order (a plane from before has none)
  stages?: TreeStageNode[][];
  // running, but it has said nothing for a while (its process died)
  quiet?: boolean;
  // the proxy's demo tree, not the workspace's own
  demo?: boolean;
}
// What the plan lets the plane show and operate for coding agents: the free
// rung keeps one developer and one agent family; sessions and tree runs past
// that are kept but locked, with the reason.
// a production agent past the free plan's one governed node: "governed_node"
export type LockReason = "developer" | "agent_family" | "seat_cap" | "governed_node";
export interface Entitlements {
  tier: string; free: boolean;
  developers: number | null; agent_families: number | null; agent_family: string | null;
  agent_family_chosen?: boolean;
  // a paid plan's seat limit (an admin's), and the seats this month used
  seat_cap?: number | null; seats_used?: number;
  // days this workspace's runs are kept (its plan's, on the hosted plane);
  // null: as long as it keeps them
  retention_days?: number | null;
  locked: Record<string, LockReason[]>;
  locked_trees: Record<string, LockReason[]>;
  // production agents kept and shown but not operated (free plan: one governed node)
  governed_nodes?: number | null;
  locked_nodes?: Record<string, LockReason[]>;
  reasons: Record<LockReason, string>;
}
export interface TreeNodeRun {
  index: number; node_id?: string; status: string; reason?: string;
  verified?: number; unverified?: number;
  /** its agent could not work and its fallback did: "codex was out of quota → reviewed by claude-code" */
  fallback?: string;
  /** status "needs_you": what it asked its person */
  question?: string;
  /** the earlier runs of this step that asked its person, and their answers */
  rounds?: { node_id: string; question: string; answer: string }[];
}
export interface TreeNode {
  agent: string; model: string; count: number; access: string; out: string;
  after: string[]; runs: TreeNodeRun[];
  /** what the person said to change in this node's plan, with continue */
  told?: string;
}
export interface TreeItem {
  ref: string; node: string; kind: "plan" | "finding" | "text"; headline: string;
  file?: string; line?: number | null; verified?: boolean | null;
  untrusted: boolean; excised: boolean;
}
export interface TreeRun {
  tree_run: string; status: "running" | "paused" | "stopped" | "done" | "failed"; updated_ts: string; task: string;
  quiet?: boolean;
  demo?: boolean;
  stages: string[][];
  nodes: Record<string, TreeNode>;
  items: TreeItem[];
  flow: Record<string, { pushed: string[]; pointers: string[]; withheld: string[]; tokens: number }>;
  excised: string[];
}

export interface IdentityMe {
  user: {
    user_id: string; email: string;
    // absent from an identity service older than e-mail verification
    email_verified?: boolean; has_password?: boolean; providers?: string[];
  };
  active_org: string;
  role: string;
  memberships: { org_id: string; role: string; name: string; tier: string }[];
}

// ── MCP tool pinning (routers/mcp_api) ──────────────────────────────────────
export type McpStatus = "approved" | "pending" | "approved_elsewhere" | "rejected";
export interface McpServerRow {
  node_id: string; server: string; endpoint: string; seen_hash: string;
  approved_endpoint: string | null; approved_hash: string | null; updated_ts: string;
  status: McpStatus; tools: number; changes: number; decided_by: string; decided_ts: string | null;
}
export type McpToolDef = Record<string, unknown>;
export interface McpSnapshot {
  endpoint: string; server_hash: string; tools: Record<string, McpToolDef>; status: string;
}
export interface McpChange { tool: string; change: "added" | "removed" | "changed"; fields?: string[] }
export interface McpDrift extends Omit<McpServerRow, "changes" | "tools"> {
  approved: McpSnapshot | null; seen: McpSnapshot | null; endpoint_changed: boolean; changes: McpChange[];
}

export interface Machine {
  machine_id: string; host: string; repo_label: string; agents: string[];
  last_seen: string; online: boolean; yours: boolean;
  /** a team runner (Settings → runners): the team's, not a person's */
  team?: boolean;
  /** whether you may queue work on it: yours, or a team runner the workspace lets you use */
  usable?: boolean;
  /** the kinds of job its worker runs; null: it never said (an older axor-wrap) */
  jobs?: string[] | null;
  /** the repositories its `axor-wrap daemon` knows, and their skills (yours, or a team runner you may use) */
  repos?: MachineRepo[];
  /** its system: "windows", "linux", "darwin"; null: it never said */
  platform?: string | null;
  /** what it offers beyond jobs ("remote_sessions", "tree_worktrees": a tree's attempts each in
   *  a worktree of its own); null: it never said (sessions, then) */
  capabilities?: string[] | null;
  /** its agent accounts, as its heartbeat says them (yours only) */
  accounts?: MachineAccount[];
  /** what you set for them in Settings → machines (yours only) */
  account_settings?: MachineAccountSettings;
  /** whose it is, a colleague's; "": not known */
  who?: string;
  /** the providers its axor-wrap can start Claude Code on (its preset table) */
  providers?: ProviderPreset[];
  /** the public key a secret for it is sealed to (P-256, base64url); null: it reported none */
  seal_key?: string | null;
  /** sessions running there at its last heartbeat; null: it never said */
  running?: number | null;
  /** when its owner was pushed that it went quiet; null once it sent a heartbeat again */
  quiet_ts?: string | null;
  /** when it came back after going quiet */
  back_ts?: string | null;
  /** the person's own tools there, as its last heartbeat that said them gave; null: it never
   *  said (yours, or a team runner you may use) */
  tools?: OutsideTool[] | null;
}
/** What holds where an agent of a tool runs, the strongest first (docs/outside-tools-v0.1.md §7). */
export type ToolLevel = "per_call" | "per_call_in_box" | "contained" | "result" | "none";
/** A tool axor has an adapter for; a command engine has a name of its own. */
export type KnownTool = "orca" | "bb" | "t3code" | "paseo" | "vibekanban" | "symphony" | "gastown"
  | "claudesquad" | "gnomish" | "legion";
/** One of the person's own tools on a computer, as its heartbeat says it. */
export interface OutsideTool {
  name: KnownTool | string;
  /** "command": an engine the factory settings name (engines.<name>.command) */
  kind: "tool" | "command";
  version: string;
  /** that version is one the adapter was tested with */
  tested: boolean;
  level: ToolLevel;
  /** when it was last checked (seconds); null: never */
  checked_ts: number | null;
  /** what of axor is connected to it */
  connected: ("entry" | "guard" | "engine")[];
  /** what the computer says of it ("BB_CLAUDE_CODE_EXECUTABLE points past the shim") */
  note?: string;
}
/** A tool on the Tools page: what the repositories' factories there ask of it, and its last check. */
export interface ToolRow extends OutsideTool {
  /** the command that connects it, typed there; "" for a command engine */
  connect: string;
  /** the repositories there whose factory uses it, and the level each asks for */
  wanted: { repo: string; path: string; level: ToolLevel }[];
  /** it holds less than one of them asks */
  low: boolean;
  last_check: ToolCheck | null;
  /** the last Add or Remove of it from here (tool_connect / tool_disconnect); null: none */
  last_change?: ToolChange | null;
}
/** One step of adding or removing a tool, as the computer says it. */
export interface ToolStep { what: string; done: boolean }
/** Orca asks its person to trust the axor plugin: answered by Add again with `approve`. */
export interface ToolAsk { kind: "orca_approve"; fingerprint: string; plugin: string }
export interface ToolChange {
  job_id: string; kind: "tool_connect" | "tool_disconnect"; state: MachineJob["state"]; ts: string;
  /** the level it left; null until it is done */
  level: ToolLevel | null;
  /** its steps so far, one short line each (while it runs: from the job's notes) */
  steps: ToolStep[];
  /** running: the step it is on */
  current?: string;
  /** done: present when Orca asks to trust the plugin */
  ask?: ToolAsk;
  why: string;
}
export interface ToolCheck {
  job_id: string; state: MachineJob["state"]; ts: string;
  /** what it measured; null until it is done */
  level: ToolLevel | null;
  why: string;
}
/** GET /v1/tools: each computer you may queue work on, and its tools. */
export interface ToolsView {
  machines: { machine_id: string; host: string; online: boolean; last_seen: string; team: boolean;
              /** it runs "Check again" (tool_check jobs) */
              checks: boolean;
              /** Add and Remove from here (tool_connect and tool_disconnect jobs): your own computer, one that runs them */
              connects?: boolean;
              /** the agents there whose guard goes in with Orca, bb, T3 Code and the like */
              agents?: ("claude-code" | "codex")[];
              /** its system as it says it ("linux", "darwin", "windows"); null: not said */
              platform?: string | null;
              tools: ToolRow[] }[];
  known: KnownTool[];
  levels: ToolLevel[];
}
/** A tool_check job: one of the machine's tools checked again, through one agent. */
export interface ToolCheckSpec { tool: string; runtime?: "claude-code" | "codex" }
/** A tool_connect job (axor-wrap tools connect on that computer): runtimes for Orca, bb, T3 Code,
 *  Paseo, Vibe Kanban, Symphony (codex only), Gas Town and Claude Squad;
 *  image and write for Gnomish; approve (the fingerprint Orca showed) for Orca; read_words for Legion. */
export interface ToolConnectSpec {
  tool: KnownTool;
  runtimes?: ("claude-code" | "codex")[];
  image?: string;
  write?: boolean;
  approve?: string;
  read_words?: true;
}
/** A tool_disconnect job (axor-wrap tools disconnect). */
export interface ToolDisconnectSpec { tool: KnownTool }
/** What a done tool_connect or tool_disconnect says (MachineJob.progress.result). */
export interface ToolChangeResult { level?: ToolLevel; steps?: ToolStep[]; ask?: ToolAsk; why?: string }
/** a team runner (Settings → runners): its key, and the machine that reports with it */
export interface Runner {
  key_id: string; created_ts: string;
  machines: { machine_id: string; host: string; platform: string | null; last_seen: string; online: boolean;
              /** who is on call for it; empty: the workspace's admins */
              responders: string[];
              /** the public key its secrets are sealed to (P-256, base64url); null: it reported none */
              seal_key?: string | null;
              /** that key as people compare it with what the runner prints: "3f2a 9c01 …" */
              seal_key_fingerprint?: string | null;
              /** a different key the runner reported later: not used until an admin accepts it */
              pending_seal_key?: { key: string; fingerprint: string; ts: string | null } | null;
              /** its secrets by name: when set and by whom; stale: sealed to a key it no longer has.
               *  Never the value. */
              secrets?: Record<string, RunnerSecret>;
              /** the repositories it reports that have a GitHub remote: what "Connect a repository" offers */
              repos?: { path: string; repo: string }[];
              /** the GitHub repositories connected to it (runner plan B1) — never their secret */
              github?: GitHubHook[] }[];
}
export interface RunnerSecret { ts: string | null; by: string | null; stale: boolean }
/** A GitHub repository connected to a team runner: GitHub signs each delivery to its URL. */
export interface GitHubHook {
  hook_id: string; repo: string; path: string;
  /** where GitHub sends deliveries; `url` is absolute when the plane knows its public address */
  url_path: string; url: string | null;
  by: string; created_ts: string; rotated_ts: string | null;
  /** the last signed delivery, and its event */
  last_ts: string | null; last_event: string | null;
}
export interface MachineRepo { path: string; label: string; skills: string[];
  /** commands that can test it there, the best first (axor-wrap's agents/repo_checks) */
  checks?: { run: string; note: string }[];
  /** its labelled issues are led to pull requests there; where each is: the factory's board */
  factory?: { repo: string; check: string; error: string; settings: Partial<FactorySettings> };
  /** the other computers its swarms may give pieces of this repository to; online null: asked directly, not known here */
  neighbours?: { name: string; operator: string; agents: number; runs: string[]; online: boolean | null }[];
  /** whose swarms this computer does pieces of it for */
  pieces_for?: string[] }
/** Adding a colleague's computer, or ending it: each step is a yes on one of the two (axor-wrap's neighbours). */
export interface NeighbourAsk {
  id: string; state: "asked" | "offered" | "answered" | "again" | "joined" | "ending";
  /** from: you asked for theirs; to: yours is asked for */
  side: "from" | "to"; who: string; repo: string; machine_id: string; host: string; asker_machine: string; asker_host: string;
  name: string; why: string; at: number;
}
/** The way an issue is worked on; auto: an agent reads it and the code, and decides. */
export type FactoryWay = "single" | "tree" | "swarm";
export type FactoryMode = "auto" | FactoryWay;
/** What the owner of a repository chooses of its factory (axor-wrap's agents/factory_settings). */
export interface FactorySettings {
  label: string; who: string[]; mode: FactoryMode; ways: FactoryWay[]; agents: number;
  agent: { runtime: string; model: string };
  /** more of them for the lead of a swarm to choose from, each with another runtime */
  others?: { runtime: string; model: string }[];
  reviewer: { runtime: string; model: string }; planner: { model: string };
  approve: "never" | "big" | "always"; base: string; draft: boolean; ci: boolean; comments: boolean;
  checkpoints: "ask" | "look" | "off"; at_once: number; rounds: number; tokens_issue: number; tokens_day: number;
  hours: { from: number; to: number; days: number[] } | null; notes: string;
  /** who may hand work to it from their own tools; absent: nobody */
  outside?: FactoryOutside;
  /** the tools it may hand work to; absent: none */
  engines?: FactoryEngines;
}
/** Where work from outside is taken from, and how (docs/outside-tools-v0.1.md §4). */
export type OutsideFrom = "orca" | "bb" | "t3code" | "paseo" | "vibekanban" | "symphony" | "gastown"
  | "claudesquad" | "gnomish" | "cli" | "mcp" | "acp";
export type OutsideWay = FactoryWay | "engine";
export type OutsideGo = "never" | "big" | "always";
export interface FactoryOutside {
  from: OutsideFrom[];
  /** the ways they may ask for; auto is taken when every way it may choose is here */
  ways: OutsideWay[];
  /** when a person's go is needed before work begins */
  go: Record<OutsideWay, OutsideGo>;
  /** items from outside worked on at once, inside the factory's at_once */
  at_once: number;
  /** a ceiling per item; 0: the factory's tokens_issue */
  tokens_item: number;
  deliver: ("branch" | "pr" | "into")[];
  /** work guarded less than this is refused before it starts */
  level: Exclude<ToolLevel, "none">;
}
/** The tools a lead may hand a piece to, or that may do a whole issue (§11). */
export interface FactoryEngines {
  gnomish?: { on: boolean };
  legion?: { on: boolean; harness: "pi" | "codex" | "claude-code"; model: string; inference: string; dataset: string };
  /** a command engine: `engines.<name>.command`, run in the worktree */
  [name: string]: { on: boolean; command?: string; harness?: string; model?: string; inference?: string; dataset?: string } | undefined;
}
/** waiting: work from outside that waits for a person's go */
export type FactoryStage = "deciding" | "plan" | "working" | "asks" | "stuck" | "pr" | "waiting";
/** Where an item of the board came from, and what it holds (work from your own tools). */
export interface FactoryFromOutside {
  /** "work": from your own tools, named by `item`; absent or "github": an issue */
  source?: "github" | "work";
  /** its id (w-…), in place of an issue number */
  item?: string;
  /** the tool that handed it over: orca, bb, t3code, paseo, vibekanban, symphony, gastown,
   *  claudesquad, gnomish, cli, mcp, acp */
  from?: string;
  /** what held where it ran */
  level?: ToolLevel;
  /** its text is outside text until a person gives the go */
  outside?: boolean;
  deliver?: "branch" | "pr" | "into";
  branch?: string;
  /** what it asks: a go, a question, to let a change through */
  asks?: { id: string; kind: "go" | "question" | "allow"; text: string; by: string }[];
}
export interface FactoryEvent { at: number; what: string; why: string }
export interface FactoryIssue extends FactoryFromOutside {
  /** 0 for work from your own tools: it is named by `item` */
  issue: number; title: string; way: FactoryMode; round: number; program: string; pr: string; tokens: number; at: number;
  /** how many times work came back to its agent */
  back: number; did?: FactoryDid; stage: FactoryStage; why: string; ci: "" | "running" | "red" | "green"; log: FactoryEvent[];
  gates: { part: string; gates: string[]; said: { gate: string; verdict: string; saw: string; at: number }[] }[];
  /** pieces its agents have in hand now */
  agents?: number;
  /** who a lead started, and what each may use and took (axor-wrap's agents/lead_run) */
  tree?: FactoryNode[];
  composition?: ComposedView | null;
}
export interface FactoryNode {
  id: string; parent: string; kind: "root" | "parent" | "leaf" | "neighbour"; name: string; does: string; paths: string[];
  /** said: it only read, and told its lead what it found */
  state: "running" | "checking" | "merged" | "refused" | "failed" | "stopped" | "empty" | "asks" | "said";
  /** itself, and on a colleague's computer those set aside for it to start there */
  agents: number; tokens: number; used: number; at: number; ended: number; why: string;
  runs?: string; lane?: string;
  /** "self" is the computer the lead runs on */
  host?: string;
  /** an engine leaf: the tool doing its piece (gnomish, legion, a command) */
  engine?: string;
  /** what held where it ran */
  level?: ToolLevel;
  /** false: the engine reports no tokens; its minutes and starts are counted */
  counted?: boolean;
  /** "api": paid by an API key, not the subscription (Legion) */
  paid?: "api" | "subscription";
}
/** One lane of a swarm that an agent leads, as it is in force. */
export interface ComposedLane {
  name: string; template: string; runs: string; model: string; cap: number; tokens: number; hosts: string[]; paths: string[];
  /** the lanes its agents may start others in */
  into: string[]; reads: boolean; held: boolean; live?: number; used?: number;
  /** as signed, in %: of the agents at once and of the tokens; and how many it has at least */
  share?: number; part?: number; min?: number;
}
export interface ComposedView {
  agents: number; spawns_total: number; run_tokens: number; lanes: ComposedLane[];
  live?: number; starts?: number; used?: number;
  /** what its lead asked for last, and what the lanes said to it */
  decided?: { at: number; kind: string; lane: string; who: string; host: string; why: string }[];
}
export interface FactoryPast extends FactoryFromOutside {
  issue: number; title: string; way: FactoryMode; round: number; pr: string; tokens: number; at: number; ended: number; back: number;
  result: "merged" | "closed" | "dropped"; did?: FactoryDid;
}
/** What an issue took, to compare the ways to work by (axor-wrap's agents/factory `_did`); seconds and counts. */
export interface FactoryDid {
  /** who chose the way */
  chosen?: "you" | "planner";
  rounds?: number;
  /** agents that were given work, reviewers not counted */
  agents?: number;
  /** times a person was asked */
  asked?: number;
  /** rounds after its pull request was there */
  fixes?: number;
  /** seconds its agents worked: neither a person's time nor the computer's sleep */
  worked?: number;
  to_pr?: number; tokens_pr?: number;
  /** its pull request ended with commits that are not axor's */
  theirs?: boolean;
}
export interface FactoryBoard {
  id: string; repo: string; check: string; settings: Partial<FactorySettings>; off: boolean; error: string;
  /** why no new work begins now */
  held: string; today: number; days: Record<string, number>; issues: FactoryIssue[]; past: FactoryPast[];
  /** what misled agents here (axor-sentinel's rule P5) */
  sources: { id: string; level: "WATCH" | "FLAGGED"; why: string }[];
  paused: boolean; asked: { issue?: number; item?: string; act: string; node?: string }[]; ago: number; quiet: boolean;
}
/** one Claude Code config folder or Codex home: "claude-code:.claude-work" */
/** One provider Claude Code can run on (axor-wrap's axor_wrap.remote.providers): DeepSeek, Kimi, … */
export type ProviderSlot = "model" | "opus" | "sonnet" | "haiku" | "fast";
export interface ProviderPreset {
  id: string; name: string; region: "global" | "cn" | "local";
  auth: "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_API_KEY";
  /** where its Anthropic-compatible API is (a plan or region each); none: a custom one's own address */
  endpoints: { id: string; label: string; base_url: string; models?: Partial<Record<ProviderSlot, string>>;
    /** its OpenAI-compatible address: an account on it starts Qwen Code too */
    openai_base_url?: string }[];
  /** default model per slot */
  models: Partial<Record<ProviderSlot, string>>;
  /** its model ids, when the provider lists none */
  known: string[];
  docs: string;
  /** false: no key (a local server) */
  key: boolean;
  /** its setup could not be read on the vendor's own page */
  unverified: boolean;
  /** the machine asks the provider for its models */
  lists_models: boolean;
}
export interface MachineAccount {
  id: string; agent: RemoteAgent; name: string;
  /** a provider account: every agent it starts (Claude Code; Qwen Code too where its
   *  endpoint speaks OpenAI's API) */
  agents?: RemoteAgent[];
  /** the agent's own folder (~/.claude, ~/.codex, ~/.qwen): a session of it needs no override */
  standard: boolean;
  /** the skills in the account's own skills folder ($CLAUDE_CONFIG_DIR/skills, $CODEX_HOME/skills):
   *  every repository's sessions of that account get them */
  skills?: string[];
  /** a provider account (held by the plane, its key sealed to the machine): which provider */
  provider?: { id: string; name: string; region: string; endpoint: string; base_url: string };
  /** the models its sessions start with, by slot */
  models?: Partial<Record<ProviderSlot, string>>;
  /** listing: waiting for the machine to fetch its models; ready: usable */
  state?: "listing" | "ready";
  /** the model ids the machine fetched (or the preset's), to pick from */
  available?: string[];
  source?: "provider" | "preset" | "";
  error?: string;
  /** the team's policy turned its provider off: why, in words — no session starts on it */
  refused?: string;
}
export interface MachineAccountSettings {
  accounts?: Record<string, { name?: string; color?: string }>;
  /** per agent, the account a new session starts with when no folder says otherwise */
  defaults?: Partial<Record<RemoteAgent, string>>;
  /** a folder (and its subfolders) that starts its sessions with that account */
  folders?: { path: string; account: string }[];
}

export interface SkillEvalSpec {
  skills: string[]; agent: string; trials: number;
  /** passed to the agent as --model (Claude Code) or -m (Codex); none: the agent's default */
  model?: string;
  /** one of the machine's reported repository paths; none: the one it was connected in */
  repo?: string;
  tasks: { name?: string; prompt: string; check: string }[];
}

/** an axor.tree.yaml as data: what axor-wrap's parse_tree takes */
export interface TreeNodeSpec {
  agent: RemoteAgent; model?: string; count?: number; access?: "read" | "write";
  out?: "text" | "plan" | "findings"; after?: string[]; shard?: string; prompt?: string;
  /** the other agent, when this one cannot work at all (quota, rate limit, login, not installed) */
  fallback?: RemoteAgent; fallback_model?: string;
  /** ...or Claude Code on another of the machine's accounts — a provider's (DeepSeek, Kimi, …) */
  fallback_account?: string;
  /** the machine's account the step runs on (none: the agent's default; a machine with step_accounts) */
  account?: string;
}
export interface TreeRunSpec {
  task: string; nodes: Record<string, TreeNodeSpec>;
  /** one of the machine's reported repository paths; none: the one it was connected in */
  repo?: string;
  /** a folder the laptop makes (under its projects folder) and runs in, by name */
  new_folder?: string;
  /** the plan node after which the tree waits for continue or stop */
  pause_after?: string;
  /** the owner's test command, run in each side-by-side attempt's worktree: one that fails is never kept */
  check?: string;
  /** queued: a recipe's id, or "auto"; as the plane keeps it: its name (and why auto picked it) */
  recipe?: string | { id: string; name: string; why?: string };
}

/** a tree by name, in New tree run: built in, or saved by the workspace */
export interface TreeRecipe {
  id: string; name: string; about: string; nodes: Record<string, TreeNodeSpec>;
  builtin: boolean; mixed: boolean; by?: string;
}
export interface TreeRecipes { recipes: TreeRecipe[]; default: string; mixed_ok: boolean }
/** a recipe_draft job's result: a recipe the laptop's agent drafted from words */
export interface RecipeDraft { name: string; about: string; nodes: Record<string, TreeNodeSpec>; agent: string }

/** a context health check: in one of the machine's repositories (none: its worker's own) */
export interface SetupHealthSpec { agent: "claude-code" | "codex"; trials: number; repo?: string }

/** a skill of one of the machine's repositories, as it reported them */
export type SkillJobKind = "skill_check" | "skill_try" | "skill_share";
export interface SkillJobSpec { repo: string; skill: string; agent?: RemoteAgent }
/** what a finished skill job found, as axor-wrap sends it: a check's report;
 *  a try's run; a share's version */
export type SkillJobResult = Partial<SkillReport> & {
  node_id?: string; returncode?: number; answer?: string; check?: SkillReport;
  name?: string; version?: number | string; live_version?: number | string | null;
};

/** a side-by-side write run of a tree, in a git worktree and on a branch of its own */
export interface TreeAttempt {
  node: string; run: number; branch: string;
  stat_total: { files: number; added: number; removed: number };
  /** the tree's check in its worktree: passed or not, and the last of its output; null: no check */
  check: { ok: boolean; tail: string } | null;
  /** the attempt merged into the tree's branch */
  chosen: boolean;
}
/** what a finished tree changed, as axor-wrap sends it: its branch from base to head,
 *  the files, the diff (left out of the job list: GET the job for it), its attempts */
export interface TreeJobResult {
  branch: string; base: string; head: string;
  stat: { path: string; added: number; removed: number }[];
  diff?: string; attempts: TreeAttempt[]; notes: string[];
}

/** What a tree run's owner wrote to it as it worked. */
export interface JobMessage { id: string; text: string; ts: string }
export interface MachineJob {
  job_id: string; machine_id: string; created_by: string; kind: string; spec: SkillEvalSpec;
  state: "queued" | "running" | "done" | "failed" | "cancelled" | "lost";
  cancel_requested: boolean; lease_until: string | null;
  progress: { done?: number; total?: number; solved?: number; current?: string; tree_run?: string;
              /** a skill job's SkillJobResult; a tree's TreeJobResult */
              result?: SkillJobResult;
              /** a tree waiting for continue or stop after this node, and the plan it made —
               *  or on this node's question to its person; `wait`: this wait's own id */
              waiting?: string; plan?: string; question?: string; wait?: string;
              /** lines about the run: "review: codex was out of quota → reviewed by claude-code" */
              notes?: string[];
              /** the owner's messages (JobMessage ids) the tree has taken in */
              heard?: string[];
              /** adding or removing a tool: its steps so far */
              steps?: ToolStep[] };
  eval_id: string | null; error: string; created_ts: string; updated_ts: string;
  /** one job read alone (GET /v1/machine-jobs/{id}): what its owner wrote to it */
  said?: JobMessage[];
}

// ── remote sessions (docs/remote-sessions-protocol-v0.1.md) ─────────────────
export type RemoteAgent = "claude-code" | "codex" | "qwen-code";
/** done: the turn ended and nothing was asked; asks / permission: the agent asks its person. */
export type RemoteStatus = "working" | "done" | "asks" | "permission" | "ended" | "unknown";

export interface RemoteSession {
  id: string;                    // agent + ":" + the agent's session_id
  agent: RemoteAgent;
  session_id: string;
  cwd: string;
  title: string;                 // basename of cwd
  /** cwd is the machine's home folder (or a drive's root): no folder for New session */
  home_folder?: boolean;
  profile: string | null;        // null: the profile was not recognised
  profile_color: string | null;
  /** the machine's account it runs under (Machine.accounts), null when none matched */
  account?: string | null;
  /** another provider it really talks to ("DeepSeek"), "" for Anthropic's own */
  provider?: string;
  /** the model its transcript names (or its environment asked for) */
  model?: string;
  /** Claude Code's effort: the last /effort the session took, else its settings' */
  effort?: string;
  /** the provider it talks to ("deepseek", "anthropic", "custom") and that
   *  provider's region — its data-residency label; "" unknown */
  provider_id?: string;
  region?: Region | "";
  status: RemoteStatus;
  last_tool: string;
  terminal: string;              // what it can be driven through, "" if nothing
  controllable: boolean;
  /** why it cannot be typed into, when the laptop knows: "wsl_interop" — WSL
   *  cannot reach Windows to drive WezTerm (axor-wrap 0.5.18); "" or absent otherwise */
  unreachable?: string;
  /** its terminal did not answer, yet its agent still runs there: not one to resume */
  runs_there?: boolean;
  /** it ended and its terminal went on in this session right after (Claude
   *  Code's /clear): its chat is that one's (axor-wrap 0.5.115) */
  next?: string;
  /** what it is about: its pane's title (Claude Code's topic), else its summary or first prompt */
  topic?: string;
  started?: string;
  updated: string;
  /** when it last finished a task (a turn of work that ended), "" or absent: never */
  finished?: string;
  /** the id of the dialog its pane shows now (a `prompt` frame), "" for none; sealed machines only */
  prompt?: string;
  /** which of the person's own tools started it (orca, bb, t3code, paseo, vibekanban, symphony,
   *  gastown, claudesquad, gnomish, legion), "" or absent: none */
  launcher?: string;
}

/** One choice of a dialog: `key` is what the laptop types for it; `text`: it
 *  leads to typing (what to do instead, an answer of one's own); `checked`: a
 *  question of many choices, ticked or not; `more`: its description */
export interface RemotePromptOption { key: string; label: string; more?: string; text?: boolean; checked?: boolean }

/** What a session's pane asks its person now (axor-wrap host: a permission menu,
 *  a question, a plan to approve), read off its screen and said as the hooks saw it */
export interface RemotePrompt {
  session: string; id: string; kind: "permission" | "question" | "plan";
  title: string; detail: string; tool?: string; options: RemotePromptOption[]; multi?: boolean;
  /** a question of many choices with a Submit row: `choice: "submit"` sends the ticks */
  submit?: boolean;
}

export interface RemoteEvent {
  id: string;
  role: "user" | "assistant" | "tool" | "tool_result";
  text: string;
  tool: string;
  is_error: boolean;
  ts: string;
  /** a picture pasted into the agent: its kind and size; the phone asks for it (`image`) */
  image?: { type: string; size: number };
  /** on a team runner: whose message it is (their e-mail) */
  by?: string;
}

export interface RemoteHost {
  machine_id: string; host: string; online: boolean; last_seen: string; sessions: RemoteSession[];
  /** what a new session can open in on that machine (wezterm, tmux, ghostty, …) */
  terminals?: string[];
  /** where its person started agents, the last used first: what New session offers */
  folders?: string[];
  /** the machine encrypts its frames per paired device (E2E v0.1) */
  sealed?: boolean;
  /** the devices paired with it, as the machine last reported them */
  devices?: RemoteDevice[];
  /** per session: its `finished` when its owner last saw it, on any device */
  seen?: Record<string, string>;
  /** a team runner this person may use: its devices are the plane's to name, nothing is
   *  paired — `host_pub` is its key (the one Settings → runners shows) */
  runner?: boolean;
  host_pub?: string | null;
}

// ── remote sessions E2E (docs/remote-sessions-e2e-v0.1.md) ──────────────────
export type RemoteRights = "view" | "control";

export interface RemoteDevice {
  id: string; label: string; rights: RemoteRights; allow_spawn: boolean; kind?: string;
}

/** host → device, in the feed (only those `to` this device) */
export interface RemoteSealedUp { type: "sealed"; to: string; n: number; nonce: string; ct: string }
/** device → host, through POST …/send */
export interface RemoteSealedDown { type: "sealed"; from: string; n: number; nonce: string; ct: string }

/** commands that exist only inside sealed frames */
export type RemoteSealedOnlyCommand =
  | { type: "sync" }
  /** the folder's earlier sessions of the agent, from its own history on the laptop
   *  (start rights): answered with a `folder_sessions` frame */
  | { type: "folder_sessions"; agent: RemoteAgent; folder: string; account?: string | null }
  /** resume one of them by its agent's session id (start rights): the laptop makes its
   *  record, so its row shows up live */
  | { type: "resume"; agent: RemoteAgent; session_id: string; folder: string; account?: string | null }
  /** `after`: the cursor of the chat this device has cached; the machine
   *  answers what came after it (or the newest events, with reset) */
  | { type: "history"; session: string; after?: string }
  /** lower a paired device's rights ("none": remove it); the laptop never raises them */
  | { type: "rights"; device: string; rights: RemoteRights | "none"; allow_spawn: boolean }
  /** the session's changes (view rights): answered with a `changes` frame */
  | { type: "changes"; session: string }
  /** control rights: `git add` the paths (or everything), commit; answered with an `act` frame.
   *  `repo` (on every git act): one of the answer's `repos` by its `top`; none, the session's folder */
  | { type: "commit"; session: string; message: string; paths?: string[]; repo?: string }
  /** control rights: push the branch (never forced), `gh pr create`; answered with an `act` frame */
  | { type: "pr"; session: string; title?: string; body?: string; repo?: string }
  /** control rights: `git config --global user.name / user.email` on the laptop */
  | { type: "git_identity"; session: string; name: string; email: string; repo?: string }
  /** control rights: `git switch -c name` */
  | { type: "branch"; session: string; name: string; repo?: string }
  /** control rights: `git pull --rebase` (a conflict is undone and said) */
  | { type: "pull"; session: string; repo?: string }
  /** control rights: pick option `choice` of the dialog `prompt_id`, then type `text`
   *  (an option that leads to typing); refused when the pane shows another dialog */
  | { type: "answer"; session: string; prompt_id: string; choice: string; text?: string }
  /** a picture of the chat, a piece at a time: one pasted into the agent (`event`), or
   *  a file sent with a message (`path`, under the laptop's uploads) — axor-wrap 0.5.30 */
  | { type: "image"; session: string; event?: string; path?: string; offset: number }
  /** control rights: a file of the session's folder the chat names, to keep on the
   *  phone, a piece at a time like a picture — axor-wrap 0.5.52 */
  | { type: "file"; session: string; path: string; offset: number }
  /** control rights: one piece of a file attached to a message, `data` base64 of the bytes
   *  from `offset`; pieces go one at a time, each answered by a `result` before the next */
  | { type: "upload"; session: string; upload: string; name: string; size: number; offset: number;
      data: string }
  /** control rights: let through, once, the call this session was refused and asked
   *  about — the laptop's sidecar checks tool, hash and the command shown against its
   *  own ask; no operator key: the laptop trusts the device it paired */
  | { type: "allow_once"; session: string; ask: number; tool: string; args_hash: string; detail: string }
  /** control rights: approve an MCP server's tools as the laptop's gate sees
   *  them now (`hash` its server hash; a newer change is refused) */
  | { type: "mcp_approve"; server: string; hash: string }
  /** start rights: a swarm's signing request, shown in the laptop's own words
   *  (answered with `lines` and their `digest`); signed with the laptop's keys
   *  only when `sign` names that digest (`decline`: closed unsigned) */
  | ({ type: "sign_show"; swarm: string; request: string } & SignHow)
  | ({ type: "sign"; swarm: string; request: string; digest: string; decline?: boolean } & SignHow)
  /** control rights: the team's policy as it stands, taken by this laptop as
   *  if an operator signed it (`payload`: GET /v1/coding/policy/document's) */
  | { type: "policy_approve"; payload: Record<string, unknown> }
  /** control rights: pause / resume / stop the session's agent on the laptop
   *  (`ask`: paused from that ask's card) */
  | { type: "hold"; session: string; state: "paused" | "running" | "stopped"; ask?: number }
  /** control rights: a calls limit, `more` calls from now; null removes it */
  | { type: "cap"; session: string; more: number | null };

/** a file in a session's changes; `diff` is "" when `cut` (past the answer's 300 KB) */
export interface RemoteChangedFile {
  path: string; old_path?: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  added: number; removed: number; binary: boolean; diff: string; cut?: boolean;
}

/** one repository's changes: `base` is what the diff is against (the default
 *  branch's merge base, or "HEAD": the work not committed) */
export interface RemoteRepoChanges {
  repo?: boolean; message?: string; branch?: string; base?: string;
  /** its folder on the laptop and that folder's name (a laptop older than 0.5.36: none) */
  top?: string; name?: string;
  files?: RemoteChangedFile[]; truncated?: boolean; note?: string;
  /** the header: commits ahead of / behind `upstream` (its upstream, else the default
   *  branch it left; null with nothing to count against), and the last commit */
  ahead?: number | null; behind?: number | null; upstream?: string | null;
  last_commit?: { sha: string; subject: string } | null;
}

/** the answer to `changes`: its own fields are the session's folder's repository
 *  (`repo` false says why in `message`); `repos` that one first, then every other
 *  repository the session's agent worked in with changes or commits of its own */
export interface RemoteChangesFrame extends RemoteRepoChanges {
  type: "changes"; session: string; id?: string; ok: boolean; error?: string | null;
  repos?: RemoteRepoChanges[];
  /** why another repository the session worked in is not among `repos` (git was slow, …) */
  others_note?: string;
}

/** why a git act was refused, for the way out the phone offers */
export type RemoteGitCode = "no_identity" | "behind" | "conflict" | "dirty" | "gh_auth" | "no_gh"
  | "detached" | "default_branch" | "nothing" | "exists";

/** the answer to `commit` / `pr` / `git_identity` / `branch` / `pull`: `text` is the
 *  sentence (done or refused); refused, `code` says which and `copy` is a command
 *  to run on the laptop */
export interface RemoteActFrame {
  type: "act"; act: "commit" | "pr" | "git_identity" | "branch" | "pull"; session: string;
  id?: string; ok: boolean; text: string;
  sha?: string; url?: string; branch?: string; code?: RemoteGitCode; copy?: string;
}

/** one of a folder's earlier sessions, as the agent's own history has it */
export interface RemoteFolderSession {
  /** the agent's own session id */
  session_id: string;
  title: string;
  /** last activity (ISO) */
  updated: string;
  /** prompts the person typed; `turns_more`: a big file, counted at its head and tail only */
  turns: number; turns_more?: boolean;
  model: string;
  /** its agent runs now: not resumed; `session` is its row's id when the machine lists it */
  running: boolean; session: string | null;
}

/** the answer to `folder_sessions`, newest first (at most 30) */
export interface RemoteFolderSessionsFrame {
  type: "folder_sessions"; id?: string; agent: RemoteAgent; folder: string;
  ok: boolean; error: string | null; sessions: RemoteFolderSession[];
}

/** what goes inside a sealed `d2h` frame */
/** What the owner of a computer gives a colleague's swarms of it. */
export type SignHow = { agents?: number; runtimes?: string[]; model?: string };
export type RemoteInnerCommand = RemoteCommand | RemoteSealedOnlyCommand;

export interface RemotePairRequest { device_id: string; device_pub: string; label: string; proof: string }

export type RemotePairingStatus = "pending" | "approved" | "rejected" | "expired";

export interface RemotePairing { status: RemotePairingStatus; machine_id: string; device_id: string }

export type RemoteFrame =
  | { type: "sessions"; sessions: RemoteSession[]; terminals?: string[]; folders?: string[] }
  /** `cursor`: where the machine's read of the transcript stopped, opaque,
   *  for the next `history` to ask what came after it; `id`: in the answer
   *  to a sealed `history`, that command's id */
  | { type: "chat"; session: string; events: RemoteEvent[]; reset?: boolean; cursor?: string | null; id?: string }
  | { type: "screen"; session: string; text: string }
  /** `id`: inside a sealed frame, the id of the sealed command it answers
   *  (`ref` is the clear envelope's seq, which the plane could change) */
  | { type: "result"; ref: number; ok: boolean; error: string | null; id?: string;
      /** a message with files: the text the laptop typed, paths and all */
      typed?: string;
      /** an `image` command's answer: its piece from `offset`, base64 */
      image?: { type: string; size: number; data: string };
      /** a `file` command's answer: its piece from `offset`, base64 */
      file?: { name: string; type: string; size: number; data: string };
      /** a `sign_show` answer: what the laptop signs, and the digest a `sign` names */
      lines?: string[]; digest?: string;
      /** a `sign` answer: signed (false: declined), and what to know now */
      signed?: boolean; said?: string }
  | RemoteChangesFrame
  | RemoteActFrame
  | RemoteFolderSessionsFrame
  | ({ type: "prompt" } & RemotePrompt)
  | { type: "prompt_gone"; session: string; id: string }
  | RemoteSealedUp
  | { type: "devices"; devices: RemoteDevice[]; sealed?: boolean }
  /** the plane's own: the person saw the session on one of their devices */
  | { type: "seen"; session: string; finished: string };

export type RemoteKey =
  | "esc" | "enter" | "shift_tab" | "tab" | "up" | "down" | "left" | "right" | "ctrl_c" | "backspace" | "page_up" | "page_down"
  | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "y" | "n";

export type RemoteCommand =
  /** `files`: upload ids of files sent before it (sealed only); the laptop types
   *  their paths after the text, and says what it typed in the result's `typed` */
  // mid: the phone's own id for the message (a sealed command's `id` is the
  // command's, new on each send) — the laptop types a mid once, so a retry of
  // one that went through (its answer lost) is not typed twice
  | { type: "text"; session: string; text: string; submit: boolean; files?: string[]; mid?: string }
  | { type: "keys"; session: string; keys: RemoteKey[] }
  | { type: "screen"; session: string; watch: boolean }
  /** `cwd`: one of the machine's folders; `new_folder`: a folder it makes, by name */
  | { type: "spawn"; agent: RemoteAgent; cwd?: string; new_folder?: string; prompt: string;
      profile: string | null; terminal?: string | null;
      /** one of the machine's accounts (Machine.accounts); none: the profile's, or the default */
      account?: string | null }
  /** continue a session that ended, or one in a terminal Axor cannot type into,
   *  in a new pane on the laptop: the agent's own resume, same session id */
  | { type: "resume"; session: string }
  /** a name for the session, shown instead of its folder's ("" takes it off) */
  | { type: "rename"; session: string; name: string }
  /** an ended session off the list: its record goes, its agent's transcript stays */
  | { type: "delete"; session: string };

export interface RemoteFeed {
  items: { seq: number; machine_id: string; frame: RemoteFrame }[];
  next: number;
  reset?: boolean;
}

export interface RemoteSessionDetail {
  session: RemoteSession; events: RemoteEvent[]; screen: string | null;
}

// GET /v1/inbox (docs/remote-sessions-protocol-v0.1.md, "Inbox"): everything
// that waits for the person, in one request. Laptop sessions are not here —
// they are end to end encrypted; the client adds them from its own state.
export interface InboxHeldMessage {
  id: number; node_id: string; title: string; from_node: string | null; from_title: string;
  text: string; ts: string; taint: string[];
}
export interface InboxPairRequest { id: number; node_id: string; title?: string; by: string; ts: string }
export interface InboxOperatorKey { operator_id: string; label: string; email?: string; created_ts: string }
export interface InboxObserved {
  node_id: string; where: string; day: string; count: number; ts: string | null;
  first_ts: string | null; ids: string[];
}
/** A call a rule refused that the sidecar asked its developer to allow once
 *  (routers/asks_api). `args_hash` names the call as the sidecar does. */
export interface InboxAsk {
  id: number; node_id: string; title: string; agent: string; detail: string;
  rule: string; rule_what: string; sources: string[]; ts: string;
  /** a team runner's job: the runner's host, and who queued the job */
  runner?: string; asked_for?: string;
}
// gone: the laptop said no call like it waits any more; excepted: let
// through for the team from now on (an exception or a trusted source)
export type AskStatus = "asked" | "allowed" | "refused" | "gone" | "excepted";
/** What adding this ask to the team's rules adds (asks_api._always_of): an
 *  exception (a host, a path, a command) or a trusted source (a site). */
export interface AskAlways {
  rule: string; kind: "host" | "source" | "path" | "command"; value: string;
  /** the rules have it already */
  allowed: boolean;
}
export interface AllowAsk {
  id: number; node_id: string; ts: string; tool: string; args_hash: string; detail: string;
  rule: string; rule_what: string; sources: string[]; status: AskStatus;
  answered_ts: string | null; answered_by: string | null; expires_ts: string | null;
  agent: string; title: string; where: string;
  hold: { paused: boolean; desired_version: number; confirmed: boolean };
  /** a team runner's job: the runner, and who queued the job */
  runner?: string; asked_for?: string;
  /** null: never allowed for good (a secret, root), or not this caller's to grant */
  always: AskAlways | null;
}
/** What agents keep running into (suggestions.py): one allowlist entry to
 *  offer — a host a line sends to, a site read as outside text (a trusted
 *  source), or one path or command. */
export interface InboxSuggestion {
  id: string; rule: string; rule_what: string;
  kind: "host" | "source" | "path" | "command"; value: string;
  count: number; sessions: number; last: string; example: string;
  /** one line for the card and the lock screen */
  words: string;
}

/** A production agent's problem handed to the coding agents (handoffs.py). */
export type HandoffStatus = "open" | "fixing" | "fix_proposed" | "merged" | "deployed"
  | "verified" | "reopened" | "declined";

export interface HandoffBundle {
  summary: string; error: string; input: unknown; steps: unknown[];
  count: number; version: string; repo: string;
}

export interface Handoff {
  id: string; from_node: string; run_id: string; title: string; status: HandoffStatus;
  /** who fixes it: a runner job, or a developer's session */
  fixer: { kind: "runner"; job: string; machine_id: string; host: string }
    | { kind: "session"; node_id: string } | null;
  created_by: string; taken_by: string; ts: string; updated_ts: string;
  /** how many times production reported this failure, and the last time */
  seen: number; last_seen_ts: string;
  /** the same failure again: counted on this one (not a new handoff) */
  again?: boolean;
  /** what was taken out before it left production, by kind */
  redacted: Record<string, number>;
  result: {
    fix?: { branch: string; head: string; base: string; job: string; stat: unknown[] };
    pr_url?: string; failed?: string; deployed?: string;
    /** ``run_id``: the run that showed it, where nobody said it */
    verify?: { ok: boolean; evidence: string; ts: string; run_id?: string };
    /** the fixing session (its node) or a person said it is fixed */
    fixed?: { by: string; summary: string; ts: string };
    /** the failure came back after the fix was deployed or verified: reopened */
    recurred?: { ts: string; was: HandoffStatus; error: string };
  };
  bundle?: HandoffBundle;
}

export interface HandoffMessage {
  id: number; node_id: string; from_node: string | null; by: string; text: string; ts: string;
  held: boolean; dismissed_ts: string | null; delivered_ts: string | null; taint: string[];
}

export interface HandoffDetail extends Handoff {
  bundle: HandoffBundle;
  messages: HandoffMessage[];
  fixers: string[];
}

export interface HandoffEvidence {
  handoff: Handoff;
  acts: { ts: string; action: string; by: { who?: string }; target: string;
    detail?: Record<string, unknown>; row_hash: string; prev_hash: string }[];
  chain_ok: boolean;
}

export interface InboxHandoff {
  id: string; node_id: string; title: string; status: HandoffStatus;
  /** what a person decides: who fixes it, a held message, a fix to look at */
  waits: "fixer" | "message" | "fix"; held: number; ts: string;
}

/** A tree queued from the console that waits for its owner: after its plan,
 *  or on a step's question. */
export interface InboxTree {
  job_id: string; tree_run: string; task: string; node: string;
  /** this wait's own id: a new wait is a new card */
  wait: string;
  waits: "plan" | "question"; question?: string; plan?: string; ts: string;
}
/** What went quiet or runs out, as it is now: gone once it is back. `count`:
 *  the agents that ran on the machine, the servers changed, the days left. */
export interface InboxService {
  kind: "machine_quiet" | "node_stale" | "mcp_drift" | "license_expiring";
  id: string; name: string; count?: number; ts: string | null;
}
/** A repository of yours whose own files switch its agents' hooks off, Axor's too. */
export interface InboxHooksOff { machine_id: string; host: string; path: string; name: string; files: string[] }
/** One of your tools guarded less than a repository's factory on that computer asks:
 *  "Orca on KOMPUTER is not guarded". Its work there is refused until it holds. */
export interface InboxToolLow {
  machine_id: string; host: string; tool: string; name: string; level: ToolLevel; wants: ToolLevel;
  repos: string[];
  /** the command that connects it, when nothing is; else "" */
  connect: string;
  /** the command that checks it again */
  check: string;
}
export interface Inbox {
  /** a colleague asks for your computer, or said yes; absent on an older plane */
  neighbours?: NeighbourAsk[];
  /** absent on an older plane */
  hooks_off?: InboxHooksOff[];
  /** absent on an older plane */
  tools_low?: InboxToolLow[];
  /** absent on an older plane */
  service?: InboxService[];
  /** trees waiting for the caller; absent on an older plane */
  trees?: InboxTree[];
  /** a production agent's handoffs waiting on a person; absent on an older plane */
  handoffs?: InboxHandoff[];
  /** refused calls waiting for an "allow once"; absent on an older plane */
  asks?: InboxAsk[];
  held_messages: InboxHeldMessage[];
  pair_requests: InboxPairRequest[];
  incidents: { new: number; items: IncidentItem[];
    /** of them, what puts a coding agent's own work in doubt (made_up,
     *  workaround): a coding menu's Inbox lists only these; absent on an older plane */
    caught?: { new: number; items: IncidentItem[] } };
  /** what observe mode would have refused: one line per session and day, not in `total` */
  observed?: InboxObserved[];
  /** keys nobody has vouched for yet; only for owner/admin (empty otherwise) */
  operator_keys: InboxOperatorKey[];
  /** what agents keep running into; only to whoever may grant exceptions;
   *  absent on an older plane */
  suggestions?: InboxSuggestion[];
  /** what waits, by the agent it is about (asks, held messages, pair
   *  requests, incidents): Agents' "needs you" is these */
  nodes: Record<string, number>;
  /** what blocks someone until a person answers: asks, held messages, pair requests, keys, handoffs, trees — the badge */
  waiting?: number;
  /** what to look at, nobody waiting: new incidents, rules to offer, `service` */
  to_look?: number;
  /** waiting + to_look */
  total: number;
}

// ── web push (docs/push-v0.1.md) ────────────────────────────────────────────
/** `sessions`: from the laptop (sealed); `agents`: held agent messages and pair
 *  requests; `prod`: the plane's notification triggers. All three by default. */
export type PushTopic = "sessions" | "agents" | "prod";

/** GET /v1/notifications/push/key — the VAPID public key (b64url, 65 bytes),
 *  the `applicationServerKey` for `pushManager.subscribe`. */
export interface PushKey { vapid_public_key: string }

/** POST /v1/notifications/push/devices. The same `endpoint` again updates the
 *  record (that is how `remote_device` is set after a later pairing). */
export interface PushRegisterRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
  /** this browser's remote-session device id (`d-…`), if it has one */
  remote_device: string | null;
  topics: PushTopic[];
}

/** One of the person's own push devices (no keys, no endpoint). */
export interface PushDevice {
  id: string;
  label: string;
  topics: PushTopic[];
  remote_device: string | null;
  created_ts: string;
  last_ok_ts: string | null;
}

/** PUT /v1/notifications/push/devices/{id} */
export interface PushUpdateRequest { topics: PushTopic[]; label?: string }

/** What the service worker receives (`event.data.json()`). */
export interface PushPayload {
  v: 1;
  kind: string;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** a `sessions` push: sealed `h2p` with the pair key of `machine_id`;
   *  inside `{title, body, url, tag}` */
  sealed?: { machine_id: string; to: string; n: number; nonce: string; ct: string };
}

/** Where a provider keeps the data sent to it: China, anywhere, this machine. */
export type Region = "cn" | "global" | "local";
export interface SpentCost { usd: number | null; unknown: string[]; tokens: number }

/** The team's providers (GET /v1/coding/providers): everything is allowed until an admin turns it off. */
export interface CodingProviders {
  off: string[];
  regions_off: Region[];
  providers: { id: string; name: string; region: Region | "" }[];
  regions: { id: Region; name: string }[];
  by: string; ts: string; version: number;
}

/** One model's price, USD per 1M tokens, as the vendor's page said it on `checked`. */
export interface ModelPrice {
  input: number; output: number; cache_read?: number; cache_write?: number;
  context?: number; checked?: string; source?: string; note?: string; unverified?: string;
}
export interface ModelCatalog {
  providers: { id: string; name: string; region: Region | ""; models: { id: string; price: ModelPrice | null }[] }[];
  checked: string; unit: string; openrouter_checked: string | null;
}
export interface ModelCosts {
  sessions: ({ node_id: string; session: string; provider: string; region: Region | ""; models: string[] } & SpentCost)[];
  providers: { provider: string; name: string; region: Region | ""; sessions: number; tokens: number; usd: number; unpriced: number }[];
}

// ── the hosted swarm controller (routers/swarms_api) ───────────────────────

export interface SwarmLane {
  replicas: Record<string, number>;
  paused: boolean;
  draining: boolean;
  stopped: boolean;
  quarantined: boolean;
  /** how many pull requests it may have open at once; null: no limit */
  open_prs: number | null;
}

export interface SwarmSlot {
  slot: string;
  lane: string;
  variant: string;
  attempt: number;
  host: string;
  /** ordered (waits for the signer) · signed · fenced · refused */
  /** silent: signed, and its lease passed or its computer went quiet */
  state: "ordered" | "signed" | "fenced" | "refused" | "silent";
  turns: number;
  tokens: number;
  labels: Record<string, string>;
}

export interface SwarmHost {
  host: string;
  pool: string;
  free: number;
  gate: boolean;
  seen: number;
  stale: boolean;
}

export interface SwarmGateCheck {
  kind: string;
  holds: boolean;
  reason: string;
}

export interface SwarmGate {
  doc_id: string;
  repo: string | null;
  lane: string | null;
  head_sha: string;
  base_sha: string;
  verdict: "pass" | "fail";
  checks: SwarmGateCheck[];
  isolation: string | null;
  issued_at: number | null;
}

export interface SwarmView {
  swarm: string;
  spec_seq: number | null;
  merge_halted: boolean;
  /** what its agents took, without cache reads; a limit of 0 is none, and at one nothing new begins */
  tokens?: { hour: number; total: number; limits?: { hour: number; total: number }; reached?: "" | "hour" | "total" };
  lanes: Record<string, SwarmLane>;
  /** of one that an agent leads: whom it may start */
  composition?: ComposedView;
  slots: SwarmSlot[];
  hosts: SwarmHost[];
  /** orders waiting for the client's signer */
  pending: number;
  refusals: { ts: number; n: number; kind: string; why: string }[];
  gates: SwarmGate[];
  /** what the console composed, waiting for axor Keys to sign */
  requests: SwarmRequest[];
}

/** A swarm spec's body as the console composes it (core kernel/swarm.py). */
export interface SwarmSpecBody {
  lanes: Record<string, { replicas: number | Record<string, number>; focus?: string;
    open_prs?: number; open_prs_per_agent?: number }>;
  template: { id: string; version: string };
  pools: string[];
  budgets?: { tokens_total?: number; tokens_per_hour?: number };
  lifetime?: { turns?: number; hours?: number; tokens?: number };
  /** what each variant runs (plans H1, H2): a lane's replicas name only these */
  variants?: Record<string, { runtime: string; provider: string; model?: string;
    account_class?: "subscription" | "api" }>;
  /** the peer swarms it federates with (plan F1); undeclared is L0 */
  peers?: Record<string, { level: "L0" | "L1" | "L2"; public_key?: string;
    governance_attested?: boolean; discount_classes?: string[]; send_lanes?: string[];
    receive_lanes?: string[] }>;
}

/** What a lane's agents run (core RUNTIME_PROVIDERS says what goes together). */
export interface AgentTemplate { runtime: string; provider: string; model?: string; account_class?: "subscription" | "api" }
/** A lane that a swarm's lead starts agents in: share and tokens are ceilings, in % of the whole's. */
export interface LaneSpec {
  template: string; share: number | string; tokens: number | string; min?: number; paths?: string[]; hosts?: string[];
  spawn?: boolean; spawn_into?: string[]; max_depth?: number; pool?: string;
}
/** The spec of a swarm that an agent leads (core kernel/composition.py): the lead says what is done and in which lane, these say who and where. */
export interface CompositionBody {
  agents: number; spawns_total?: number | "auto"; run_tokens: number; lead: string; review?: string;
  templates: Record<string, AgentTemplate>; lanes: Record<string, LaneSpec>; assign?: { paths: string[]; lane: string }[];
  pools?: string[]; peers?: SwarmSpecBody["peers"]; egress?: unknown;
}

/** What a new swarm starts with: `spec`, and the check of one repository ("": none said). */
export interface SwarmDefaults { spec: CompositionBody; check: string; at?: string }

export type SwarmAsk =
  | { kind: "spec"; spec: SwarmSpecBody | CompositionBody }
  | { kind: "command"; action: string; selector: Record<string, string>;
      params?: Record<string, number | string[]> }
  /** Start: the swarm works on a program of its own, on the computer whose Keys signs it. */
  | { kind: "launch"; spec: SwarmSpecBody | CompositionBody; checkout: string; check: string; slots?: number;
      program: { feature: string; repo: string; workstreams: Record<string, string[]>;
        /** Workstream -> the ones merged before it starts. */
        after?: Record<string, string[]>;
        /** Workstream -> commands its gate also runs; what its author is asked after the work. */
        checks?: Record<string, string[]>; asks?: Record<string, ProgramAsk[]> };
      /** Its checkpoints, as its owner writes them; none: its lead's planner writes them. */
      route?: RouteGate[] }
  /** The program of the same name to main: every check again, then its pull request. */
  | { kind: "finish" }
  /** Lead a repository's labelled issues to pull requests on the computer whose Keys signs it, or stop. */
  | { kind: "factory"; on: true; repo: string; checkout: string; check: string; settings: FactorySettings }
  | { kind: "factory"; on: false; repo: string }
  /** An issue the factory waits with goes on: its plan is approved, or what stopped is tried again. */
  | { kind: "go"; repo: string; issue: number }
  /** Work from your own tools that waits for a person's go begins. */
  | { kind: "go"; repo: string; item: string }
  /** A new version of the checkpoints of a swarm at work, signed over the one it walks. */
  | { kind: "route"; gates: RouteGate[] };

/** What a checkpoint checks in the repository: code looks, nobody judges. */
export interface RouteCheck { kind: "tests_pass" | "test_fails_at_base" | "file_exists"; args: Record<string, string> }
/** A question to copies of the agents at a checkpoint. They never see it, nor its answer. */
export interface RouteQuestion {
  id?: string; text: string; schema: "yesno" | "number" | "path" | "enum"; expected: string;
  /** enum only: the answers there are. */
  choices?: string[];
  /** A wrong answer holds the piece: it goes again. Otherwise its lead is told. */
  sure?: boolean;
}
/** A checkpoint of a swarm (axor-wrap agents/checkpoints, core contracts/route). */
export interface RouteGate {
  id: string; goal: string; world: RouteCheck[]; outputs: { name: string; kind: "test" | "file" }[];
  questions: RouteQuestion[];
  /** How many times a piece goes again for a confirmed point its agent had wrong. */
  attempts?: number;
  /** false: only looked at, nobody is asked. */
  ask?: boolean;
}
/** A swarm's checkpoints as its computer walks them (lead_files.route_shown). */
export interface RouteView {
  /** The version signed and walked. */
  version: number;
  /** One that did not hold, and why: the one walked is unchanged. */
  refused: { version: number; why: string } | null;
  gates: (RouteGate & { state: "reached" | "open" | "ahead"; saw?: string })[];
  /** What copies of the agents answered, by "<checkpoint>.<question>". */
  answers: { key: string; who: string; said: string | null; right: boolean }[];
  /** Wrong answers, in words. */
  misled: string[];
  /** Pieces that went again for a confirmed point. */
  again: number;
  /** What asking the copies took. */
  tokens: number;
}

/** A question to a part's author after its work, and the answer its owner expects. */
export interface ProgramAsk { q: string; a: string }

export type SwarmRequest = SwarmAsk & { id: string; status: "pending"; asked_at: number };

/** A program as a line of a list. */
export interface ProgramRow {
  id: string; feature: string; repo: string; parts: number; parts_in: number; stuck: boolean;
  stopped_at: number | null; reported_ago: number | null; finish: "checking" | "opened" | "refused" | "merged" | "closed" | "waits" | null;
}

/** A program as the plane shows it (PG10): the gateway's last report over the signed program. */
export interface ProgramView {
  program: { id: string; seq: number; feature: string; repo: string; branch: string } | null;
  refused?: string;
  integration_head?: string | null;
  gates?: { id: string; after: string[]; reached: string | null; open: boolean;
            /** What the gate last saw there, against what the agent believed. */
            seen?: { reached: boolean; verdict: string | null; saw: string | null;
              /** The questions its author answered otherwise than the owner expects. */
              misread?: string[] } | null }[];
  workstreams?: {
    id: string; paths: string[]; gates: string[]; members: string[]; fallback: string;
    legs: { workstream: string; member: string; attempt: number; status: string;
            lease_until?: number; history?: [string, string, string][]; refused?: string[];
            /** why its finished work does not merge now: merges halted, its agent quarantined */
            held?: string | null }[];
  }[];
  members?: {
    id: string; operator: string; mode: string; workstreams: string[]; caps: Record<string, number>;
    state?: string | null; capacity?: string | null; spend?: number | null;
    breaker?: string | null; refusal_rate?: number | null; sessions_live?: number | null;
  }[];
  reviews?: { author: string; reviewer: string; count: number }[];
  reported_ago?: number | null;
  /** When Stop was pressed; the computer ends the run, a new Start signs it again. */
  stopped_at?: number | null;
  /** The way to main, as the owner's computer says it. */
  finish?: { state: "checking" | "opened" | "refused" | "merged" | "closed" | "waits"; at: number; head: string; url: string; why: string } | null;
  /** Who its lead started, and which of them its owner has stopped. */
  tree?: FactoryNode[];
  /** Its lanes, and who runs in them now. */
  composition?: ComposedView | null;
  prune?: string[];
  /** Its checkpoints, when an agent leads it. */
  route?: RouteView | null;
}
