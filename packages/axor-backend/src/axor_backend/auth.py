"""Product auth — local token + scoped API keys (architecture section 9).

Two credentials, both bearer tokens on the Authorization header:

- **Local token** (`AXOR_API_TOKEN`): the operator's master secret for a
  self-hosted deployment. It carries every scope. Set it and auth turns on;
  leave it unset and the backend is open (dev / the compose default), the same
  opt-in posture as `AXOR_ALLOW_UNSIGNED`.
- **Scoped API keys**: minted by the operator for connections (the proxy's
  ingest key, a read-only dashboard key). Stored hashed; a key carries a subset
  of scopes. This is the "scoped API keys for connections" half of §9.

This is access control (who may call the API), distinct from and composed with
the plane's ed25519 command signing (integrity of an operator action even
against a compromised backend, protocol §6): a caller must both be authorized
here AND present a valid signature there for a plane command to take effect.

Scopes (least-privilege): ``read`` < ``ingest`` < ``operate`` < ``admin``.
Higher scopes do not imply lower ones — a key lists exactly what it may do; the
master token is the only all-scope principal.

Two rules keep the ladder from leaking:

- **Reading can be privileged.** ``_READ_POLICY`` is consulted before the
  GET-defaults-to-read rule, so credential listing and the vault's inventory
  surfaces are gated too. A policy entry that only guards writes does not guard
  a surface whose *contents* are the secret.
- **A key may be bound to one node.** Scopes say what a credential may do;
  :attr:`Principal.node_id` says who it may do it AS. The plane checks it on
  every upstream write, so an ingest key issued to one governed node cannot
  forge its neighbour's telemetry.
"""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass

SCOPES = frozenset({"read", "ingest", "operate", "admin"})
# A requirement either scope meets: what a person reading the plane and an
# agent's own key both need (see _AGENT_READS).
READ_OR_INGEST = "read|ingest"


def policy_path(path: str, root_path: str = "") -> str:
    """The path the policy tables below are written against.

    Every table here matches on a prefix of the request path, so the policy is
    only as good as the agreement between the string it matches and the string
    the router matches. Two ways they came apart:

    * **A deployment mounted under a prefix.** ASGI hands the app the FULL path
      and names the mount in ``root_path``; the router strips it before matching
      routes, and this module did not. Behind ``uvicorn --root-path /api`` —
      an ordinary reverse-proxy setup — ``GET /api/v1/keys`` matched no entry
      and fell through to the GET-defaults-to-`read` rule, so a READ-ONLY key
      listed every credential in the deployment. Writes fell to the unknown-path
      default of `operate`, which mints API keys and enrolls vault credentials.
      Nothing logged anything: the request was authorized, at the wrong bar.
    * **Redundant separators.** ``//v1/keys`` starts with neither ``/v1/keys``
      nor any other entry. Starlette happens not to route it, so it 404s rather
      than escalating — but that is the router's behaviour saving the policy,
      not the policy being right, and it would stop being true the day anything
      in front normalizes.

    So the policy matches a canonical path: mount prefix removed, empty segments
    dropped, ``.`` and ``..`` resolved without escaping the root. Resolving
    ``..`` here can only make the policy STRICTER than the router (which does
    not resolve it): a path the router will 404 may be judged by the scope of
    the route it spells, never the other way round.
    """
    if root_path and path.startswith(root_path):
        # only if the server has not already stripped it (ASGI says it has not)
        path = path[len(root_path):]
    segments: list[str] = []
    for segment in path.split("/"):
        if not segment or segment == ".":
            continue
        if segment == "..":
            if segments:
                segments.pop()
            continue
        segments.append(segment)
    canonical = "/" + "/".join(segments)
    # a trailing slash is meaningful to `endswith` matching, so it is kept
    return canonical + "/" if path.endswith("/") and canonical != "/" else canonical

_READ_METHODS = ("GET", "HEAD", "OPTIONS")

