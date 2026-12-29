"""The route surface, pinned.

Two failure modes this locks down, both of which have actually happened here:

* **A route quietly disappears.** Splitting a 1300-line factory into routers is
  exactly the kind of change where one handler fails to get registered, and
  nothing else notices until a client 404s in production.
* **A route quietly changes what it costs to call.** Scope is assigned by path
  matching, so adding ``/v1/runs/{id}/something`` silently inherits the
  ``/v1/runs/`` prefix's scope. Two real defects came from that: a node health
  report that required `operate` (unreachable by the only credential a node
  holds) and an influence ranking that required `ingest` while its read-only
  siblings did not.

So this table is deliberately exhaustive and deliberately annoying: a new route
fails this test until somebody writes down what it needs. That is the point —
the decision should be conscious, not inherited from a prefix.

``OPEN`` means served without authentication even when auth is enabled.
"""
from __future__ import annotations

import re

from axor_backend.app import create_app
from axor_backend.auth import is_open, required_scope

# (method, path) -> required scope, or "OPEN" for an unauthenticated route.
EXPECTED: dict[tuple[str, str], str] = {
    ("GET", "/v1/healthz"): "OPEN",
    ("GET", "/v1/auth/status"): "OPEN",
    # A hosted visitor's guest session: asked for before any credential exists
    # (404 unless AXOR_GUEST_SESSIONS); claiming it needs a signed-in account,
    # and any member may claim their own guest work.
    ("POST", "/v1/auth/guest"): "OPEN",
    ("POST", "/v1/auth/claim-guest"): "read",
    # The sign-up funnel: steps are posted anonymously by visitors (whitelisted,
    # rate-limited); the report is checked in-route as the operator's only.
    ("POST", "/v1/funnel"): "OPEN",
    ("GET", "/v1/funnel"): "read",
    ("POST", "/v1/trees/{tree_run}"): "ingest",
    ("POST", "/v1/plane/{node_id}/profile"): "ingest",
    ("POST", "/v1/plane/{node_id}/title"): "ingest",
    ("GET", "/v1/trees"): "read",
    # the hosted swarm controller (routers/swarms_api)
    ("GET", "/v1/swarms"): "read",
    # what a person's next swarm starts with (routers/swarm_settings_api)
    ("GET", "/v1/swarm-settings"): "read",
    ("PUT", "/v1/swarm-settings"): "operate",
    ("GET", "/v1/swarms/{swarm}"): "read",
    ("POST", "/v1/swarms/{swarm}/spec"): "operate",
    ("POST", "/v1/swarms/{swarm}/commands"): "operate",
    ("POST", "/v1/swarms/{swarm}/route"): "operate",
    ("POST", "/v1/swarms/{swarm}/ceiling"): "operate",
    ("POST", "/v1/swarms/{swarm}/reset"): "operate",      # and an owner or admin (in the route)
    ("POST", "/v1/swarms/{swarm}/requests"): "operate",
    ("POST", "/v1/swarms/{swarm}/requests/{rid}/close"): "operate",
    ("POST", "/v1/swarms/{swarm}/hosts/{host}/report"): "ingest",
    ("GET", "/v1/swarms/{swarm}/orders"): "read|ingest",
    ("GET", "/v1/swarms/{swarm}/documents"): "read|ingest",
    ("POST", "/v1/swarms/{swarm}/orders/{n}/answer"): "ingest",
    ("POST", "/v1/swarms/{swarm}/gates"): "ingest",
    ("GET", "/v1/swarms/{swarm}/hosts/{host}/orders"): "read|ingest",
    # the factory's boards (routers/factory_api)
    ("GET", "/v1/factory"): "read",
    ("POST", "/v1/factory/{board}/report"): "ingest",
    ("POST", "/v1/factory/{board}/pause"): "operate",
    ("POST", "/v1/factory/{board}/issues/{issue}"): "operate",
    # the person's own tools on their computers (routers/tools_api): read as the
    # machines are; the page a tool check's agent fetches is open, and whether it
    # was read is the machine's to ask, on its own key
    ("GET", "/v1/tools"): "read",
    ("GET", "/v1/tools/canary/{nonce}"): "OPEN",
    ("GET", "/v1/tools/canary/{nonce}/seen"): "read|ingest",
    # a program (routers/programs_api)
    ("GET", "/v1/programs"): "read",
    ("GET", "/v1/programs/{program}"): "read|ingest",
    ("POST", "/v1/programs/{program}"): "operate",
    ("POST", "/v1/programs/{program}/finish"): "ingest",
    ("POST", "/v1/programs/{program}/report"): "ingest",
    ("POST", "/v1/programs/{program}/prune"): "operate",
    ("POST", "/v1/programs/{program}/stop"): "operate",
    ("POST", "/v1/programs/{program}/reset"): "operate",  # and an owner or admin (in the route)
    ("GET", "/v1/trees/{tree_run}"): "read",
    ("GET", "/v1/trees/{tree_run}/runs/{node_id}/steps"): "read",
    ("GET", "/v1/share/{token}"): "OPEN",
    # Not OPEN, deliberately: /v1/healthz above stays mute, and the version
    # belongs to callers who are already inside.
    ("GET", "/v1/version"): "read",
    # ── run ingest & read ────────────────────────────────────────────────────
    ("POST", "/v1/ingest/{run_id}"): "ingest",
    ("POST", "/v1/runs/{run_id}/evidence"): "ingest",
    ("GET", "/v1/runs"): "read",
    ("GET", "/v1/runs/search"): "read",
    ("POST", "/v1/config/check"): "read",
    ("GET", "/v1/chaos"): "read",
    ("GET", "/v1/incidents"): "read",
    ("POST", "/v1/setup-health"): "ingest",
    ("POST", "/v1/coding/skill-bundles"): "ingest",
    ("POST", "/v1/pair"): "read",
    ("GET", "/v1/coding/memory"): "ingest",
    ("GET", "/v1/security/posture"): "read",
    ("GET", "/v1/license/billing"): "read",
    ("POST", "/v1/coding/memory/given"): "ingest",
    ("GET", "/v1/memory"): "read",
    ("PUT", "/v1/memory/{item_id}"): "operate",
    ("DELETE", "/v1/memory/{item_id}"): "operate",
    ("POST", "/v1/memory/forget"): "operate",
    ("POST", "/v1/memory/notes"): "operate",
    ("PUT", "/v1/memory/settings"): "operate",
    ("GET", "/v1/memory/session/{node_id}"): "read",
    ("POST", "/v1/demo/seed-memory"): "operate",
    ("GET", "/v1/pair"): "read",
    ("DELETE", "/v1/pair/{token}"): "read",
    ("GET", "/v1/pair/{token}/feed"): "read",
    ("GET", "/v1/pair/{token}/stream"): "read",
    ("POST", "/v1/pair/{token}/notes"): "read",
    ("POST", "/v1/pair/{token}/trust"): "read",
    ("POST", "/v1/pair/{token}/images"): "read",
    ("GET", "/v1/pair/{token}/images/{image_id}"): "read",
    ("GET", "/v1/pair/requests"): "read",
    ("POST", "/v1/pair/requests"): "read",
    ("POST", "/v1/pair/requests/{request_id}"): "read",
    ("GET", "/v1/coding/notes/{node_id}"): "ingest",
    ("GET", "/v1/coding/notes/{node_id}/images/{image_id}"): "ingest",
    ("POST", "/v1/coding/notes/{node_id}/delivered"): "ingest",
    # agents of a pair, to each other: the sidecar finds peers, sends, reads a thread
    ("GET", "/v1/coding/peers/{node_id}"): "read",
    ("POST", "/v1/coding/notes/{node_id}/send"): "ingest",
    # a call a rule refused, asked of the session's developer by its sidecar
    ("POST", "/v1/coding/notes/{node_id}/ask"): "ingest",
    ("GET", "/v1/coding/notes/{node_id}/with/{peer}"): "ingest",
    ("POST", "/v1/demo/seed-pair"): "operate",
    ("GET", "/v1/coding/skill-bundles/{name}"): "ingest",
    ("POST", "/v1/demo/seed-team-skill"): "operate",
    ("GET", "/v1/setup-health"): "read",
    ("GET", "/v1/setup-health/latest"): "read|ingest",
    ("POST", "/v1/demo/seed-setup-health"): "operate",
    ("PUT", "/v1/incidents/status"): "operate",
    ("PUT", "/v1/incidents/status/all"): "operate",
    ("GET", "/v1/incidents/mute"): "read",
    ("PUT", "/v1/incidents/mute"): "operate",
    ("GET", "/v1/chaos/tools/{node_id}"): "read",
    ("POST", "/v1/chaos/arm"): "operate",
    ("PUT", "/v1/chaos/schedule"): "operate",
    ("GET", "/v1/runs/{run_id}/events"): "read",
    ("GET", "/v1/runs/{run_id}/stream"): "read",
    # ── demo seeds ───────────────────────────────────────────────────────────
    ("POST", "/v1/demo/seed-adapter-runs"): "operate",
    ("POST", "/v1/demo/seed-tree-run"): "operate",
    ("POST", "/v1/demo/seed-fleet"): "operate",
    ("POST", "/v1/demo/seed-coding"): "operate",
    ("POST", "/v1/demo/seed-skill-try"): "operate",
    ("POST", "/v1/demo/seed-prod-incident"): "operate",
    ("POST", "/v1/demo/seed-skill-eval"): "operate",
    ("DELETE", "/v1/demo/examples"): "operate",
    ("POST", "/v1/skill-evals"): "ingest",
    ("GET", "/v1/coding/policy"): "ingest",
    ("GET", "/v1/coding/skills"): "read",
    ("PUT", "/v1/coding/skills/{name}"): "operate",
    ("GET", "/v1/coding/rules"): "read",
    ("PUT", "/v1/coding/rules"): "operate",
    ("GET", "/v1/coding/brake"): "read",
    ("PUT", "/v1/coding/brake"): "operate",
    ("PUT", "/v1/coding/exceptions"): "operate",
    ("GET", "/v1/coding/suggestions"): "read",
    ("POST", "/v1/coding/suggestions/{sid}/accept"): "operate",
    ("POST", "/v1/coding/suggestions/{sid}/dismiss"): "operate",
    # a production agent's handoffs: its own key reads and writes them; what a
    # person decides there the handler checks (permissions: production)
    ("GET", "/v1/handoffs"): "read|ingest",
    ("POST", "/v1/handoffs"): "ingest",
    ("GET", "/v1/handoffs/settings/fields"): "read|ingest",
    ("PUT", "/v1/handoffs/settings/fields"): "ingest",
    ("GET", "/v1/handoffs/{handoff_id}"): "read|ingest",
    ("POST", "/v1/handoffs/{handoff_id}/take"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/decline"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/messages"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/messages/{note_id}"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/fixed"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/status"): "ingest",
    ("POST", "/v1/handoffs/{handoff_id}/verify"): "ingest",
    ("GET", "/v1/handoffs/{handoff_id}/evidence"): "read|ingest",
    ("GET", "/v1/permissions"): "read",
    ("PUT", "/v1/permissions"): "operate",
    ("GET", "/v1/coding/say/{node_id}"): "read",
    ("POST", "/v1/coding/say/{node_id}"): "operate",
    # the developer's card for that ask, and their answer: allow once (signed),
    # refuse, tell the agent, pause
    ("GET", "/v1/coding/asks/{ask_id}"): "read",
    ("POST", "/v1/coding/asks/{ask_id}/answer"): "operate",
    ("POST", "/v1/coding/asks/{ask_id}/always"): "operate",
    # the receiving developer: a held agent message on or away; manual or auto
    ("POST", "/v1/coding/say/{node_id}/held/{note_id}"): "operate",
    ("GET", "/v1/identities"): "read",
    ("GET", "/v1/audit/verify"): "operate",
    # what widens for sidecars with operator keys: the document, and its signature
    ("GET", "/v1/coding/policy/document"): "ingest",
    # ...and the keys `axor-wrap connect` pins, read on the key it was given
    ("GET", "/v1/coding/operator-keys"): "read|ingest",
    ("GET", "/v1/operators"): "read",
    ("POST", "/v1/operators"): "operate",
    ("PUT", "/v1/operators/{op_id}/endorsement"): "operate",
    ("DELETE", "/v1/operators/{op_id}"): "operate",
    ("PUT", "/v1/coding/policy/signature"): "operate",
    ("PUT", "/v1/identities/{developer_id}"): "operate",
    ("GET", "/v1/coding/say/{node_id}/mode"): "read",
    ("PUT", "/v1/coding/say/{node_id}/mode"): "operate",
    ("GET", "/v1/skill-evals"): "read",
    ("GET", "/v1/skill-evals/{eval_id}"): "read",
    # A developer's own worker (axor-wrap worker), on their personal key: its
    # heartbeat, its queue, and claiming / reporting / finishing a job. The
    # owner check — a job runs only on its owner's machine — is the handler's.
    ("POST", "/v1/machines/heartbeat"): "ingest",
    ("GET", "/v1/machines/{machine_id}/jobs"): "read|ingest",
    ("POST", "/v1/machines/{machine_id}/jobs/{job_id}/claim"): "ingest",
    ("POST", "/v1/machines/{machine_id}/jobs/{job_id}/progress"): "ingest",
    ("POST", "/v1/machines/{machine_id}/jobs/{job_id}/complete"): "ingest",
    # ...and the UI's: which machines are on line, queueing a job on your own
    # machine and cancelling it (it starts a coding agent there: operate).
    ("GET", "/v1/machines"): "read",
    ("POST", "/v1/machine-jobs"): "operate",
    ("GET", "/v1/machine-jobs"): "read",
    ("GET", "/v1/machine-jobs/{job_id}"): "read",
    ("POST", "/v1/machine-jobs/{job_id}/cancel"): "operate",
    # ...and continuing a tree that waits for you after its plan
    ("POST", "/v1/machine-jobs/{job_id}/continue"): "operate",
    ("POST", "/v1/machine-jobs/{job_id}/message"): "operate",
    # ...and naming your machine's accounts, giving them folders (console config)
    ("PUT", "/v1/machine-accounts/{machine_id}"): "operate",
    # ...and its provider accounts (DeepSeek, Kimi, …): the key only ever sealed
    # to the machine, which fetches them on its own key and says the models
    ("POST", "/v1/machine-accounts/{machine_id}/providers"): "operate",
    ("PUT", "/v1/machine-accounts/{machine_id}/providers/{account_id}"): "operate",
    ("DELETE", "/v1/machine-accounts/{machine_id}/providers/{account_id}"): "operate",
    ("GET", "/v1/machines/{machine_id}/provider-accounts"): "read|ingest",
    ("POST", "/v1/machines/{machine_id}/provider-accounts/{account_id}/models"): "ingest",
    # the model catalog and what coding sessions cost: reads; the team's
    # providers turned off: the admin's (handler); what a session spent: its sidecar's
    ("GET", "/v1/models/catalog"): "read",
    ("GET", "/v1/models/costs"): "read",
    ("GET", "/v1/coding/providers"): "read",
    ("PUT", "/v1/coding/providers"): "operate",
    ("POST", "/v1/plane/{node_id}/usage"): "ingest",
    # the team's runners: added, listed and removed by an owner or admin (the
    # handler checks the role)
    ("POST", "/v1/runners"): "operate",
    ("GET", "/v1/runners"): "operate",
    # this browser's public key, for the runners: whoever may use them (handler)
    ("PUT", "/v1/runners/device"): "operate",
    ("DELETE", "/v1/runners/{key_id}"): "operate",
    ("PUT", "/v1/runners/machines/{machine_id}/responders"): "operate",
    # ...and a runner's GitHub token, sealed to it in the admin's browser
    ("PUT", "/v1/runners/machines/{machine_id}/secrets/{name}"): "operate",
    ("DELETE", "/v1/runners/machines/{machine_id}/secrets/{name}"): "operate",
    # ...and an admin's word on a new key a runner reported (accept / reject)
    ("POST", "/v1/runners/machines/{machine_id}/seal-key/{decision}"): "operate",
    # a GitHub repository connected to a runner (routers/github_api): an admin's;
    # GitHub's deliveries are open — each is verified by its HMAC signature
    ("POST", "/v1/runners/machines/{machine_id}/github"): "operate",
    ("POST", "/v1/runners/machines/{machine_id}/github/{hook_id}/rotate"): "operate",
    ("DELETE", "/v1/runners/machines/{machine_id}/github/{hook_id}"): "operate",
    ("POST", "/v1/hooks/github/{hook_id}"): "OPEN",
    # tree recipes: listed and "auto"'s pick are reads; the workspace's own
    # are saved and deleted by an operator
    ("GET", "/v1/tree-recipes"): "read",
    ("POST", "/v1/tree-recipes/pick"): "read",
    ("POST", "/v1/tree-recipes"): "operate",
    ("DELETE", "/v1/tree-recipes/{recipe_id}"): "operate",
    ("POST", "/v1/mcp/snapshots"): "ingest",
    ("GET", "/v1/mcp/servers"): "read",
    ("GET", "/v1/mcp/servers/{node}/{server}/drift"): "read",
    ("POST", "/v1/mcp/servers/{node}/{server}/decision"): "operate",
    ("GET", "/v1/mcp/settings"): "read|ingest",
    ("PUT", "/v1/mcp/settings"): "operate",
    # Remote sessions: the laptop's `axor-wrap host` reports and polls on its
    # personal key; the owner watches with read and types with operate (the
    # handler also refuses API keys: only a person types into a terminal).
    ("POST", "/v1/remote/hosts/{machine_id}/up"): "ingest",
    ("GET", "/v1/remote/hosts/{machine_id}/inbox"): "read|ingest",
    ("GET", "/v1/remote/hosts"): "read",
    ("GET", "/v1/remote/feed"): "read",
    ("POST", "/v1/remote/hosts/{machine_id}/seen"): "read",
    # the Inbox: what waits for the caller, each part narrowed as its own surface is
    ("GET", "/v1/inbox"): "read",
    # a colleague's computer, asked for and ended by people; the two computers
    # say their steps with their own keys, and are asked through the relay
    ("GET", "/v1/neighbours"): "read",
    ("POST", "/v1/neighbours"): "operate",
    ("POST", "/v1/neighbours/end"): "operate",
    ("GET", "/v1/neighbours/{rid}"): "read|ingest",
    ("POST", "/v1/neighbours/{rid}/{step}"): "ingest",
    ("POST", "/v1/relay/{box}/ask"): "ingest",
    ("POST", "/v1/relay/{box}/take"): "ingest",
    ("POST", "/v1/relay/{box}/answer"): "ingest",
    # the top bar's search: each person's own
    ("GET", "/v1/search"): "read",
    # push (docs/push-v0.1.md): a person's own devices, whatever their role;
    # the laptop asks for a sealed session notification on its own key
    ("GET", "/v1/notifications/push/key"): "read",
    ("POST", "/v1/notifications/push/devices"): "read",
    ("GET", "/v1/notifications/push/devices"): "read",
    ("PUT", "/v1/notifications/push/devices/{device_id}"): "read",
    ("DELETE", "/v1/notifications/push/devices/{device_id}"): "read",
    ("POST", "/v1/notifications/push/devices/{device_id}/test"): "read",
    ("POST", "/v1/remote/hosts/{machine_id}/notify"): "ingest",
    ("GET", "/v1/remote/hosts/{machine_id}/sessions/{session_id}"): "read",
    ("POST", "/v1/remote/hosts/{machine_id}/send"): "operate",
    ("POST", "/v1/remote/hosts/{machine_id}/pair"): "operate",
    ("GET", "/v1/remote/pairings/{pairing_id}"): "read",
    ("POST", "/v1/remote/hosts/{machine_id}/pair-code"): "operate",
    ("GET", "/v1/remote/pair-codes/{lookup}"): "read",
    ("GET", "/v1/remote/hosts/{machine_id}/pairings"): "read|ingest",
    ("POST", "/v1/remote/hosts/{machine_id}/pairings/{pairing_id}/decision"): "ingest",
    ("POST", "/v1/remote/hosts/{machine_id}/notes-waiting"): "ingest",
    ("POST", "/v1/demo/fleet-reprobe"): "operate",
    # ── analysis: pure kernel reads, POST or not ─────────────────────────────
    ("GET", "/v1/runs/{run_id}/subgraph"): "read",
    ("GET", "/v1/runs/{run_id}/containment"): "read",
    ("POST", "/v1/runs/{run_id}/influence"): "read",
    ("GET", "/v1/replay/{run_id}"): "read",
    ("POST", "/v1/replay/{run_id}"): "read",
    # ── vault: split by what each route DOES, not by its shared prefix ───────
    ("POST", "/v1/vault/creds/enroll"): "admin",
    ("POST", "/v1/vault/creds/dispense"): "ingest",
    ("POST", "/v1/vault/creds/rotate"): "admin",
    ("POST", "/v1/vault/creds/revoke"): "operate",
    ("GET", "/v1/vault/creds/health"): "admin",
    # Node pubkeys are config, not secrets — but registering one decides whose
    # attestations verify, so writing is admin and reading sits with health.
    ("POST", "/v1/vault/creds/node-keys"): "admin",
    ("GET", "/v1/vault/creds/node-keys"): "admin",
    # What every dispensed credential was fetched for. Same bar as the signing
    # vault's audit next to it.
    ("GET", "/v1/vault/creds/audit"): "admin",
    # Envelope mode: registering the sealing key is what stops this deployment
    # storing plaintext at all.
    ("POST", "/v1/vault/creds/sealing-key"): "admin",
    ("GET", "/v1/vault/creds/sealing-key"): "admin",
    ("GET", "/v1/vault/tokens"): "admin",
    ("POST", "/v1/vault/tokens/{which}"): "admin",
    ("DELETE", "/v1/vault/tokens/{which}"): "admin",
    ("POST", "/v1/vault/signing/keys"): "admin",
    ("GET", "/v1/vault/signing/keys"): "operate",
    ("POST", "/v1/vault/signing/sign"): "operate",
    ("GET", "/v1/vault/signing/audit"): "admin",
    # ── Lab cross-links ──────────────────────────────────────────────────────
    ("GET", "/v1/runs/{run_id}/lab-package"): "read",
    ("POST", "/v1/lab/deploy"): "operate",
    ("GET", "/v1/lab/deploys"): "read",
    # ── regression corpus ────────────────────────────────────────────────────
    ("POST", "/v1/pins/{run_id}"): "ingest",
    # taking a case out of the check is an operator's, not an agent key's
    ("DELETE", "/v1/pins/{run_id}"): "operate",
    ("GET", "/v1/pins"): "read",
    # ── the workspace's tool policy ──────────────────────────────────────────
    ("GET", "/v1/policy"): "read",
    ("PUT", "/v1/policy"): "operate",
    ("GET", "/v1/policy/addresses"): "read",
    ("POST", "/v1/regression"): "read",
    ("GET", "/v1/regression/history"): "read",
    ("GET", "/v1/regression/schedule"): "read",
    ("PUT", "/v1/regression/schedule"): "operate",
    # ── per-run provenance & attestations ────────────────────────────────────
    ("GET", "/v1/runs/{run_id}/provenance"): "read",
    ("GET", "/v1/runs/{run_id}/attestations"): "read",
    # ── notifications ────────────────────────────────────────────────────────
    ("POST", "/v1/notifications/subscribe"): "operate",
    ("POST", "/v1/notifications/unsubscribe"): "operate",
    ("POST", "/v1/notifications/test"): "operate",
    ("GET", "/v1/notifications/subscriptions"): "read",
    ("GET", "/v1/notifications/dead-letters"): "read",
    # ── share & export ───────────────────────────────────────────────────────
    ("POST", "/v1/runs/{run_id}/cases/{case_index}/share"): "operate",
    ("DELETE", "/v1/share/{token}"): "operate",
    # the links handed out: each opens a case without an account
    ("GET", "/v1/share-links"): "operate",
    ("GET", "/v1/runs/{run_id}/cases/{case_index}/export"): "read",
    # ── licensing: /verify WRITES the deployment's entitlement ───────────────
    ("POST", "/v1/license/verify"): "admin",
    ("POST", "/v1/license/checkout"): "admin",
    ("POST", "/v1/license/claim"): "admin",
    ("GET", "/v1/license/status"): "read",
    # Governed-node usage: the tenant's own fleet history, and the basis of any
    # per-node line on their invoice. Their data, so `read` — the same bar as
    # the license status it sits next to.
    ("GET", "/v1/license/usage"): "read",
    ("GET", "/v1/license/entitlements"): "read|ingest",
    ("PUT", "/v1/license/agent-family"): "operate",
    ("PUT", "/v1/license/seat-cap"): "operate",
    # The statement drawn from that usage. Their own bill, so `read` — the same
    # bar as the usage it is computed from.
    ("GET", "/v1/license/invoice"): "read",
    # ── API keys: listing them is credential enumeration ─────────────────────
    ("POST", "/v1/keys"): "admin",
    ("GET", "/v1/keys"): "admin",
    # The listing shows what exists; a revoke erases it from there and not from
    # here. Same scope: reading who was ever issued what is enumeration too.
    ("GET", "/v1/keys/audit"): "admin",
    ("GET", "/v1/audit"): "operate",
    ("GET", "/v1/audit/retention"): "operate",
    ("PUT", "/v1/audit/retention"): "operate",
    ("GET", "/v1/audit/report"): "operate",
    ("GET", "/v1/audit/export"): "operate",
    # the login service's own token (svc_identity) — checked in the handler
    ("POST", "/v1/audit/identity"): "operate",
    # Enterprise: the compliance pack and the legal hold that keeps its
    # evidence alive (admin and plan checked in the handler)
    ("GET", "/v1/audit/compliance"): "operate",
    ("GET", "/v1/audit/holds"): "operate",
    ("POST", "/v1/audit/holds"): "operate",
    ("DELETE", "/v1/audit/holds/{hold_id}"): "operate",
    ("DELETE", "/v1/keys/{key_id}"): "admin",
    ("PUT", "/v1/keys/{key_id}"): "admin",   # a key's role, changed in place
    # a member's own ingest-only key (routers/keys: create_my_key)
    ("POST", "/v1/keys/mine"): "ingest",
    ("GET", "/v1/keys/mine"): "ingest",
    ("DELETE", "/v1/keys/mine/{key_id}"): "ingest",
    # an admin takes a removed teammate's keys away (role checked in the route)
    ("DELETE", "/v1/keys/of/{user_id}"): "operate",
    # what the workspace is for (routers/workspace_api)
    ("GET", "/v1/workspace"): "read",
    ("PUT", "/v1/workspace/journey"): "operate",
    # ── plane (protocol v0.3): the node dials OUT; operator commands come in ─
    ("POST", "/v1/plane/{node_id}/command"): "operate",
    ("POST", "/v1/plane/{node_id}/cascade-stop"): "operate",
    ("POST", "/v1/plane/{node_id}/facts"): "operate",
    ("GET", "/v1/plane/{node_id}/desired"): "read|ingest",
    # the tools and manifests an agent's proxy runs with, on its own key
    ("GET", "/v1/plane/{node_id}/policy"): "read|ingest",
    # ...and the new addresses it holds back until an operator signs them
    ("POST", "/v1/plane/{node_id}/addresses"): "ingest",
    ("POST", "/v1/plane/{node_id}/telemetry"): "ingest",
    ("POST", "/v1/plane/{node_id}/consumed"): "ingest",
    ("POST", "/v1/plane/{node_id}/probe-report"): "ingest",
    ("GET", "/v1/plane/{node_id}/probe-report"): "read",
    # Drift telemetry, same bar as the battery it came with: what the node's
    # localizer blamed, and how past cuts ended.
    ("GET", "/v1/plane/{node_id}/repair"): "read",
    # Writes nothing — and still `operate`. What it returns is a governance
    # command body, shaped to be signed and sent: naming fragments to delete
    # from a running agent's context is the operator action, and handing
    # somebody the pre-built instruction should not cost less than issuing it.
    ("POST", "/v1/plane/{node_id}/repair/excision-request"): "operate",
    # A node's own sentinel posting what it computed — out-dial, the same shape
    # and the same bar as telemetry and the health check. `ingest` is what a
    # node's credential holds; requiring `operate` would put it out of reach of
    # the only key a node has.
    ("POST", "/v1/plane/{node_id}/reputation"): "ingest",
    ("GET", "/v1/plane/{node_id}/reputation"): "read",
    ("GET", "/v1/plane/reputations"): "read",
    ("GET", "/v1/plane/{node_id}/coverage"): "read",
    # The console's views of agent work: a node's runs, the acks its own
    # telemetry carried, the fleet over a day, the newest events across it.
    ("GET", "/v1/plane/{node_id}/runs"): "read",
    ("GET", "/v1/plane/{node_id}/journal"): "read",
    ("GET", "/v1/plane/fleet"): "read",
    ("GET", "/v1/plane/activity"): "read",
    ("GET", "/v1/plane/topology"): "read",
    ("GET", "/v1/plane/nodes"): "read",
    # ── code analysis ────────────────────────────────────────────────────────
    ("POST", "/v1/wrap/scan"): "ingest",
    ("POST", "/v1/wrap/skill-check"): "ingest",
    ("POST", "/v1/wrap/manifests"): "ingest",
}


def _served(app: object) -> set[tuple[str, str]]:
    """Every (method, path) the app answers, walking included routers."""
    found: set[tuple[str, str]] = set()

    def walk(routes: object) -> None:
        for route in routes:  # type: ignore[attr-defined]
            inner = getattr(route, "original_router", None)
            if inner is not None:  # FastAPI wraps include_router()
                walk(inner.routes)
            elif hasattr(route, "routes"):
                walk(route.routes)
            elif hasattr(route, "path"):
                for method in getattr(route, "methods", None) or set():
                    if method != "HEAD":  # Starlette pairs HEAD with every GET
                        found.add((method, route.path))

    walk(app.routes)  # type: ignore[attr-defined]
    return {
        (m, p) for m, p in found
        if not p.startswith(("/docs", "/redoc", "/openapi"))
    }


def _probe(path: str) -> str:
    """A concrete path for the policy matcher — placeholders can't match."""
    return re.sub(r"\{[^}]+\}", "X", path)


def test_route_surface_is_exactly_what_is_declared() -> None:
    served = _served(create_app(database_url="sqlite+aiosqlite:///:memory:"))
    assert served - set(EXPECTED) == set(), "route served but not declared here"
    assert set(EXPECTED) - served == set(), "route declared here but not served"


def test_every_route_requires_the_scope_it_is_supposed_to() -> None:
    for (method, path), expected in sorted(EXPECTED.items()):
        probe = _probe(path)
        if expected == "OPEN":
            assert is_open(method, probe), f"{method} {path} should be open"
            continue
        assert not is_open(method, probe), f"{method} {path} must not be open"
        assert required_scope(method, probe) == expected, (
            f"{method} {path} requires {required_scope(method, probe)!r}, "
            f"expected {expected!r}"
        )
