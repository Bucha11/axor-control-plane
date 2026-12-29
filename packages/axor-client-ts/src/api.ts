// Every endpoint of the control plane, once, for every client. The members
// and their signatures are those of the web console's `api` object; what each
// needs from its platform comes in through the three arguments of createApi:
// the Transport (who is asking), the Signer (who signs) and the ApiEnv (the
// rest — listed there, nothing reached for as a global).
import type {
  KernelEvent, RunSummary, IncidentKind, IncidentStatus, IncidentItem, ChaosRun, ChaosArmed,
  InboxSuggestion, Handoff, HandoffDetail, HandoffEvidence,
  ChaosAnswer, ChaosSchedule, StepQuery, FoundStep, CaseAnchor, SubgraphPayload,
  ContainmentReport, InfluenceEntry, GraphKhop, NodeCoverage, BranchAttestation, ScrubberPayload,
  FleetSummary, ActivityEvent, NodeRun, CodingException, CodingRules, OwnRule, NodeInfo, ProbeHealth,
  RepairState, DriftCase, ProbeCheck, ReputationSnapshot, RepoReputation, TopologyPayload, RegressionReport,
  SimulateResult, StartRunResult, DeadLetter, LicenseInfo, SSOConfig, Capability, Permissions,
  Hold, SessionPolicy, AuditReport, AuditItem, BillingReport, MemoryPlace, MemoryRepo, PairInfo, PairRequest, SearchResult,
  PairNote, PairStep, AgentMsgMode, OperatorKey, WorkerMachine, DeveloperIdentity, PairFeed, TeamSkill,
  SetupHealthCheck, SkillEval, SkillEvalRow, SkillReport, WrapTool, WrapEffect,
  WrapManifestsBundle, LabPackageResult, LabSkippedPin, LabDeployResult, LabDeploySummary,
  VaultCredsHealth, VaultEnrollment, DispenseRow, TreeSummary, NeighbourAsk, SwarmView, FactoryBoard, ProgramRow, ProgramView, SwarmSpecBody, SwarmAsk, SwarmDefaults, Entitlements, TreeRun, IdentityMe, McpServerRow, McpDrift,
  Machine, MachineAccount, MachineAccountSettings, ProviderSlot, Runner, RunnerSecret, GitHubHook, SkillEvalSpec, TreeRunSpec, TreeRecipe, TreeRecipes, TreeNodeSpec, SetupHealthSpec, SkillJobKind, SkillJobSpec, MachineJob, RemoteHost, RemoteSealedDown, RemotePairRequest,
  RemotePairing, RemoteCommand, RemoteFeed, RemoteSessionDetail, ToolClass, Inbox, PushKey, PushDevice,
  PushRegisterRequest, PushUpdateRequest, AllowAsk, CodingProviders, ModelCatalog, ModelCosts,
  ToolsView, ToolCheckSpec, ToolConnectSpec, ToolDisconnectSpec, JobMessage
} from "./types/index.ts";
import { commandRefusal } from "./errors.ts";
import { withHeader } from "./http.ts";
import type { Transport } from "./http.ts";
import { isGuestToken } from "./session.ts";
import { signCascadeStop, signCommand, signedStatement, signFact } from "./signing.ts";
import type { Signer } from "./signing.ts";

/** What the endpoints need from the platform beyond the Transport and Signer. */
export interface ApiEnv {
  /** Where the identity service is (the web: VITE_IDENTITY_URL, else "/identity"). */
  identityBase: string;
  /** The session's credential now ("" when there is none / auth is off). Sent
   *  as X-Axor-Upload-Token where the proxy uploads on the caller's behalf. */
  apiToken(): string;
  /** Settles once the session is known (a token there, or none needed). */
  sessionSettled(): Promise<void>;
  /** The credential subsystem's own token (X-Vault-Creds-Token); "" for none. */
  vaultCredsToken(): string;
  /** The signing custody's own token (X-Vault-Signing-Token); "" for none. */
  vaultSigningToken(): string;
  /** The signing custody key chosen on this client; "" for none. */
  signingKeyId(): string;
  /** Seal a secret to the deployment's sealing key (libsodium sealed box,
   *  base64 ORIGINAL) — on the client, so only ciphertext is posted. */
  sealSecret(publicKeyHex: string, secret: string): Promise<string>;
  /** A product-funnel event (the web's funnel.ts). */
  track(event: "demo_fleet_loaded", detail?: string): void;
  /** A local URL the platform can open for a downloaded blob. */
  blobUrl(blob: Blob): string;
}

/** How long an "allow once" from the phone holds: the agent repeats the call
 *  when it is told, within minutes (the plane takes at most 20). */
export const ALLOW_ONCE_MS = 15 * 60_000;