# Reads whose CONTENTS are privileged, matched BEFORE the "GET defaults to
# read" rule. Without this the read default silently outranks the write table
# below, and a policy entry meant to guard a surface only guards writing to it.
# Everything not listed here reads with `read`.
_READ_POLICY: tuple[tuple[str, str], ...] = (
    # What every coding-agent sidecar fetches — on a developer's ingest key,
    # the only credential it holds (the skills it must refuse).
    ("/v1/coding/policy", "ingest"),
    # ...and the skills turned on for the team, which it installs
    ("/v1/coding/skill-bundles/", "ingest"),
    # ...and the notes a pair session sent its agent
    ("/v1/coding/notes/", "ingest"),
    ("/v1/coding/memory", "ingest"),     # the team's memory, given at session start
    # A member's own keys (routers/keys: only what they minted themselves).
    ("/v1/keys/mine", "ingest"),
    # Listing keys is credential enumeration: ids, scopes, labels, dates.
    ("/v1/keys", "admin"),
    # The team's runners and their keys' ids: an owner's or admin's (checked by
    # role in the handler, permissions.require_admin)
    ("/v1/runners", "operate"),
    # Who did what to whose agent — and the export of it: an owner or admin
    # (checked by role in the handler, permissions.require_admin).
    ("/v1/audit", "operate"),
    # The links handed out to people outside the workspace: each token opens a
    # case without an account, so the list is an operator's, not a reader's.
    ("/v1/share-links", "operate"),
    # Every enrolment with the nodes allowed to dispense it — the map of which
    # node can reach which tool credential.
    ("/v1/vault/creds/health", "admin"),
    # The record of who requested a signature over what.
    ("/v1/vault/signing/audit", "admin"),
    # The same record for the other subsystem: what every dispensed credential
    # was fetched for, which run, and whether the attestation was signed.
    ("/v1/vault/creds/audit", "admin"),
    # Which node's attestations verify against which key. Pubkeys are not
    # secrets, but the map of registered nodes is the same operational config as
    # the enrolment inventory above.
    ("/v1/vault/creds/node-keys", "admin"),
    # The key to seal against is public, but whether this deployment is in
    # envelope mode at all is the shape of its custody — same bar as the rest.
    ("/v1/vault/creds/sealing-key", "admin"),
    # Which subsystems have a workspace token, when and by whom: never the token,
    # but the shape of the vault's walls — the admin's, like the rest.
    ("/v1/vault/tokens", "admin"),
    # Pubkeys are explicitly NOT secrets (vault_signing module docstring), but
    # the per-key operator allowlist is operational config, so: not `read`.
    ("/v1/vault/signing/keys", "operate"),
)

# (prefix, suffix, scope) for writes whose parent prefix would otherwise assign
# too low a bar. Matched before _WRITE_POLICY, so a privileged sub-route is not
# swallowed by its parent's scope.
_ROUTE_POLICY: tuple[tuple[str, str, str], ...] = (
    # Adapter-side plane posts (the node reporting in / acking a one-shot) are
    # ingest — a governed node's key must be able to heartbeat. Operator actions
    # on the plane (command / facts / cascade-stop) stay operate.
    ("/v1/plane/", "/telemetry", "ingest"),
    ("/v1/plane/", "/consumed", "ingest"),
    # A health check is the node reporting about ITSELF, out-dial, exactly like
    # telemetry — the plane has no inbound path into a runtime and a battery is
    # no exception. Left at `operate` it was unreachable by the only credential
    # a node has, and axor-wrap treats a 4xx here as a programming error and
    # raises, so the battery crashed instead of degrading.
    ("/v1/plane/", "/probe-report", "ingest"),
    # Same shape again: a node's own sentinel posting the reputation it computed
    # across sessions. Out-dial, about itself, on the node's own credential. The
    # plane cannot compute this and must not — the cycle runs where the agent
    # runs (ui-spec §12.0) — so `operate` here would mean the only party that
    # HAS the snapshot is the one party that cannot post it.
    ("/v1/plane/", "/reputation", "ingest"),
    # A node saying what it is (production agent / coding session / tree run):
    # out-dial, about itself, on its own credential — like telemetry.
    ("/v1/plane/", "/profile", "ingest"),
    # ...and, a coding session, what it spent so far (priced from the catalog)
    ("/v1/plane/", "/usage", "ingest"),
    # ...and, a coding session, what it was asked first: its title
    ("/v1/plane/", "/title", "ingest"),
    # ...and, a proxy, which of its tools' new addresses wait for a signature
    ("/v1/plane/", "/addresses", "ingest"),
    # Influence ranking is subgraph ablation: replay with one value excised.
    # Its siblings /v1/replay and /v1/regression are `read` for exactly that
    # reason; this one inherited `ingest` from the /v1/runs/ prefix, so a
    # read-only dashboard key could replay a trace but not rank it.
    ("/v1/runs/", "/influence", "read"),
    # Minting a share link publishes an EvidenceCase behind an unauthenticated
    # read token. That is an operator decision, not part of uploading a trace —
    # otherwise the proxy's ingest key doubles as a publishing credential.
    ("/v1/runs/", "/share", "operate"),
    # Remote sessions (routers/remote_api): a laptop reporting what its
    # terminals show is the machine's personal key, out-dial, about itself...
    ("/v1/remote/hosts/", "/up", "ingest"),
    # ...and typing into one of them is a person's act. `operate` is the floor;
    # the handler also refuses every API key (personal keys carry operate).
    ("/v1/remote/hosts/", "/send", "operate"),
    # pairing a device with a laptop: a person on the phone asks (operate, and
    # the handler refuses API keys), the laptop decides on its own key
    ("/v1/remote/hosts/", "/pair", "operate"),
    # what its owner has seen of a session: their own mark, whatever their role
    ("/v1/remote/hosts/", "/seen", "read"),
    # ...or the laptop's own page leaves a code to type (a person, like /pair)
    ("/v1/remote/hosts/", "/pair-code", "operate"),
    ("/v1/remote/hosts/", "/decision", "ingest"),
    ("/v1/remote/hosts/", "/notify", "ingest"),   # the laptop: a session waits
    # a swarm's host reports on its own key, and the client's signer answers
    # the controller's orders on its own (routers/swarms_api)
    ("/v1/swarms/", "/report", "ingest"),
    ("/v1/swarms/", "/answer", "ingest"),
    ("/v1/swarms/", "/gates", "ingest"),     # a gate runner posts its signed result
    # the program gateway reports its legs and members (routers/programs_api)
    ("/v1/programs/", "/report", "ingest"),
    ("/v1/programs/", "/finish", "ingest"),
    # a laptop posts where the issues it leads are (routers/factory_api)
    ("/v1/factory/", "/report", "ingest"),
    ("/v1/remote/hosts/", "/notes-waiting", "ingest"),  # the laptop: notes for idle sessions
)