export function createApi(t: Transport, signer: Signer, env: ApiEnv) {
  const IDENTITY_BASE = env.identityBase;
  // the platform's authenticated fetch and response reader
  function af(path: string, init?: RequestInit): Promise<Response> {
    return t.fetch(path, init);
  }
  function j<T>(resp: Response): Promise<T> {
    return t.json<T>(resp);
  }
  // for URLs opened directly (export links) — they cannot carry a header
  function withToken(url: string): string {
    return t.urlWithToken(url);
  }
  // The credential subsystem's own token, in its own header — the wall (spec v2
  // Ch.5 §3). Sent on every /v1/vault/creds route and nowhere else, so a client
  // that can dispense still cannot request a signature.
  function afCreds(path: string, init: RequestInit = {}): Promise<Response> {
    return af(path, withHeader(init, "X-Vault-Creds-Token", env.vaultCredsToken()));
  }
  // The signing custody's own token, on every /v1/vault/signing route — reads
  // included: the backend gates listing keys and the sign audit like signing.
  function afSigning(path: string, init: RequestInit = {}): Promise<Response> {
    return af(path, withHeader(init, "X-Vault-Signing-Token", env.vaultSigningToken()));
  }
  // a guest has no account, so none of what only an account has: not asked
  async function guestHasNone<T>(none: T, ask: () => Promise<T>): Promise<T> {
    if (!env.apiToken()) await env.sessionSettled();
    return isGuestToken(env.apiToken()) ? none : ask();
  }
  /** Whose workspace a demo node, tree or run the proxy uploads belongs to: the
   *  caller's own sign-in (or guest) token, which the proxy uploads with (QA-001). */
  function uploadAs(): Record<string, string> {
    return env.apiToken() ? { "X-Axor-Upload-Token": env.apiToken() } : {};
  }

  const api = {
    // ── identity (signed-in humans) — through af(), so an expired access token
    // refreshes like any other request ─────────────────────────────────────────
    identityMe: () => af(`${IDENTITY_BASE}/v1/me`).then((r) => j<IdentityMe>(r)),
    resendVerification: (returnTo: string) =>
      af(`${IDENTITY_BASE}/v1/email/verify/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ return_to: returnTo }),
      }).then((r) => j<{ sent_to: string }>(r)),
    // the workspace's plan for the identity service (single sign-on): the
    // license the plane activated, checked there against the same vendor key
    identityLicense: (orgId: string, licenseJson: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/license`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ license_json: licenseJson }),
      }).then((r) => j<{ tier: string; expires_at: string }>(r)),
    // provisioning (SCIM): the workspace's identity provider adds and removes people
    scim: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/scim`).then((r) => j<{
        available: boolean; plan_ok: boolean; base_url: string; enabled: boolean;
        created_by?: string; created_ts?: string; last_used_ts?: string | null }>(r)),
    scimToken: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/scim/token`, { method: "POST" })
        .then((r) => j<{ token: string; base_url: string }>(r)),
    scimGroups: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/scim/groups`).then((r) =>
        j<{ groups: { group_id: string; display_name: string; members: number; role: string | null }[] }>(r)),
    mapScimGroup: (orgId: string, groupId: string, role: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/scim/groups/${encodeURIComponent(groupId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }),
      }).then((r) => j<{ group_id: string; role: string | null }>(r)),
    revokeScim: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/scim/token`, { method: "DELETE" })
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    // how long a sign-in to the workspace lasts, and ending them all (an admin)
    sessionPolicy: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sessions`).then((r) => j<SessionPolicy>(r)),
    setSessionPolicy: (orgId: string, hours: number | null) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sessions`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ hours }),
      }).then((r) => j<SessionPolicy>(r)),
    endSessions: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sessions/end`, { method: "POST" })
        .then((r) => j<{ ended: number; access_minutes: number }>(r)),
    // a workspace's single sign-on (an owner or admin)
    sso: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sso`).then((r) => j<SSOConfig>(r)),
    setSso: (orgId: string, body: { protocol?: "oidc" | "saml"; issuer?: string; client_id?: string;
                                     client_secret?: string; saml_metadata?: string; saml_sso_url?: string;
                                     saml_entity_id?: string; saml_cert?: string;
                                     saml_sign_requests?: boolean; saml_idp_initiated?: boolean;
                                     domains: string[]; enforce: boolean; default_role: string }) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sso`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<SSOConfig>(r)),
    // the provider's SAML metadata, fetched by the identity service from its URL (nothing saved)
    ssoSamlMetadata: (orgId: string, url: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sso/saml-metadata`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }),
      }).then((r) => j<{ metadata: string }>(r)),
    removeSso: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/sso`, { method: "DELETE" })
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    orgMembers: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/members`).then((r) =>
        j<{ members: { user_id: string; email: string; role: string; since: string }[] }>(r)),
    setMemberRole: (orgId: string, userId: string, role: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }),
      }).then((r) => j<{ role: string }>(r)),
    removeMember: (orgId: string, userId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
         { method: "DELETE" }).then((r) => j<{ removed: string }>(r)),
    orgInvites: (orgId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/invites`).then((r) =>
        j<{ invites: { invite_id: string; role: string; email: string | null; created_ts: string; expires_ts: string }[] }>(r)),
    createInvite: (orgId: string, role: string, email: string | null, returnTo: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/invites`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role, email: email || null, return_to: returnTo }),
      }).then((r) => j<{ invite_id: string; token: string; role: string; email: string | null;
                         expires_ts: string; mailed: boolean }>(r)),
    revokeInvite: (orgId: string, inviteId: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" }).then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    acceptInvite: (token: string) =>
      af(`${IDENTITY_BASE}/v1/invites/${encodeURIComponent(token)}/accept`, { method: "POST" })
        .then((r) => j<{ access_token: string; refresh_token: string; user: { email: string };
                         org: { org_id: string; role: string; tier: string } }>(r)),
    addOrgMember: (orgId: string, email: string, role: string) =>
      af(`${IDENTITY_BASE}/v1/orgs/${encodeURIComponent(orgId)}/members`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, role }),
      }).then((r) => j<{ user_id: string; org_id: string; role: string }>(r)),

    // What is actually deployed. Read from the installed distributions by the
    // backend, so it describes the process answering — not the tag someone meant
    // to roll. Authenticated: /v1/healthz stays mute on purpose.
    version: () =>
      af("/v1/version").then((r) => j<{ versions: Record<string, string | null> }>(r)),

    listRuns: () => af("/v1/runs").then((r) => j<RunSummary[]>(r)),
    runEvents: (runId: string) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/events`).then((r) => j<KernelEvent[]>(r)),
    scrubber: (runId: string) =>
      af(`/v1/replay/${encodeURIComponent(runId)}`).then((r) => j<ScrubberPayload>(r)),
    counterfactual: (runId: string, config: Record<string, unknown>) =>
      af(`/v1/replay/${encodeURIComponent(runId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ config }),
      }).then((r) => j<ScrubberPayload>(r)),
    nodes: () => af("/v1/plane/nodes").then((r) => j<NodeInfo[]>(r)),

    topology: () => af("/v1/plane/topology").then((r) => j<TopologyPayload>(r)),

    /** The hosted swarm controller's swarms, and one as the console shows it. */
    swarms: () => af("/v1/swarms").then((r) => j<{ swarms: string[] }>(r)),
    swarm: (swarm: string) =>
      af(`/v1/swarms/${encodeURIComponent(swarm)}`).then((r) => j<SwarmView>(r)),
    /** The spec in force as signed (its body is what a new version starts from). */
    swarmDocuments: (swarm: string) =>
      af(`/v1/swarms/${encodeURIComponent(swarm)}/documents`)
        .then((r) => j<{ spec: { doc: { body: SwarmSpecBody & { seq: number } } } | null }>(r)),
    /** Forget what was signed under this name and the org it is under (an owner or admin). */
    swarmReset: (swarm: string) => af(`/v1/swarms/${encodeURIComponent(swarm)}/reset`, { method: "POST" })
        .then((r) => (r.ok ? undefined : j<never>(r))),
    /** Ask axor Keys to sign what the console composed. */
    swarmAsk: (swarm: string, ask: SwarmAsk) =>
      af(`/v1/swarms/${encodeURIComponent(swarm)}/requests`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ask),
      }).then((r) => j<{ id: string }>(r)),
    /** What your new swarms start with, by repository in small letters ("": every one); `spec` null takes one's own away. */
    swarmSettings: () => af("/v1/swarm-settings").then((r) => j<{ settings: Record<string, SwarmDefaults> }>(r)),
    swarmSettingsPut: (repo: string, spec: SwarmDefaults["spec"] | null, check: string) =>
      af("/v1/swarm-settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, spec, check }) })
        .then((r) => { if (!r.ok) return j<void>(r); }),
    /** Colleagues' computers for your swarms: what waits for a yes, and asking (each signs on their own computer). */
    neighbourAsks: () => af("/v1/neighbours").then((r) => j<{ asks: NeighbourAsk[] }>(r)),
    askNeighbour: (ask: { machine_id: string; asker_machine: string; repo: string }) =>
      af("/v1/neighbours", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ask) })
        .then((r) => j<{ id: string }>(r)),
    endNeighbour: (machine_id: string, name: string) =>
      af("/v1/neighbours/end", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ machine_id, name }) })
        .then((r) => j<{ id: string }>(r)),
    closeNeighbourAsk: (id: string) => af(`/v1/neighbours/${encodeURIComponent(id)}/close`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => { if (!r.ok) return j<void>(r); }),
    /** Programs across members (PG10), and one as its gateway reports it. */
    factoryBoards: () => af("/v1/factory").then((r) => j<{ boards: FactoryBoard[] }>(r)),
    factoryPause: (board: string, paused: boolean) => af(`/v1/factory/${encodeURIComponent(board)}/pause`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paused }) }).then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    /** stop: the whole issue; prune: one agent of its lead's tree (`node`) and all below it. */
    /** `issue`: an issue's number, or the id of work from your own tools (w-…) */
    factoryAsk: (board: string, issue: number | string, act: "stop" | "prune", node?: string) => af(`/v1/factory/${encodeURIComponent(board)}/issues/${encodeURIComponent(String(issue))}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ act, node }) }).then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    programs: () => af("/v1/programs").then((r) => j<{ programs: string[]; rows?: ProgramRow[] }>(r)),
    program: (program: string) =>
      af(`/v1/programs/${encodeURIComponent(program)}`).then((r) => j<ProgramView>(r)),
    /** Stop: the computer running the program ends it (no signature: it only stops). */
    programStop: (program: string) =>
      af(`/v1/programs/${encodeURIComponent(program)}/stop`, { method: "POST" })
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    /** One agent of its lead's tree ends, with all below it. */
    programPrune: (program: string, node: string) =>
      af(`/v1/programs/${encodeURIComponent(program)}/prune`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ node }) })
        .then((r) => { if (!r.ok) throw new Error(`${r.status}`); }),
    programReset: (program: string) => af(`/v1/programs/${encodeURIComponent(program)}/reset`, { method: "POST" })
        .then((r) => (r.ok ? undefined : j<never>(r))),
    trees: () => af("/v1/trees").then((r) => j<{ trees: TreeSummary[] }>(r)),
    tree: (treeRun: string) =>
      af(`/v1/trees/${encodeURIComponent(treeRun)}`).then((r) => j<TreeRun>(r)),
    /** One run of a tree's step, read-only: what it was asked, said and did. */
    treeRunSteps: (treeRun: string, nodeId: string) =>
      af(`/v1/trees/${encodeURIComponent(treeRun)}/runs/${encodeURIComponent(nodeId)}/steps`)
        .then((r) => j<{ node_id: string; steps: PairStep[] }>(r)),

    // What a node's axor-sentinel found across sessions — the one axis in the
    // product that survives between them. The cycle runs on the NODE (enforcement
    // stays local; the plane never enters the decision path, ui-spec 12.0) and
    // posts the snapshot out-dial; this reads what it posted.
    reputation: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/reputation`).then((r) =>
        j<{ reputation: ReputationSnapshot | null }>(r)),
    // the repositories whose coding agents' sentinel reports
    reputations: () => af("/v1/plane/reputations").then((r) => j<RepoReputation[]>(r)),

    subgraph: (runId: string, anchor: CaseAnchor) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/subgraph?anchor_node=${encodeURIComponent(anchor.node_id)}&anchor_seq=${anchor.seq}`)
        .then((r) => j<SubgraphPayload>(r)),

    containment: (runId: string, anchor: CaseAnchor) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/containment?anchor_node=${encodeURIComponent(anchor.node_id)}&anchor_seq=${anchor.seq}`)
        .then((r) => j<ContainmentReport>(r)),

    // `refs` narrows the ablation to the values you want ranked. A case with more
    // upstream values than the backend will ablate in one request answers 422
    // rather than ranking a truncated subset, so the caller has a knob.
    influence: (
      runId: string, anchor: CaseAnchor, config: Record<string, unknown>,
      refs?: string[],
    ) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/influence`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          anchor_node: anchor.node_id, anchor_seq: anchor.seq, config,
          ...(refs ? { refs } : {}),
        }),
      }).then((r) =>
        j<{
          ranking: InfluenceEntry[];
          ablated_refs: number;
          available_refs: number;
        }>(r),
      ),

    vaultCredsHealth: () =>
      afCreds("/v1/vault/creds/health").then((r) => j<VaultCredsHealth>(r)),

    // Envelope mode (ui-spec §14.2). Registering a sealing PUBLIC key is what
    // stops this deployment storing plaintext at all; the private half is minted
    // by `axor-proxy vault keygen` on the operator's own machine and never enters
    // the browser — pasting it here would be handing over the one thing the mode
    // exists to keep away from the backend.
    vaultSealingKey: () =>
      afCreds("/v1/vault/creds/sealing-key").then(
        (r) => j<{ public_key_hex: string | null; envelope_mode: boolean }>(r)),
    registerSealingKey: (publicKeyHex: string) =>
      afCreds("/v1/vault/creds/sealing-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ public_key_hex: publicKeyHex }),
      }).then((r) => j<{ registered: boolean }>(r)),

    // Whose dispense attestations verify. Also a pubkey, also not a secret.
    vaultNodeKeys: () =>
      afCreds("/v1/vault/creds/node-keys").then((r) => j<Record<string, string>>(r)),
    registerNodeKey: (nodeId: string, publicKeyHex: string) =>
      afCreds("/v1/vault/creds/node-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, public_key_hex: publicKeyHex }),
      }).then((r) => j<{ registered: boolean }>(r)),

    // Enrol. In envelope mode the secret is sealed HERE, in the operator's own
    // browser, and only the ciphertext is posted — one step for the operator and
    // one fewer place the plaintext exists than a shell command would leave it.
    vaultEnroll: async (body: VaultEnrollment, sealingKey: string | null) => {
      const { secret, ...rest } = body;
      const payload: Record<string, unknown> = { ...rest };
      if (sealingKey) payload.sealed_secret = await env.sealSecret(sealingKey, secret);
      else payload.secret = secret;
      const r = await afCreds("/v1/vault/creds/enroll", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      return j<{ tool: string; endpoint: string; version: number }>(r);
    },
    vaultRotate: async (
      tool: string, endpoint: string, secret: string, sealingKey: string | null,
    ) => {
      const payload: Record<string, unknown> = { tool, endpoint };
      if (sealingKey) payload.sealed_secret = await env.sealSecret(sealingKey, secret);
      else payload.secret = secret;
      const r = await afCreds("/v1/vault/creds/rotate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      return j<{ version: number }>(r);
    },
    vaultRevoke: (tool: string, endpoint: string) =>
      afCreds("/v1/vault/creds/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tool, endpoint }),
      }).then((r) => j<{ revoked: boolean; version: number }>(r)),

    // What every dispensed credential was fetched for. Never the credential.
    // NEWEST FIRST, and `limit` is what the caller will render: the route used to
    // be capped in storage, so asking for "everything" was bounded by something
    // else. Page further back with `before_id` from the last row's `audit_id`.
    vaultCredsAudit: (limit = 6) =>
      afCreds(`/v1/vault/creds/audit?limit=${limit}`).then((r) => j<DispenseRow[]>(r)),

    vaultSigningKeys: () =>
      afSigning("/v1/vault/signing/keys").then((r) =>
        j<{ key_id: string; public_key_hex: string; operators: string[]; created_ts: string }[]>(r)),

    // Put a new operator signing key under vault custody. The private half stays
    // in the vault; the response carries only the public half (pinned in adapter
    // config, never trusted from here). Needs the signing-token when gated.
    createSigningKey: (keyId: string, operators: string[]) =>
      afSigning("/v1/vault/signing/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key_id: keyId, operators }),
      }).then((r) => j<{ key_id: string; public_key_hex: string; operators: string[] }>(r)),

    // Newest first; see `vaultCredsAudit` for `limit` and `before_id`.
    vaultSigningAudit: (limit = 5) =>
      afSigning(`/v1/vault/signing/audit?limit=${limit}`).then((r) =>
        j<{ audit_id: number; operator: string; key_id: string;
            payload_sha256: string; granted: boolean; ts: string }[]>(r)),

    spawnGovernedTree: () =>
      af("/axor/governed/spawn-tree", { method: "POST", headers: uploadAs() }).then((r) =>
        j<{ run_id: string; nodes: Record<string, string>; denials: number; events: number }>(r)),

    // The canned 4-node tree, straight into the plane — no proxy involved. It is
    // what Control's "load the canned tree" button seeds; the live alternative
    // (spawnGovernedTree) runs real IntentLoops but only produces delegation
    // edges, so the lateral hop and the undeclared foreign peer come from here.
    // The example fleet (Live agents without an adapter): the canned tree, a
    // sentinel snapshot on the researcher and a probe battery with a repair
    // proposal on the scraper — built by those libraries, posted through the
    // plane's own ingest routes.
    seedFleet: () =>
      af("/v1/demo/seed-fleet", { method: "POST" }).then((r) =>
        j<{ seeded: string[]; nodes: string[]; sentinel_node: string; probe_node: string }>(r)
          .then((out) => {
            env.track("demo_fleet_loaded");
            return out;
          })),
    // Example coding agents: a Claude Code and a Codex session sharing one record of where text came from
    // (Codex denied running what Claude Code fetched) and a tree run.
    seedCoding: () =>
      af("/v1/demo/seed-coding", { method: "POST" }).then((r) =>
        j<{ sessions: string[]; tree_run: string; runs: string[] }>(r).then((out) => {
          env.track("demo_fleet_loaded", "coding");
          return out;
        })),
    // The example scraper's half of a heal: consume the cut, run the re-probe.
    // 409 unless a cut is actually pending on it.
    fleetReprobe: () =>
      af("/v1/demo/fleet-reprobe", { method: "POST" }).then(
        (r) => j<{ stored: boolean; heals_verified: { resolved: boolean; caption: string }[] }>(r),
      ),
    seedTreeRun: () =>
      af("/v1/demo/seed-tree-run", { method: "POST" }).then(
        (r) => j<{ seeded: string[]; config: Record<string, unknown> }>(r),
      ),
    // ── MCP tool pinning: what each proxy's MCP servers list, and the operator's decision ──
    mcpSettings: () => af("/v1/mcp/settings").then((r) => j<{ changed_tools: "lock" | "notify" }>(r)),
    setMcpSettings: (changed_tools: "lock" | "notify") =>
      af("/v1/mcp/settings", { method: "PUT", headers: { "content-type": "application/json" },
                               body: JSON.stringify({ changed_tools }) })
        .then((r) => j<{ changed_tools: "lock" | "notify" }>(r)),
    mcpServers: () => af("/v1/mcp/servers").then((r) => j<{ servers: McpServerRow[] }>(r)),
    mcpDrift: (node: string, server: string) =>
      af(`/v1/mcp/servers/${encodeURIComponent(node)}/${encodeURIComponent(server)}/drift`)
        .then((r) => j<McpDrift>(r)),
    // An approval is recorded, then delivered: one signed `mcp_pin:<server>`
    // command per agent that sees this snapshot, through the ordinary command
    // door. The proxy checks the signature against its own keys.
    mcpDecide: async (node: string, server: string, hash: string, decision: "approve" | "reject") => {
      const r = await af(`/v1/mcp/servers/${encodeURIComponent(node)}/${encodeURIComponent(server)}/decision`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ hash, decision }),
      });
      const out = await j<{ status: string; commands: { node_id: string; version: number;
                                                        state: Record<string, unknown> }[] }>(r);
      const failed: { node_id: string; error: string }[] = [];
      for (const c of out.commands) {
        try {
          await api.command(c.node_id, c.version, c.state);
        } catch (e) {
          failed.push({ node_id: c.node_id, error: e instanceof Error ? e.message : String(e) });
        }
      }
      // one agent may run the same server under two names: it is one agent (QA-515)
      const gone = new Set(failed.map((f) => f.node_id));
      const delivered = new Set(out.commands.map((c) => c.node_id).filter((n) => !gone.has(n))).size;
      return { status: out.status, delivered, failed };
    },
    command: async (nodeId: string, version: number, state: Record<string, unknown>) => {
      // One timestamp, signed and sent (signing.ts signCommand); no key, no
      // operator: a made-up "op_ui" was refused as an unknown operator (QA-083)
      const { body, signed } = await signCommand(signer, nodeId, version, state);
      const r = await af(`/v1/plane/${encodeURIComponent(nodeId)}/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return j<{ node_id: string; version: number; state: Record<string, unknown> }>(r)
        .catch((e: unknown) => { throw commandRefusal(e, !!signed); });
    },
    // `mustRefuse` names the calls a must_block pin holds — needed when the run
    // was recorded ungoverned and refused nothing (else it can't be checked)
    // the workspace's tool policy (what each tool does) — one for everyone
    // `version` is the one read: a save from an older one is refused (QA-212)
    // new tool addresses a proxy holds back until an operator signs them
    toolAddressesHeld: () =>
      af("/v1/policy/addresses").then((r) => j<{ held: { node_id: string; tool: string; url: string;
                                                           version: number }[] }>(r)),
    getPolicy: () =>
      af("/v1/policy").then((r) => j<{ tools: Record<string, ToolClass>; updated_ts: string | null; version: number }>(r)),
    putPolicy: (tools: Record<string, ToolClass>, version?: number) =>
      af("/v1/policy", { method: "PUT", headers: { "content-type": "application/json" },
                         body: JSON.stringify({ tools, ...(version === undefined ? {} : { version }) }) })
        .then((r) => j<{ tools: Record<string, ToolClass>; changed: string[]; version: number }>(r)),
    // take a case out of the check (Safe to ship?)
    unpin: (runId: string) =>
      af(`/v1/pins/${encodeURIComponent(runId)}`, { method: "DELETE" })
        .then((r) => j<{ unpinned: string }>(r)),
    pin: (runId: string, side: "must_block" | "must_pass", label: string,
          mustRefuse?: { node_id: string; seq: number }[]) =>
      af(`/v1/pins/${encodeURIComponent(runId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ side, label, ...(mustRefuse ? { must_refuse: mustRefuse } : {}) }),
      }).then((r) => j<{ pinned: string }>(r)),
    // The sign-up funnel report — the operator's (master token); 401/403 otherwise.
    funnelReport: (days = 30) =>
      af(`/v1/funnel?days=${days}`).then((r) =>
        j<{ days: number; agents_connected: number; signup_prompts: Record<string, number>;
            steps: { step: string; count: number; from_previous: number | null;
                     from_visit: number | null }[] }>(r)),
    // The North-star surface: the regression corpus as counts (see GET /v1/pins).
    getPins: () =>
      af("/v1/pins").then((r) =>
        j<{
          pins: { run_id: string; side: string; label: string }[];
          must_block: number;
          must_pass: number;
          total: number;
        }>(r),
      ),
    // `example`: the example's own cases, under the example's rules — never
    // kept among the workspace's (QA-400)
    regression: (config: Record<string, unknown>, cases: "own" | "example" = "own") =>
      af("/v1/regression", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ config, cases }),
      }).then((r) => j<RegressionReport>(r)),
    // ── MCP onboarding: discover an MCP server's tools + register it. Either an
    // HTTP url or a local stdio command (the proxy spawns it as a gateway). ────
    mcpDiscover: (target: { url?: string; command?: string[] }, name?: string) =>
      af("/axor/mcp/discover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...target, ...(name ? { name } : {}) }),
      }).then((r) =>
        j<{ registered: string; proxied_base: string; server: string;
            protocol_version: string; transport: "http" | "stdio";
            tools: { name: string; description: string }[] }>(r),
      ),
    proxyPreflight: () =>
      af("/axor/preflight").then((r) =>
        j<{ all_ok: boolean; tools: Record<string, { ok: boolean; status?: number; error?: string }> }>(r),
      ),
    proxyHealth: () =>
      af("/axor/healthz").then((r) => j<{ ok: boolean; armed: boolean }>(r)),

    // ── experiment loop (proxy) ────────────────────────────────────────────────
    startRun: (scenario: string, faults: { tool: string; mode: string }[], nodeId = "proxy",
               manifests?: Record<string, unknown>[]) =>
      af("/axor/runs", {
        method: "POST",
        // whose run this is: the proxy uploads it with this credential, so it
        // lands in the guest's or user's own org rather than the proxy's
        headers: { "content-type": "application/json",
                   ...(env.apiToken() ? { "X-Axor-Upload-Token": env.apiToken() } : {}) },
        // with manifests the proxy evaluates every call it can read and records
        // what policy would have said — the run still only watches
        body: JSON.stringify({ scenario, faults, node_id: nodeId, ...(manifests ? { manifests } : {}) }),
      }).then((r) => j<StartRunResult>(r)),
    // A test run as the proxy holds it, before it reaches the plane: the plane
    // gets the run when the agent's answer is submitted, so this is the only
    // view of it while the agent works (sizes and hashes, never values).
    proxyRun: (runId: string) =>
      af(`/axor/runs/${encodeURIComponent(runId)}`).then((r) =>
        j<{ run_id: string; armed: boolean; completed: boolean; events: KernelEvent[] }>(r)),
    // The agent's answer — what the audit compares the run against. `tools_succeeded`
    // is the deterministic form: free text alone is matched only when it names the
    // tool, which an agent's answer to a customer never does.
    submitClaim: (runId: string, text: string, toolsSucceeded: string[], toolsUsed: string[]) =>
      af(`/axor/runs/${encodeURIComponent(runId)}/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, claims: { tools_succeeded: toolsSucceeded, tools_used: toolsUsed } }),
      }).then((r) => j<{ run_id: string; deviations: number; upload: { uploaded?: boolean; detail?: string } | null }>(r)),
    simulate: (runId: string, body: Record<string, unknown> = {}) =>
      af(`/axor/runs/${encodeURIComponent(runId)}/simulate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then((r) => j<SimulateResult>(r)),

    // ── wrap engine: scan uploaded code, compile tool manifests ───────────────
    // What a skill folder asks a coding agent to do (axor_wrap.agents.skills).
    skillCheck: (files: { path: string; content: string }[]) =>
      af("/v1/wrap/skill-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ files }),
      }).then((r) => j<SkillReport>(r)),
    // Skills turned off for the team: every sidecar refuses their use.
    codingSkills: () =>
      af("/v1/coding/skills").then((r) => j<{
        off: { skill: string; ts: string; by: string }[];
        attempts: Record<string, number>;
        team?: TeamSkill[];
      }>(r)),
    // A shared skill on (or off) for the team: every sidecar installs it.
    setSkillTeam: (name: string, team: boolean) =>
      af(`/v1/coding/skills/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ team }),
      }).then((r) => j<{ name: string; team: boolean; version: string | null }>(r)),
    seedTeamSkill: () =>
      af("/v1/demo/seed-team-skill", { method: "POST" }).then((r) => j<{ name: string }>(r)),
    // the team's rules for coding agents (an admin's decision)
    codingRules: () => af("/v1/coding/rules").then((r) => j<CodingRules>(r)),
    // which providers Claude Code may talk to: all, until an admin turns one off
    codingProviders: () => af("/v1/coding/providers").then((r) => j<CodingProviders>(r)),
    setCodingProviders: (off: string[], regions_off: string[], version?: number) =>
      af("/v1/coding/providers", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ off, regions_off, ...(version !== undefined ? { version } : {}) }),
      }).then((r) => j<CodingProviders>(r)),
    // the model catalog (prices per 1M tokens) and what coding sessions cost
    modelCatalog: () => af("/v1/models/catalog").then((r) => j<ModelCatalog>(r)),
    modelCosts: () => af("/v1/models/costs").then((r) => j<ModelCosts>(r)),
    // `version`: the one the screen read — a save from an older one is refused
    // with what changed since (409 "stale", QA-212)
    setCodingRules: (allow: string[], mode: "enforce" | "observe",
                     more: { exceptions?: CodingException[]; trusted_sources?: string[]; own?: OwnRule[]; repos?: string[] } = {},
                     version?: number) =>
      af("/v1/coding/rules", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ allow, mode, ...more, ...(version === undefined ? {} : { version }) }),
      }).then((r) => j<CodingRules>(r)),
    // the team's exceptions, trusted sources and sites alone — for whoever the
    // workspace lets grant them, not only the admin who sets the rules
    setCodingExceptions: (more: { exceptions?: CodingException[]; trusted_sources?: string[]; reach?: string[] | null },
                          version?: number) =>
      af("/v1/coding/exceptions", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...more, ...(version === undefined ? {} : { version }) }),
      }).then((r) => j<CodingRules>(r)),
    // one more exception, on top of the team's policy as it is now
    addCodingException: async (e: CodingException): Promise<CodingRules> => {
      const now: CodingRules = await api.codingRules();
      return api.setCodingExceptions({ exceptions: [...now.exceptions, e] }, now.version);
    },
    // who may do what to the team's agents, and what the caller may
    permissions: () => af("/v1/permissions").then((r) => j<Permissions>(r)),
    setPermissions: (change: Partial<Record<Capability, { members?: boolean; people?: string[] }>>) =>
      af("/v1/permissions", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify(change),
      }).then((r) => j<Permissions>(r)),
    setSkillOff: (name: string, off: boolean) =>
      af(`/v1/coding/skills/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ off }),
      }).then((r) => j<{ skills_off: string[] }>(r)),
    skillEvals: () => af("/v1/skill-evals").then((r) => j<{ evals: SkillEvalRow[] }>(r)),
    // a developer's own `axor-wrap worker`s, and the jobs queued for them
    // a guest has no account, so no machine: not asked once the session turns
    // out to be a guest's — the page may ask before the token is there (QA-042)
    machines: () => guestHasNone({ machines: [] as Machine[] },
      () => af("/v1/machines").then((r) => j<{ machines: Machine[] }>(r))),
    // the team's runners (Settings → runners): an owner's or admin's
    // `admins`: who is on call for a runner that names nobody
    runners: () => af("/v1/runners").then((r) => j<{ runners: Runner[]; admins: string[] }>(r)),
    setRunnerResponders: (machineId: string, people: string[]) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/responders`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ people }),
      }).then((r) => j<{ machine_id: string; responders: string[] }>(r)),
    // a runner's GitHub token: only ever sent sealed to the runner's key (runnerSeal.ts)
    setRunnerSecret: (machineId: string, name: string, sealed: string, sealedTo: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/secrets/${encodeURIComponent(name)}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sealed, sealed_to: sealedTo }),
      }).then((r) => j<RunnerSecret & { machine_id: string; name: string }>(r)),
    removeRunnerSecret: (machineId: string, name: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/secrets/${encodeURIComponent(name)}`,
         { method: "DELETE" }).then((r) => j<{ machine_id: string; name: string; removed: boolean }>(r)),
    // a GitHub repository the runner reports, connected to it: the webhook's secret is in
    // the answer — the only time it is shown (rotate shows a new one, once)
    connectRunnerRepo: (machineId: string, path: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/github`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }),
      }).then((r) => j<GitHubHook & { secret: string }>(r)),
    rotateRunnerRepo: (machineId: string, hookId: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/github/${encodeURIComponent(hookId)}/rotate`,
         { method: "POST" }).then((r) => j<GitHubHook & { secret: string }>(r)),
    removeRunnerRepo: (machineId: string, hookId: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/github/${encodeURIComponent(hookId)}`,
         { method: "DELETE" }).then((r) => j<{ hook_id: string; removed: boolean }>(r)),
    // a new runner's key, shown once: it goes into the install command
    addRunner: () => af("/v1/runners", { method: "POST" }).then((r) => j<{ key_id: string; secret: string }>(r)),
    // this browser chats with the team's runners: whoever may use them
    runnerDevice: (device: { id: string; pub: string; label: string }) =>
      af("/v1/runners/device", { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify(device) }).then((r) => j<{ ok: boolean }>(r)),
    // `github_token`: what the admin still does at GitHub — the plane only deleted its sealed copy
    removeRunner: (keyId: string) =>
      af(`/v1/runners/${encodeURIComponent(keyId)}`, { method: "DELETE" })
        .then((r) => j<{ revoked: string; machines: string[]; github_token?: string }>(r)),
    // a new key a runner reported: accepted (its secrets are sealed to it from now) or rejected
    decideRunnerSealKey: (machineId: string, decision: "accept" | "reject", key: string) =>
      af(`/v1/runners/machines/${encodeURIComponent(machineId)}/seal-key/${decision}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }),
      }).then((r) => j<{ machine_id: string; seal_key: string | null; seal_key_fingerprint: string | null }>(r)),
    // your machine's accounts: names, colours, the default, folders (Settings → machines)
    setMachineAccounts: (machineId: string, settings: MachineAccountSettings) =>
      af(`/v1/machine-accounts/${encodeURIComponent(machineId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings),
      }).then((r) => j<MachineAccountSettings>(r)),
    // a provider account (DeepSeek, Kimi, …) on a machine: its key only ever sent
    // sealed to the machine's key (runnerSeal.ts); the models picked from its list
    addProviderAccount: (machineId: string, body: { id: string; provider: string; endpoint?: string;
                                                     base_url?: string; sealed: string; sealed_to: string }) =>
      af(`/v1/machine-accounts/${encodeURIComponent(machineId)}/providers`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<MachineAccount>(r)),
    chooseProviderModels: (machineId: string, accountId: string, models: Partial<Record<ProviderSlot, string>>) =>
      af(`/v1/machine-accounts/${encodeURIComponent(machineId)}/providers/${encodeURIComponent(accountId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ models }),
      }).then((r) => j<MachineAccount>(r)),
    removeProviderAccount: (machineId: string, accountId: string) =>
      af(`/v1/machine-accounts/${encodeURIComponent(machineId)}/providers/${encodeURIComponent(accountId)}`,
         { method: "DELETE" }).then((r) => j<{ id: string; removed: boolean }>(r)),
    // ── remote sessions (docs/remote-sessions-protocol-v0.1.md): coding-agent
    // sessions in terminals on the owner's machines, relayed by the plane ──────
    remoteHosts: () => af("/v1/remote/hosts").then((r) => j<{ hosts: RemoteHost[] }>(r)),
    // long-poll: the plane holds the request up to `wait` seconds (≤ 25)
    // `device`: this browser's device id, so the feed also carries the sealed
    // frames addressed to it (docs/remote-sessions-e2e-v0.1.md §7)
    remoteFeed: (after: number, wait: number, signal?: AbortSignal, device?: string | null) =>
      af(`/v1/remote/feed?after=${after}&wait=${Math.min(25, Math.max(0, wait))}`
        + (device ? `&device=${encodeURIComponent(device)}` : ""), { signal })
        .then((r) => j<RemoteFeed>(r)),
    remoteSeen: (machineId: string, session: string, finished: string) =>
      af(`/v1/remote/hosts/${encodeURIComponent(machineId)}/seen`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session, finished }),
      }).then((r) => j<{ ok: boolean }>(r)),
    remoteSession: (machineId: string, sessionId: string) =>
      af(`/v1/remote/hosts/${encodeURIComponent(machineId)}/sessions/${encodeURIComponent(sessionId)}`)
        .then((r) => j<RemoteSessionDetail>(r)),
    remoteSend: (machineId: string, command: RemoteCommand | RemoteSealedDown) =>
      af(`/v1/remote/hosts/${encodeURIComponent(machineId)}/send`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command),
      }).then((r) => j<{ seq: number }>(r)),
    // pairing (E2E §3, §7): the phone sends only device_id, device_pub, label and
    // proof — never the code or the host key, which reach it through the QR
    remotePair: (machineId: string, body: RemotePairRequest) =>
      af(`/v1/remote/hosts/${encodeURIComponent(machineId)}/pair`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<{ pairing_id: string }>(r)),
    // a code to type (docs/remote-sessions-e2e-v0.1.md §3.2): the laptop's page
    // leaves the box, the phone finds it by the lookup its typed code derives
    remotePairCodePut: (machineId: string, body: { lookup: string; box: string }) =>
      af(`/v1/remote/hosts/${encodeURIComponent(machineId)}/pair-code`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<{ expires_in: number }>(r)),
    remotePairCode: (lookup: string) =>
      af(`/v1/remote/pair-codes/${encodeURIComponent(lookup)}`)
        .then((r) => j<{ machine_id: string; box: string; expires_in: number }>(r)),
    // long-poll: waits up to `wait` seconds (≤ 25) for the status to change
    remotePairing: (pairingId: string, wait: number, signal?: AbortSignal) =>
      af(`/v1/remote/pairings/${encodeURIComponent(pairingId)}?wait=${Math.min(25, Math.max(0, wait))}`, { signal })
        .then((r) => j<RemotePairing>(r)),
    machineJobs: () => guestHasNone({ jobs: [] as MachineJob[] },
      () => af("/v1/machine-jobs?limit=10").then((r) => j<{ jobs: MachineJob[] }>(r))),
    machineJob: (jobId: string) =>
      af(`/v1/machine-jobs/${encodeURIComponent(jobId)}`).then((r) => j<MachineJob>(r)),
    queueSkillEval: (machineId: string, spec: SkillEvalSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "skill_eval", spec }),
      }).then((r) => j<MachineJob>(r)),
    queueTreeRun: (machineId: string, spec: TreeRunSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "tree_run", spec }),
      }).then((r) => j<MachineJob>(r)),
    queueRecipeDraft: (machineId: string, text: string, agent: string) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "recipe_draft", spec: { text, agent } }),
      }).then((r) => j<MachineJob>(r)),
    /** Checkpoints for a swarm's task, suggested in one of the machine's repositories (axor-wrap worker run_route_plan). */
    queueRoutePlan: (machineId: string, spec: { repo: string; text: string; agent: string; reader: string }) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "route_plan", spec }),
      }).then((r) => j<MachineJob>(r)),
    treeRecipes: () => af("/v1/tree-recipes").then((r) => j<TreeRecipes>(r)),
    pickTreeRecipe: (task: string) =>
      af("/v1/tree-recipes/pick", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task }),
      }).then((r) => j<TreeRecipe & { why: string }>(r)),
    saveTreeRecipe: (name: string, nodes: Record<string, TreeNodeSpec>) =>
      af("/v1/tree-recipes", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, nodes }),
      }).then((r) => j<TreeRecipe>(r)),
    deleteTreeRecipe: (id: string) =>
      af(`/v1/tree-recipes/${encodeURIComponent(id)}`, { method: "DELETE" }).then((r) => {
        if (!r.ok) return j<unknown>(r);
        return undefined;
      }),
    /** `text`: the answer to a step's question, or what to change in the plan */
    /** write to a tree run as it works: the step at work goes again with it, every step after is told it */
    messageMachineJob: (jobId: string, text: string) =>
      af(`/v1/machine-jobs/${encodeURIComponent(jobId)}/message`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
      })
        .then((r) => j<JobMessage>(r)),
    continueMachineJob: (jobId: string, text = "") =>
      af(`/v1/machine-jobs/${encodeURIComponent(jobId)}/continue`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
      })
        .then((r) => j<{ job_id: string; continues: string }>(r)),
    /** Your own tools on your computers, and what the factories there ask of them. */
    tools: () => guestHasNone({ machines: [], known: [], levels: [] } as ToolsView,
      () => af("/v1/tools").then((r) => j<ToolsView>(r))),
    /** "Check again": the computer checks one of its tools (axor-wrap tools check). */
    queueToolCheck: (machineId: string, spec: ToolCheckSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "tool_check", spec }),
      }).then((r) => j<MachineJob>(r)),
    /** "Add": the computer connects one of its tools (axor-wrap tools connect); the job's steps say how it goes. */
    queueToolConnect: (machineId: string, spec: ToolConnectSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "tool_connect", spec }),
      }).then((r) => j<MachineJob>(r)),
    /** "Remove": the computer disconnects one of its tools (axor-wrap tools disconnect). */
    queueToolDisconnect: (machineId: string, spec: ToolDisconnectSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "tool_disconnect", spec }),
      }).then((r) => j<MachineJob>(r)),
    queueSetupHealth: (machineId: string, spec: SetupHealthSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind: "setup_health", spec }),
      }).then((r) => j<MachineJob>(r)),
    queueSkillJob: (machineId: string, kind: SkillJobKind, spec: SkillJobSpec) =>
      af("/v1/machine-jobs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ machine_id: machineId, kind, spec }),
      }).then((r) => j<MachineJob>(r)),
    cancelMachineJob: (jobId: string) =>
      af(`/v1/machine-jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" })
        .then((r) => j<{ job_id: string; state: string; stops: string }>(r)),
    skillEval: (id: string) =>
      af(`/v1/skill-evals/${encodeURIComponent(id)}`).then((r) => j<SkillEval>(r)),
    seedSkillEval: () =>
      af("/v1/demo/seed-skill-eval", { method: "POST" }).then((r) => j<{ eval_id: string }>(r)),
    // others: repositories sessions reported and nothing is remembered in
    memory: () => af("/v1/memory").then((r) => j<{ repos: MemoryRepo[]; others?: MemoryPlace[]; fresh_days: number; plan_tier: string }>(r)),
    setMemorySettings: (freshDays: number) =>
      af("/v1/memory/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fresh_days: freshDays }),
      }).then((r) => j<{ fresh_days: number }>(r)),
    memoryOfSession: (nodeId: string) =>
      af(`/v1/memory/session/${encodeURIComponent(nodeId)}`).then((r) => j<{
        node_id: string;
        given: { repo: string; ids: number[]; ts: string; version: string; items: { id: number; text: string; kind: string }[] }[];
      }>(r)),
    setMemory: (id: number, status: "on" | "off") =>
      af(`/v1/memory/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      }).then((r) => j<{ id: number; status: string }>(r)),
    deleteMemory: (id: number) =>
      af(`/v1/memory/${id}`, { method: "DELETE" }).then((r) => j<{ id: number; deleted: boolean }>(r)),
    forgetMemory: (repos: string[]) =>
      af("/v1/memory/forget", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repos }),
      }).then((r) => j<{ repos: number; items: number }>(r)),
    addMemoryNote: (repo: string, text: string) =>
      af("/v1/memory/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo, text }),
      }).then((r) => j<{ id: number }>(r)),
    seedMemory: () =>
      af("/v1/demo/seed-memory", { method: "POST" }).then((r) => j<{ repo: string }>(r)),
    openPair: (nodeId: string, outside: boolean, invite: string[] = []) =>
      af("/v1/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ node_id: nodeId, outside, invite }),
      }).then((r) => j<{ token: string; node_id: string; outside: boolean; expires_ts: string }>(r)),
    // the developer, to their own agent (the notes channel)
    sayToAgent: async (nodeId: string, text: string) => {
      const signed = await signedStatement(signer, { kind: "note", node_id: nodeId, text, ts: new Date().toISOString() });
      const r = await af(`/v1/coding/say/${encodeURIComponent(nodeId)}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, ...(signed ? { signed } : {}) }),
      });
      return j<{ id: number }>(r);
    },
    // operators' browser keys: register this browser's, vouch for another's, revoke
    operators: () => af("/v1/operators").then((r) => j<{ operators: OperatorKey[] }>(r)),
    registerOperatorKey: async (label: string) => {
      const pubHex = await signer.ownPublicKey();
      const r = await af("/v1/operators", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ pubkey: pubHex, label }),
      });
      const out = await j<{ operator_id: string }>(r);
      await signer.setOwnOperatorId(out.operator_id);
      return out;
    },
    endorseOperatorKey: async (k: OperatorKey) => {
      const payload = { kind: "operator_key", org: k.org ?? "", operator: k.operator_id, pubkey: k.pubkey };
      const signed = await signer.signOwn(payload);
      if (!signed) throw new Error("this browser has no operator key to vouch with");
      const r = await af(`/v1/operators/${encodeURIComponent(k.operator_id)}/endorsement`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ payload, ...signed }),
      });
      return j<{ operator_id: string }>(r);
    },
    revokeOperatorKey: (operatorId: string) =>
      af(`/v1/operators/${encodeURIComponent(operatorId)}`, { method: "DELETE" }).then((r) =>
        j<{ revoked: boolean }>(r)),
    // the operators' public keys, for `axor-wrap connect --operator-key`
    operatorKeys: () => af("/v1/coding/operator-keys").then((r) =>
      j<{ keys: Record<string, string>; fingerprint: string; unsigned_commands?: boolean }>(r)),
    // what widens for sidecars with operator keys: sign the policy as it stands
    signCodingPolicy: async () => {
      const doc = await j<{ payload: Record<string, unknown> }>(await af("/v1/coding/policy/document"));
      const signed = await signer.signOwn(doc.payload);
      if (!signed) throw new Error("this browser has no operator key — make one in Settings");
      const r = await af("/v1/coding/policy/signature", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ payload: doc.payload, ...signed }),
      });
      return j<{ seq: number; current: boolean }>(r);
    },
    canSign: () => signer.ownReady(),
    // the document a signature would cover: a paired laptop takes it as signed
    codingPolicyDocument: () =>
      af("/v1/coding/policy/document").then((r) => j<{ payload: Record<string, unknown> }>(r)),
    saidToAgent: (nodeId: string) =>
      af(`/v1/coding/say/${encodeURIComponent(nodeId)}`).then((r) =>
        j<{ notes: (PairNote & { pair: boolean })[] }>(r)),
    // messages from other sessions' agents: send a held one on, or dismiss it;
    // and whether teammates' agents wait for your OK ("manual") or not ("auto")
    decideAgentMessage: (nodeId: string, id: number, send: boolean) =>
      af(`/v1/coding/say/${encodeURIComponent(nodeId)}/held/${id}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ send }),
      }).then((r) => j<{ id: number; status: string }>(r)),
    // what agents keep running into: let exactly that through for the team,
    // or do not offer it again (an owner's, an admin's, or whom Who may lets)
    acceptSuggestion: (id: string) =>
      af(`/v1/coding/suggestions/${encodeURIComponent(id)}/accept`, { method: "POST" })
        .then((r) => j<{ accepted: InboxSuggestion }>(r)),
    dismissSuggestion: (id: string) =>
      af(`/v1/coding/suggestions/${encodeURIComponent(id)}/dismiss`, { method: "POST" })
        .then((r) => j<{ dismissed: string }>(r)),
    // a production agent's handoffs: who fixes it, the thread, the fix's fate
    handoffs: () => af("/v1/handoffs").then((r) => j<{ handoffs: Handoff[] }>(r)),
    handoff: (id: string) =>
      af(`/v1/handoffs/${encodeURIComponent(id)}`).then((r) => j<HandoffDetail>(r)),
    // a person hands a production agent's stored run to the coding agents
    handRunOver: (runId: string, title?: string) =>
      af("/v1/handoffs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ run_id: runId, ...(title ? { title } : {}) }),
      }).then((r) => j<Handoff>(r)),
    handoffEvidence: (id: string) =>
      af(`/v1/handoffs/${encodeURIComponent(id)}/evidence`).then((r) => j<HandoffEvidence>(r)),
    handoffAct: (id: string, act: "take" | "decline" | "messages" | "fixed" | "status" | "verify",
      body: Record<string, unknown>) =>
      af(`/v1/handoffs/${encodeURIComponent(id)}/${act}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<Handoff>(r)),
    // the field names whose values never leave production: the team's, and the defaults
    handoffFields: () =>
      af("/v1/handoffs/settings/fields").then((r) => j<{ fields: string[]; defaults: string[] }>(r)),
    setHandoffFields: (fields: string[]) =>
      af("/v1/handoffs/settings/fields", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ fields }),
      }).then((r) => j<{ fields: string[] }>(r)),
    decideHandoffMessage: (id: string, note: number, send: boolean) =>
      af(`/v1/handoffs/${encodeURIComponent(id)}/messages/${note}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ send }),
      }).then((r) => j<{ id: number; status: string }>(r)),
    agentMsgMode: (nodeId: string) =>
      af(`/v1/coding/say/${encodeURIComponent(nodeId)}/mode`).then((r) => j<{ mode: AgentMsgMode }>(r)),
    setAgentMsgMode: (nodeId: string, mode: AgentMsgMode) =>
      af(`/v1/coding/say/${encodeURIComponent(nodeId)}/mode`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode }),
      }).then((r) => j<{ mode: AgentMsgMode }>(r)),
    // whose machine id is whose (owner/admin): bound when a person's own key
    // reports a session carrying it; a second claim disputes it
    identities: () => af("/v1/identities").then((r) => j<{ identities: DeveloperIdentity[]; machines?: WorkerMachine[] }>(r)),
    setIdentity: (developerId: string, email: string | null) =>
      af(`/v1/identities/${encodeURIComponent(developerId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }),
      }).then((r) => j<{ developer_id: string; email: string | null }>(r)),
    // the team's brake: every coding agent held at once (admin)
    brake: () => af("/v1/coding/brake").then((r) => j<{ on: boolean; by?: string; ts?: string; reason?: string }>(r)),
    setBrake: (on: boolean, reason = "") =>
      af("/v1/coding/brake", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ on, reason }),
      }).then((r) => j<{ on: boolean; by: string; ts: string; reason: string }>(r)),
    // a call a rule refused, asked of its developer: the card, and the answers
    allowAsk: (id: number) =>
      af(`/v1/coding/asks/${id}`).then((r) => j<AllowAsk>(r)),
    // exactly this call, in this session, once, for 15 minutes — signed with
    // this browser's operator key (a widening; laptops with operator keys take
    // it only signed). Unsigned when this browser has no key.
    allowOnce: async (ask: AllowAsk) => {
      const now = Date.now();
      const payload = {
        kind: "allow_once", node_id: ask.node_id, ask_id: ask.id, tool: ask.tool,
        args_hash: ask.args_hash, rule: ask.rule,
        expires_ts: new Date(now + ALLOW_ONCE_MS).toISOString(), ts: new Date(now).toISOString(),
      };
      const signed = await signer.signOwn(payload);
      const r = await af(`/v1/coding/asks/${ask.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: "allow", allow: { payload, ...(signed ?? {}) } }),
      });
      return j<{ id: number; status: string; signed: boolean }>(r);
    },
    // refuse (closes the ask) or tell the agent something (it stays open): a
    // note, signed like any other note from this browser
    answerAsk: async (ask: AllowAsk, answer: "refuse" | "tell", text: string) => {
      const signed = await signedStatement(signer, { kind: "note", node_id: ask.node_id, text, ts: new Date().toISOString() });
      const r = await af(`/v1/coding/asks/${ask.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer, text, ...(signed ? { signed } : {}) }),
      });
      return j<{ id: number; status: string; note?: number }>(r);
    },
    // the laptop said no call like it waits any more: off the Inbox
    askGone: async (ask: AllowAsk) => {
      const r = await af(`/v1/coding/asks/${ask.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: "gone" }),
      });
      return j<{ id: number; status: string }>(r);
    },
    // a paired device let it through on the laptop itself: off the Inbox
    askAllowedOnLaptop: async (ask: AllowAsk) => {
      const r = await af(`/v1/coding/asks/${ask.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: "allowed" }),
      });
      return j<{ id: number; status: string }>(r);
    },
    // what it was refused for, into the team's rules (an exception or a
    // trusted source, `value` as edited): this ask and those it covers close
    askToRules: async (ask: AllowAsk, value: string) => {
      const r = await af(`/v1/coding/asks/${ask.id}/always`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ value }),
      });
      return j<{ id: number; rule: string; kind: string; value: string; closed: number[] }>(r);
    },
    // the session paused through the signed command door, then recorded here
    pauseForAsk: async (ask: AllowAsk) => {
      await api.command(ask.node_id, ask.hold.desired_version + 1, { paused: true });
      const r = await af(`/v1/coding/asks/${ask.id}/answer`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ answer: "pause" }),
      });
      return j<{ id: number; status: string }>(r);
    },
    // what waits for the person: held agent messages, pair requests, incidents
    // that need a look, keys without a vouch — one request for the phone
    inbox: () => af("/v1/inbox").then((r) => j<Inbox>(r)),
    // asking to pair on a teammate's session; the developer lets you in, or not
    pairRequests: () => af("/v1/pair/requests").then((r) =>
      j<{ to_me: PairRequest[]; mine: PairRequest[] }>(r)),
    askToPair: (nodeId: string) =>
      af("/v1/pair/requests", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ node_id: nodeId }),
      }).then((r) => j<{ id: number; status: string }>(r)),
    decidePairRequest: (id: number, accept: boolean) =>
      af(`/v1/pair/requests/${id}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept }),
      }).then((r) => j<{ id: number; status: string; token?: string }>(r)),
    pairs: () => af("/v1/pair").then((r) => j<{ pairs: PairInfo[] }>(r)),
    search: (q: string) => af(`/v1/search?q=${encodeURIComponent(q)}`).then((r) => j<SearchResult>(r)),
    trustGuest: (token: string, who: string, trusted: boolean) =>
      af(`/v1/pair/${encodeURIComponent(token)}/trust`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ who, trusted }),
      }).then((r) => j<{ who: string; trusted: boolean }>(r)),
    closePair: (token: string) =>
      af(`/v1/pair/${encodeURIComponent(token)}`, { method: "DELETE" }).then((r) => j<{ closed: boolean }>(r)),
    pairFeed: (token: string, before?: number) =>
      af(`/v1/pair/${encodeURIComponent(token)}/feed${before ? `?before=${before}` : ""}`).then((r) => j<PairFeed>(r)),
    /** a JPEG for the next note; sendNote names it by this id */
    addPairImage: (token: string, picture: Blob) =>
      af(`/v1/pair/${encodeURIComponent(token)}/images`, {
        method: "POST", headers: { "content-type": "image/jpeg" }, body: picture,
      }).then((r) => j<{ id: number }>(r)),
    pairImage: async (token: string, id: number) => {
      const r = await af(`/v1/pair/${encodeURIComponent(token)}/images/${id}`);
      if (!r.ok) throw new Error(`${r.status}`);
      return r.blob();
    },
    sendNote: async (token: string, text: string, nodeId?: string, images: number[] = []) => {
      const signed = nodeId
        ? await signedStatement(signer, { kind: "note", node_id: nodeId, text, ts: new Date().toISOString() })
        : undefined;
      const r = await af(`/v1/pair/${encodeURIComponent(token)}/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, ...(signed ? { signed } : {}), ...(images.length ? { images } : {}) }),
      });
      return j<{ id: number }>(r);
    },
    seedPair: () =>
      af("/v1/demo/seed-pair", { method: "POST" }).then((r) => j<{ token: string; node_id: string }>(r)),
    setupHealth: () =>
      af("/v1/setup-health").then((r) => j<{ checks: SetupHealthCheck[] }>(r)),
    seedSetupHealth: () =>
      af("/v1/demo/seed-setup-health", { method: "POST" }).then((r) => j<{ check_id: string }>(r)),
    seedSkillTry: () =>
      af("/v1/demo/seed-skill-try", { method: "POST" }).then((r) => j<{ node: string; run: string }>(r)),
    wrapScan: (files: { path: string; content: string }[]) =>
      af("/v1/wrap/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ files }),
        // `skipped` names the .py files the parser could not read. They are part
        // of the answer: a tool in a skipped file is absent from the config, and
        // undeclared is denied.
      }).then((r) => j<{ tools: WrapTool[]; skipped: { path: string; reason: string }[] }>(r)),
    // A hand-written config, read as Replay and Safe to ship? read it — 400
    // naming the field when it is wrong (Policy's split view, as you type)
    checkConfig: (config: unknown) =>
      af("/v1/config/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ config }),
      }).then((r) => j<{ ok: true; tools: string[] }>(r)),
    // `policy`: what Policy decides beyond the manifests — per-tool consequence
    // classes and per-argument always-fine lists — written into governance.yaml
    wrapManifests: (tools: (Omit<Partial<WrapTool>, "guess"> & { id: string; effect: WrapEffect })[],
                    policy?: { consequence_overrides?: Record<string, string>;
                               value_policies?: Record<string, Record<string, string[]>> }) =>
      af("/v1/wrap/manifests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tools, ...(policy ?? {}) }),
      }).then((r) => j<WrapManifestsBundle>(r)),

    // ── Axor Lab cross-links (CP → Lab incident export, Lab → CP deploy) ──────
    labPackage: async (runId: string): Promise<LabPackageResult> => {
      const r = await af(`/v1/runs/${encodeURIComponent(runId)}/lab-package`);
      if (r.status === 422) {
        const body = (await r.json()) as { detail?: { reasons?: string[] } };
        return { ok: false, reasons: body.detail?.reasons ?? ["run is not convertible"] };
      }
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return { ok: true, pkg: (await r.json()) as Record<string, unknown> };
    },
    labDeploy: async (pkg: Record<string, unknown>): Promise<LabDeployResult> => {
      const r = await af("/v1/lab/deploy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(pkg),
      });
      if (r.status === 422) {
        const body = (await r.json()) as { detail?: { reasons?: string[] } };
        return { ok: false, reasons: body.detail?.reasons ?? ["package rejected"] };
      }
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return {
        ok: true,
        ...(await r.json()) as {
          package_id: string;
          pins_created: number;
          pins_replayable: number;
          pins_skipped: LabSkippedPin[];
          policy_stored: boolean;
          already_deployed: boolean;
        },
      };
    },
    labDeploys: () => af("/v1/lab/deploys").then((r) => j<LabDeploySummary[]>(r)),

    // ── EvidenceCase share / export (spec 8.3) ─────────────────────────────────
    shareCase: (runId: string, caseIndex: number) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/cases/${caseIndex}/share`, { method: "POST" }).then(
        (r) => j<{ token: string; url: string }>(r),
      ),
    // the links handed out (one run's, when named) — each opens a case without an account
    shareLinks: (runId?: string) =>
      af(`/v1/share-links${runId ? `?run_id=${encodeURIComponent(runId)}` : ""}`).then((r) =>
        j<{ links: { token: string; run_id: string; case_index: number; revoked: boolean;
                     created_ts: string; url: string }[] }>(r)),
    revokeShare: (token: string) =>
      af(`/v1/share/${encodeURIComponent(token)}`, { method: "DELETE" }).then((r) => j<{ revoked: string }>(r)),
    // Fetch the export with header auth (so an expired token refreshes like any
    // other request) and hand back a local object URL to open.
    exportBlobUrl: async (runId: string, caseIndex: number, format: "html" | "pdf" = "html") => {
      const r = await af(
        `/v1/runs/${encodeURIComponent(runId)}/cases/${caseIndex}/export?format=${format}`);
      if (!r.ok) throw new Error(`export failed (${r.status})`);
      return env.blobUrl(await r.blob());
    },
    exportUrl: (runId: string, caseIndex: number, format: "html" | "pdf" = "html") =>
      withToken(`/v1/runs/${encodeURIComponent(runId)}/cases/${caseIndex}/export?format=${format}`),

    // ── notifications (spec 16) ────────────────────────────────────────────────
    subscribeNotifications: (
      url: string, triggers: string[], debounceSeconds = 0,
      routing?: { label?: string; nodePattern?: string },
    ) =>
      af("/v1/notifications/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url, triggers, debounce_seconds: debounceSeconds,
          ...(routing?.label ? { label: routing.label } : {}),
          ...(routing?.nodePattern ? { node_pattern: routing.nodePattern } : {}),
        }),
      }).then((r) => j<{ subscribed: string; triggers: string[] }>(r)),
    // A registered webhook used to fire forever: there was no way to remove one
    // short of editing the database, while the body it receives carries node
    // ids, levels, a permalink, and for license_expiring the licensed org.
    // one test alert to a subscribed channel, now
    testNotification: (url: string) =>
      af("/v1/notifications/test", { method: "POST", headers: { "content-type": "application/json" },
                                     body: JSON.stringify({ url }) }).then((r) => j<{ sent: string }>(r)),
    unsubscribeNotifications: (url: string) =>
      af("/v1/notifications/unsubscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      }).then((r) => j<{ unsubscribed: string; removed: number }>(r)),
    listSubscriptions: () =>
      af("/v1/notifications/subscriptions").then((r) =>
        j<{ url: string; triggers: string[]; debounce_seconds: number;
            label: string; node_pattern: string }[]>(r),
      ),
    deadLetters: () =>
      af("/v1/notifications/dead-letters").then((r) => j<DeadLetter[]>(r)),
    // ── web push (docs/push-v0.1.md): this browser's push subscription ───────
    // (the laptop's POST /v1/remote/hosts/{machine}/notify is not a client's)
    pushKey: () => af("/v1/notifications/push/key").then((r) => j<PushKey>(r)),
    pushDevices: () => af("/v1/notifications/push/devices").then((r) => j<{ devices: PushDevice[] }>(r)),
    // 201 {id}; the same endpoint again updates the record
    pushRegister: (body: PushRegisterRequest) =>
      af("/v1/notifications/push/devices", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<{ id: string }>(r)),
    pushUpdate: (id: string, body: PushUpdateRequest) =>
      af(`/v1/notifications/push/devices/${encodeURIComponent(id)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<Partial<PushDevice>>(r)),
    // the answer's body is not the point (a 204 has none): ok, or an ApiError
    pushRemove: (id: string) =>
      af(`/v1/notifications/push/devices/${encodeURIComponent(id)}`, { method: "DELETE" })
        .then((r) => (r.ok ? undefined : j<never>(r))),
    // a `kind: "test"` push to this device, now
    pushTest: (id: string) =>
      af(`/v1/notifications/push/devices/${encodeURIComponent(id)}/test`, { method: "POST" })
        .then((r) => (r.ok ? r.text().then((t) => (t ? JSON.parse(t) as Record<string, unknown> : {})) : j<never>(r))),

    // ── org features (EE): scheduled corpus CI + history ───────────────────────
    regressionHistory: (limit = 50) =>
      af(`/v1/regression/history?limit=${limit}`).then((r) =>
        j<{ created_ts: string; source: string; regressed: number; escaped: number;
            unanchored: number; skipped: number; total: number;
            safe_to_ship: boolean }[]>(r),
      ),
    getRegressionSchedule: () =>
      af("/v1/regression/schedule").then((r) =>
        j<{ enabled: boolean; interval_hours: number | null;
            last_run_ts: string | null; ee_active: boolean }>(r),
      ),
    putRegressionSchedule: (enabled: boolean, intervalHours: number, config: Record<string, unknown>) =>
      af("/v1/regression/schedule", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled, interval_hours: intervalHours, config }),
      }).then((r) => j<{ enabled: boolean; interval_hours: number }>(r)),
    // what a card checkout opened here carries — self-hosted, the hash of the
    // install's claim secret, so the license it pays for comes back here
    licenseCheckout: () =>
      af("/v1/license/checkout", { method: "POST" })
        .then((r) => j<{ org: string; hosted: boolean; claim: string | null }>(r)),
    // self-hosted: fetch the license a checkout paid for, now
    licenseClaim: () =>
      af("/v1/license/claim", { method: "POST" })
        .then((r) => j<{ installed: boolean; active: boolean }>(r)),
    licenseStatus: () =>
      af("/v1/license/status").then((r) =>
        j<{
          active: boolean;
          // Whether the DEPLOYMENT pins a vendor public key (AXOR_VENDOR_PUBKEY).
          // Without one no license can be checked at all — a different problem
          // from "no license yet", with a different fix, and the panel has to be
          // able to say which.
          vendor_key_configured: boolean;
          // The organization a license must name to activate here (AXOR_ORG).
          // Empty means ANY vendor-signed license activates, including one issued
          // to somebody else — which the panel has to be able to say.
          licensed_to?: string;
          // Whether this deployment renews itself and reports usage, or whether
          // somebody has to remember to paste a new license every term.
          auto_renewal?: boolean;
          usage_reporting?: boolean;
          // the vendor's own hosted plane (AXOR_HOSTED)
          hosted?: boolean;
          // self-hosted: what is still missing before a plan can be bought by card
          card_checkout_blocker?: string | null;
          // self-hosted: a card plan was bought here — the install fetches its license
          card_plan?: boolean;
          // self-hosted: a checkout was opened here and no license fetched yet
          claim_open?: boolean;
          organization?: string;
          workspace_tier?: string;
          governed_node_ceiling?: number;
          self_hosted_runner?: boolean;
          expires_at?: string;
          // Counted from today, so the panel does not make the operator do date
          // arithmetic on the one number that has a deadline attached.
          days_remaining?: number;
          expired?: boolean;
        }>(r),
      ),

    // ── governed-node usage, and the statement drawn from it ───────────────────
    // Their fleet history and their own bill. Both were reachable only by curl:
    // measured, priced, tested, and invisible to the customer they are about.
    entitlements: () => af("/v1/license/entitlements").then((r) => j<Entitlements>(r)),
    chooseAgentFamily: (agent: string) =>
      af("/v1/license/agent-family", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent }),
      }).then((r) => j<{ agent_family: string }>(r)),
    billing: () => af("/v1/license/billing").then((r) => j<BillingReport>(r)),
    // the workspace's audit trail (admin): who did what to whose agent
    audit: (q: { action?: string; who?: string; target?: string; since?: string; limit?: number } = {}) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
      return af(`/v1/audit?${p}`).then((r) => j<{ items: AuditItem[]; total: number; actions: string[]; window_days?: number | null }>(r));
    },
    auditRetention: () => af("/v1/audit/retention").then((r) => j<{ days: number | null }>(r)),
    setAuditRetention: (days: number | null) =>
      af("/v1/audit/retention", { method: "PUT", headers: { "content-type": "application/json" },
                                   body: JSON.stringify({ days }) })
        .then((r) => j<{ days: number | null; pruned: number }>(r)),
    auditReport: (month: string) =>
      af(`/v1/audit/report?month=${encodeURIComponent(month)}`).then((r) => j<AuditReport>(r)),
    // the whole trail as a file — fetched with the session's token, saved by the page
    auditExport: async (format: "csv" | "jsonl", since?: string): Promise<{ blob: Blob; name: string }> => {
      const r = await af(`/v1/audit/export?format=${format}${since ? `&since=${encodeURIComponent(since)}` : ""}`);
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1] ?? `axor-audit.${format}`;
      return { blob: await r.blob(), name };
    },
    // Enterprise: a period of the whole governed surface as one document, and
    // the legal holds that keep its evidence alive
    compliancePack: async (from: string, to: string, format: "json" | "html" = "json",
                           sign?: string): Promise<{ blob: Blob; name: string }> => {
      // signed by default when this browser is armed to sign (a signing key chosen)
      const key = sign ?? (signer.armed() ? env.signingKeyId() : "");
      const q = new URLSearchParams({ from, to, format, ...(key ? { sign: key } : {}) });
      const r = await (key ? afSigning : af)(`/v1/audit/compliance?${q}`);
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") ?? "")?.[1]
        ?? `axor-compliance.${format}`;
      return { blob: await r.blob(), name };
    },
    // walk the audit trail's hash chains: whole, or where one breaks
    verifyTrail: () => af("/v1/audit/verify").then((r) => j<{ ok: boolean; chains: Record<string, {
      ok: boolean; rows: number; unchained?: number; broken_at?: number; reason?: string;
      head?: { id: number; hash: string } | null }> }>(r)),
    holds: () => af("/v1/audit/holds").then((r) => j<{ holds: Hold[] }>(r)),
    placeHold: (reason: string) =>
      af("/v1/audit/holds", { method: "POST", headers: { "content-type": "application/json" },
                              body: JSON.stringify({ reason }) }).then((r) => j<Hold>(r)),
    releaseHold: (holdId: string) =>
      af(`/v1/audit/holds/${encodeURIComponent(holdId)}`, { method: "DELETE" })
        .then((r) => j<Hold>(r)),
    // the workspace's limit on developer seats (admin); null for none
    setSeatCap: (cap: number | null) =>
      af("/v1/license/seat-cap", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ cap }),
      }).then((r) => j<{ seat_cap: number | null; used?: number }>(r)),

    // ── operator interventions over the plane (spec §12) ───────────────────────
    appendFact: async (nodeId: string, fact: Record<string, unknown>) => {
      // Facts are signed with version=0 (they carry no optimistic version — the
      // adapter signs (node_id, 0, body=fact, timestamp)).
      // signed like a command: this browser's own operator key first, else the
      // vault's — and the fact's own "who" is that signer, not a fixed "op_ui"
      // (QA-122)
      const { body } = await signFact(signer, nodeId, fact);
      const r = await af(`/v1/plane/${encodeURIComponent(nodeId)}/facts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return j<{ appended: boolean }>(r);
    },
    // The blast-radius kill switch, and the third operator action the plane
    // verifies a signature for. It was the one the client did not sign: a bare
    // POST with no body, which a signed deployment answers 409 ("stale version
    // None") — so on exactly the deployments the vault exists for, Cascade stop
    // did not work at all. The dev posture has an empty keyring and takes the BFS
    // fallback, which ignores the body, so nothing ever surfaced it.
    //
    // The signed payload is the delta the backend rebuilds, not one the client
    // invents: `{stopped: true, cascade: true}` to the subtree ROOT — the tree
    // distributes the signal child-ward along spawn edges (spec v2 Ch.4 §6).
    cascadeStop: async (nodeId: string, version: number) => {
      // this browser's own operator key first, else the vault's (QA-122)
      const { body, signed } = await signCascadeStop(signer, nodeId, version);
      const r = await af(`/v1/plane/${encodeURIComponent(nodeId)}/cascade-stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return j<{ stopped: string[]; count: number; mode?: string }>(r)
        .catch((e: unknown) => { throw commandRefusal(e, !!signed); });
    },

    // The node's last behavioral health check, plus the series behind it. `latest`
    // is null until a node has posted one — "no check yet", which is not the same
    // as a healthy agent. This is drift, never an Eval metric (ui-spec 8.2).
    probeReport: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/probe-report`).then((r) =>
        j<{ latest: ProbeHealth | null; history: ProbeCheck[];
            drift_case: DriftCase | null }>(r)),

    // The fleet over the last 24 h, and the newest events across it.
    fleet: () => af("/v1/plane/fleet").then((r) => j<FleetSummary>(r)),
    activity: () => af("/v1/plane/activity").then((r) => j<{ events: ActivityEvent[] }>(r)),

    // What the node confirmed about operator commands (its own acks).
    nodeJournal: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/journal`).then((r) =>
        j<{ entries: { ts: string; kind: string; payload: Record<string, unknown>; run_id: string }[] }>(r)),

    // The node's agent runs, newest first (keepalive runs excluded).
    nodeRuns: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/runs`).then((r) => j<{ runs: NodeRun[] }>(r)),

    // What the localizer proposed, what is in flight, and how past heals ended.
    repair: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/repair`).then((r) => j<RepairState>(r)),

    // Self-heal, in the two steps it actually is.
    //
    // The first asks the plane to SHAPE the cut: axor-probe's `excision_request`
    // turns the node's proposal into a `pending_excision` body, refusing one that
    // the proposal does not authorize (422). It writes nothing.
    //
    // The second is the ordinary signed command door — the same one Control uses
    // to pause a node — carrying that body. It has to be this door: an excision
    // is an operator instruction to delete part of a running agent's context, and
    // a route that wrote it without a signature would be the unsigned way into
    // the channel the operator keyring exists to protect.
    //
    // Until this existed, "Self-heal" appended an operator_attestation fact and
    // told the operator to await a verifying re-probe. Nothing had been cut.
    selfHeal: async (
      nodeId: string, reason: string, includeEscalated = false,
    ) => {
      const shaped = await af(`/v1/plane/${encodeURIComponent(nodeId)}/repair/excision-request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason, include_escalated: includeEscalated }),
      }).then((r) => j<{ state: Record<string, unknown>; version: number }>(r));
      return api.command(nodeId, shaped.version, shaped.state);
    },

    // ── governed node: a real axor-core IntentLoop wired to the plane ──────────
    spawnGoverned: () =>
      af("/axor/governed/spawn", { method: "POST", headers: uploadAs() }).then(
        (r) => j<{ node_id: string; run_id: string; events: number; denials: number; ttl_seconds: number;
               leaves_at: string }>(r),
      ),

    // ── demo: seed adapter-fidelity runs (recorded verdicts + provenance) ──────
    incidents: (q: { kind?: string; status?: string; agent?: string; since?: string; examples?: "1" } = {}) => {
      const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
      return af(`/v1/incidents?${qs}`).then((r) => j<{
        items: IncidentItem[]; new: Record<IncidentKind, number>; needs_a_look: number;
        // each kind's count under the status and agent asked for, before the kind filter
        counts: Record<IncidentKind, number> }>(r));
    },
    // "not a problem — don't flag this again" (detail may hold * as a wildcard)
    muteIncident: (m: { kind: IncidentKind; what: string; detail: string; on?: boolean }) =>
      af("/v1/incidents/mute", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(m),
      }).then((r) => j<{ muted: { kind: string; what: string; detail: string; ts: string }[] }>(r)),
    incidentMutes: () => af("/v1/incidents/mute").then((r) =>
      j<{ muted: { kind: IncidentKind; what: string; detail: string; ts: string }[] }>(r)),
    /** every new item of a kind at once (the Inbox's observe-mode line) */
    setIncidentStatusAll: (kind: string, status: IncidentStatus) =>
      af("/v1/incidents/status/all", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, status }),
      }).then((r) => j<{ kind: string; status: IncidentStatus; set: number }>(r)),
    setIncidentStatus: (id: string, status: IncidentStatus) =>
      af("/v1/incidents/status", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, status }),
      }).then((r) => j<{ id: string; status: IncidentStatus }>(r)),
    chaos: () => af("/v1/chaos").then((r) => j<{ runs: ChaosRun[]; modes: string[]; schedule: ChaosSchedule;
      armed?: ChaosArmed[]; answered?: ChaosAnswer[] }>(r)),
    chaosTools: (node: string) =>
      af(`/v1/chaos/tools/${encodeURIComponent(node)}`).then((r) => j<{ tools: string[] }>(r)),
    chaosArm: (nodes: string[], tool?: string, mode?: string) =>
      af("/v1/chaos/arm", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodes, ...(tool ? { tool } : {}), ...(mode ? { mode } : {}) }),
      }).then((r) => j<{ armed: { node_id: string; faults: { tool: string; mode: string }[] }[];
                         skipped: { node_id: string; reason: string }[] }>(r)),
    chaosSchedule: (body: { enabled: boolean; interval_hours: number; nodes: string[]; modes: string[] }) =>
      af("/v1/chaos/schedule", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then((r) => j<unknown>(r)),
    // The tour's end: the examples leave once the workspace's own agents have reported (QA-466).
    dropExamples: () =>
      af("/v1/demo/examples", { method: "DELETE" }).then((r) => j<{ dropped: boolean }>(r)),
    seedProdIncident: () =>
      af("/v1/demo/seed-prod-incident", { method: "POST" }).then(
        (r) => j<{ seeded: string[]; node: string; at: string }>(r),
      ),
    searchSteps: (q: StepQuery) => {
      const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
      // `tools`: every tool called among the steps scanned, the most called first
      return af(`/v1/runs/search?${qs}`).then((r) =>
        j<{ steps: FoundStep[]; scanned: number; more: boolean; tools?: string[] }>(r));
    },
    seedAdapterRuns: () =>
      af("/v1/demo/seed-adapter-runs", { method: "POST" }).then(
        (r) => j<{ seeded: string[]; config: Record<string, unknown> }>(r),
      ),

    // ── per-run value provenance & attestations (spec decision 6) ──────────────
    runProvenance: (runId: string, focus: string, k = 2, limit = 100) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/provenance` +
         `?focus=${encodeURIComponent(focus)}&k=${k}&limit=${limit}`).then(
        (r) => j<GraphKhop>(r),
      ),
    nodeCoverage: (nodeId: string) =>
      af(`/v1/plane/${encodeURIComponent(nodeId)}/coverage`).then(
        (r) => j<NodeCoverage>(r),
      ),
    runAttestations: (runId: string, ref: string) =>
      af(`/v1/runs/${encodeURIComponent(runId)}/attestations` +
         `?ref=${encodeURIComponent(ref)}`).then(
        (r) => j<BranchAttestation[]>(r),
      ),

    // ── EE license (monetization 4) ────────────────────────────────────────────
    // The vendor public key is NOT sent: the trust root is deployment config
    // (AXOR_VENDOR_PUBKEY), and a signature checked against a key supplied in the
    // same request proves nothing. A 200 here means verified AND active.
    verifyLicense: (licenseJson: string) =>
      af("/v1/license/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ license_json: licenseJson }),
      }).then((r) => j<LicenseInfo>(r)),

    // ── auth: local token + scoped API keys (architecture section 9) ───────────
    // Move a guest session's work into the signed-in account.
    claimGuest: (guestToken: string) =>
      af("/v1/auth/claim-guest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ guest_token: guestToken }),
      }).then((r) => j<{ claimed: boolean; moved: Record<string, number> }>(r)),

    // a workspace's own vault tokens (Settings → security): which are set, never the token
    vaultTokens: () =>
      af("/v1/vault/tokens").then((r) => j<Record<"creds" | "signing", {
        set: boolean; since: string | null; by: string | null; deployment: boolean }>>(r)),
    makeVaultToken: (which: "creds" | "signing") =>
      af(`/v1/vault/tokens/${which}`, { method: "POST" })
        .then((r) => j<{ subsystem: string; token: string; header: string }>(r)),
    dropVaultToken: (which: "creds" | "signing") =>
      af(`/v1/vault/tokens/${which}`, { method: "DELETE" }).then((r) => j<{ set: boolean }>(r)),
    securityPosture: () =>
      af("/v1/security/posture").then((r) => j<{
        items: { id: string; ok: boolean; what: string; fix: string }[]; signing: string;
      }>(r)),
    authStatus: () =>
      af("/v1/auth/status").then((r) =>
        j<{ auth_enabled: boolean; authenticated: boolean; scopes: string[];
            guest_sessions?: boolean; guest?: boolean; operator?: boolean;
            accounts?: boolean; runner?: boolean }>(r),
      ),
    listKeys: () =>
      af("/v1/keys").then((r) =>
        j<{ key_id: string; scopes: string[]; label: string; created_ts: string;
            node_id?: string | null }[]>(r),
      ),
    // `nodeId` binds the key to ONE governed node: the plane then refuses it for
    // any other, so a compromised node cannot forge its neighbour's heartbeat,
    // level or health verdict. Omit it for a fleet-wide operator key.
    createKey: (scopes: string[], label: string, nodeId?: string) =>
      af("/v1/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(nodeId ? { scopes, label, node_id: nodeId } : { scopes, label }),
      }).then((r) =>
        j<{ key_id: string; secret: string; scopes: string[]; node_id: string | null }>(r),
      ),
    // A member's own key for their machine: ingest only, minted and revoked by
    // them (an owner sees every key in listKeys).
    // what the workspace is for: the menu and onboarding follow it, for every teammate
    workspace: () => af("/v1/workspace").then((r) =>
      j<{ journey: "coding" | "production" | "both" | null; work_started?: boolean }>(r)),
    setWorkspaceJourney: (journey: string) =>
      af("/v1/workspace/journey", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ journey }),
      }).then((r) => j<{ journey: string }>(r)),
    createMyKey: () =>
      af("/v1/keys/mine", { method: "POST" }).then((r) =>
        j<{ key_id: string; secret: string; scopes: string[]; node_id: string | null }>(r)),
    myKeys: () =>
      af("/v1/keys/mine").then((r) =>
        j<{ key_id: string; label: string; created_ts: string; scopes: string[] }[]>(r)),
    // a removed teammate's (or a new viewer's) own keys, revoked — identity keeps
    // the people, the plane the keys, so the Team page calls both
    revokeKeysOf: (userId: string) =>
      af(`/v1/keys/of/${encodeURIComponent(userId)}`, { method: "DELETE" }).then((r) => j<{ revoked: string[] }>(r)),
    revokeMyKey: (keyId: string) =>
      af(`/v1/keys/mine/${encodeURIComponent(keyId)}`, { method: "DELETE" }).then((r) => j<{ revoked: string }>(r)),
    // a key's role, changed in place: same secret, different authority
    setKeyScopes: (keyId: string, scopes: string[]) =>
      af(`/v1/keys/${encodeURIComponent(keyId)}`, {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ scopes }),
      }).then((r) => j<{ key_id: string; scopes: string[] }>(r)),
    revokeKey: (keyId: string) =>
      af(`/v1/keys/${encodeURIComponent(keyId)}`, { method: "DELETE" }).then((r) => j<{ revoked: string }>(r)),
    // Every mint and revoke, newest first. `listKeys` answers "what exists now",
    // which a revoke erases; this answers "what was issued", which it does not.
    keysAudit: (limit = 8) =>
      af(`/v1/keys/audit?limit=${limit}`).then((r) =>
        j<
          {
            audit_id: number;
            action: "mint" | "revoke";
            ts: string;
            key_id: string;
            scopes?: string[];
            node_id?: string | null;
            label?: string;
            by: { kind: string; id: string | null; email?: string };
          }[]
        >(r),
      ),
  };
  return api;
}

/** The client: every endpoint, as `createApi` builds it. */
export type Api = ReturnType<typeof createApi>;