# Method+path prefix -> required scope for WRITES. First match wins.
# Open paths (no auth even when enabled) are handled separately below.
_WRITE_POLICY: tuple[tuple[str, str], ...] = (
    ("/v1/ingest/", "ingest"),
    # claiming your own guest work into your account: any signed-in member
    ("/v1/auth/claim-guest", "read"),
    ("/v1/wrap/", "ingest"),          # code analysis, not an operational command
    ("/v1/runs/", "ingest"),          # POST .../evidence
    ("/v1/pins/", "ingest"),
    # a tree run posts its own snapshot, like a node its trace
    ("/v1/trees/", "ingest"),
    # a swarm's spec and commands: what an operator signed (routers/swarms_api)
    ("/v1/swarms/", "operate"),
    ("/v1/swarm-settings", "operate"),   # what one's next swarm starts with
    # a program: what its owner signed (routers/programs_api)
    ("/v1/programs/", "operate"),
    # asking for a colleague's computer, or ending it; then the two computers
    # say their steps with their own keys (routers/neighbours_api)
    ("/v1/neighbours/end", "operate"),
    ("/v1/neighbours/", "ingest"),
    ("/v1/neighbours", "operate"),
    # one swarm's computer asks another's, sealed (routers/relay_api)
    ("/v1/relay/", "ingest"),
    # pausing a factory, stopping or repeating one of its issues
    ("/v1/factory/", "operate"),
    # an eval run posts its own report, like a tree run its snapshot
    ("/v1/skill-evals", "ingest"),
    # a developer's worker: its heartbeat, and claiming / reporting / finishing
    # the jobs its owner queued (routers/machines_api checks the owner)
    ("/v1/machines/", "ingest"),
    # queueing or cancelling a job on your own machine: an operator's act
    ("/v1/machine-jobs", "operate"),
    # adding and removing the team's runners: an owner's or admin's (handler)
    ("/v1/runners", "operate"),
    # naming your machine's accounts and giving them folders: console config
    ("/v1/machine-accounts", "operate"),
    # which recipe "auto" picks for a task: a read; saving or deleting one of
    # the workspace's recipes: an operator's
    ("/v1/tree-recipes/pick", "read"),
    ("/v1/tree-recipes", "operate"),
    # MCP tool pinning: a proxy reports what its servers list on its ingest
    # key; deciding to trust a changed tool is an operator's (routers/mcp_api)
    ("/v1/mcp/snapshots", "ingest"),
    ("/v1/mcp/", "operate"),
    ("/v1/setup-health", "ingest"),   # posted by the check, on an ingest key
    # sharing a skill reaches nobody by itself: a developer's key may upload
    ("/v1/coding/skill-bundles", "ingest"),
    # the sidecar says a note was given, and sends its agent's message to a
    # peer session (routers/pair_api: agent-to-agent)
    ("/v1/coding/notes/", "ingest"),
    # a production agent hands a problem to the coding agents, writes in its
    # thread and says whether the fix worked — on its own key; what a person
    # decides there (who fixes it, a held message) the handler checks
    # (routers/handoffs_api: permissions production)
    ("/v1/handoffs", "ingest"),
    ("/v1/coding/memory/", "ingest"),  # ...and which memory it gave a session
    # what reaches every agent of the team is an operator's decision
    ("/v1/memory", "operate"),
    # pairing on a session and writing a note: any signed-in member, and a
    # guest from outside the team where the pair lets them (routers/pair_api)
    ("/v1/pair", "read"),
    # what every developer's agent may do is the admin's decision
    # (an owner or admin: checked by role in the handler, permissions.require_admin)
    ("/v1/coding/rules", "operate"),
    # the team's brake: an operator's, and the handler asks the workspace's
    # permissions who of them (routers/coding_api, permissions.py)
    ("/v1/coding/brake", "operate"),
    # who may do what to the team's agents: an owner's or admin's decision,
    # checked by role in the handler (permissions.require_admin)
    ("/v1/permissions", "operate"),
    # turning a skill off — or on — for every developer is an operator's decision
    ("/v1/coding/", "operate"),
    ("/v1/plane/", "operate"),        # command / facts / cascade-stop
    # a member mints / revokes a key for their own machine
    ("/v1/keys/mine", "ingest"),
    # an admin takes a removed teammate's keys away (routers/keys)
    ("/v1/keys/of/", "operate"),
    ("/v1/keys", "admin"),            # mint / revoke API keys
    # whose machine id is whose: an owner's or admin's (checked in the handler)
    ("/v1/identities", "operate"),
    # registering, endorsing, revoking an operator key: owner/admin (handler)
    ("/v1/operators", "operate"),
    ("/v1/regression/schedule", "operate"),  # EE schedule is operator config
    ("/v1/regression", "read"),       # replay-only, no state change
    ("/v1/replay/", "read"),          # counterfactual POST is read-only
    ("/v1/config/check", "read"),     # reads a config, stores nothing
    ("/v1/chaos/", "operate"),        # arms a broken tool on a live agent
    ("/v1/incidents/", "operate"),    # an operator's word on an incident
    # a person's own devices for push: theirs, whatever their role
    # (routers/push_api refuses API keys and anyone else's device)
    ("/v1/notifications/push/", "read"),
    ("/v1/notifications/", "operate"),
    ("/v1/lab/", "operate"),          # accepting a Lab deploy changes the corpus
    # ── vault, longest prefix first: the two subsystems are not one surface ──
    # A governed node fetches its own tool credential at call time, so this is
    # a node-level read, not an operator action. Its real protection is the
    # per-node dispense scope checked inside the vault (ToolCredentialVault).
    ("/v1/vault/creds/dispense", "ingest"),
    # Narrowing during an incident — operate, like every other narrowing.
    ("/v1/vault/creds/revoke", "operate"),
    # Signing an operator command. Not admin: this is exactly the action the
    # `operate` scope names, and it is separately gated by the signing token
    # and the per-key operator allowlist, and audited unconditionally.
    ("/v1/vault/signing/sign", "operate"),
    # Everything else in either vault is custody config: enroll, rotate, and
    # creating a signing key.
    ("/v1/vault/", "admin"),
    # Verifying a license STORES and ACTIVATES it (app.license_verify), so it
    # changes the deployment's entitlement state — admin, and never open.
    ("/v1/license/verify", "admin"),
    # buying the plan the workspace pays for is the owner's, like its license
    ("/v1/license/checkout", "admin"),
    ("/v1/license/claim", "admin"),
    # which agent family the free plan keeps: a workspace decision
    ("/v1/license/agent-family", "operate"),
    ("/v1/license/seat-cap", "operate"),   # the workspace's limit on developer seats
)

# Served without auth even when it is enabled — as (method, prefix) pairs, not
# bare prefixes: opening a path must not open every verb on it. `/v1/share/` is
# a deliberately scoped-by-design read surface (spec §8.3 — one case, its own
# read token); revoking one is an operator action and stays authenticated.
_OPEN_ROUTES: tuple[tuple[str, str], ...] = (
    ("GET", "/v1/healthz"),
    ("GET", "/v1/auth/status"),  # the UI queries this to decide whether to prompt
    # a hosted visitor asks for a guest session before it has any credential;
    # the route itself answers 404 unless guest sessions are on
    ("POST", "/v1/auth/guest"),
    # sign-up funnel steps (funnel.py): anonymous, whitelisted, rate-limited
    ("POST", "/v1/funnel"),
    # GitHub's deliveries to a connected repository's hook (routers/github_api):
    # GitHub has no credential of ours — each is verified by its HMAC signature
    ("POST", "/v1/hooks/github/"),
    ("GET", "/v1/share/"),
    ("HEAD", "/v1/healthz"),
    ("HEAD", "/v1/share/"),
)
# Open on one exact shape only, not on a prefix: the page a tool check fetches
# (routers/tools_api, `/v1/tools/canary/{nonce}`) — an agent fetching it holds
# no credential of ours. Its `/seen`, one segment further, stays the machine's.
_OPEN_EXACT: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("GET", re.compile(r"/v1/tools/canary/[^/]+")),
    ("HEAD", re.compile(r"/v1/tools/canary/[^/]+")),
)


# Reads an agent's own credential (ingest) must reach for its tools to work.
# Without them a coding agent's key — the one the Connect page mints — could
# report but not be steered: its desired-state subscription (pause / stop /
# cap) answered 403, `tree run` could not ask the plan, and a context-health
# check had no baseline. Matched before the read table.
_AGENT_READS: tuple[tuple[str, str], ...] = (
    ("/v1/plane/", "/desired"),        # the node's own desired state (pause/stop/cap)
    ("/v1/plane/", "/policy"),         # ...and the tools and manifests its proxy runs with
    ("/v1/machines/", "/jobs"),        # a worker's own queue (its owner's jobs only)
    ("/v1/machines/", "/provider-accounts"),  # its provider accounts, keys sealed to it
    ("/v1/remote/hosts/", "/inbox"),   # a laptop's own queue of typed input (owner only)
    ("/v1/swarms/", "/orders"),        # a swarm's signer, and its hosts, read their orders
    ("/v1/swarms/", "/documents"),     # ...and the signer what the operator signed
    ("/v1/neighbours/", ""),           # a request about a neighbour, for the two computers
    ("/v1/programs/", ""),             # a program run's laptop: its version, and the Stop
    # a tool check's machine: whether the page its agent was to fetch was read
    ("/v1/tools/canary/", "/seen"),
    ("/v1/remote/hosts/", "/pairings"),  # ...and the pairings waiting for its answer
)
_AGENT_READ_PREFIXES: tuple[str, ...] = (
    "/v1/license/entitlements",        # what the plan allows (a mixed tree is paid)
    "/v1/setup-health/latest",         # the baseline the next check compares with
    # the operators' public keys `axor-wrap connect` pins, on the key it was
    # given — the coding preset's is ingest only
    "/v1/coding/operator-keys",
    # what a laptop's MCP gate does with a changed tool (lock or notify)
    "/v1/mcp/settings",
    # a production agent's own handoffs and what was let through to it
    # (routers/handoffs_api narrows a key to its node's)
    "/v1/handoffs",
)


def required_scope(method: str, path: str) -> str:
    if method in _READ_METHODS:
        for prefix, suffix in _AGENT_READS:
            if path.startswith(prefix) and path.endswith(suffix):
                return READ_OR_INGEST
        if path.startswith(_AGENT_READ_PREFIXES):
            return READ_OR_INGEST
        for prefix, scope in _READ_POLICY:
            if path.startswith(prefix):
                return scope
        return "read"
    for prefix, suffix, scope in _ROUTE_POLICY:
        if path.startswith(prefix) and path.endswith(suffix):
            return scope
    # Taking a case out of the release check is an operator's decision: an
    # agent's ingest key (which may pin) must not unpin "the attack that must
    # stay blocked".
    if method == "DELETE" and path.startswith("/v1/pins/"):
        return "operate"
    for prefix, scope in _WRITE_POLICY:
        if path.startswith(prefix):
            return scope
    return "operate"  # unknown write path: fail safe to a higher bar


def is_open(method: str, path: str) -> bool:
    """Whether this exact (method, path) is served without authentication."""
    return any(
        method == open_method and path.startswith(prefix)
        for open_method, prefix in _OPEN_ROUTES
    ) or any(method == open_method and shape.fullmatch(path)
             for open_method, shape in _OPEN_EXACT)


# The only routes a browser opens DIRECTLY, where no Authorization header is
# possible: an EventSource subscription and an <a href> export/download. These
# alone accept `?token=`; everywhere else a query token is ignored, so a URL
# copied out of a log or a history entry is not a working credential.
#
# `/events` used to be in this list and did not belong: `GET /v1/runs/{id}/events`
# returns the run's whole event log as ordinary JSON and the UI fetches it with
# the Authorization header (api.ts `runEvents`). Nothing opens it directly, so
# the only thing the exception bought was a live credential in access logs,
# browser history and Referer headers — with the full trace behind it.
#
# Adding to this list means claiming a header is IMPOSSIBLE for that route, not
# merely inconvenient: `/v1/plane/{node}/desired` is an SSE stream and is
# deliberately absent, because its subscriber is the node's own HTTP client,
# which sets headers.
_QUERY_TOKEN_SUFFIXES = ("/stream", "/export")


def accepts_query_token(method: str, path: str) -> bool:
    """Whether `?token=` is honoured for this route (see the note above)."""
    return method in _READ_METHODS and path.endswith(_QUERY_TOKEN_SUFFIXES)


# Upstream plane writes: the node reporting about ITSELF. A request to one of
# these speaks AS the node named in the path, so a node-bound key must match it.
# `/command` and `/cascade-stop` are excluded deliberately — they are operator
# actions aimed AT a node, not the node speaking, and they carry their own
# ed25519 signature check.
_SPEAKS_AS_NODE_SUFFIXES = ("/telemetry", "/facts", "/consumed", "/probe-report", "/title",
                            "/addresses")
_PLANE_PREFIX = "/v1/plane/"


def plane_node_of(method: str, path: str) -> str | None:
    """The node_id a request claims to speak as, or None if it claims none.

    Only upstream plane writes speak as a node; reads and operator commands do
    not. Returns the ``{node_id}`` path segment so the caller can check it
    against a node-bound credential.
    """
    if not path.startswith(_PLANE_PREFIX):
        return None
    # a node's own desired state (and policy) is read AS that node: a
    # node-bound key subscribes to its own pause/stop, never a neighbour's
    if method in _READ_METHODS:
        if not path.endswith(("/desired", "/policy")):
            return None
    elif not path.endswith(_SPEAKS_AS_NODE_SUFFIXES):
        return None
    node_id, _, suffix = path[len(_PLANE_PREFIX):].rpartition("/")
    # Exactly one segment, matching the `{node_id}` the router binds. Without
    # the emptiness test `/v1/plane/telemetry` — which names no node at all —
    # yielded the node id "telemetry"; without the separator test a nested path
    # yielded "a/b", which is not a node id any key can be bound to.
    if not node_id or not suffix or "/" in node_id:
        return None
    return node_id


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def generate_key() -> tuple[str, str]:
    """Return (key_id, full_secret). The full secret is shown once; only its
    hash is stored. The key_id prefixes the secret so lookups are O(1)."""
    key_id = "ak_" + secrets.token_hex(4)
    secret = key_id + "." + secrets.token_urlsafe(24)
    return key_id, secret


@dataclass(frozen=True)
class Principal:
    kind: str  # "master" | "key" | "user"
    key_id: str
    scopes: frozenset[str]
    # set only for kind == "user" (an axor-identity login): who and which org.
    # `org` is the tenant the token is scoped to; a hosted deployment uses it to
    # partition data. None for master/key principals (operator credentials).
    org: str | None = None
    role: str | None = None
    user_id: str | None = None
    email: str | None = None
    email_verified: bool = False
    email_confirmable: bool = False
    # A key minted FOR ONE NODE carries its node_id, and the plane refuses to
    # let it speak for any other (see `may_speak_for`). Command signing protects
    # the downstream direction; this is the upstream half — without it any
    # ingest key can forge a neighbour's heartbeat, level or health verdict.
    # None = unbound, the pre-existing behaviour for fleet-wide operator keys.
    node_id: str | None = None
    # A key minted for ONE team-runner job as it was claimed (machines_api.claim,
    # its `job_key`): what that job's agents report with instead of the runner's
    # own key. Ingest only, and the middleware keeps it off the runner's routes
    # (runners_api.job_key_refusal). None for every other credential.
    job_id: str | None = None

    def may(self, scope: str) -> bool:
        """Whether this principal meets ``scope`` — one scope, or alternatives
        joined by ``|`` (READ_OR_INGEST)."""
        return any(s in self.scopes for s in scope.split("|"))

    def may_speak_for(self, node_id: str) -> bool:
        """Whether this principal may post telemetry/facts/health AS `node_id`.

        An unbound principal (the master token, an operator key, a human login)
        speaks for the whole fleet. A node-bound key speaks only for its own
        node — so a compromised node cannot report on behalf of its neighbours.
        """
        return self.node_id is None or self.node_id == node_id


MASTER = "master"
# `created_by` of a key minted for one team-runner job (Principal.job_id)
JOB_KEY_PREFIX = "job:"

# An axor-identity role grants a SET of scopes (least-privilege ladder). A human
# who logs in never mints API keys unless they own/administer the org.
# A member is a developer of the team: they steer agents (pause / stop / cap)
# and decide the team's skills and memory — operate — and their own key
# carries the same. An admin also manages people; only the owner mints keys
# of any authority and changes a key's role.
ROLE_SCOPES: dict[str, frozenset[str]] = {
    "viewer": frozenset({"read"}),
    "member": frozenset({"read", "ingest", "operate"}),
    "admin": frozenset({"read", "ingest", "operate"}),
    "owner": frozenset({"read", "ingest", "operate", "admin"}),
}


def scopes_for_role(role: str) -> frozenset[str]:
    return ROLE_SCOPES.get(role, frozenset())


def master_principal() -> Principal:
    return Principal(kind=MASTER, key_id="master", scopes=frozenset(SCOPES))


def constant_time_eq(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)
