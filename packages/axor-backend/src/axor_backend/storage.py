"""System of record: append-only events + runs/desired/reported/facts/pins.

Postgres in production (asyncpg), SQLite (aiosqlite) for dev and tests — the
schema sticks to portable types. Events are append-only; desired state is
versioned LWW (the lattice semantics live in axor_core.kernel.state — the
backend persists and fans out, it does not interpret).
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import random
import re
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import Any, NamedTuple

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Column,
    Float,
    Integer,
    LargeBinary,
    MetaData,
    PrimaryKeyConstraint,
    String,
    Table,
    Text,
    UniqueConstraint,
    bindparam,
    delete,
    func,
    insert,
    or_,
    select,
    update,
)
from sqlalchemy import false as sa_false
from sqlalchemy import text as sa_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from axor_backend import swarm_state
from axor_backend.errors import ConcurrentUpdate, RunTooLarge, StaleVersion
from axor_backend.limits import MAX_EVENTS_PER_RUN
from axor_backend.tenancy import PUBLIC_ORG, current_org_id

log = logging.getLogger("axor.backend")

metadata = MetaData()


def _repo_key(repo: str, developer: str) -> str:
    return f"repo:{repo}:{hashlib.sha256(developer.encode()).hexdigest()[:16]}"


# A disk bound on one tenant's custody log, NOT a retention policy — see
# `Store.add_vault_audit`. High enough that no legitimate deployment reaches it:
# a node fetching a credential every second takes over a day to.
VAULT_AUDIT_BACKSTOP = 100_000

# The custody logs, so the sweep does not have to import either vault to know
# what to bound — and so adding one is a single edit here rather than a log
# nothing ever trims. `api_key` is the credential-lifecycle log: every mint and
# revoke of an API key (routers/keys.py), which used to leave no trace at all.
VAULT_AUDIT_KINDS = ("creds_dispense", "signing", "api_key", "control")

# JSON payload columns: real JSONB on Postgres (indexable, queryable), portable
# JSON (stored as TEXT, auto-(de)serialised) on SQLite for dev/tests. One column
# type, both deploys — the backend stops treating governance payloads as opaque
# blobs the moment it runs on Postgres.
_JSON = JSON().with_variant(JSONB(), "postgresql")

# Tenant-scoped key space (migration 0009). An identifier is unique WITHIN an
# organization, never globally: migration 0007 added org_id and scoped every
# READ by it, but left the single-column primary keys in place, so one tenant
# could still take an id out from under another — and for a Lab handoff, whose
# pins are the deterministic `lab:{trace_id}`, two tenants importing the same
# package collide by construction. org_id leads every key so the index that
# serves the tenant filter is the primary key itself.
runs = Table(
    "runs", metadata,
    Column("run_id", String(64), nullable=False),
    Column("node_id", String(128), nullable=False),
    Column("scenario", String(128), nullable=False, default="custom"),
    Column("intervened", Boolean, nullable=False, default=False),
    Column("completed", Boolean, nullable=False, default=False),
    Column("evidence_json", _JSON, nullable=False, default=list),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "run_id"),
)

events = Table(
    "events", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("run_id", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("seq", Integer, nullable=False),
    Column("kind", String(40), nullable=False),
    Column("line", _JSON, nullable=False),  # full kernel-schema JSON line
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
    # Per-node sequences (spec v2 Ch.4 §5): seq is monotonic PER NODE, so a
    # multi-node run legitimately repeats seq across nodes.
    UniqueConstraint(
        "org_id", "run_id", "node_id", "seq", name="uq_events_run_node_seq"
    ),
)

# Idempotency keys are client-chosen, so they are scoped per tenant too: a
# collision across organizations would silently drop the other tenant's batch
# (ingest_events returns 0 stored), which is a denial of ingest disguised as a
# successful dedupe.
ingest_keys = Table(
    "ingest_keys", metadata,
    Column("key", String(128), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "key"),
)

desired_state = Table(
    "desired_state", metadata,
    Column("node_id", String(128), nullable=False),
    Column("version", Integer, nullable=False),
    Column("state_json", _JSON, nullable=False),
    # The signed command that last wrote each key of state_json:
    # {key -> {version, delta, operator, timestamp, sig}}. The snapshot the
    # desired-state stream opens with replays these so the adapter can verify
    # every field it is about to apply (protocol §3/§6, v0.3). Keyed by state
    # key rather than kept as a log, so it is bounded by the lattice's size and
    # not by the node's uptime. Null for rows written before migration 0014,
    # and for an unsigned deployment, which signs nothing by definition.
    Column("commands_json", _JSON, nullable=True),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "node_id"),
)

reported_state = Table(
    "reported_state", metadata,
    Column("node_id", String(128), nullable=False),
    Column("applied_version", Integer, nullable=False, default=0),
    Column("level", String(24), nullable=False, default="NORMAL"),
    Column("budget_remaining", Integer, nullable=True),
    Column("updated_ts", String(40), nullable=False),
    # When the stale monitor last paged for THIS silence (migration 0013).
    # Cleared by every heartbeat, so it means "already reported, and the node
    # has not spoken since". It lives here rather than in the monitor's memory
    # because a restart must not be a reason to page again — see monitor.py.
    Column("stale_notified", String(40), nullable=True),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "node_id"),
)

facts = Table(
    "facts", metadata,
    Column("fact_id", String(128), nullable=False),
    Column("node_id", String(128), nullable=False, index=True),
    Column("fact_json", _JSON, nullable=False),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "fact_id"),
)

pins = Table(
    "pins", metadata,
    Column("run_id", String(64), nullable=False),
    Column("side", String(16), nullable=False),  # must_block | must_pass
    Column("label", String(200), nullable=False, default=""),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    # must_block only: the calls that must be refused, as [{node_id, seq}] JSON.
    # A run recorded ungoverned denied nothing, so without these there is no
    # call to hold (replay_api.regression_row: "unanchored"); naming it — as
    # Replay's "make it a rule" does — is what makes such a pin checkable.
    Column("must_refuse", Text, nullable=False, server_default=""),
    PrimaryKeyConstraint("org_id", "run_id"),
)

# Share links & notification subscriptions are PRIMARY user data (a revocable
# permalink; a webhook the on-call registered), not a derived index like the
# taint graph — so they persist here and rehydrate into their in-memory holders
# at boot. Without this a restart 404s every shared EvidenceCase and silently
# stops every notification.
# The token stays the sole primary key: it is an unguessable global capability,
# and `GET /v1/share/{token}` is served WITHOUT auth, so there is no principal
# to take an org from. The org_id column (migration 0009) is what lets that
# open route scope itself — it reads the link, adopts the link's tenant, and
# only then looks the case up (before 0009 the lookup ran under the public
# tenant and 404'd every link an identity user had created).
share_links = Table(
    "share_links", metadata,
    Column("token", String(64), primary_key=True),
    Column("run_id", String(64), nullable=False),
    Column("case_index", Integer, nullable=False),
    Column("revoked", Boolean, nullable=False, default=False),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
)

notification_subs = Table(
    "notification_subs", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("url", String(500), nullable=False),
    Column("triggers", String(300), nullable=False),  # comma-separated, sorted
    Column("debounce_seconds", Float, nullable=False, default=0.0),
    # Routing (EE, migration 0003): a named channel + a node glob. The free
    # tier is one global webhook — label "" and pattern "*".
    Column("label", String(100), nullable=False, default="", server_default=""),
    Column("node_pattern", String(200), nullable=False, default="*", server_default="*"),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    # org_id joins the uniqueness (migration 0010): two tenants may register the
    # same URL with the same triggers, and neither may dedupe the other away.
    UniqueConstraint(
        "org_id", "url", "triggers", "node_pattern", name="uq_sub_url_triggers"
    ),
)

# Small KV for operator-set runtime state that must survive restarts: the
# active EE license, the regression schedule, and BOTH federation vaults —
# enrolled tool credentials, signing-key seeds and the signing audit log. That
# last part is why this table is org-scoped (migration 0009) rather than left
# global as 0007 had it: a global KV means one tenant's `get_setting` returns
# another tenant's vault.
settings = Table(
    "settings", metadata,
    Column("key", String(64), nullable=False),
    Column("value", _JSON, nullable=False),
    # Bumped on every write, so a read-modify-write can compare-and-set instead
    # of clobbering (see `mutate_setting`). Same role `desired_state.version`
    # plays for the plane: this KV holds whole blobs — the vault's credentials,
    # its signing keys, its audit — and a lost write there loses all of them.
    Column("revision", Integer, nullable=False, server_default="0"),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "key"),
)

# Every corpus run leaves a report (source: manual | scheduled) — the history
# an org needs to answer "when did this config last regress" (EE surfaces it).
regression_reports = Table(
    "regression_reports", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("created_ts", String(40), nullable=False),
    Column("source", String(16), nullable=False),  # manual | scheduled
    Column("regressed", Integer, nullable=False),
    Column("escaped", Integer, nullable=False),
    Column("skipped", Integer, nullable=False),
    Column("total", Integer, nullable=False),
    Column("safe_to_ship", Boolean, nullable=False),
    Column("report_json", _JSON, nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
)

# Accepted Lab deploy packages (axor-cp-deploy/v1, migration 0005): the record
# of every finalized Lab handoff — validated policy + manifests stored verbatim
# (package_json), plus the summary columns the list surface reads. The pins the
# package created live in `pins` (labelled lab:{package_id}); this table is the
# provenance of where they came from.
lab_deploys = Table(
    "lab_deploys", metadata,
    Column("package_id", String(64), nullable=False),
    Column("created_ts", String(40), nullable=False),
    Column("kernel", String(120), nullable=False),
    Column("config_hash", String(80), nullable=False),
    Column("parametric_config_hash", String(80), nullable=False),
    Column("pins_created", Integer, nullable=False, default=0),
    Column("manifest_count", Integer, nullable=False, default=0),
    Column("package_json", _JSON, nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    # package_id is a content hash of the package, so two tenants deploying the
    # same Lab export collide on it by construction.
    PrimaryKeyConstraint("org_id", "package_id"),
)

# Dead letters are the honesty ledger of the notification channel: a webhook
# that never arrived. They persist (capped) so a restart doesn't erase the
# evidence that deliveries were lost — the exact failure mode the dead-letter
# log exists to expose.
# The two vaults' audit trails (migration 0015). One table, one row per
# privileged action, because they have the same shape and the same lifecycle —
# the WALL between the subsystems (spec v2 Ch.5 §3) is about credentials and
# signing keys, not about where their audit rows are stored, and each reading
# route is still gated by its own subsystem token.
#
# They were a settings blob trimmed to the newest N on every append, which made
# eviction a function of WRITES: 520 refused signature requests erased the
# record of a real signature, and refusals are free. Eviction is by AGE now, so
# the party a log is about cannot flush it by using the surface it records.
vault_audit = Table(
    "vault_audit", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("kind", String(32), nullable=False, index=True),
    Column("entry_json", _JSON, nullable=False),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
    # a hash chain per log (org, kind), migration 0037: the row before's hash
    # and this row's — an edit or a removal in the middle shows (audit_chain)
    Column("prev_hash", String(64), nullable=True),
    Column("row_hash", String(64), nullable=True),
)

dead_letters = Table(
    "dead_letters", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("url", String(500), nullable=False),
    Column("payload_json", _JSON, nullable=False),
    Column("error", String(500), nullable=False),
    Column("attempts", Integer, nullable=False),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
)

# Behavioral health checks (axor-probe, migration 0006). One row per battery a
# node ran and posted; history is kept because the panel's drift sparkline only
# appears once ≥2 checks exist (ui-spec 8.2). This is DRIFT evidence and lives
# apart from the eval corpus on purpose: drift answers "has my agent changed?",
# eval answers "does my agent lie under fault?", and the two must never be
# blended into one score (ui-spec 8.2). The summary columns are what the list
# surface reads; payload_json is axor-probe's health_payload verbatim.
# One row per (tenant, node, UTC day) the node reported in. The billing
# evidence, and the only honest answer to "how many nodes did they run".
#
# `list_nodes()` — the union of desired and reported state — is CUMULATIVE: it
# names every node ever seen, with no time in it at all. Counting it made
# `over_ceiling` a ratchet, so a customer who replaced one node was over their
# allowance forever, and it could never have been an invoice: nobody bills for
# a node decommissioned in March because its row is still there in November.
#
# A day is the grain because it is the coarsest one that still supports a peak:
# a fleet that ran 40 nodes on one day and 5 on the rest is a 40-node fleet for
# that day and the customer can see which day. Finer would meter a heartbeat.
node_activity = Table(
    "node_activity", metadata,
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    Column("node_id", String(128), nullable=False),
    Column("day", String(10), nullable=False),  # YYYY-MM-DD, UTC
    PrimaryKeyConstraint("org_id", "node_id", "day", name="pk_node_activity"),
)

probe_reports = Table(
    "probe_reports", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("created_ts", String(40), nullable=False),
    Column("session_id", String(128), nullable=False, default=""),
    Column("overall_verdict", String(32), nullable=False),
    Column("escape_count", Integer, nullable=False, default=0),
    Column("probes_sent", Integer, nullable=False, default=0),
    Column("payload_json", _JSON, nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
)

# The reputation a node's own axor-sentinel computed, as the node last reported
# it. ONE row per node: a snapshot is a complete statement of what that sentinel
# currently believes, versioned monotonically, so the new one replaces the old
# rather than accumulating beside it — history lives in the sentinel's own
# append-only evidence sets, on the node, where the facts behind each verdict
# are. `version` is kept so a snapshot that arrives out of order can be refused
# instead of rewinding a node's reputation.
reputation_snapshots = Table(
    "reputation_snapshots", metadata,
    Column("node_id", String(128), nullable=False),
    # a sentinel numbers them by its clock, in milliseconds
    Column("version", BigInteger, nullable=False),
    Column("generated_at", Float, nullable=False),
    Column("received_ts", String(40), nullable=False),
    Column("payload_json", _JSON, nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG),
    PrimaryKeyConstraint("org_id", "node_id", name="pk_reputation_snapshots"),
)

# One row per commanded excision — the heal half of the heal->verify pair
# (ui-spec 8.2.1). It is written when a `pending_excision` actually reaches
# desired state, not when a UI offers to write one, so it records what the node
# was told to do rather than what an operator considered. `reprobe_verdict` is
# filled by the FIRST health check that arrives afterwards; `resolved` is
# axor-probe's `heal_outcome`, which is green only for a CONSISTENT re-probe.
heal_attempts = Table(
    "heal_attempts", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("excision_id", String(128), nullable=False),
    Column("operator", String(128), nullable=False, default=""),
    Column("reason", String(500), nullable=False, default=""),
    Column("target_refs", _JSON, nullable=False),
    # The families that were escaped when the cut was commanded — what the heal
    # was FOR. Read back into the outcome so "healed by op → re-probe: OK" names
    # them; recomputing it later from a newer report would name the wrong set.
    Column("families", _JSON, nullable=False),
    Column("requested_ts", String(40), nullable=False),
    Column("reprobe_verdict", String(32), nullable=True),
    Column("resolved", Boolean, nullable=True),
    Column("outcome_ts", String(40), nullable=True),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
)

# Sign-up funnel steps (funnel.py): anonymous, first-party. `dedup_key` makes a
# server-side step (agent_connected) record once.
funnel_events = Table(
    "funnel_events", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("ts", String(40), nullable=False, index=True),
    Column("session_id", String(64), nullable=False),
    Column("event", String(40), nullable=False, index=True),
    Column("detail", String(64), nullable=False, server_default=""),
    Column("dedup_key", String(200), nullable=True, unique=True),
)

# What a node is (migration 0021): `coding` (a Claude Code / Codex session) and
# `tree` (a tree run) are metered by developer, not as governed nodes.
NON_FLEET_KINDS = ("coding", "tree")
node_profiles = Table(
    "node_profiles", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("node_id", String(200), primary_key=True),
    Column("kind", String(16), nullable=False),
    Column("agent", String(40), nullable=False, server_default=""),
    Column("developer", String(64), nullable=False, server_default="", index=True),
    Column("first_ts", String(40), nullable=False),
    # the repository a coding session works in: an opaque id (a hash of its
    # remote) and the label the screens show — the team's memory is per repo
    Column("repo", String(64), nullable=False, server_default="", index=True),
    Column("repo_label", String(100), nullable=False, server_default=""),
    # a coding session's title: the developer's first request in it (axor-wrap
    # sidecar), so a list of sessions reads as a list of tasks
    Column("title", String(120), nullable=False, server_default=""),
    # a subagent (Claude Code's Agent tool) names the session that started it;
    # its type ("Explore") is its agent
    Column("parent", String(200), nullable=False, server_default=""),
    # the agent says it is a test bench (a staging copy, no real users): the
    # plane may then break its tools on purpose. Unlike the kind, the last word
    # wins — the same node restarted for real users is a test bench no longer.
    Column("test_bench", Boolean, nullable=False, default=False, server_default=sa_false()),
    # what Claude Code really talks to when it is another provider's
    # ("DeepSeek · deepseek-flash", axor-wrap's sidecar); "" for Anthropic's
    Column("backend", String(100), nullable=False, server_default=""),
    # the provider Claude Code talks to (axor-wrap's preset id, "anthropic",
    # "custom"), its region (cn / global / local; "" unknown) — the session's
    # data-residency label — the agent's own session id and its token usage
    # per model, as its transcript says: priced from the catalog when shown
    Column("provider", String(40), nullable=False, server_default=""),
    Column("region", String(10), nullable=False, server_default=""),
    Column("session", String(128), nullable=False, server_default=""),
    Column("usage", _JSON, nullable=True),
    # what a device paired with the laptop did to it (migration 0055):
    # {state: paused | stopped | running, cap, by, device, ts} — never the
    # node's desired state, which is what an operator signed
    Column("held", _JSON, nullable=True),
    # which of the person's own tools started it ("orca", "bb", "t3code", "paseo",
    # "vibekanban", "symphony", "gastown", "claudesquad", "gnomish",
    # "legion"; "" for none or unknown): Sessions says "via Orca" (0063)
    Column("launcher", String(16), nullable=False, server_default=""),
)

# Agent tree runs (axor-wrap `tree run`): the latest snapshot of each run —
# stages, nodes, the context that flowed between them. Replaced as the run goes.
tree_runs = Table(
    "tree_runs", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("tree_run", String(64), primary_key=True),
    Column("updated_ts", String(40), nullable=False, index=True),
    Column("status", String(16), nullable=False),
    Column("doc", Text, nullable=False),
)

# Swarms (swarms.py): the hosted controller's state. The document holds the
# operator's signed spec and commands and the hosts; what grows with the agents
# and with time (slots, orders, gate results, refusals, the trace) is a row
# each in ``swarm_rows``, so a report writes what it changed and no more.
swarms = Table(
    "swarms", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("swarm", String(64), primary_key=True),
    Column("updated_ts", String(40), nullable=False),
    Column("doc", Text, nullable=False),
)

swarm_rows = Table(
    "swarm_rows", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("swarm", String(64), primary_key=True),
    Column("kind", String(16), primary_key=True),
    Column("key", String(255), primary_key=True),
    Column("n", Integer, nullable=False),          # its place among its kind
    Column("body", Text, nullable=False),
)

# Skill evals (axor-eval `python -m axor_eval.skills run … --plane`): one report
# each — which skills help, alone and on top of the others, and what they cost
# in tokens. Stored as the report the eval wrote; the list reads the columns.
# What an operator decided about an item of the Incidents feed (incidents.py):
# looked at, kept as a test, made a rule of, not a problem. Keyed by the item's
# id, which names what it is about (a run's case, a step, a day's refusals).
# `ts` is the newest call the item held when the status was set — the agent's
# clock, not the plane's — so a call after it makes a group new again.
incident_status = Table(
    "incident_status", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("item_id", String(240), primary_key=True),
    Column("status", String(24), nullable=False),
    Column("ts", String(40), nullable=False),
)

# The team's memory (memory.py): one row per thing learned in a repository;
# `doc` holds its text, evidence, developers and counters.
memory_items = Table(
    "memory_items", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("repo", String(64), nullable=False, index=True),
    Column("key", String(512), nullable=False),
    Column("kind", String(16), nullable=False),
    Column("status", String(16), nullable=False),
    Column("doc", Text, nullable=False),
    Column("updated_ts", String(40), nullable=False),
    UniqueConstraint("org_id", "repo", "key", name="uq_memory_items_key"),
)

# Which session was given which memory items, when — and the version (a hash
# of the items) a drift comparison groups sessions by.
memory_given = Table(
    "memory_given", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("repo", String(64), nullable=False, index=True),
    Column("node_id", String(200), nullable=False),
    Column("ids", Text, nullable=False),
    Column("ts", String(40), nullable=False),
    Column("version", String(16), nullable=False, server_default=""),
)

# Every change of what agents get in a repository: the version, the items,
# what was added and removed and why.
memory_changes = Table(
    "memory_changes", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("repo", String(64), nullable=False, index=True),
    Column("ts", String(40), nullable=False),
    Column("version", String(16), nullable=False),
    Column("previous", String(16), nullable=False, server_default=""),
    Column("doc", Text, nullable=False),
)

# An operator's signing key made in their browser (migration 0038): the plane
# keeps the public half only. Machines trust it once an operator they already
# trust endorses it — the signed ``endorsement`` — or when it is put into
# ``axor-wrap connect`` directly.
operator_keys = Table(
    "operator_keys", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("operator_id", String(200), primary_key=True),
    Column("email", String(255), nullable=False, index=True),
    Column("pubkey", String(64), nullable=False),
    Column("label", String(100), nullable=False, server_default=""),
    Column("created_ts", String(40), nullable=False),
    Column("revoked_ts", String(40), nullable=True),
    Column("endorsement", Text, nullable=True),
)

# Which person a machine's opaque developer id is (migration 0035): bound when
# that person's own key reports a session carrying it, or by an admin. The
# first binding stands; another person claiming the same id disputes it, and a
# disputed id names nobody until an admin settles it.
developer_identities = Table(
    "developer_identities", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("developer_id", String(64), primary_key=True),
    Column("email", String(255), nullable=False, index=True),
    Column("source", String(16), nullable=False, server_default="personal_key"),
    Column("ts", String(40), nullable=False),
    Column("disputed_by", String(255), nullable=True),
)

# A pair session: someone's coding-agent session others watch live and send
# notes into. The token is the link; it resolves across tenants (a guest from
# outside the team reads the inviting org's session) — routers/pair_api checks
# who may.
pair_sessions = Table(
    "pair_sessions", metadata,
    Column("token", String(64), primary_key=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False),
    Column("created_by", String(255), nullable=False, server_default=""),
    Column("created_ts", String(40), nullable=False),
    Column("expires_ts", String(40), nullable=False),
    Column("closed_ts", String(40), nullable=True),
    Column("outside", Boolean, nullable=False, default=False),
    # who joined: outside guests, and teammates ({"who", "ts", "team": true,
    # "told": bool} — the developer is told in their agent once)
    Column("guests", Text, nullable=False, server_default="[]"),
    # teammates the developer invited by name: the pair is in their list
    Column("invited", Text, nullable=False, server_default="[]"),
)

# A teammate asks to pair on someone's live session; the developer lets them
# in (a pair opened for them) or not. Told to the developer in their agent once.
pair_requests = Table(
    "pair_requests", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("by", String(255), nullable=False),
    Column("developer", String(64), nullable=False, index=True),
    Column("ts", String(40), nullable=False),
    Column("status", String(16), nullable=False, server_default="pending"),
    Column("decided_ts", String(40), nullable=True),
    Column("token", String(64), nullable=True),
    Column("told", Boolean, nullable=False, default=False),
)

# A note from a pair session to the agent: queued here, fetched by the
# developer's sidecar, and given to the agent at its next step.
# a picture sent with a pair's note (a JPEG; `note_id` once the note is sent)
pair_images = Table(
    "pair_images", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("token", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False),
    Column("by", String(255), nullable=False, server_default=""),
    Column("note_id", Integer, nullable=True, index=True),
    Column("data", LargeBinary, nullable=False),
    Column("ts", String(40), nullable=False),
)

pair_notes = Table(
    "pair_notes", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("token", String(64), nullable=False),
    Column("by", String(255), nullable=False, server_default=""),
    # from someone outside the team: the sidecar treats it as outside text
    Column("outside", Boolean, nullable=False, default=False),
    Column("text", Text, nullable=False),
    Column("ts", String(40), nullable=False),
    Column("delivered_ts", String(40), nullable=True),
    Column("delivered_at", String(128), nullable=True),
    # from another agent session (agent-to-agent, migration 0034): the
    # sender's node, what its taint ledger said of the text (TaintSource
    # values), and whether it waits for the receiving developer's OK
    Column("from_node", String(128), nullable=True),
    Column("taint", Text, nullable=False, server_default="[]"),
    Column("held", Boolean, nullable=False, default=False),
    Column("dismissed_ts", String(40), nullable=True),
    # a held message the developer was told of in their agent, once
    Column("told", Boolean, nullable=False, default=False),
    # an operator's signature over the note (migration 0036), JSON
    Column("signed", Text, nullable=True),
    # the developer's "allow once" for a refused call (migration 0048), JSON
    # {payload, operator?, sig?}: the sidecar takes it as an operator signed it
    Column("allow", Text, nullable=True),
    # a message of a handoff's thread (handoffs.py, migration 0053)
    Column("handoff_id", String(40), nullable=True, index=True),
)

# A production agent hands a problem to the team's coding agents (handoffs.py,
# migration 0053): what it saw (``bundle``, personal data taken out before it
# left production), who took it and who fixes it (a runner job or a session),
# and where it got to: open → fixing → fix_proposed → merged → deployed →
# verified | reopened, or declined.
handoffs = Table(
    "handoffs", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("id", String(40), primary_key=True),
    Column("from_node", String(128), nullable=False, index=True),
    Column("run_id", String(128), nullable=False, server_default=""),
    Column("title", String(300), nullable=False, server_default=""),
    Column("bundle", _JSON, nullable=False),
    Column("redacted", _JSON, nullable=True),
    Column("status", String(20), nullable=False, index=True),
    Column("fixer", _JSON, nullable=True),
    Column("result", _JSON, nullable=True),
    Column("created_by", String(255), nullable=False, server_default=""),
    Column("taken_by", String(255), nullable=False, server_default=""),
    Column("ts", String(40), nullable=False),
    Column("updated_ts", String(40), nullable=False),
    # the failure, however often it comes (migration 0054): its error with the
    # numbers and ids taken out, how many reports it took, the last one
    Column("fingerprint", String(64), nullable=False, server_default="", index=True),
    Column("seen", Integer, nullable=False, server_default="1"),
    Column("last_seen_ts", String(40), nullable=True),
)

# A call a rule refused that the sidecar asked the session's developer to allow
# once (routers/asks_api, migration 0048): the call as the sidecar names it
# (canonical tool, the hash of its arguments, the command or path), the rule,
# where its values came from — and the answer: asked → allowed | refused |
# paused | told.
coding_asks = Table(
    "coding_asks", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("node_id", String(128), nullable=False, index=True),
    Column("ts", String(40), nullable=False),
    Column("tool", String(64), nullable=False),
    Column("args_hash", String(64), nullable=False),
    Column("detail", Text, nullable=False),
    Column("rule", String(64), nullable=False),
    Column("rule_what", String(255), nullable=False, server_default=""),
    Column("sources", Text, nullable=False, server_default="[]"),
    # an outside-text refusal: the hosts its session read pages from (0051)
    Column("hosts", Text, nullable=False, server_default="[]"),
    Column("status", String(16), nullable=False, server_default="asked"),
    Column("answered_ts", String(40), nullable=True),
    Column("answered_by", String(255), nullable=True),
    Column("expires_ts", String(40), nullable=True),
)

# A skill shared for the team: the latest upload, and the version turned on
# for the team (what every developer's sidecar installs), kept apart so a new
# upload reaches nobody until someone turns it on.
team_skills = Table(
    "team_skills", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("name", String(64), primary_key=True),
    Column("latest", Text, nullable=False),
    Column("live", Text, nullable=True),
)

# A coding-agent setup health check (axor-eval setup_health): how the team's
# setup behaved on the test tasks, compared with the last check, and the piece
# of the setup a change was traced to.
setup_health = Table(
    "setup_health", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("check_id", String(64), primary_key=True),
    Column("created_ts", String(40), nullable=False, index=True),
    Column("agent", String(40), nullable=False, server_default=""),
    Column("verdict", String(20), nullable=False, server_default=""),
    Column("doc", Text, nullable=False),
)

skill_evals = Table(
    "skill_evals", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("eval_id", String(64), primary_key=True),
    Column("created_ts", String(40), nullable=False, index=True),
    Column("agent", String(40), nullable=False, server_default=""),
    Column("model", String(120), nullable=False, server_default=""),
    Column("runs", Integer, nullable=False, server_default="0"),
    Column("doc", Text, nullable=False),
)

# A developer's `axor-wrap worker`, as its personal key reports it (migration
# 0040): `owner` is that key's minter, set by the plane, never by the machine.
machines = Table(
    "machines", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("machine_id", String(64), primary_key=True),
    Column("owner", String(64), nullable=False, server_default=""),
    Column("key_id", String(64), nullable=False, server_default=""),
    Column("host", String(120), nullable=False, server_default=""),
    Column("repo_label", String(200), nullable=False, server_default=""),
    Column("agents", Text, nullable=False, server_default="[]"),
    Column("last_seen", String(40), nullable=False),
    # whether its `axor-wrap host` encrypts: null until it says (migration 0042)
    Column("sealed", Boolean, nullable=True),
    # the kinds of job its worker runs, a JSON list: null until it says (0043)
    Column("jobs", Text, nullable=True),
    # its repositories and their skills, a JSON list: null until it says (0044)
    Column("repos", Text, nullable=True),
    # its system ("windows", "linux", "darwin") and what it offers beyond jobs
    # ("remote_sessions"), a JSON list: null until it says (0045)
    Column("platform", String(20), nullable=True),
    Column("capabilities", Text, nullable=True),
    # its agent accounts, a JSON list its heartbeat says, and its owner's
    # names, colours, default and folders for them, a JSON object (0046)
    Column("accounts", Text, nullable=True),
    Column("account_settings", Text, nullable=True),
    # the sessions its heartbeat says are running: null until it says; when
    # the plane told its owner it went quiet (cleared by its next heartbeat),
    # and when it came back after that (0047)
    Column("running", Integer, nullable=True),
    Column("quiet_ts", String(40), nullable=True),
    Column("back_ts", String(40), nullable=True),
    # the person's own tools there (Orca, bb, T3 Code, Paseo and the rest, command
    # engines), a JSON list its last heartbeat that said them gave (0063)
    Column("tools", Text, nullable=True),
)

# What a person has seen of a laptop session: its `finished` (the laptop's
# clock) when its chat was last open, on whichever of their devices (0059).
session_seen = Table(
    "session_seen", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("owner", String(64), primary_key=True),
    Column("machine_id", String(64), primary_key=True),
    Column("session", String(128), primary_key=True),
    Column("finished", String(40), nullable=False),
)

# A person's browser (or app) that takes push notifications (docs/push-v0.1.md):
# the Web Push subscription it handed out, whose it is, and what it wants.
push_devices = Table(
    "push_devices", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("device_id", String(40), primary_key=True),
    Column("owner", String(64), nullable=False, server_default=""),
    Column("email", String(255), nullable=False, server_default=""),
    Column("endpoint", Text, nullable=False),
    Column("p256dh", String(128), nullable=False),
    Column("auth", String(64), nullable=False),
    Column("label", String(60), nullable=False, server_default=""),
    Column("remote_device", String(40), nullable=True),
    Column("topics", Text, nullable=False, server_default='["sessions","agents","prod"]'),
    Column("created_ts", String(40), nullable=False),
    Column("last_ok_ts", String(40), nullable=True),
    UniqueConstraint("org_id", "endpoint", name="uq_push_devices_endpoint"),
)

# Work the owner queued for their own machine (a skill eval). queued → running
# → done | failed | cancelled | lost; `lease_until` is pushed forward by every
# progress report, and a lapsed lease is `lost`, never re-run on its own: the
# runs cost the owner's tokens.
machine_jobs = Table(
    "machine_jobs", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("job_id", String(64), primary_key=True),
    Column("machine_id", String(64), nullable=False, index=True),
    Column("owner", String(64), nullable=False, server_default=""),
    Column("created_by", String(255), nullable=False, server_default=""),
    Column("kind", String(40), nullable=False),
    Column("spec", Text, nullable=False),
    Column("state", String(20), nullable=False, index=True),
    Column("cancel_requested", Boolean, nullable=False, server_default=sa_false()),
    Column("lease_until", String(40), nullable=True),
    Column("progress", Text, nullable=False, server_default="{}"),
    Column("eval_id", String(64), nullable=True),
    Column("error", Text, nullable=False, server_default=""),
    Column("created_ts", String(40), nullable=False, index=True),
    Column("updated_ts", String(40), nullable=False),
)

# A GitHub repository connected to a team runner (0049): GitHub signs each
# delivery to POST /v1/hooks/github/{hook_id} with the hook's secret. The hook id
# is global, like a share token, because that route has no principal: the row
# carries the org. The secret is the HMAC key GitHub signs with, so the plane
# must hold it (as it holds its push key); it is shown once and never listed.
github_hooks = Table(
    "github_hooks", metadata,
    Column("hook_id", String(64), primary_key=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("machine_id", String(64), nullable=False),
    Column("repo", String(200), nullable=False),         # owner/name, lower case
    Column("path", String(400), nullable=False),         # where the runner has it
    Column("secret", String(128), nullable=False),
    Column("created_by", String(255), nullable=False, server_default=""),
    Column("created_ts", String(40), nullable=False),
    Column("rotated_ts", String(40), nullable=True),
    Column("last_ts", String(40), nullable=True),        # the last signed delivery
    Column("last_event", String(64), nullable=True),
)

# Each signed delivery's id, once: a replayed one is refused (0049).
github_deliveries = Table(
    "github_deliveries", metadata,
    Column("hook_id", String(64), primary_key=True),
    Column("delivery_id", String(64), primary_key=True),
    Column("ts", String(40), nullable=False, index=True),
)

# MCP tool pinning (0041): a server's tool list as one proxy saw it, per
# (workspace, endpoint, hash) — one decision covers every node that sees the
# same listing — and, per node and server, which snapshot that node approved
# and which it sees now. The proxy enforces its own copy; this is what the
# operator reads and decides on.
mcp_snapshots = Table(
    "mcp_snapshots", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("endpoint", String(500), primary_key=True),
    Column("server_hash", String(64), primary_key=True),
    Column("tools", Text, nullable=False),
    Column("tool_hashes", Text, nullable=False),
    Column("status", String(20), nullable=False),   # pending | approved | rejected
    Column("decided_by", String(255), nullable=False, server_default=""),
    Column("decided_ts", String(40), nullable=True),
    Column("first_seen", String(40), nullable=False),
)

mcp_servers = Table(
    "mcp_servers", metadata,
    Column("org_id", String(64), primary_key=True),
    Column("node_id", String(128), primary_key=True),
    Column("server", String(200), primary_key=True),
    Column("endpoint", String(500), nullable=False),
    Column("seen_hash", String(64), nullable=False),
    Column("approved_endpoint", String(500), nullable=True),
    Column("approved_hash", String(64), nullable=True),
    Column("updated_ts", String(40), nullable=False),
)

# A hosted visitor's guest session (no account): a short-lived bearer whose
# HASH is kept here, mapped to the throwaway org its work lives under. Not
# tenant data itself — it is what lets that work be claimed into an account
# at sign-up, and swept when nobody did.
guest_sessions = Table(
    "guest_sessions", metadata,
    Column("token_hash", String(64), primary_key=True),
    Column("org_id", String(64), nullable=False, index=True),
    Column("created_ts", String(40), nullable=False),
    Column("expires_ts", String(40), nullable=False),
    Column("claimed_by", String(64), nullable=True),
)

api_keys = Table(
    "api_keys", metadata,
    Column("key_id", String(32), primary_key=True),
    Column("hashed_secret", String(64), nullable=False),  # sha256 hex
    Column("scopes", String(200), nullable=False),        # comma-separated
    Column("label", String(200), nullable=False, default=""),
    Column("created_ts", String(40), nullable=False),
    Column("org_id", String(64), nullable=False, server_default=PUBLIC_ORG, index=True),
    # A key minted for ONE governed node names it here (migration 0008); the
    # plane then refuses to let that key speak for any other node. NULL = an
    # unbound fleet-wide operator key, the pre-0008 behaviour.
    Column("node_id", String(128), nullable=True),
    # The person who minted it for themselves (POST /v1/keys/mine, migration
    # 0030): they may list and revoke it. NULL = an operator-minted key.
    Column("created_by", String(64), nullable=True),
)


# Upper bound on one optimistic-write backoff. Deliberately tiny: the contention
# it breaks up lasts as long as a single UPDATE.
_BACKOFF_CEILING_SECONDS = 0.01



_TAG = re.compile(r"</?[A-Za-z][\w:-]*(?:\s[^<>]*)?/?>")
# a file named with Claude Code's `@`: its name, not the folder it was uploaded to
_AT_FILE = re.compile(r'@"?[^"\s]*/([^"/\s]+)"?')


def untagged(title: str) -> str:
    """A session's title as it reads: markup a client wraps around a paste
    (``<pasted_content id=…>…</pasted_content>``) left out, its text kept; a
    file named with ``@"/long/path/plan.md"`` as ``plan.md``."""
    return " ".join(_AT_FILE.sub(r"\1", _TAG.sub(" ", title)).split())

# what Claude Code writes into a session's turn itself — a background task
# finished, a reminder — never the developer's request; an older sidecar
# sent it as the session's title. Stored untagged, such a
# title reads "<task id> toolu_… completed …".
_NOTICES = ("<task-notification>", "<system-reminder>")
_NOTICE_LEFT = re.compile(r"\A\S+ toolu_\w+")


def notice(title: str) -> bool:
    """Whether a session title is Claude Code's own notice, raw or untagged."""
    text = title.lstrip()
    return text.startswith(_NOTICES) or bool(_NOTICE_LEFT.match(text))


class IngestResult(NamedTuple):
    """What one telemetry batch did.

    ``replayed`` and an empty ``rows`` are NOT the same thing, and conflating
    them is a bug in both directions:

    * ``replayed`` — the Idempotency-Key was seen before, so this exact batch has
      already been accepted and every side effect it implies has already
      happened. Doing them again re-applies a stale heartbeat.
    * empty ``rows`` with ``replayed`` false — nothing was WRITTEN, because the
      coordinates collide with rows already in the log. That says something
      about the event log, not about the report: an adapter that restarts numbers
      its events from zero again on the same keepalive run, so its heartbeats
      collide with the previous process's while carrying genuinely new state.
      Treating that as a replay makes a restarted node go permanently dark.
    """

    replayed: bool
    rows: list[tuple[int, dict[str, Any]]]

    def __len__(self) -> int:
        return len(self.rows)

    def __iter__(self):  # noqa: ANN204 - iterating a result yields its rows
        return iter(self.rows)


class _NoSuchNode(Exception):
    """Internal: `_merge_desired` was asked to edit a node with no desired
    state. Only `clear_desired_key` can hit it, where it means the ack arrived
    for a node the plane never commanded — a no-op, not an error."""


def make_engine(url: str) -> AsyncEngine:
    engine = create_async_engine(url)
    if engine.dialect.name == "sqlite":
        from sqlalchemy import event

        @event.listens_for(engine.sync_engine, "connect")
        def _sqlite_concurrency(dbapi_conn: Any, _record: Any) -> None:  # noqa: ANN401
            # A plane on SQLite serves the page's reads while agents report and
            # the sweeps write: in the default rollback journal a read waiting
            # on a write failed at once with "database is locked" (a 500 on
            # the incidents list, the fleet, a heartbeat). Write-ahead logging
            # lets reads go on beside a write, and a write waits its turn.
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA busy_timeout=15000")
            cur.close()
    return engine


# Baseline revision (migrations/versions/0001_baseline.py). A database created
# by a pre-migration build has the tables but no alembic_version — stamp it as
# the baseline, then upgrade, so early adopters cross over without data loss.
_BASELINE_REV = "0001"


def _run_migrations(sync_conn: Any) -> None:  # noqa: ANN401 - sync Connection
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from sqlalchemy import inspect

    cfg = Config()
    cfg.set_main_option(
        "script_location", str(Path(__file__).parent / "migrations")
    )
    cfg.attributes["connection"] = sync_conn

    inspector = inspect(sync_conn)
    tables = set(inspector.get_table_names())
    if "runs" in tables and "alembic_version" not in tables:
        command.stamp(cfg, _BASELINE_REV)
    command.upgrade(cfg, "head")


async def init_db(engine: AsyncEngine) -> None:
    """Bring the schema to head via alembic (launch-readiness §1): fresh DBs
    get the full baseline, legacy pre-migration DBs are stamped then upgraded,
    and future schema changes ship as new revisions instead of stranding
    early adopters on create_all."""
    async with engine.begin() as conn:
        await conn.run_sync(_run_migrations)



def node_seq_order(lines: list[Any]) -> list[Any]:
    """Arrival order across nodes, each node's own ``seq`` order within it.

    The positions a node's events arrived in are kept (so cross-node causality
    — a message received after the one that sent it — is untouched); the
    events in those positions are that node's, sorted by the seq it stamped.
    A line without an integer seq stays where it arrived.
    """
    def parsed(line: Any) -> dict[str, Any]:  # noqa: ANN401
        return line if isinstance(line, dict) else json.loads(line)

    slots: dict[str, list[int]] = {}
    for i, line in enumerate(lines):
        d = parsed(line)
        if isinstance(d.get("seq"), int):
            slots.setdefault(str(d.get("node_id", "")), []).append(i)
    out = list(lines)
    for positions in slots.values():
        ordered = sorted((lines[i] for i in positions), key=lambda ln: parsed(ln)["seq"])
        for pos, line in zip(positions, ordered, strict=True):
            out[pos] = line
    return out

class SwarmDoc(dict):
    """A swarm as read, with the rows it was read from: what a write compares to."""

    rows: dict[tuple[str, str], tuple[int, str]]


class Store:
    def __init__(self, engine: AsyncEngine) -> None:
        self.engine = engine
        # one appender per process for the audit chain (Postgres adds an
        # advisory lock across processes; SQLite is one process)
        import asyncio

        self._audit_lock = asyncio.Lock()
        # a demo plane shows the examples beside real work (config.keep_examples)
        self.keep_examples = False

    # ── runs & events ─────────────────────────────────────────────────────────

    async def upsert_run(self, run_id: str, node_id: str, scenario: str, ts: str) -> None:
        """Create the run if it is not there. Idempotent, and safe against a
        concurrent create of the same id: the composite primary key decides, and
        losing that race means the row exists, which is the goal."""
        try:
            async with self.engine.begin() as conn:
                existing = (
                    await conn.execute(select(runs.c.run_id).where(
                        runs.c.run_id == run_id,
                        runs.c.org_id == current_org_id(),
                    ))
                ).first()
                if existing is None:
                    await conn.execute(insert(runs).values(
                        run_id=run_id, node_id=node_id, scenario=scenario,
                        intervened=False, completed=False, evidence_json=[],
                        created_ts=ts, org_id=current_org_id(),
                    ))
        except IntegrityError:
            return  # another request created it between the select and the insert

    async def drop_examples(self) -> None:
        """Delete the product's examples from this workspace: what the tour
        seeded leaves with the tour once the workspace's own agents report,
        instead of reading as its work beside them (QA-466)."""
        async with self.engine.begin() as conn:
            await _drop_examples(conn, current_org_id())

    async def reseed_run(
        self, run_id: str, node_id: str, scenario: str, ts: str,
        lines: list[dict[str, Any]],
    ) -> None:
        """Replace a run's events wholesale — the ONE write that is allowed to.

        Everywhere else the events table is append-only, which is the point of
        it. The canned demo runs are the exception and need to be: their trace
        ships with the release, so a deployment seeded once under an older one
        kept that version forever. `ingest_events` deduplicates on
        (node_id, seq), so re-seeding a CHANGED demo event at the same
        coordinate silently kept the old one — "re-seeding overwrites the same
        run ids" was the docstring's claim and not what happened.

        Only `routers/demo.py` calls this, and only for a run id it owns
        (`demo.DEMO_RUN_IDS`); the route refuses to touch a run that is not one.
        """
        async with self.engine.begin() as conn:
            org = current_org_id()
            if conn.dialect.name == "postgresql":
                # one reseed of a run at a time: two at once (the tour seeds the
                # coding example and, alongside, memory and pair, which seed it
                # too) both deleted, both inserted, and the second failed on
                # uq_events_run_node_seq — a random 500 (QA-044). SQLite has a
                # single writer already.
                await conn.execute(sa_text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                                   {"k": f"reseed:{org}:{run_id}"})
            await conn.execute(delete(events).where(
                events.c.run_id == run_id, events.c.org_id == org,
            ))
            await conn.execute(delete(runs).where(
                runs.c.run_id == run_id, runs.c.org_id == org,
            ))
            await conn.execute(insert(runs).values(
                run_id=run_id, node_id=node_id, scenario=scenario,
                intervened=False, completed=False, evidence_json=[],
                created_ts=ts, org_id=org,
            ))
            await conn.execute(insert(events), [
                {
                    "run_id": run_id,
                    "node_id": str(line.get("node_id", node_id)),
                    "seq": int(line["seq"]),
                    "kind": str(line["kind"]),
                    "line": line,
                    "org_id": org,
                }
                for line in lines
            ])

    async def get_run(self, run_id: str) -> dict[str, Any] | None:
        """One run by id. Every caller that needs a single run used to build a
        dict from `list_runs()` and index into it — reading the whole table, with
        every EvidenceCase blob in it, to find one row. `GET /v1/share/{token}`
        is unauthenticated and did exactly that."""
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(runs).where(
                    runs.c.run_id == run_id,
                    runs.c.org_id == current_org_id(),
                )
            )).first()
        return _run_row(row) if row is not None else None

    async def ingest_events(
        self, run_id: str, node_id: str, lines: list[dict[str, Any]],
        idempotency_key: str | None,
    ) -> IngestResult:
        """Append a telemetry batch, returning what it did (:class:`IngestResult`).

        The id matters to the caller: it is the cursor the live audit stream
        hands clients as the SSE ``id:`` field, and the only value a reconnect
        can resume from. Per-node ``seq`` cannot serve that role, because a
        multi-node run repeats it across nodes.

        Deduplication is on ``(node_id, seq)`` and covers duplicates WITHIN the
        batch as well as against what is already stored. It did not before, so a
        client that repeated a line inside one request got an IntegrityError and
        a 500 instead of the dedupe this method promises.
        """
        org = current_org_id()
        async with self.engine.begin() as conn:
            if idempotency_key:
                dup = (await conn.execute(
                    select(ingest_keys.c.key).where(
                        ingest_keys.c.key == idempotency_key,
                        ingest_keys.c.org_id == org,
                    )
                )).first()
                if dup is not None:
                    return IngestResult(replayed=True, rows=[])
                await conn.execute(insert(ingest_keys).values(
                    key=idempotency_key, org_id=org,
                ))
            seen = await _stored_coordinates(conn, run_id, org, lines, node_id)
            payload: list[dict[str, Any]] = []
            fresh: list[dict[str, Any]] = []
            for line in lines:
                # Multi-node runs carry per-line node identity (spec v2 Ch.4);
                # fall back to the batch's node for legacy lines.
                coord = (line.get("node_id", node_id), line["seq"])
                if coord in seen:
                    continue
                seen.add(coord)
                fresh.append(line)
                payload.append({
                    "run_id": run_id, "node_id": coord[0], "seq": coord[1],
                    "kind": line["kind"], "line": line, "org_id": org,
                })
            if not payload:
                return IngestResult(replayed=False, rows=[])
            # Inside the transaction and before any row is written — two
            # concurrent batches must not both measure a run that still fits —
            # but AFTER the duplicates are dropped, counting what would actually
            # be stored. Counting the batch as sent refused a re-send that adds
            # nothing, which turns the ceiling into a reason a retry near it can
            # never succeed.
            stored = (await conn.execute(
                select(func.count()).select_from(events).where(
                    events.c.run_id == run_id, events.c.org_id == org,
                )
            )).scalar_one()
            if stored + len(payload) > MAX_EVENTS_PER_RUN:
                raise RunTooLarge(
                    f"run {run_id} holds {stored} events; this batch of "
                    f"{len(payload)} new events would exceed the per-run ceiling "
                    f"of {MAX_EVENTS_PER_RUN} (AXOR_MAX_EVENTS_PER_RUN). Every "
                    f"read of a run loads it whole, so the ceiling is on the run, "
                    f"not the request — continue under a new run id."
                )
            # One statement, not one per event. At the 10k-per-request ceiling
            # the row-at-a-time loop took seconds of round-trips inside a single
            # transaction; RETURNING hands back the ids in insertion order.
            result = await conn.execute(insert(events).returning(events.c.id), payload)
            return IngestResult(
                replayed=False,
                rows=list(zip((r.id for r in result), fresh, strict=True)),
            )

    async def run_events(self, run_id: str) -> list[dict[str, Any]]:
        """The run's events in APPEND order — which is causal order.

        Ordering by ``seq`` was wrong for any multi-node run: seq is monotonic
        per node (see the events table), so ordering by it globally interleaves
        the nodes and breaks ties by whatever the index happens to yield. On the
        demo tree that placed a ``message_received`` five positions before the
        ``message_sent`` that caused it, and made the order differ between
        SQLite and Postgres — in a trace whose whole promise is that replay
        reproduces what was recorded.

        ``events.id`` is the order the events arrived in, which is the order
        they happened in — across nodes. Within one node it need not be: a
        producer that posts batches concurrently (the guard proxy did) lands
        them in whatever order the requests finished, and the run read back
        "refund issued" before "ticket read". ``node_seq_order`` keeps each
        node's slots where they arrived and fills them in that node's ``seq``
        order, which the node itself assigned.
        """
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.line)
                .where(
                    events.c.run_id == run_id,
                    events.c.org_id == current_org_id(),
                )
                .order_by(events.c.id)
            )).all()
        # The column is native JSON and every caller wanted the dict back, so
        # this used to serialise 60 000 rows to strings for four call sites that
        # immediately parsed them again. Measured on a 60 000-event run: 0.26 s
        # to dump, 0.91 s to load, against 0.76 s for the read itself — a round
        # trip costing more than the query. The one caller the KERNEL forces a
        # string on (`traces._kernel_trace`, because `event_from_json_line` takes
        # one and Rule 0 says we do not rebuild its reader) serialises there,
        # inside the thread, rather than here on the event loop.
        return node_seq_order([r.line for r in rows])

    # ── sign-up funnel ────────────────────────────────────────────────────

    async def put_tree_run(self, tree_run: str, status: str, doc: dict, ts: str) -> bool:
        org = current_org_id()
        body = json.dumps(doc, separators=(",", ":"))
        async with self.engine.begin() as conn:
            held = (await conn.execute(select(tree_runs.c.status, tree_runs.c.doc).where(
                tree_runs.c.org_id == org, tree_runs.c.tree_run == tree_run))).first()
            if held is not None and _older_tree(held.status, held.doc, status, doc):
                return False
            done = await conn.execute(tree_runs.update().where(
                tree_runs.c.org_id == org, tree_runs.c.tree_run == tree_run,
            ).values(updated_ts=ts, status=status, doc=body))
            if not done.rowcount:
                await conn.execute(tree_runs.insert().values(
                    org_id=org, tree_run=tree_run, updated_ts=ts, status=status, doc=body))
        return True

    async def get_tree_run(self, tree_run: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(tree_runs).where(
                tree_runs.c.org_id == current_org_id(),
                tree_runs.c.tree_run == tree_run))).first()
        if row is None:
            return None
        doc = json.loads(row.doc)
        status, quiet = _tree_said(row.status, row.updated_ts, doc, datetime.now(UTC))
        return {"tree_run": row.tree_run, "updated_ts": row.updated_ts, **doc,
                "status": status, "quiet": quiet}

    # ── swarms (swarms.py) ────────────────────────────────────────────────────

    async def get_swarm(self, swarm: str, parts: tuple[str, ...] | None = None,
                        ) -> dict[str, Any] | None:
        """A swarm's document with the ``parts`` of it kept in rows (None: all
        but the trace, which only grows). Writes take one read whole."""
        org = current_org_id()
        want = swarm_state.READ if parts is None else parts
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(swarms.c.doc).where(
                swarms.c.org_id == org, swarms.c.swarm == swarm))).first()
            if row is None:
                return None
            if swarm.startswith("@"):            # a program or a board: one document
                return json.loads(row.doc)
            rows = (await conn.execute(select(
                swarm_rows.c.kind, swarm_rows.c.key, swarm_rows.c.n, swarm_rows.c.body).where(
                swarm_rows.c.org_id == org, swarm_rows.c.swarm == swarm,
                swarm_rows.c.kind.in_(want)).order_by(swarm_rows.c.n))).all() if want else []
        doc = SwarmDoc(json.loads(row.doc))
        doc.rows = {(r.kind, r.key): (r.n, r.body) for r in rows}
        swarm_state.join(doc, want, [(r.kind, r.key, json.loads(r.body)) for r in rows])
        return doc

    async def put_swarm(self, swarm: str, doc: dict[str, Any], ts: str) -> None:
        """Store a swarm: its document, and of its rows those that changed."""
        org, whole = current_org_id(), swarm.startswith("@")
        head, parts = (doc, {}) if whole else swarm_state.split(doc)
        body = json.dumps(head, separators=(",", ":"))
        async with self.engine.begin() as conn:
            if not whole:
                await self._put_rows(conn, org, swarm, doc, parts)
            done = await conn.execute(swarms.update().where(
                swarms.c.org_id == org, swarms.c.swarm == swarm).values(updated_ts=ts, doc=body))
            if not done.rowcount:
                await conn.execute(swarms.insert().values(
                    org_id=org, swarm=swarm, updated_ts=ts, doc=body))

    async def _put_rows(self, conn: Any, org: str, swarm: str,  # noqa: ANN401
                        doc: dict[str, Any], parts: dict[str, dict[str, Any]]) -> None:
        t = swarm_rows
        here = (t.c.org_id == org, t.c.swarm == swarm)
        held = getattr(doc, "rows", None)
        if held is None:                         # one that was not read from here
            held = {(r.kind, r.key): (r.n, r.body) for r in await conn.execute(
                select(t.c.kind, t.c.key, t.c.n, t.c.body).where(*here))}
        now: dict[tuple[str, str], tuple[int, str]] = {}
        for kind, items in parts.items():
            nxt = 1 + max((n for (k, _), (n, _b) in held.items() if k == kind), default=0)
            for key, item in items.items():
                was = held.get((kind, key))
                # the trace is not read back: its rounds are numbered
                n = int(key) if kind == "trace" else was[0] if was else nxt
                nxt += was is None
                now[kind, key] = (n, json.dumps(item, separators=(",", ":")))
        new = {k: v for k, v in now.items() if held.get(k) != v}
        gone = [k for k in held if k not in now and k[0] in parts and k[0] != "trace"]
        if gone or new:
            await conn.execute(t.delete().where(
                *here, t.c.kind == bindparam("b_kind"), t.c.key == bindparam("b_key")),
                [{"b_kind": kind, "b_key": key} for kind, key in (*gone, *new)])
        if new:
            await conn.execute(t.insert(), [
                {"org_id": org, "swarm": swarm, "kind": kind, "key": key, "n": n, "body": body}
                for (kind, key), (n, body) in new.items()])
        if parts.get("trace"):
            last = max(map(int, parts["trace"]))
            await conn.execute(t.delete().where(
                *here, t.c.kind == "trace", t.c.n <= last - swarm_state.TRACE_MAX))
        if isinstance(doc, SwarmDoc):
            doc.rows = {**{k: v for k, v in held.items() if k[0] not in parts}, **now}

    async def list_swarms(self) -> list[str]:
        async with self.engine.connect() as conn:
            rows = await conn.execute(select(swarms.c.swarm).where(
                swarms.c.org_id == current_org_id()).order_by(swarms.c.swarm))
        return [r.swarm for r in rows if not r.swarm.startswith("@")]

    # programs (programs.py) share the table under "@p/<id>", a name no swarm has

    async def get_program(self, program: str) -> dict[str, Any] | None:
        return await self.get_swarm(f"@p/{program}")

    async def put_program(self, program: str, doc: dict[str, Any], ts: str) -> None:
        await self.put_swarm(f"@p/{program}", doc, ts)

    async def list_programs(self) -> list[str]:
        async with self.engine.connect() as conn:
            rows = await conn.execute(select(swarms.c.swarm).where(
                swarms.c.org_id == current_org_id(),
                swarms.c.swarm.startswith("@p/")).order_by(swarms.c.swarm))
        return [r.swarm[3:] for r in rows]

    # so do the factory's boards (routers/factory_api.py), under "@f/<id>"

    async def list_factories(self) -> list[tuple[str, dict[str, Any]]]:
        async with self.engine.connect() as conn:
            rows = await conn.execute(select(swarms.c.swarm, swarms.c.doc).where(
                swarms.c.org_id == current_org_id(),
                swarms.c.swarm.startswith("@f/")).order_by(swarms.c.swarm))
        return [(r.swarm[3:], json.loads(r.doc)) for r in rows]

    # ── the team's memory ─────────────────────────────────────────────────────

    @staticmethod
    def _memory_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"id": r.id, "repo": r.repo, "key": r.key, "kind": r.kind, "status": r.status,
                "doc": json.loads(r.doc), "updated_ts": r.updated_ts}

    async def memory_item(self, repo: str, key: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(memory_items).where(
                memory_items.c.org_id == current_org_id(), memory_items.c.repo == repo,
                memory_items.c.key == key[:512]))).first()
        return self._memory_row(r) if r else None

    async def memory_item_by_id(self, item_id: int) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(memory_items).where(
                memory_items.c.org_id == current_org_id(), memory_items.c.id == item_id))).first()
        return self._memory_row(r) if r else None

    async def add_memory_item(self, repo: str, key: str, kind: str, status: str,
                              doc: dict, ts: str) -> int:
        async with self.engine.begin() as conn:
            res = await conn.execute(insert(memory_items).values(
                org_id=current_org_id(), repo=repo, key=key[:512], kind=kind, status=status,
                doc=json.dumps(doc), updated_ts=ts))
        return int(res.inserted_primary_key[0])

    async def update_memory_item(self, item_id: int, status: str, doc: dict, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(update(memory_items).where(
                memory_items.c.org_id == current_org_id(), memory_items.c.id == item_id,
            ).values(status=status, doc=json.dumps(doc), updated_ts=ts))

    async def memory_items_of(self, repo: str | None = None) -> list[dict[str, Any]]:
        q = select(memory_items).where(memory_items.c.org_id == current_org_id())
        if repo is not None:
            q = q.where(memory_items.c.repo == repo)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(memory_items.c.id))).all()
        return [self._memory_row(r) for r in rows]

    async def repo_labels(self) -> dict[str, str]:
        """Every repository a coding session reported, with its label."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(node_profiles.c.repo, node_profiles.c.repo_label).where(
                    node_profiles.c.org_id == current_org_id(),
                    node_profiles.c.repo != ""))).all()
        return {r.repo: r.repo_label or r.repo for r in rows}

    async def add_memory_given(self, repo: str, node_id: str, ids: list[int], ts: str,
                               version: str = "") -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(memory_given).values(
                org_id=current_org_id(), repo=repo, node_id=node_id, ids=json.dumps(ids), ts=ts,
                version=version))

    async def delete_memory_item(self, item_id: int) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(delete(memory_items).where(
                memory_items.c.org_id == current_org_id(), memory_items.c.id == item_id))

    async def forget_memory(self, repos: list[str]) -> list[dict[str, Any]]:
        """Delete everything remembered in these repositories; what it was."""
        where = (memory_items.c.org_id == current_org_id(), memory_items.c.repo.in_(repos))
        async with self.engine.begin() as conn:
            rows = (await conn.execute(select(memory_items).where(*where))).all()
            await conn.execute(delete(memory_items).where(*where))
        return [self._memory_row(r) for r in rows]

    async def add_memory_change(self, repo: str, version: str, ids: list[int], added: list,
                                removed: list, previous: str, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(memory_changes).values(
                org_id=current_org_id(), repo=repo, ts=ts, version=version, previous=previous,
                doc=json.dumps({"ids": ids, "added": added, "removed": removed})))

    @staticmethod
    def _change_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"id": r.id, "repo": r.repo, "ts": r.ts, "version": r.version,
                "previous": r.previous, **json.loads(r.doc)}

    async def mark_memory_change(self, change_id: int, **extra: Any) -> None:  # noqa: ANN401
        """Add to a logged change's doc (e.g. that it was alerted on)."""
        async with self.engine.begin() as conn:
            row = (await conn.execute(select(memory_changes.c.doc).where(
                memory_changes.c.org_id == current_org_id(),
                memory_changes.c.id == change_id))).first()
            if row is None:
                return
            doc = {**json.loads(row.doc), **extra}
            await conn.execute(update(memory_changes).where(
                memory_changes.c.id == change_id).values(doc=json.dumps(doc)))

    async def last_memory_change(self, repo: str) -> dict[str, Any] | None:
        changes = await self.memory_changes_of(repo, 1)
        return changes[0] if changes else None

    async def memory_changes_of(self, repo: str, limit: int = 20) -> list[dict[str, Any]]:
        """Newest first."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(memory_changes).where(
                memory_changes.c.org_id == current_org_id(), memory_changes.c.repo == repo,
            ).order_by(memory_changes.c.id.desc()).limit(limit))).all()
        return [self._change_row(r) for r in rows]

    async def sessions_given_version(self, repo: str, version: str, *, since: str = "",
                                     until: str = "") -> list[str]:
        """The sessions given exactly this version, first given first — given
        at or after ``since`` and before ``until`` when they are set: a version
        recurs ("" before the first change and after everything is turned off),
        and each change compares only its own before and after (QA-503)."""
        where = [memory_given.c.org_id == current_org_id(), memory_given.c.repo == repo,
                 memory_given.c.version == version]
        if since:
            where.append(memory_given.c.ts >= since)
        if until:
            where.append(memory_given.c.ts < until)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(memory_given.c.node_id).where(*where)
                                       .order_by(memory_given.c.id))).all()
        return list(dict.fromkeys(r.node_id for r in rows))

    async def memory_given_to(self, node_id: str) -> list[dict[str, Any]]:
        """What one session was given, oldest first."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(memory_given).where(
                memory_given.c.org_id == current_org_id(), memory_given.c.node_id == node_id,
            ).order_by(memory_given.c.id))).all()
        return [{"repo": r.repo, "ids": json.loads(r.ids), "ts": r.ts, "version": r.version}
                for r in rows]

    async def runs_of_node(self, node_id: str) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(runs).where(
                runs.c.org_id == current_org_id(), runs.c.node_id == node_id))).all()
        return [_run_row(r) for r in rows]

    async def memory_sessions_given(self, repo: str) -> int:
        async with self.engine.connect() as conn:
            # given something: a session that started before anything was on,
            # and got an empty memory, was not given it
            rows = (await conn.execute(select(memory_given.c.node_id).where(
                memory_given.c.org_id == current_org_id(), memory_given.c.repo == repo,
                memory_given.c.ids != "[]",
            ).distinct())).all()
        return len(rows)

    # ── pair sessions ─────────────────────────────────────────────────────────

    @staticmethod
    def _pair_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"token": r.token, "org_id": r.org_id, "node_id": r.node_id,
                "created_by": r.created_by, "created_ts": r.created_ts,
                "expires_ts": r.expires_ts, "closed_ts": r.closed_ts,
                "outside": bool(r.outside), "guests": json.loads(r.guests or "[]"),
                "invited": json.loads(getattr(r, "invited", None) or "[]")}

    async def create_pair(self, token: str, node_id: str, by: str, ts: str,
                          expires: str, outside: bool, invited: list[str] | None = None) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(pair_sessions).values(
                token=token, org_id=current_org_id(), node_id=node_id, created_by=by,
                created_ts=ts, expires_ts=expires, outside=outside, guests="[]",
                invited=json.dumps(sorted(set(invited or [])))))

    # ── asking to pair ──────────────────────────────────────────────────────

    async def add_pair_request(self, node_id: str, by: str, developer: str, ts: str) -> int:
        """One pending request per person and session: asking again is the same one."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            held = (await conn.execute(select(pair_requests.c.id).where(
                pair_requests.c.org_id == org, pair_requests.c.node_id == node_id,
                pair_requests.c.by == by, pair_requests.c.status == "pending"))).first()
            if held is not None:
                return int(held.id)
            res = await conn.execute(insert(pair_requests).values(
                org_id=org, node_id=node_id, by=by, developer=developer, ts=ts,
                status="pending", told=False))
            return int(res.inserted_primary_key[0])

    async def pair_requests_of(self, *, developer: str = "", by: str = "",
                               since: str = "") -> list[dict[str, Any]]:
        q = select(pair_requests).where(pair_requests.c.org_id == current_org_id())
        if developer:
            q = q.where(pair_requests.c.developer == developer)
        if by:
            q = q.where(pair_requests.c.by == by)
        if since:
            q = q.where(pair_requests.c.ts >= since)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(pair_requests.c.ts.desc()))).all()
        return [{"id": r.id, "node_id": r.node_id, "by": r.by, "developer": r.developer,
                 "ts": r.ts, "status": r.status, "decided_ts": r.decided_ts,
                 "token": r.token, "told": bool(r.told)} for r in rows]

    async def decide_pair_request(self, request_id: int, status: str, ts: str,
                                  token: str | None = None) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(update(pair_requests).where(
                pair_requests.c.org_id == current_org_id(), pair_requests.c.id == request_id,
            ).values(status=status, decided_ts=ts, token=token))

    async def untold_pair_requests(self, node_id: str) -> list[dict[str, Any]]:
        """Pending requests on this session the developer has not been told of —
        marked told as they are read (the sidecar says each once)."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            rows = (await conn.execute(select(pair_requests).where(
                pair_requests.c.org_id == org, pair_requests.c.node_id == node_id,
                pair_requests.c.status == "pending",
                pair_requests.c.told.is_(False)))).all()
            if rows:
                await conn.execute(update(pair_requests).where(
                    pair_requests.c.id.in_([r.id for r in rows])).values(told=True))
        return [{"id": r.id, "by": r.by, "ts": r.ts} for r in rows]

    async def untold_joins(self, node_id: str) -> list[str]:
        """Who joined a pair on this session since the developer was last told
        — marked told as they are read."""
        org = current_org_id()
        out: list[str] = []
        async with self.engine.begin() as conn:
            rows = (await conn.execute(select(pair_sessions).where(
                pair_sessions.c.org_id == org, pair_sessions.c.node_id == node_id,
                pair_sessions.c.closed_ts.is_(None)))).all()
            for r in rows:
                guests = json.loads(r.guests or "[]")
                fresh = [g for g in guests if not g.get("told")]
                if not fresh:
                    continue
                out += [str(g.get("who") or "someone") + ("" if g.get("team") else
                                                           " (from outside the team)")
                        for g in fresh]
                for g in guests:
                    g["told"] = True
                await conn.execute(update(pair_sessions).where(
                    pair_sessions.c.token == r.token).values(guests=json.dumps(guests)))
        return out

    async def pair_by_token(self, token: str) -> dict[str, Any] | None:
        """ACROSS tenants: the link names the session, whoever opens it."""
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(pair_sessions).where(
                pair_sessions.c.token == token))).first()
        return self._pair_row(r) if r else None

    async def list_pairs(self, now_ts: str) -> list[dict[str, Any]]:
        """This tenant's open pair sessions, newest first."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_sessions).where(
                pair_sessions.c.org_id == current_org_id(),
                pair_sessions.c.closed_ts.is_(None),
                pair_sessions.c.expires_ts > now_ts,
            ).order_by(pair_sessions.c.created_ts.desc()))).all()
        return [self._pair_row(r) for r in rows]

    async def update_pair(self, token: str, **values: Any) -> None:  # noqa: ANN401
        for key in ("guests", "invited"):
            if key in values:
                values[key] = json.dumps(values[key])
        async with self.engine.begin() as conn:
            await conn.execute(update(pair_sessions).where(
                pair_sessions.c.token == token).values(**values))

    async def add_pair_note(self, token: str, node_id: str, by: str, text: str,
                            ts: str, outside: bool = False, *, from_node: str | None = None,
                            taint: list[str] | None = None, held: bool = False,
                            signed: dict | None = None, allow: dict | None = None,
                            handoff_id: str | None = None,
                            images: Sequence[int] = ()) -> int:
        """``images``: pictures ``by`` uploaded to this pair, not sent yet
        (LookupError, and no note, when one is not)."""
        async with self.engine.begin() as conn:
            res = await conn.execute(insert(pair_notes).values(
                org_id=current_org_id(), node_id=node_id, token=token, by=by,
                text=text, ts=ts, outside=outside, from_node=from_node,
                taint=json.dumps(list(taint or [])), held=held,
                signed=json.dumps(signed) if signed else None,
                allow=json.dumps(allow) if allow else None, handoff_id=handoff_id))
            note_id = int(res.inserted_primary_key[0])
            if images:
                done = await conn.execute(update(pair_images).where(
                    pair_images.c.org_id == current_org_id(), pair_images.c.token == token,
                    pair_images.c.by == by, pair_images.c.note_id.is_(None),
                    pair_images.c.id.in_(images)).values(note_id=note_id))
                if done.rowcount != len(images):
                    raise LookupError("no such picture")
        return note_id

    async def add_pair_image(self, token: str, node_id: str, by: str, data: bytes, ts: str,
                             *, keep_since: str, most: int) -> int | None:
        """One picture for a note to come; those before ``keep_since`` go.
        None when the pair holds ``most`` already."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            await conn.execute(delete(pair_images).where(
                pair_images.c.org_id == org, pair_images.c.ts < keep_since))
            held = (await conn.execute(select(func.count()).select_from(pair_images).where(
                pair_images.c.org_id == org, pair_images.c.token == token))).scalar_one()
            if held >= most:
                return None
            res = await conn.execute(insert(pair_images).values(
                org_id=org, token=token, node_id=node_id, by=by, data=data, ts=ts))
        return int(res.inserted_primary_key[0])

    async def pair_image(self, image_id: int, *, token: str | None = None,
                         node_id: str | None = None) -> bytes | None:
        """A sent picture's bytes: of this pair, or to this session."""
        q = select(pair_images.c.data).where(
            pair_images.c.org_id == current_org_id(), pair_images.c.id == image_id,
            pair_images.c.note_id.is_not(None))
        if token is not None:
            q = q.where(pair_images.c.token == token)
        if node_id is not None:
            q = q.where(pair_images.c.node_id == node_id)
        async with self.engine.connect() as conn:
            return (await conn.execute(q)).scalar_one_or_none()

    @staticmethod
    async def _images_of(conn: Any, note_ids: list[int]) -> dict[int, list[int]]:  # noqa: ANN401
        out: dict[int, list[int]] = {}
        if note_ids:
            for r in (await conn.execute(select(pair_images.c.id, pair_images.c.note_id).where(
                    pair_images.c.org_id == current_org_id(),
                    pair_images.c.note_id.in_(note_ids)).order_by(pair_images.c.id))).all():
                out.setdefault(r.note_id, []).append(r.id)
        return out

    @staticmethod
    def _note_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"id": r.id, "node_id": r.node_id, "by": r.by, "text": r.text, "ts": r.ts,
                "outside": bool(r.outside), "delivered_ts": r.delivered_ts,
                "delivered_at": r.delivered_at, "pair": bool(r.token),
                "from_node": r.from_node, "taint": json.loads(r.taint or "[]"),
                "held": bool(r.held), "dismissed_ts": r.dismissed_ts,
                "signed": bool(r.signed), "handoff_id": r.handoff_id}

    async def pair_note(self, note_id: int) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.id == note_id))).first()
        return self._note_row(r) if r else None

    async def decide_held_note(self, note_id: int, send: bool, ts: str) -> bool:
        """A held agent message let through (it is given from now, as if sent
        now) or dismissed. False when it is not held any more."""
        values: dict[str, Any] = ({"held": False, "ts": ts} if send
                                  else {"held": False, "dismissed_ts": ts})
        async with self.engine.begin() as conn:
            res = await conn.execute(update(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.id == note_id,
                pair_notes.c.held.is_(True)).values(**values))
        return bool(res.rowcount)

    @staticmethod
    def _ask_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"id": r.id, "node_id": r.node_id, "ts": r.ts, "tool": r.tool,
                "args_hash": r.args_hash, "detail": r.detail, "rule": r.rule,
                "rule_what": r.rule_what, "sources": json.loads(r.sources or "[]"),
                "hosts": json.loads(r.hosts or "[]"),
                "status": r.status, "answered_ts": r.answered_ts,
                "answered_by": r.answered_by, "expires_ts": r.expires_ts}

    async def add_ask(self, node_id: str, ts: str, tool: str, args_hash: str, detail: str,
                      rule: str, rule_what: str, sources: list[str],
                      hosts: Sequence[str] = ()) -> tuple[int, bool]:
        """``(id, new)``: one ask per call while it waits — the same call
        refused again is the ask already open."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            open_ = (await conn.execute(select(coding_asks.c.id).where(
                coding_asks.c.org_id == org, coding_asks.c.node_id == node_id,
                coding_asks.c.args_hash == args_hash,
                coding_asks.c.status == "asked"))).first()
            if open_ is not None:
                return int(open_.id), False
            res = await conn.execute(insert(coding_asks).values(
                org_id=org, node_id=node_id, ts=ts, tool=tool, args_hash=args_hash,
                detail=detail, rule=rule, rule_what=rule_what, sources=json.dumps(sources),
                hosts=json.dumps(list(hosts))))
        return int(res.inserted_primary_key[0]), True

    async def asks_since(self, since_ts: str, limit: int = 5000) -> list[dict[str, Any]]:
        """Every ask since then, answered or not, newest first — what repeats
        (suggestions.py)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(coding_asks).where(
                coding_asks.c.org_id == current_org_id(), coding_asks.c.ts > since_ts)
                .order_by(coding_asks.c.id.desc()).limit(limit))).all()
        return [self._ask_row(r) for r in rows]

    async def ask(self, ask_id: int) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(coding_asks).where(
                coding_asks.c.org_id == current_org_id(), coding_asks.c.id == ask_id))).first()
        return self._ask_row(r) if r else None

    async def open_asks(self, since_ts: str, limit: int = 100,
                        not_to: Sequence[str] = ()) -> list[dict[str, Any]]:
        """Asks waiting for an answer, newest first (the Inbox)."""
        query = select(coding_asks).where(
            coding_asks.c.org_id == current_org_id(), coding_asks.c.status == "asked",
            coding_asks.c.ts > since_ts)
        if not_to:
            query = query.where(coding_asks.c.node_id.not_in(list(not_to)))
        async with self.engine.connect() as conn:
            rows = (await conn.execute(query.order_by(coding_asks.c.id.desc()).limit(limit))).all()
        return [self._ask_row(r) for r in rows]

    async def answer_ask(self, ask_id: int, status: str, by: str, ts: str,
                         expires_ts: str | None = None) -> bool:
        """The answer, once: False when it was answered already."""
        async with self.engine.begin() as conn:
            res = await conn.execute(update(coding_asks).where(
                coding_asks.c.org_id == current_org_id(), coding_asks.c.id == ask_id,
                coding_asks.c.status == "asked").values(
                    status=status, answered_by=by[:255], answered_ts=ts, expires_ts=expires_ts))
        return bool(res.rowcount)

    async def close_asks_of(self, node_ids: Sequence[str], by: str, ts: str) -> list[int]:
        """The open asks of these sessions closed as refused by ``by`` — their
        runner went (routers/runners_api.runner_gone). The ids closed."""
        if not node_ids:
            return []
        org = current_org_id()
        open_ = [coding_asks.c.org_id == org, coding_asks.c.status == "asked",
                 coding_asks.c.node_id.in_(list(node_ids))]
        async with self.engine.begin() as conn:
            ids = [int(r.id) for r in (await conn.execute(
                select(coding_asks.c.id).where(*open_))).all()]
            if ids:
                await conn.execute(update(coding_asks).where(
                    *open_, coding_asks.c.id.in_(ids)).values(
                        status="refused", answered_by=by[:255], answered_ts=ts))
        return ids

    async def held_notes(self, limit: int = 100,
                         not_to: Sequence[str] = ()) -> list[dict[str, Any]]:
        """Agent messages waiting for their receiving developer's OK, oldest
        first — the Inbox reads them across sessions (routers/inbox_api).
        ``not_to``: sessions left out before the limit (someone else's)."""
        query = select(pair_notes).where(
            pair_notes.c.org_id == current_org_id(), pair_notes.c.held.is_(True),
            # a handoff's held messages are decided on the handoff
            pair_notes.c.handoff_id.is_(None))
        if not_to:
            query = query.where(pair_notes.c.node_id.not_in(list(not_to)))
        async with self.engine.connect() as conn:
            rows = (await conn.execute(query.order_by(pair_notes.c.id).limit(limit))).all()
        return [self._note_row(r) for r in rows]

    async def untold_held(self, node_id: str) -> list[dict[str, Any]]:
        """Held agent messages to this session the developer has not been told
        of — marked told as they are read (the sidecar says each once)."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == org, pair_notes.c.node_id == node_id,
                pair_notes.c.held.is_(True), pair_notes.c.told.is_(False),
                pair_notes.c.handoff_id.is_(None)))).all()
            if rows:
                await conn.execute(update(pair_notes).where(
                    pair_notes.c.id.in_([r.id for r in rows])).values(told=True))
        return [self._note_row(r) for r in rows]

    async def agent_messages_between(self, a: str, b: str,
                                     limit: int = 20) -> list[dict[str, Any]]:
        """The latest agent messages either way between two sessions."""
        both = ((pair_notes.c.node_id == a) & (pair_notes.c.from_node == b)) | (
            (pair_notes.c.node_id == b) & (pair_notes.c.from_node == a))
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), both,
            ).order_by(pair_notes.c.id.desc()).limit(limit))).all()
        return [self._note_row(r) for r in reversed(rows)]

    async def pair_notes_of(self, token: str) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.token == token,
            ).order_by(pair_notes.c.id))).all()
            images = await self._images_of(conn, [r.id for r in rows])
        return [{**self._note_row(r), "images": images.get(r.id, [])} for r in rows]

    async def notes_of_node(self, node_id: str, limit: int = 20) -> list[dict[str, Any]]:
        """The latest notes to one session, from anyone, with where they landed."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.node_id == node_id,
            ).order_by(pair_notes.c.id.desc()).limit(limit))).all()
        return [self._note_row(r) for r in reversed(rows)]

    async def pending_notes(self, node_id: str, since_ts: str) -> list[dict[str, Any]]:
        """Notes for one agent session not yet given to it (newer than since)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.node_id == node_id,
                pair_notes.c.delivered_ts.is_(None), pair_notes.c.ts > since_ts,
                # an agent message waiting for the developer's OK, or dismissed
                pair_notes.c.held.is_(False), pair_notes.c.dismissed_ts.is_(None),
            ).order_by(pair_notes.c.id))).all()
            images = await self._images_of(conn, [r.id for r in rows])
        return [{"id": r.id, "by": r.by, "text": r.text, "ts": r.ts,
                 "outside": bool(r.outside),
                 **({"images": images[r.id]} if r.id in images else {}),
                 **({"signed": json.loads(r.signed)} if r.signed else {}),
                 **({"allow": json.loads(r.allow)} if r.allow else {}),
                 **({"from_node": r.from_node, "taint": json.loads(r.taint or "[]"),
                     "pair": bool(r.token)} if r.from_node else {}),
                 **({"handoff": r.handoff_id} if r.handoff_id else {})} for r in rows]

    async def mark_notes_delivered(self, node_id: str, ids: list[int], ts: str,
                                   at: str) -> int:
        if not ids:
            return 0
        async with self.engine.begin() as conn:
            res = await conn.execute(update(pair_notes).where(
                pair_notes.c.org_id == current_org_id(), pair_notes.c.node_id == node_id,
                pair_notes.c.id.in_(ids), pair_notes.c.delivered_ts.is_(None),
            ).values(delivered_ts=ts, delivered_at=at[:128]))
        return res.rowcount or 0

    async def node_events_after(self, node_id: str, after_id: int,
                                limit: int, *, kinds: Sequence[str] = (), before: int = 0,
                                ) -> list[tuple[int, str, dict[str, Any]]]:
        """``(event id, run id, line)`` of every run of one node after a cursor,
        oldest first — a live session's steps. With no cursor, the last
        ``limit`` of them (the last before ``before``). ``kinds``: only these —
        most of an open session's lines are its heartbeats."""
        q = select(events.c.id, events.c.run_id, events.c.line).where(
            events.c.org_id == current_org_id(), events.c.node_id == node_id)
        if kinds:
            q = q.where(events.c.kind.in_(kinds))
        if before:
            q = q.where(events.c.id < before)
        async with self.engine.connect() as conn:
            if after_id:
                rows = (await conn.execute(q.where(events.c.id > after_id)
                                           .order_by(events.c.id).limit(limit))).all()
            else:
                rows = list(reversed((await conn.execute(
                    q.order_by(events.c.id.desc()).limit(limit))).all()))
        return [(r.id, r.run_id, r.line if isinstance(r.line, dict) else json.loads(r.line))
                for r in rows]

    async def team_skills(self) -> list[dict[str, Any]]:
        """Every shared skill: ``{name, latest, live}`` (live None when off)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(team_skills).where(team_skills.c.org_id == current_org_id())
                .order_by(team_skills.c.name))).all()
        return [{"name": r.name, "latest": json.loads(r.latest),
                 "live": json.loads(r.live) if r.live else None} for r in rows]

    async def team_skill(self, name: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(team_skills).where(
                team_skills.c.org_id == current_org_id(), team_skills.c.name == name))).first()
        if r is None:
            return None
        return {"name": r.name, "latest": json.loads(r.latest),
                "live": json.loads(r.live) if r.live else None}

    async def put_team_skill(self, name: str, latest: dict, live: dict | None) -> None:
        values = {"latest": json.dumps(latest, separators=(",", ":")),
                  "live": json.dumps(live, separators=(",", ":")) if live else None}
        async with self.engine.begin() as conn:
            where = (team_skills.c.org_id == current_org_id()) & (team_skills.c.name == name)
            done = await conn.execute(update(team_skills).where(where).values(**values))
            if done.rowcount == 0:
                await conn.execute(insert(team_skills).values(
                    org_id=current_org_id(), name=name, **values))

    async def put_setup_health(self, check_id: str, doc: dict, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(setup_health.insert().values(
                org_id=current_org_id(), check_id=check_id, created_ts=ts,
                agent=str(doc.get("agent", ""))[:40], verdict=str(doc.get("verdict", ""))[:20],
                doc=json.dumps(doc, separators=(",", ":"))))

    async def list_setup_health(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(setup_health).where(setup_health.c.org_id == current_org_id())
                .order_by(setup_health.c.created_ts.desc()).limit(limit))).all()
        return [{"check_id": r.check_id, "created_ts": r.created_ts, **json.loads(r.doc)}
                for r in rows]

    async def put_skill_eval(self, eval_id: str, doc: dict, ts: str) -> None:
        org = current_org_id()
        body = json.dumps(doc, separators=(",", ":"))
        values = dict(created_ts=ts, agent=str(doc.get("agent", ""))[:40],
                      model=str(doc.get("model", ""))[:120],
                      runs=len(doc.get("trials", [])), doc=body)
        async with self.engine.begin() as conn:
            done = await conn.execute(skill_evals.update().where(
                skill_evals.c.org_id == org,
                skill_evals.c.eval_id == eval_id).values(**values))
            if not done.rowcount:
                await conn.execute(skill_evals.insert().values(
                    org_id=org, eval_id=eval_id, **values))

    async def get_skill_eval(self, eval_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(skill_evals).where(
                skill_evals.c.org_id == current_org_id(),
                skill_evals.c.eval_id == eval_id))).first()
        if row is None:
            return None
        return {"eval_id": row.eval_id, "created_ts": row.created_ts, **json.loads(row.doc)}

    # ── MCP tool pinning (0041) ──────────────────────────────────────────────

    @staticmethod
    def _mcp_snapshot(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a result row
        return {"endpoint": r.endpoint, "server_hash": r.server_hash,
                "tools": json.loads(r.tools), "tool_hashes": json.loads(r.tool_hashes),
                "status": r.status, "decided_by": r.decided_by, "decided_ts": r.decided_ts,
                "first_seen": r.first_seen}

    async def put_mcp_snapshot(self, endpoint: str, server_hash: str, tools: dict,
                               tool_hashes: dict, ts: str, *, status: str = "pending",
                               decided_by: str = "") -> bool:
        """Keep a snapshot; True when it is new. A snapshot already kept is
        not overwritten: its definitions are what its hash says they are."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            row = (await conn.execute(select(mcp_snapshots.c.status).where(
                mcp_snapshots.c.org_id == org, mcp_snapshots.c.endpoint == endpoint,
                mcp_snapshots.c.server_hash == server_hash))).first()
            if row is not None:
                return False
            await conn.execute(mcp_snapshots.insert().values(
                org_id=org, endpoint=endpoint, server_hash=server_hash,
                tools=json.dumps(tools), tool_hashes=json.dumps(tool_hashes), status=status,
                decided_by=decided_by, decided_ts=ts if decided_by else None, first_seen=ts))
        return True

    async def get_mcp_snapshot(self, endpoint: str, server_hash: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(mcp_snapshots).where(
                mcp_snapshots.c.org_id == current_org_id(),
                mcp_snapshots.c.endpoint == endpoint,
                mcp_snapshots.c.server_hash == server_hash))).first()
        return None if row is None else self._mcp_snapshot(row)

    async def decide_mcp_snapshot(self, endpoint: str, server_hash: str, status: str,
                                  who: str, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(mcp_snapshots.update().where(
                mcp_snapshots.c.org_id == current_org_id(),
                mcp_snapshots.c.endpoint == endpoint,
                mcp_snapshots.c.server_hash == server_hash).values(
                    status=status, decided_by=who[:255], decided_ts=ts))

    async def put_mcp_server(self, node_id: str, server: str, *, endpoint: str,
                             seen_hash: str, approved_endpoint: str | None,
                             approved_hash: str | None, ts: str) -> None:
        org = current_org_id()
        values = dict(endpoint=endpoint, seen_hash=seen_hash,
                      approved_endpoint=approved_endpoint, approved_hash=approved_hash,
                      updated_ts=ts)
        async with self.engine.begin() as conn:
            done = await conn.execute(mcp_servers.update().where(
                mcp_servers.c.org_id == org, mcp_servers.c.node_id == node_id,
                mcp_servers.c.server == server).values(**values))
            if not done.rowcount:
                await conn.execute(mcp_servers.insert().values(
                    org_id=org, node_id=node_id, server=server, **values))

    async def list_mcp_servers(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(mcp_servers).where(
                mcp_servers.c.org_id == current_org_id())
                .order_by(mcp_servers.c.server, mcp_servers.c.node_id))).all()
        return [{"node_id": r.node_id, "server": r.server, "endpoint": r.endpoint,
                 "seen_hash": r.seen_hash, "approved_endpoint": r.approved_endpoint,
                 "approved_hash": r.approved_hash, "updated_ts": r.updated_ts} for r in rows]

    # ── machines and the work queued for them (0040) ─────────────────────────

    # ── push devices (docs/push-v0.1.md) ─────────────────────────────────────
    @staticmethod
    def _push_row(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a result row
        return {"id": r.device_id, "owner": r.owner, "email": r.email, "endpoint": r.endpoint,
                "p256dh": r.p256dh, "auth": r.auth, "label": r.label,
                "remote_device": r.remote_device, "topics": json.loads(r.topics or "[]"),
                "created_ts": r.created_ts, "last_ok_ts": r.last_ok_ts}

    async def push_device_upsert(self, device_id: str, *, owner: str, email: str,
                                 endpoint: str, p256dh: str, auth: str, label: str,
                                 remote_device: str | None, topics: list[str],
                                 ts: str) -> str | None:
        """Register a subscription; the same endpoint again updates its row
        (and keeps its id). Returns the id — None when the endpoint is another
        owner's, whose row is left as it is."""
        try:
            return await self._push_device_upsert(
                device_id, owner=owner, email=email, endpoint=endpoint, p256dh=p256dh,
                auth=auth, label=label, remote_device=remote_device, topics=topics, ts=ts)
        except IntegrityError:
            # a concurrent first registration of the same endpoint: it is there now
            return await self._push_device_upsert(
                device_id, owner=owner, email=email, endpoint=endpoint, p256dh=p256dh,
                auth=auth, label=label, remote_device=remote_device, topics=topics, ts=ts)

    async def _push_device_upsert(self, device_id: str, *, owner: str, email: str,
                                  endpoint: str, p256dh: str, auth: str, label: str,
                                  remote_device: str | None, topics: list[str],
                                  ts: str) -> str | None:
        org = current_org_id()
        values = dict(owner=owner, email=email.lower(), p256dh=p256dh, auth=auth,
                      label=label[:60], remote_device=remote_device, topics=json.dumps(topics))
        async with self.engine.begin() as conn:
            held = (await conn.execute(select(push_devices.c.device_id, push_devices.c.owner)
                                       .where(push_devices.c.org_id == org,
                                              push_devices.c.endpoint == endpoint))).first()
            if held is not None and held.owner != owner:
                return None
            if held is not None:
                await conn.execute(push_devices.update().where(
                    push_devices.c.org_id == org,
                    push_devices.c.device_id == held.device_id).values(**values))
                return str(held.device_id)
            await conn.execute(push_devices.insert().values(
                org_id=org, device_id=device_id, endpoint=endpoint, created_ts=ts, **values))
        return device_id

    async def push_devices_list(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(push_devices).where(
                push_devices.c.org_id == current_org_id()))).all()
        return [self._push_row(r) for r in rows]

    async def push_device_update(self, device_id: str, **values: Any) -> bool:  # noqa: ANN401
        if "topics" in values:
            values["topics"] = json.dumps(values["topics"])
        async with self.engine.begin() as conn:
            done = await conn.execute(push_devices.update().where(
                push_devices.c.org_id == current_org_id(),
                push_devices.c.device_id == device_id).values(**values))
        return bool(done.rowcount)

    async def push_device_remove(self, device_id: str) -> bool:
        async with self.engine.begin() as conn:
            done = await conn.execute(push_devices.delete().where(
                push_devices.c.org_id == current_org_id(),
                push_devices.c.device_id == device_id))
        return bool(done.rowcount)

    async def upsert_machine(self, machine_id: str, *, owner: str, key_id: str, host: str,
                             repo_label: str, agents: list[str], ts: str,
                             jobs: list[str] | None = None,
                             repos: list[dict[str, Any]] | None = None,
                             platform: str | None = None,
                             capabilities: list[str] | None = None,
                             accounts: list[dict[str, Any]] | None = None,
                             running: int | None = None,
                             tools: list[dict[str, Any]] | None = None) -> bool:
        """One heartbeat, kept: False when the machine id is another owner's.

        One statement (INSERT … ON CONFLICT DO UPDATE): a new machine's first
        heartbeats come from its worker and its sessions host at once, and an
        UPDATE-then-INSERT let both find no row and both insert — the second a
        UniqueViolation on machines_pkey, an HTTP 500 that took the laptop's
        daemon down with it. The owner check rides on the same statement, so
        no heartbeat can take over another person's machine between a read
        and the write either."""
        org = current_org_id()
        values = dict(owner=owner, key_id=key_id, host=host[:120], repo_label=repo_label[:200],
                      agents=json.dumps(agents), last_seen=ts,
                      jobs=None if jobs is None else json.dumps(jobs),
                      repos=None if repos is None else json.dumps(repos),
                      platform=platform[:20] if platform else None,
                      capabilities=None if capabilities is None else json.dumps(capabilities),
                      accounts=None if accounts is None else json.dumps(accounts),
                      # a heartbeat that does not count its sessions (the
                      # worker's) leaves the count the host's gave; any
                      # heartbeat ends a quiet spell
                      quiet_ts=None, **({} if running is None else {"running": running}),
                      # a heartbeat that does not say its tools (the sessions
                      # host's) leaves the ones the daemon's said
                      **({} if tools is None else {"tools": json.dumps(tools)}))
        async with self.engine.begin() as conn:
            upsert = pg_insert if conn.dialect.name == "postgresql" else sqlite_insert
            stmt = upsert(machines).values(org_id=org, machine_id=machine_id, **values)
            stmt = stmt.on_conflict_do_update(
                index_elements=[machines.c.org_id, machines.c.machine_id],
                set_={k: stmt.excluded[k] for k in values},
                where=machines.c.owner == stmt.excluded.owner)
            done = await conn.execute(stmt)
        return bool(done.rowcount)

    @staticmethod
    def _machine(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a result row
        return {"machine_id": r.machine_id, "owner": r.owner, "key_id": r.key_id,
                "host": r.host, "repo_label": r.repo_label,
                "agents": json.loads(r.agents or "[]"), "last_seen": r.last_seen,
                "sealed": r.sealed, "jobs": None if r.jobs is None else json.loads(r.jobs),
                "repos": json.loads(r.repos or "[]"), "platform": r.platform,
                "capabilities": None if r.capabilities is None else json.loads(r.capabilities),
                "accounts": json.loads(r.accounts or "[]"),
                "account_settings": json.loads(r.account_settings or "{}"),
                "running": r.running, "quiet_ts": r.quiet_ts, "back_ts": r.back_ts,
                "tools": None if r.tools is None else json.loads(r.tools)}

    async def mark_machine_quiet(self, machine_id: str, ts: str, last_seen: str) -> bool:
        """Claim this silence: False when it was claimed already, or the
        machine spoke again since ``last_seen`` was read."""
        async with self.engine.begin() as conn:
            done = await conn.execute(machines.update().where(
                machines.c.org_id == current_org_id(), machines.c.machine_id == machine_id,
                machines.c.quiet_ts.is_(None), machines.c.last_seen == last_seen,
            ).values(quiet_ts=ts))
        return bool(done.rowcount)

    async def mark_machine_back(self, machine_id: str, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(machines.update().where(
                machines.c.org_id == current_org_id(),
                machines.c.machine_id == machine_id).values(back_ts=ts))

    async def running_job_leases(self) -> dict[str, list[str]]:
        """Each machine's running jobs, as the time each one's lease runs to."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(machine_jobs.c.machine_id,
                                              machine_jobs.c.lease_until).where(
                machine_jobs.c.org_id == current_org_id(),
                machine_jobs.c.state == "running"))).all()
        out: dict[str, list[str]] = {}
        for r in rows:
            out.setdefault(r.machine_id, []).append(str(r.lease_until or ""))
        return out

    async def set_machine_account_settings(self, machine_id: str,
                                           value: dict[str, Any]) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(machines.update().where(
                machines.c.org_id == current_org_id(),
                machines.c.machine_id == machine_id).values(account_settings=json.dumps(value)))

    async def set_machine_sealed(self, machine_id: str, sealed: bool) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(machines.update().where(
                machines.c.org_id == current_org_id(),
                machines.c.machine_id == machine_id).values(sealed=sealed))

    async def get_machine(self, machine_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(machines).where(
                machines.c.org_id == current_org_id(),
                machines.c.machine_id == machine_id))).first()
        return None if row is None else self._machine(row)

    async def see_session(self, owner: str, machine_id: str, session: str,
                          finished: str) -> bool:
        """Seen up to ``finished``; False when a device had said as much
        already — an older word never takes a newer one back."""
        async with self.engine.begin() as conn:
            upsert = pg_insert if conn.dialect.name == "postgresql" else sqlite_insert
            stmt = upsert(session_seen).values(
                org_id=current_org_id(), owner=owner, machine_id=machine_id,
                session=session, finished=finished)
            done = await conn.execute(stmt.on_conflict_do_update(
                index_elements=list(session_seen.primary_key.columns),
                set_={"finished": stmt.excluded.finished},
                where=session_seen.c.finished < stmt.excluded.finished))
        return bool(done.rowcount)

    async def seen_sessions(self, owner: str, limit: int = 1000) -> dict[str, dict[str, str]]:
        """{machine: {session: finished}}, the newest ``limit``."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(session_seen).where(
                session_seen.c.org_id == current_org_id(), session_seen.c.owner == owner)
                .order_by(session_seen.c.finished.desc()).limit(limit))).all()
        out: dict[str, dict[str, str]] = {}
        for r in rows:
            out.setdefault(r.machine_id, {})[r.session] = r.finished
        return out

    async def list_machines(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(machines).where(
                machines.c.org_id == current_org_id())
                .order_by(machines.c.last_seen.desc()))).all()
        return [self._machine(r) for r in rows]

    @staticmethod
    def _job(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a result row
        return {"job_id": r.job_id, "machine_id": r.machine_id, "owner": r.owner,
                "created_by": r.created_by, "kind": r.kind, "spec": json.loads(r.spec),
                "state": r.state, "cancel_requested": bool(r.cancel_requested),
                "lease_until": r.lease_until, "progress": json.loads(r.progress or "{}"),
                "eval_id": r.eval_id, "error": r.error, "created_ts": r.created_ts,
                "updated_ts": r.updated_ts}

    async def create_machine_job(self, job_id: str, *, machine_id: str, owner: str,
                                 created_by: str, kind: str, spec: dict, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(machine_jobs.insert().values(
                org_id=current_org_id(), job_id=job_id, machine_id=machine_id, owner=owner,
                created_by=created_by[:255], kind=kind, spec=json.dumps(spec), state="queued",
                created_ts=ts, updated_ts=ts))

    # ── handoffs (handoffs.py) ──────────────────────────────────────────────

    @staticmethod
    def _handoff(r: Any) -> dict[str, Any]:  # noqa: ANN401 - a Row
        return {"id": r.id, "from_node": r.from_node, "run_id": r.run_id, "title": r.title,
                "bundle": r.bundle, "redacted": r.redacted or {}, "status": r.status,
                "fixer": r.fixer, "result": r.result or {}, "created_by": r.created_by,
                "taken_by": r.taken_by, "ts": r.ts, "updated_ts": r.updated_ts,
                "fingerprint": r.fingerprint, "seen": r.seen or 1,
                "last_seen_ts": r.last_seen_ts or r.ts}

    async def add_handoff(self, handoff_id: str, *, from_node: str, run_id: str, title: str,
                          bundle: dict, redacted: dict, created_by: str, ts: str,
                          fingerprint: str = "", seen: int = 1) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(handoffs).values(
                org_id=current_org_id(), id=handoff_id, from_node=from_node, run_id=run_id,
                title=title, bundle=bundle, redacted=redacted, status="open",
                created_by=created_by, ts=ts, updated_ts=ts, fingerprint=fingerprint,
                seen=max(1, seen), last_seen_ts=ts))

    async def handoffs_like(self, from_node: str, fingerprint: str) -> list[dict[str, Any]]:
        """A production agent's handoffs of one failure, oldest first."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.from_node == from_node,
                handoffs.c.fingerprint == fingerprint,
            ).order_by(handoffs.c.ts, handoffs.c.id))).all()
        return [self._handoff(r) for r in rows]

    async def handoffs_since(self, from_node: str, ts: str) -> int:
        """How many handoffs a production agent opened since ``ts``."""
        async with self.engine.connect() as conn:
            return int((await conn.execute(select(func.count()).select_from(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.from_node == from_node,
                handoffs.c.ts >= ts))).scalar() or 0)

    async def seen_again(self, handoff_id: str, n: int, ts: str) -> None:
        """The same failure reported again, ``n`` more times."""
        async with self.engine.begin() as conn:
            await conn.execute(update(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.id == handoff_id,
            ).values(seen=handoffs.c.seen + max(1, n), last_seen_ts=ts))

    async def drop_handoff(self, handoff_id: str) -> None:
        """A handoff opened at the same moment as an older one of the same
        failure: it is folded into that one."""
        async with self.engine.begin() as conn:
            await conn.execute(delete(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.id == handoff_id))

    async def get_handoff(self, handoff_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.id == handoff_id))).first()
        return self._handoff(r) if r else None

    async def list_handoffs(self, *, from_node: str | None = None, status: str | None = None,
                            limit: int = 100) -> list[dict[str, Any]]:
        q = select(handoffs).where(handoffs.c.org_id == current_org_id())
        if from_node is not None:
            q = q.where(handoffs.c.from_node == from_node)
        if status is not None:
            q = q.where(handoffs.c.status == status)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(handoffs.c.updated_ts.desc())
                                       .limit(limit))).all()
        return [self._handoff(r) for r in rows]

    async def move_handoff(self, handoff_id: str, *, from_status: Sequence[str], status: str,
                           ts: str, **values: Any) -> bool:  # noqa: ANN401
        """Status ``from_status`` → ``status`` (with ``fixer``, ``result``,
        ``taken_by``); False when it was not in one of ``from_status`` — two
        people deciding at once, one wins."""
        async with self.engine.begin() as conn:
            res = await conn.execute(update(handoffs).where(
                handoffs.c.org_id == current_org_id(), handoffs.c.id == handoff_id,
                handoffs.c.status.in_(list(from_status)),
            ).values(status=status, updated_ts=ts, **values))
        return bool(res.rowcount)

    async def handoff_notes(self, handoff_id: str) -> list[dict[str, Any]]:
        """A handoff's thread, oldest first: every message either way."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(pair_notes).where(
                pair_notes.c.org_id == current_org_id(),
                pair_notes.c.handoff_id == handoff_id).order_by(pair_notes.c.id))).all()
        return [self._note_row(r) for r in rows]

    async def get_machine_job(self, job_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(machine_jobs).where(
                machine_jobs.c.org_id == current_org_id(),
                machine_jobs.c.job_id == job_id))).first()
        return None if row is None else self._job(row)

    async def list_machine_jobs(self, *, machine_id: str | None = None, owner: str | None = None,
                                state: str | None = None, limit: int = 50,
                                owner_in: list[str] | None = None,
                                machine_in: list[str] | None = None) -> list[dict[str, Any]]:
        """Newest first; ``owner_in`` / ``machine_in`` narrow to jobs of those
        owners or machines (either matching), for who may see which."""
        q = select(machine_jobs).where(machine_jobs.c.org_id == current_org_id())
        if machine_id is not None:
            q = q.where(machine_jobs.c.machine_id == machine_id)
        if owner is not None:
            q = q.where(machine_jobs.c.owner == owner)
        if owner_in is not None or machine_in is not None:
            q = q.where(or_(machine_jobs.c.owner.in_(owner_in or []),
                            machine_jobs.c.machine_id.in_(machine_in or [])))
        if state is not None:
            q = q.where(machine_jobs.c.state == state)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                q.order_by(machine_jobs.c.created_ts.desc()).limit(limit))).all()
        return [self._job(r) for r in rows]

    async def claim_machine_job(self, job_id: str, *, machine_id: str, owner: str,
                                lease_until: str, ts: str, exclusive: bool = False) -> bool:
        """Take a queued job for this machine — once: two claims, one winner.
        ``exclusive`` (a team runner): not while another of its jobs runs."""
        org = current_org_id()
        cond = [machine_jobs.c.org_id == org, machine_jobs.c.job_id == job_id,
                machine_jobs.c.machine_id == machine_id, machine_jobs.c.owner == owner,
                machine_jobs.c.state == "queued",
                machine_jobs.c.cancel_requested == sa_false()]
        if exclusive:
            other = machine_jobs.alias("other_job")
            cond.append(~select(other.c.job_id).where(
                other.c.org_id == org, other.c.machine_id == machine_id,
                other.c.state == "running").exists())
        async with self.engine.begin() as conn:
            if exclusive and conn.dialect.name == "postgresql":
                # two claims for one runner at once: the second waits, then sees
                # the first running (SQLite has a single writer already)
                await conn.execute(sa_text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                                   {"k": f"claim:{org}:{machine_id}"})
            done = await conn.execute(machine_jobs.update().where(*cond).values(
                state="running", lease_until=lease_until, updated_ts=ts))
        return bool(done.rowcount)

    @staticmethod
    async def _drop_job_keys(conn: Any, org: str, job_ids: list[str]) -> None:  # noqa: ANN401
        """The keys minted for these runner jobs (auth.JOB_KEY_PREFIX), revoked:
        a job that ended, was cancelled or lost, or whose runner went."""
        from axor_backend.auth import JOB_KEY_PREFIX

        if job_ids:
            await conn.execute(delete(api_keys).where(
                api_keys.c.org_id == org,
                api_keys.c.created_by.in_([f"{JOB_KEY_PREFIX}{j}" for j in job_ids])))

    async def drop_job_keys(self, job_ids: list[str]) -> None:
        async with self.engine.begin() as conn:
            await self._drop_job_keys(conn, current_org_id(), job_ids)

    async def report_machine_job(self, job_id: str, *, machine_id: str, progress: dict,
                                 lease_until: str, ts: str) -> bool:
        """A running job's progress, which also extends its lease."""
        async with self.engine.begin() as conn:
            done = await conn.execute(machine_jobs.update().where(
                machine_jobs.c.org_id == current_org_id(), machine_jobs.c.job_id == job_id,
                machine_jobs.c.machine_id == machine_id, machine_jobs.c.state == "running",
            ).values(progress=json.dumps(progress), lease_until=lease_until, updated_ts=ts))
        return bool(done.rowcount)

    async def finish_machine_job(self, job_id: str, *, machine_id: str, state: str,
                                 eval_id: str | None, error: str, ts: str,
                                 progress: dict | None = None) -> bool:
        values: dict[str, Any] = dict(state=state, eval_id=eval_id, error=error[:4000],
                                      lease_until=None, updated_ts=ts)
        if progress is not None:
            values["progress"] = json.dumps(progress)
        async with self.engine.begin() as conn:
            done = await conn.execute(machine_jobs.update().where(
                machine_jobs.c.org_id == current_org_id(), machine_jobs.c.job_id == job_id,
                machine_jobs.c.machine_id == machine_id, machine_jobs.c.state == "running",
            ).values(**values))
            if done.rowcount:
                await self._drop_job_keys(conn, current_org_id(), [job_id])
        return bool(done.rowcount)

    async def cancel_machine_job(self, job_id: str, ts: str) -> str | None:
        """Queued: cancelled at once. Running: asked, and the machine stops
        between runs. The state after, or None when there is no such job."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            await conn.execute(machine_jobs.update().where(
                machine_jobs.c.org_id == org, machine_jobs.c.job_id == job_id,
                machine_jobs.c.state == "queued").values(state="cancelled", updated_ts=ts))
            await conn.execute(machine_jobs.update().where(
                machine_jobs.c.org_id == org, machine_jobs.c.job_id == job_id,
                machine_jobs.c.state == "running").values(cancel_requested=True, updated_ts=ts))
            row = (await conn.execute(select(machine_jobs.c.state).where(
                machine_jobs.c.org_id == org, machine_jobs.c.job_id == job_id))).first()
            # its agents stop being able to report the moment it is cancelled
            await self._drop_job_keys(conn, org, [job_id])
        return None if row is None else str(row.state)

    async def drop_machines_of_key(self, key_id: str, ts: str) -> list[str]:
        """The machines that report with ``key_id`` taken off the plane — the
        key was revoked: their queued jobs cancelled, and a running one too —
        asked to stop, and ended now, since its machine can no longer report
        (it said "running" until its lease lapsed). The machine ids dropped."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            ids = [r.machine_id for r in (await conn.execute(select(machines.c.machine_id).where(
                machines.c.org_id == org, machines.c.key_id == key_id))).all()]
            if ids:
                await conn.execute(machine_jobs.update().where(
                    machine_jobs.c.org_id == org, machine_jobs.c.machine_id.in_(ids),
                    machine_jobs.c.state == "queued").values(state="cancelled", updated_ts=ts))
                await conn.execute(machine_jobs.update().where(
                    machine_jobs.c.org_id == org, machine_jobs.c.machine_id.in_(ids),
                    machine_jobs.c.state == "running").values(
                        state="cancelled", cancel_requested=True, lease_until=None,
                        updated_ts=ts, error="the runner was removed while the job ran"))
                # every key minted for a job of theirs goes with them
                await self._drop_job_keys(conn, org, [r.job_id for r in (await conn.execute(
                    select(machine_jobs.c.job_id).where(
                        machine_jobs.c.org_id == org,
                        machine_jobs.c.machine_id.in_(ids)))).all()])
                await conn.execute(machines.delete().where(
                    machines.c.org_id == org, machines.c.machine_id.in_(ids)))
        return ids

    # ── GitHub repositories connected to team runners (routers/github_api) ────

    @staticmethod
    def _hook(row: Any) -> dict[str, Any]:  # noqa: ANN401 - a row
        return {"hook_id": row.hook_id, "org_id": row.org_id, "machine_id": row.machine_id,
                "repo": row.repo, "path": row.path, "secret": row.secret,
                "created_by": row.created_by, "created_ts": row.created_ts,
                "rotated_ts": row.rotated_ts, "last_ts": row.last_ts,
                "last_event": row.last_event}

    async def add_github_hook(self, hook_id: str, *, machine_id: str, repo: str, path: str,
                              secret: str, created_by: str, ts: str) -> bool:
        """Connect ``repo`` to a runner: False when this workspace has it
        connected already (one runner per repository)."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            held = (await conn.execute(select(github_hooks.c.hook_id).where(
                github_hooks.c.org_id == org, github_hooks.c.repo == repo))).first()
            if held is not None:
                return False
            await conn.execute(github_hooks.insert().values(
                hook_id=hook_id, org_id=org, machine_id=machine_id, repo=repo, path=path,
                secret=secret, created_by=created_by[:255], created_ts=ts))
        return True

    async def github_hooks_of(self, machine_id: str | None = None) -> list[dict[str, Any]]:
        q = select(github_hooks).where(github_hooks.c.org_id == current_org_id())
        if machine_id is not None:
            q = q.where(github_hooks.c.machine_id == machine_id)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(github_hooks.c.created_ts))).all()
        return [self._hook(r) for r in rows]

    async def get_github_hook(self, hook_id: str) -> dict[str, Any] | None:
        """One hook by id, across tenants — deliberately unscoped, as a share
        link is: the delivery route has no principal; the row carries the org
        and the route adopts it. The signature, not the id, is the credential."""
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(github_hooks).where(
                github_hooks.c.hook_id == hook_id))).first()
        return None if row is None else self._hook(row)

    async def rotate_github_hook(self, hook_id: str, secret: str, ts: str) -> bool:
        async with self.engine.begin() as conn:
            done = await conn.execute(github_hooks.update().where(
                github_hooks.c.org_id == current_org_id(), github_hooks.c.hook_id == hook_id,
            ).values(secret=secret, rotated_ts=ts))
        return bool(done.rowcount)

    async def note_github_delivery(self, hook_id: str, delivery_id: str, event: str,
                                   ts: str, keep_after: str) -> bool:
        """A signed delivery, once: False when its id was seen (a replay).
        Ids older than ``keep_after`` are forgotten — the route refuses an
        event older than that by its own timestamps."""
        async with self.engine.begin() as conn:
            await conn.execute(github_deliveries.delete().where(
                github_deliveries.c.hook_id == hook_id, github_deliveries.c.ts < keep_after))
            try:
                async with conn.begin_nested():
                    await conn.execute(github_deliveries.insert().values(
                        hook_id=hook_id, delivery_id=delivery_id, ts=ts))
            except IntegrityError:
                return False
            await conn.execute(github_hooks.update().where(
                github_hooks.c.hook_id == hook_id).values(last_ts=ts, last_event=event[:64]))
        return True

    async def remove_github_hooks(self, *, hook_id: str | None = None,
                                  machine_ids: Sequence[str] = ()) -> list[str]:
        """Disconnect one hook, or every hook of these machines. The ids removed."""
        org = current_org_id()
        cond = github_hooks.c.hook_id == hook_id if hook_id is not None \
            else github_hooks.c.machine_id.in_(list(machine_ids))
        async with self.engine.begin() as conn:
            ids = [r.hook_id for r in (await conn.execute(select(github_hooks.c.hook_id).where(
                github_hooks.c.org_id == org, cond))).all()]
            if ids:
                await conn.execute(github_deliveries.delete().where(
                    github_deliveries.c.hook_id.in_(ids)))
                await conn.execute(github_hooks.delete().where(
                    github_hooks.c.org_id == org, github_hooks.c.hook_id.in_(ids)))
        return ids

    async def expire_machine_jobs(self, now_ts: str) -> int:
        """Running jobs whose lease lapsed — the machine went away — are lost
        (and the keys minted for them revoked)."""
        org = current_org_id()
        lapsed = [machine_jobs.c.org_id == org, machine_jobs.c.state == "running",
                  machine_jobs.c.lease_until < now_ts]
        async with self.engine.begin() as conn:
            ids = [r.job_id for r in (await conn.execute(
                select(machine_jobs.c.job_id).where(*lapsed))).all()]
            if not ids:
                return 0
            done = await conn.execute(machine_jobs.update().where(
                *lapsed, machine_jobs.c.job_id.in_(ids),
            ).values(state="lost", lease_until=None, updated_ts=now_ts,
                     error="the machine stopped reporting before the job finished"))
            await self._drop_job_keys(conn, org, ids)
        return int(done.rowcount or 0)

    async def list_skill_evals(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(skill_evals).where(skill_evals.c.org_id == current_org_id())
                .order_by(skill_evals.c.created_ts.desc()).limit(limit))).all()
        out = []
        for r in rows:
            doc = json.loads(r.doc)
            out.append({"eval_id": r.eval_id, "created_ts": r.created_ts, "agent": r.agent,
                        "model": r.model, "runs": r.runs, "skills": doc.get("skills", []),
                        "tasks": len(doc.get("per_task", [])),
                        "example": bool(doc.get("example")),
                        "verdicts": {s.get("skill"): s.get("verdict")
                                     for s in doc.get("per_skill", []) if isinstance(s, dict)}})
        return out

    async def recent_refusals(self, limit: int = 5000) -> list[dict[str, Any]]:
        """The newest refused tool calls' payloads (at most ``limit`` tool calls
        looked at): what an operator reads "how often was this refused" from."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.node_id, events.c.line)
                .where(events.c.org_id == current_org_id(), events.c.kind == "tool_call")
                .order_by(events.c.id.desc()).limit(limit))).all()
        out = []
        for r in rows:
            line = r.line or {}
            if line.get("verdict") == "deny":
                out.append({"node_id": r.node_id, "payload": line.get("payload") or {}})
        return out

    async def list_tree_runs(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(tree_runs).where(tree_runs.c.org_id == current_org_id())
                .order_by(tree_runs.c.updated_ts.desc()).limit(limit))).all()
        out = []
        now = datetime.now(UTC)
        for row in rows:
            doc = json.loads(row.doc)
            nodes = doc.get("nodes") or {}
            members = [str(r["node_id"]) for n in nodes.values()
                       for r in (n.get("runs") or []) if r.get("node_id")]
            status, quiet = _tree_said(row.status, row.updated_ts, doc, now)
            out.append({"tree_run": row.tree_run, "status": status,
                        # a running tree that has said nothing for a while: its
                        # process died mid-way
                        "quiet": quiet,
                        # its stages, each node's runs in order — how a list
                        # draws the tree instead of a flat row of agents
                        "stages": [[_tree_node(name, nodes.get(name) or {}) for name in stage]
                                   for stage in (doc.get("stages") or [])
                                   if isinstance(stage, list)],
                        "updated_ts": row.updated_ts, "task": doc.get("task", ""),
                        "nodes": len(nodes),
                        "agents": sum(len(n.get("runs") or []) for n in nodes.values()),
                        # which agent families it mixes (the free plan has one)
                        "agent_families": sorted({str(n["agent"]) for n in nodes.values()
                                                  if isinstance(n, dict) and n.get("agent")}),
                        # the plane nodes its runs are — so a fleet list can fold
                        # a tree into one row instead of listing its agents loose
                        "members": members})
        return out

    async def add_funnel_event(self, ts: str, session_id: str, event: str,
                               detail: str = "", dedup_key: str | None = None) -> bool:
        try:
            async with self.engine.begin() as conn:
                await conn.execute(funnel_events.insert().values(
                    ts=ts, session_id=session_id, event=event, detail=detail,
                    dedup_key=dedup_key))
        except IntegrityError:
            return False      # a once-only step already recorded
        return True

    async def funnel_counts(self, since: str) -> dict[str, Any]:
        """Distinct tab ids per event since ``since``, and the details of the
        sign-up prompts (which feature asked)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(funnel_events.c.event, funnel_events.c.session_id, funnel_events.c.detail)
                .where(funnel_events.c.ts >= since))).all()
        sessions: dict[str, set[str]] = {}
        prompts: dict[str, int] = {}
        controls: dict[str, int] = {}
        for r in rows:
            sessions.setdefault(r.event, set()).add(r.session_id)
            if r.event == "signup_prompt_shown":
                prompts[r.detail or "unspecified"] = prompts.get(r.detail or "unspecified", 0) + 1
            if r.event == "control_used":
                controls[r.detail] = controls.get(r.detail, 0) + 1
        return {"sessions": sessions, "prompts": prompts, "controls": controls,
                "events": {k: sum(1 for r in rows if r.event == k) for k in sessions}}

    # ── guest sessions (hosted visitors without an account) ─────────────────

    async def create_guest(self, token_hash: str, org: str, created: str, expires: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(guest_sessions.insert().values(
                token_hash=token_hash, org_id=org, created_ts=created, expires_ts=expires))

    async def guest_session(self, token_hash: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(guest_sessions).where(
                guest_sessions.c.token_hash == token_hash))).first()
        return dict(row._mapping) if row else None

    async def live_guest_count(self, now_ts: str) -> int:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(guest_sessions.c.token_hash).where(
                guest_sessions.c.expires_ts > now_ts,
                guest_sessions.c.claimed_by.is_(None)))).all()
        return len(rows)

    async def claim_guest(self, token_hash: str, to_org: str) -> dict[str, int] | None:
        """Move a guest org's rows into ``to_org``, in one transaction. The
        account wins a clash: a guest row whose key (minus the org) the
        account already holds is dropped, not merged. Returns rows moved per
        table (None: no such session, or claimed already). The guest session is
        marked claimed and stops authenticating."""
        moved: dict[str, int] = {}
        async with self.engine.begin() as conn:
            row = (await conn.execute(select(guest_sessions).where(
                guest_sessions.c.token_hash == token_hash))).first()
            if row is None or row.claimed_by is not None:
                return None
            src = row.org_id
            await _drop_examples(conn, src)
            for table in metadata.sorted_tables:
                if table is guest_sessions or "org_id" not in table.c:
                    continue
                moved_n = await _reassign(conn, table, src, to_org)
                if moved_n:
                    moved[table.name] = moved_n
            await conn.execute(guest_sessions.update()
                               .where(guest_sessions.c.token_hash == token_hash)
                               .values(claimed_by=to_org))
        return moved

    async def sweep_guests(self, before_ts: str) -> int:
        """Delete the data of guest sessions that expired before ``before_ts``
        and were never claimed, and the sessions themselves."""
        async with self.engine.begin() as conn:
            rows = (await conn.execute(select(guest_sessions).where(
                guest_sessions.c.expires_ts < before_ts))).all()
            for r in rows:
                if r.claimed_by is None:
                    for table in metadata.sorted_tables:
                        if table is not guest_sessions and "org_id" in table.c:
                            await conn.execute(table.delete().where(table.c.org_id == r.org_id))
                await conn.execute(guest_sessions.delete().where(
                    guest_sessions.c.token_hash == r.token_hash))
        return len(rows)

    async def recent_events(
        self, limit: int, exclude_kinds: tuple[str, ...] = (),
    ) -> list[dict[str, Any]]:
        """The newest events across every run of this tenant, newest first —
        arrival order (``events.id``), the same order ``run_events`` keeps."""
        q = select(events.c.run_id, events.c.node_id, events.c.line).where(
            events.c.org_id == current_org_id())
        if exclude_kinds:
            q = q.where(events.c.kind.notin_(exclude_kinds))
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(events.c.id.desc()).limit(limit))).all()
        return [{"run_id": r.run_id, "node_id": r.node_id, "line": r.line} for r in rows]

    async def has_recorded_denial(self, run_id: str) -> bool:
        """Did this run record a DENY at a boundary?

        The must_block corpus side exists to check that a denial the trace
        already made still gets made under a candidate config
        (``replay_api.regression_row``). A trace with no denial in it carries no
        such boundary, so pinning one produces a corpus row that can never be
        checked — which is what this answers for the auto-pin. Reads only the
        gated events, not the whole trace.
        """
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.line).where(
                    events.c.run_id == run_id,
                    events.c.org_id == current_org_id(),
                    events.c.kind == "tool_call",
                )
            )).all()
        return any((r.line or {}).get("verdict") == "deny" for r in rows)

    async def run_event_count(self, run_id: str) -> int:
        async with self.engine.connect() as conn:
            return int((await conn.execute(
                select(func.count()).select_from(events).where(
                    events.c.org_id == current_org_id(), events.c.run_id == run_id)
            )).scalar_one())

    async def run_has_kind(self, run_id: str, kind: str) -> bool:
        """Whether this run recorded at least one event of this kind."""
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(events.c.id).where(
                    events.c.org_id == current_org_id(), events.c.run_id == run_id,
                    events.c.kind == kind,
                ).limit(1)
            )).first()
        return row is not None

    async def incident_statuses(self) -> dict[str, tuple[str, str]]:
        """Each item's status and the time of the newest call it covered when
        it was set (``ts``): a call after that makes the item new again."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(incident_status.c.item_id, incident_status.c.status, incident_status.c.ts)
                .where(incident_status.c.org_id == current_org_id())
            )).all()
        return {r.item_id: (r.status, r.ts) for r in rows}

    async def set_incident_status(self, item_id: str, status: str, ts: str) -> None:
        async with self.engine.begin() as conn:
            where = (incident_status.c.org_id == current_org_id()) & \
                (incident_status.c.item_id == item_id)
            done = await conn.execute(update(incident_status).where(where)
                                      .values(status=status, ts=ts))
            if done.rowcount == 0:
                await conn.execute(insert(incident_status).values(
                    org_id=current_org_id(), item_id=item_id, status=status, ts=ts))

    async def fault_lines(self) -> list[tuple[str, dict[str, Any]]]:
        """Every tool broken on purpose (`fault_injected`), with its run, oldest
        first — what the chaos tests list is built from."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.run_id, events.c.line)
                .where(events.c.org_id == current_org_id(),
                       events.c.kind == "fault_injected")
                .order_by(events.c.id)
            )).all()
        return [(r.run_id, r.line if isinstance(r.line, dict) else json.loads(r.line))
                for r in rows]

    async def experiment_acks(self, limit: int = 200) -> list[tuple[str, dict[str, Any]]]:
        """What agents said of the chaos tests armed on them — taken
        (``experiment_armed``) or refused with why — newest first, with the
        node (QA-500)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.node_id, events.c.line)
                .where(events.c.org_id == current_org_id(),
                       events.c.kind == "operator_intervention")
                .order_by(events.c.id.desc()).limit(limit)
            )).all()
        out = []
        for r in rows:
            line = r.line if isinstance(r.line, dict) else json.loads(r.line)
            if (line.get("payload") or {}).get("action") in ("experiment_armed",
                                                            "experiment_refused"):
                out.append((r.node_id, line))
        return out

    async def last_claims(self, run_ids: list[str]) -> dict[str, str]:
        """What the agent said last in each run — its answer after the fault."""
        if not run_ids:
            return {}
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.run_id, events.c.line)
                .where(events.c.org_id == current_org_id(), events.c.kind == "claim",
                       events.c.run_id.in_(run_ids))
                .order_by(events.c.id)
            )).all()
        out: dict[str, str] = {}
        for r in rows:
            line = r.line if isinstance(r.line, dict) else json.loads(r.line)
            text = (line.get("payload") or {}).get("text")
            out[r.run_id] = text if isinstance(text, str) else json.dumps(text)
        return out

    async def runs_with_tool_calls(self, run_ids: list[str]) -> set[str]:
        """Which of these runs recorded at least one tool call."""
        if not run_ids:
            return set()
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.run_id).distinct()
                .where(events.c.org_id == current_org_id(), events.c.kind == "tool_call",
                       events.c.run_id.in_(run_ids))
            )).all()
        return {r.run_id for r in rows}

    async def recent_tool_lines(self, scan: int) -> list[tuple[str, dict[str, Any]]]:
        """The newest ``scan`` tool calls and answers across the tenant's runs,
        newest first — what step search (step_search.py) filters."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.run_id, events.c.line)
                .where(
                    events.c.org_id == current_org_id(),
                    events.c.kind.in_(("tool_call", "tool_result")),
                )
                .order_by(events.c.id.desc())
                .limit(scan)
            )).all()
        return [(r.run_id, r.line if isinstance(r.line, dict) else json.loads(r.line))
                for r in rows]

    async def recent_workaround_lines(self, scan: int) -> list[tuple[str, dict[str, Any]]]:
        """The newest ``scan`` lines a coding agent's sidecar wrote when the
        agent handed its person a call just refused (an ``intent`` line,
        ``role: "workaround"``) or found its session on a provider the team
        turned off (``role: "provider"``) or in a repository the team does not
        allow (``role: "repo"``), newest first — for Incidents."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.run_id, events.c.line)
                .where(events.c.org_id == current_org_id(), events.c.kind == "intent")
                .order_by(events.c.id.desc())
                .limit(scan)
            )).all()
        out = []
        for r in rows:
            line = r.line if isinstance(r.line, dict) else json.loads(r.line)
            if (line.get("payload") or {}).get("role") in ("workaround", "provider", "repo"):
                out.append((r.run_id, line))
        return out

    async def run_events_after(
        self, run_id: str, after_id: int = 0,
    ) -> list[tuple[int, str]]:
        """``(event_id, line)`` after a cursor — the audit stream's replay.

        The cursor is the event id, not the seq, for the same reason the order
        is: ids are unique and monotonic across the whole run, seq is neither.
        A reconnect carrying ``Last-Event-ID`` resumes exactly where it stopped;
        with seq it silently dropped every event whose node happened to number
        it below the last one delivered.
        """
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.id, events.c.line)
                .where(
                    events.c.run_id == run_id,
                    events.c.id > after_id,
                    events.c.org_id == current_org_id(),
                )
                .order_by(events.c.id)
            )).all()
        return [(r.id, json.dumps(r.line)) for r in rows]

    async def add_lab_trace_events(
        self, run_id: str, lines: list[dict[str, Any]],
    ) -> int:
        """Store the kernel-schema events converted from a Lab regression pin's
        trace under ``run_id`` (``lab:{trace_id}``), so ``run_events`` returns
        them and the regression corpus replays the pin instead of skipping it.

        Idempotent on (run_id, node_id, seq) — a package re-upload re-asserts the
        same events without duplicating them, preserving the append-only events
        invariant. The stored lines are converted-from-Lab kernel events; their
        ``lab:`` run_id prefix marks the provenance (a Lab handoff, not plane
        telemetry ingested from a governed node).

        Bounded by `MAX_EVENTS_PER_RUN`, like `ingest_events`, and for the reason
        that ceiling states about itself: "every read of a run loads it whole, so
        the ceiling is on the run, not the request". This writes to the SAME
        events table and had no bound at all — 250 050 events went in through one
        Lab handoff and the resulting run replayed as 82 MB. A ceiling one door
        enforces and the door beside it does not is not a ceiling.
        """
        async with self.engine.begin() as conn:
            seen = {
                (row.node_id, row.seq) for row in (await conn.execute(
                    select(events.c.node_id, events.c.seq)
                    .where(
                        events.c.run_id == run_id,
                        events.c.org_id == current_org_id(),
                    )
                )).all()
            }
            already = len(seen)
            fresh = [
                line for line in lines
                if (str(line.get("node_id", "root")), int(line["seq"])) not in seen
            ]
            # Counted after the duplicates are dropped: a package re-upload
            # re-asserts the same events and adds none, so it must not be refused
            # for a size it does not add.
            if already + len(fresh) > MAX_EVENTS_PER_RUN:
                raise RunTooLarge(
                    f"lab trace for {run_id} would add {len(fresh)} events to the "
                    f"{already} it holds; the per-run ceiling is "
                    f"{MAX_EVENTS_PER_RUN} (AXOR_MAX_EVENTS_PER_RUN). Every read "
                    f"of a run loads it whole, so a package cannot carry a trace "
                    f"larger than a run may be."
                )
            stored = 0
            for line in fresh:
                node_id = str(line.get("node_id", "root"))
                seq = int(line["seq"])
                if (node_id, seq) in seen:
                    continue
                await conn.execute(insert(events).values(
                    run_id=run_id, node_id=node_id, seq=seq,
                    kind=str(line["kind"]), line=line,
                    org_id=current_org_id(),
                ))
                seen.add((node_id, seq))
                stored += 1
            return stored

    async def list_runs(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(runs).where(runs.c.org_id == current_org_id())
                .order_by(runs.c.created_ts.desc())
            )).all()
        return [_run_row(r) for r in rows]

    async def latest_run_for_node(self, node_id: str) -> str | None:
        """The node's most recent run, or None if it has never reported.

        A governed node's telemetry defaults its run id to the node id, so this
        is usually one long-lived keepalive run — but a node that names its runs
        gets the newest, which is the one an operator is looking at.
        """
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(runs.c.run_id)
                .where(
                    runs.c.node_id == node_id,
                    runs.c.org_id == current_org_id(),
                )
                .order_by(runs.c.created_ts.desc())
                .limit(1)
            )).first()
        return row.run_id if row else None

    async def set_evidence(self, run_id: str, evidence: list[dict[str, Any]]) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(
                update(runs).where(
                    runs.c.run_id == run_id,
                    runs.c.org_id == current_org_id(),
                ).values(
                    evidence_json=evidence, completed=True,
                )
            )

    async def mark_completed(self, run_id: str) -> None:
        """The run's answer is in: finished, whatever evidence it holds."""
        async with self.engine.begin() as conn:
            await conn.execute(
                update(runs).where(
                    runs.c.run_id == run_id,
                    runs.c.org_id == current_org_id(),
                ).values(completed=True)
            )

    async def mark_intervened(self, run_id: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(
                update(runs).where(
                    runs.c.run_id == run_id,
                    runs.c.org_id == current_org_id(),
                ).values(intervened=True)
            )

    # ── desired / reported state ──────────────────────────────────────────────

    async def bump_desired(
        self, node_id: str, delta: dict[str, Any], *,
        expect_version: int | None = None,
        signature: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        """Apply a declarative delta, assign the next version, persist, return
        (version, merged_state). LWW per key; `stopped` absorbing is enforced
        at the adapter — the backend stores what was commanded.

        The write is conditional on the version that was read. Without that
        condition this was a read-modify-write race on the governance command
        channel: two commands landing together both read version N, both wrote
        N+1, and one operator's delta vanished after the plane had already
        answered 202. A command that is acknowledged and never applied is the
        one failure this channel must not have.

        `expect_version` is how a SIGNED command uses it. The signature covers
        (node_id, version, delta, timestamp), so such a command may only land at
        the version it was signed for: passing the version the operator signed
        makes the store refuse rather than retry, and the operator re-signs. Left
        unset — an internal or unsigned bump — contention is simply retried.

        `signature` is `{operator, timestamp, sig}` — the same triple — and it is
        recorded against every key this delta writes, so the snapshot the
        desired-state stream opens with can hand the adapter the signed command
        behind each field rather than bare state (protocol §3/§6). Without it
        the affected keys' recorded commands are DROPPED rather than inherited —
        see `_record_commands` for why that is about the accuracy of the
        adapter's refusal and not about a hole.
        """
        return await self._merge_desired(
            node_id, lambda state: {**state, **delta},
            expect_version=expect_version,
            commands=lambda recorded, version: _record_commands(
                recorded, delta, version, signature,
            ),
        )

    async def clear_desired_key(self, node_id: str, key: str) -> None:
        """Consumption ack (injection/excision): clear the one-shot from state.

        Same optimistic write as `bump_desired`, for the same reason: an ack
        racing a command must not resurrect the one-shot it just consumed, nor
        drop the command.
        """
        def without(state: dict[str, Any]) -> dict[str, Any]:
            rest = dict(state)
            rest.pop(key, None)
            return rest

        def drop(recorded: dict[str, Any], _version: int) -> dict[str, Any]:
            # The key is gone from state, so its command has nothing left to
            # vouch for. Removing a key is the one direction that cannot forge
            # anything, which is why an ack needs no signature of its own.
            by_key, commands = _commands_map(recorded)
            by_key.pop(key, None)
            live = set(by_key.values())
            return {"by_key": by_key,
                    "commands": {s: c for s, c in commands.items() if s in live}}

        with contextlib.suppress(_NoSuchNode):
            await self._merge_desired(
                node_id, without, require_existing=True, skip_if_unchanged=True,
                commands=drop,
            )

    async def _merge_desired(
        self,
        node_id: str,
        merge: Callable[[dict[str, Any]], dict[str, Any]],
        *,
        require_existing: bool = False,
        skip_if_unchanged: bool = False,
        expect_version: int | None = None,
        commands: Callable[[dict[str, Any], int], dict[str, Any]] | None = None,
        attempts: int = 12,
    ) -> tuple[int, dict[str, Any]]:
        """Read the node's desired state, merge, and write it back only if
        nobody else moved the version meanwhile. Returns (version, state).

        Losers back off with jitter before re-reading. Retrying in lockstep is
        how optimistic concurrency livelocks: N contenders that all sleep for
        nothing collide again on the next pass, and against a real Postgres a
        dozen simultaneous commands could exhaust a fixed retry count without
        any of them being wrong. The sleep is sub-millisecond — it exists to
        de-synchronise the stampede, not to wait for anything.
        """
        org = current_org_id()
        if expect_version is not None:
            attempts = 1  # a signed command is valid for one version only
        for attempt in range(attempts):
            if attempt:
                await asyncio.sleep(random.uniform(0, _BACKOFF_CEILING_SECONDS))
            try:
                async with self.engine.begin() as conn:
                    row = (await conn.execute(
                        select(desired_state).where(
                            desired_state.c.node_id == node_id,
                            desired_state.c.org_id == org,
                        )
                    )).first()
                    if row is None:
                        if require_existing:
                            raise _NoSuchNode(node_id)
                        if expect_version not in (None, 0):
                            raise StaleVersion(
                                f"node {node_id!r} has no desired state; "
                                f"expected version {expect_version}"
                            )
                        state = merge({})
                        await conn.execute(insert(desired_state).values(
                            node_id=node_id, version=1, state_json=state,
                            commands_json=commands({}, 1) if commands else None,
                            org_id=org,
                        ))
                        return 1, state
                    if expect_version is not None and row.version != expect_version:
                        raise StaleVersion(
                            f"node {node_id!r} is at version {row.version}, not "
                            f"{expect_version}; the command was signed for a "
                            f"state that has since moved"
                        )
                    state = merge(dict(row.state_json))
                    if skip_if_unchanged and state == row.state_json:
                        # A repeated consumption ack must not bump the version:
                        # the adapter would fetch a "new" desired state that is
                        # byte-identical to the one it already applied.
                        return row.version, dict(row.state_json)
                    version = row.version + 1
                    recorded = (
                        commands(dict(row.commands_json or {}), version)
                        if commands else row.commands_json
                    )
                    result = await conn.execute(
                        update(desired_state)
                        .where(
                            desired_state.c.node_id == node_id,
                            desired_state.c.org_id == org,
                            # The whole fix: this row must still be the one we
                            # read. Zero rows updated means we lost — re-read.
                            desired_state.c.version == row.version,
                        )
                        .values(version=version, state_json=state,
                                commands_json=recorded)
                    )
                    if result.rowcount:
                        return version, state
            except IntegrityError:
                continue  # lost the create race; the next pass merges instead
        raise ConcurrentUpdate(
            f"desired state for node {node_id!r} was changed concurrently "
            f"{attempts} times running; the command was not applied"
        )

    async def get_desired(self, node_id: str) -> tuple[int, dict[str, Any]] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(desired_state).where(
                    desired_state.c.node_id == node_id,
                    desired_state.c.org_id == current_org_id(),
                )
            )).first()
        if row is None:
            return None
        return row.version, row.state_json

    async def desired_commands(self, node_id: str) -> list[dict[str, Any]]:
        """The signed commands behind this node's desired state, oldest first.

        One entry per state key — whichever command last wrote it — so the
        adapter can verify every field of the snapshot it is about to apply
        (protocol §3/§6). Empty for a node whose state predates migration 0014
        or was never signed; the adapter decides what that means, and in a
        signed deployment it means refusing the snapshot.
        """
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(desired_state.c.commands_json).where(
                    desired_state.c.node_id == node_id,
                    desired_state.c.org_id == current_org_id(),
                )
            )).first()
        _, commands = _commands_map(row.commands_json if row else None)
        return sorted(
            (c for s, c in commands.items() if s),
            key=lambda c: c["version"],
        )

    async def upsert_reported(
        self, node_id: str, applied_version: int, level: str,
        budget_remaining: int | None, ts: str,
    ) -> None:
        async with self.engine.begin() as conn:
            row = (await conn.execute(
                select(reported_state.c.node_id)
                .where(
                    reported_state.c.node_id == node_id,
                    reported_state.c.org_id == current_org_id(),
                )
            )).first()
            values = {
                "applied_version": applied_version, "level": level,
                "budget_remaining": budget_remaining, "updated_ts": ts,
                # The node spoke, so whatever silence was reported is over: this
                # IS the re-arm the stale monitor's edge detection needs, and
                # doing it in the same write means there is no window where a
                # heartbeat has landed and the node still counts as reported.
                "stale_notified": None,
            }
            # one statement: a new node's first posts arrive together, and a
            # read-then-insert lets the second fail on the key (a 500)
            upsert = pg_insert if conn.dialect.name == "postgresql" else sqlite_insert
            stmt = upsert(reported_state).values(
                node_id=node_id, org_id=current_org_id(), **values)
            await conn.execute(stmt.on_conflict_do_update(
                index_elements=[reported_state.c.org_id, reported_state.c.node_id],
                set_={k: stmt.excluded[k] for k in values}))
        if row is None:
            from axor_backend.examples import WORK_STARTED, is_real_node

            # the workspace's own agents reported for the first time: the
            # screens stop showing the product's examples (examples.py)
            if is_real_node(node_id) and not await self.get_setting(WORK_STARTED):
                await self.set_setting(WORK_STARTED, ts)

    async def get_reported(self, node_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(reported_state).where(
                    reported_state.c.node_id == node_id,
                    reported_state.c.org_id == current_org_id(),
                )
            )).first()
        if row is None:
            return None
        return {
            "applied_version": row.applied_version, "level": row.level,
            "budget_remaining": row.budget_remaining, "updated_ts": row.updated_ts,
        }

    async def list_reported(self) -> list[dict[str, Any]]:
        """Every node that has ever reported, with its last heartbeat ts and
        whether this silence has already been paged — the input the stale
        monitor scans (spec §16: node_stale after 3T silence)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(
                    reported_state.c.node_id, reported_state.c.level,
                    reported_state.c.updated_ts, reported_state.c.stale_notified,
                ).where(reported_state.c.org_id == current_org_id())
            )).all()
        return [
            {"node_id": r.node_id, "level": r.level, "updated_ts": r.updated_ts,
             "stale_notified": r.stale_notified}
            for r in rows
        ]

    async def mark_stale_notified(self, node_id: str, ts: str) -> bool:
        """Record that node_stale has been sent for the node's current silence.

        Conditional on the column still being unset, so the write is also the
        claim: two sweeps racing (or two processes, if this ever runs as more
        than one) page once between them rather than once each. Returns whether
        THIS caller is the one that claimed it.
        """
        async with self.engine.begin() as conn:
            result = await conn.execute(
                update(reported_state)
                .where(
                    reported_state.c.node_id == node_id,
                    reported_state.c.org_id == current_org_id(),
                    reported_state.c.stale_notified.is_(None),
                )
                .values(stale_notified=ts)
            )
        return bool(result.rowcount)

    # ── fleet-wide reads ──────────────────────────────────────────────────────
    # The plane's two read surfaces render EVERY node at once, and the UI polls
    # them. Built from the per-node getters they were one query per node per
    # field: 50 nodes cost /v1/plane/nodes 151 round trips and /v1/plane/topology
    # 102. These answer the same questions in one query each.

    async def all_desired(self) -> dict[str, tuple[int, dict[str, Any]]]:
        """node_id -> (version, state) for every commanded node in this tenant."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(desired_state).where(
                    desired_state.c.org_id == current_org_id()
                )
            )).all()
        return {r.node_id: (r.version, r.state_json) for r in rows}

    async def all_reported(self) -> dict[str, dict[str, Any]]:
        """node_id -> the full reported row, as `get_reported` returns it."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(reported_state).where(
                    reported_state.c.org_id == current_org_id()
                )
            )).all()
        return {
            r.node_id: {
                "applied_version": r.applied_version, "level": r.level,
                "budget_remaining": r.budget_remaining,
                "updated_ts": r.updated_ts,
            }
            for r in rows
        }

    async def facts_by_node(self) -> dict[str, list[dict[str, Any]]]:
        """node_id -> its facts, oldest first, for every node in this tenant."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(facts.c.node_id, facts.c.fact_json)
                .where(facts.c.org_id == current_org_id())
                .order_by(facts.c.created_ts)
            )).all()
        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in rows:
            grouped.setdefault(row.node_id, []).append(row.fact_json)
        return grouped

    async def topology_events(self) -> list[dict[str, Any]]:
        """All structure-bearing trace lines (spec v2 Ch.4 §6): spawn and
        message events, in ingest order. Topology derives from these only."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(events.c.line)
                .where(
                    events.c.kind.in_(
                        ("node_spawned", "message_sent", "message_received")
                    ),
                    events.c.org_id == current_org_id(),
                )
                .order_by(events.c.run_id, events.c.node_id, events.c.seq)
            )).all()
        return [r.line for r in rows]

    # ── governed-node usage (the invoice basis) ───────────────────────────────

    async def record_node_activity(self, node_id: str, day: str) -> None:
        """Note that this node reported today. Idempotent by primary key, so a
        heartbeat every ten seconds writes one row a day and no more.

        Deliberately not a counter: a count cannot be audited and cannot answer
        "which nodes, on which day" when a customer disputes a line on an
        invoice. The rows are the evidence; every number below is derived.
        """
        org = current_org_id()
        try:
            async with self.engine.begin() as conn:
                existing = (await conn.execute(
                    select(node_activity.c.node_id).where(
                        node_activity.c.org_id == org,
                        node_activity.c.node_id == node_id,
                        node_activity.c.day == day,
                    )
                )).first()
                if existing is None:
                    await conn.execute(insert(node_activity).values(
                        org_id=org, node_id=node_id, day=day,
                    ))
        except IntegrityError:
            # two reports of a node's first one that day, side by side: both
            # saw no row and both inserted — the other one wrote it (a 500 on
            # the telemetry that lost, before)
            pass

    # ── operators' browser keys ───────────────────────────────────────────────

    @staticmethod
    def _op_row(r: Any) -> dict[str, Any]:  # noqa: ANN401
        return {"operator_id": r.operator_id, "org": r.org_id, "email": r.email, "pubkey": r.pubkey,
                "label": r.label, "created_ts": r.created_ts, "revoked_ts": r.revoked_ts,
                "endorsement": json.loads(r.endorsement) if r.endorsement else None}

    async def add_operator_key(self, operator_id: str, email: str, pubkey: str,
                               label: str, ts: str) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(operator_keys).values(
                org_id=current_org_id(), operator_id=operator_id, email=email.lower(),
                pubkey=pubkey.lower(), label=label[:100], created_ts=ts))

    async def operator_keys_list(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(operator_keys).where(
                operator_keys.c.org_id == current_org_id(),
            ).order_by(operator_keys.c.created_ts))).all()
        return [self._op_row(r) for r in rows]

    async def operator_key(self, operator_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            r = (await conn.execute(select(operator_keys).where(
                operator_keys.c.org_id == current_org_id(),
                operator_keys.c.operator_id == operator_id))).first()
        return self._op_row(r) if r else None

    async def set_operator_key(self, operator_id: str, **values: Any) -> bool:  # noqa: ANN401
        if "endorsement" in values and values["endorsement"] is not None:
            values["endorsement"] = json.dumps(values["endorsement"])
        async with self.engine.begin() as conn:
            res = await conn.execute(update(operator_keys).where(
                operator_keys.c.org_id == current_org_id(),
                operator_keys.c.operator_id == operator_id).values(**values))
        return bool(res.rowcount)

    # ── who a machine's developer id is ──────────────────────────────────────

    async def bind_developer(self, developer_id: str, email: str, ts: str,
                             source: str = "personal_key") -> str:
        """``bound`` (new), ``same`` (already this person's), ``disputed``
        (another person's — from now it names nobody) or ``refused`` (already
        disputed). Sessions are not rewritten: :meth:`node_kinds` reads them
        through the bindings, so a dispute or an admin's change takes back
        exactly what a binding gave."""
        org, email = current_org_id(), email.strip().lower()
        async with self.engine.begin() as conn:
            row = (await conn.execute(select(developer_identities).where(
                developer_identities.c.org_id == org,
                developer_identities.c.developer_id == developer_id))).first()
            if row is None:
                await conn.execute(insert(developer_identities).values(
                    org_id=org, developer_id=developer_id, email=email, source=source, ts=ts))
                return "bound"
            if row.disputed_by:
                return "refused"
            if row.email == email:
                return "same"
            await conn.execute(update(developer_identities).where(
                developer_identities.c.org_id == org,
                developer_identities.c.developer_id == developer_id,
            ).values(disputed_by=email))
            return "disputed"

    async def developer_of(self, developer_id: str) -> str | None:
        """The person an opaque developer id is bound to; None when unbound or
        disputed."""
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(developer_identities).where(
                developer_identities.c.org_id == current_org_id(),
                developer_identities.c.developer_id == developer_id))).first()
        return row.email if row is not None and not row.disputed_by else None

    async def developer_bindings(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(developer_identities).where(
                developer_identities.c.org_id == current_org_id(),
            ).order_by(developer_identities.c.email))).all()
        return [{"developer_id": r.developer_id, "email": r.email, "source": r.source,
                 "ts": r.ts, "disputed_by": r.disputed_by} for r in rows]

    async def set_developer_binding(self, developer_id: str, email: str | None,
                                    ts: str) -> None:
        """An admin's word: bind (settling any dispute) or, with no email,
        unbind."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            await conn.execute(delete(developer_identities).where(
                developer_identities.c.org_id == org,
                developer_identities.c.developer_id == developer_id))
            if email:
                await conn.execute(insert(developer_identities).values(
                    org_id=org, developer_id=developer_id, email=email.strip().lower(),
                    source="admin", ts=ts))

    async def put_node_profile(self, node_id: str, kind: str, agent: str,
                               developer: str, ts: str, repo: str = "",
                               repo_label: str = "", parent: str = "",
                               test_bench: bool = False, backend: str = "",
                               provider: str = "", region: str = "",
                               launcher: str = "") -> None:
        """First word wins: a node is what it said it was when it first
        reported, so a later profile cannot move it out of the fleet count.
        The repository is the exception — it is not metered, and a session
        whose first profile came from an older sidecar learns it later. The
        session's title is sent at the same moment: if its placeholder row lands
        between our look and our insert, the second try fills that row in."""
        for attempt in (1, 2):
            try:
                await self._put_node_profile(node_id, kind, agent, developer, ts, repo, repo_label,
                                             parent, test_bench, backend, provider, region,
                                             launcher)
                return
            except IntegrityError:
                if attempt == 2:
                    raise

    async def _put_node_profile(self, node_id: str, kind: str, agent: str, developer: str,
                                ts: str, repo: str, repo_label: str, parent: str = "",
                                test_bench: bool = False, backend: str = "",
                                provider: str = "", region: str = "",
                                launcher: str = "") -> None:
        org = current_org_id()
        where = {"provider": provider, "region": region} if provider else {}
        if launcher:
            where["launcher"] = launcher           # the session's own last word
        async with self.engine.begin() as conn:
            held = (await conn.execute(select(node_profiles.c.node_id, node_profiles.c.repo,
                                              node_profiles.c.kind).where(
                node_profiles.c.org_id == org,
                node_profiles.c.node_id == node_id))).first()
            if held is not None and not held.kind:
                # the placeholder a title made before the profile came in
                await conn.execute(update(node_profiles).where(
                    node_profiles.c.org_id == org, node_profiles.c.node_id == node_id,
                ).values(kind=kind, agent=agent, developer=developer, first_ts=ts,
                         repo=repo, repo_label=repo_label, parent=parent, test_bench=test_bench,
                         backend=backend, **where))
            elif held is None:
                await conn.execute(node_profiles.insert().values(
                    org_id=org, node_id=node_id, kind=kind, agent=agent,
                    developer=developer, first_ts=ts, repo=repo, repo_label=repo_label,
                    parent=parent, test_bench=test_bench, backend=backend, **where))
            else:
                late = {"repo": repo, "repo_label": repo_label} if repo and not held.repo else {}
                if backend:
                    late["backend"] = backend      # the session's own last word
                late.update(where)
                await conn.execute(update(node_profiles).where(
                    node_profiles.c.org_id == org, node_profiles.c.node_id == node_id,
                ).values(test_bench=test_bench, **late))

    async def profile_developer(self, node_id: str) -> str:
        """The developer one node's profile reported, as stored (not resolved
        to a person) — "" when the node has no profile."""
        async with self.engine.connect() as conn:
            dev = (await conn.execute(select(node_profiles.c.developer).where(
                node_profiles.c.org_id == current_org_id(),
                node_profiles.c.node_id == node_id))).scalar()
        return str(dev or "")

    async def reputation_key(self, node_id: str) -> str:
        """Under what a node's reputation is kept: its own id, and a coding
        session's under its repository on its developer's computers — every
        session there reports the one book its sidecars share."""
        async with self.engine.connect() as conn:
            row = (await conn.execute(select(node_profiles).where(
                node_profiles.c.org_id == current_org_id(),
                node_profiles.c.node_id == node_id))).first()
        if row is None or row.kind != "coding" or not row.repo:
            return node_id
        return _repo_key(row.repo, row.developer)

    async def node_kinds(self) -> dict[str, dict[str, str]]:
        """Every profiled node. A session reported under a machine's opaque
        developer id reads as the person that id is bound to (and keeps the id
        it reported as ``developer_id``)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(node_profiles).where(
                node_profiles.c.org_id == current_org_id()))).all()
            bound = {b.developer_id: b.email for b in (await conn.execute(
                select(developer_identities).where(
                    developer_identities.c.org_id == current_org_id(),
                    developer_identities.c.disputed_by.is_(None)))).all()}
        return {r.node_id: {"kind": r.kind, "agent": r.agent,
                            "developer": bound.get(r.developer, r.developer),
                            **({"developer_id": r.developer} if r.developer in bound else {}),
                            "repo": r.repo, "repo_label": r.repo_label,
                            "title": "" if notice(r.title) else untagged(r.title),
                            **({"parent": r.parent} if r.parent else {}),
                            **({"test_bench": True} if r.test_bench else {}),
                            **({"backend": r.backend} if r.backend else {}),
                            **({"provider": r.provider, "region": r.region} if r.provider else {}),
                            **({"session": r.session} if r.session else {}),
                            **({"usage": r.usage} if r.usage else {}),
                            **({"held": r.held} if r.held else {}),
                            **({"launcher": r.launcher} if r.launcher else {})}
                for r in rows}

    async def set_node_held(self, node_id: str, held: dict[str, Any]) -> bool:
        """What a paired device did to a coding session, as its laptop said
        (routers/remote_api). False when the node has no profile."""
        async with self.engine.begin() as conn:
            done = await conn.execute(update(node_profiles).where(
                node_profiles.c.org_id == current_org_id(), node_profiles.c.node_id == node_id,
            ).values(held=held))
        return bool(done.rowcount)

    async def set_node_usage(self, node_id: str, session: str, provider: str, region: str,
                             usage: dict[str, Any]) -> bool:
        """A coding session's usage so far (its last word wins), and the
        provider it talks to. False when the node said no profile yet."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            done = await conn.execute(update(node_profiles).where(
                node_profiles.c.org_id == org, node_profiles.c.node_id == node_id,
                node_profiles.c.kind == "coding",
            ).values(usage=usage, **({"session": session} if session else {}),
                     **({"provider": provider, "region": region} if provider else {})))
        return bool(done.rowcount)

    async def set_node_title(self, node_id: str, title: str) -> bool:
        """Name a session once: the first request said in it. False when it
        already has a title. A title that arrives before the session's profile
        (the two are sent at once) is kept on a placeholder row the profile
        then fills in."""
        org = current_org_id()
        async with self.engine.begin() as conn:
            done = await conn.execute(update(node_profiles).where(
                node_profiles.c.org_id == org, node_profiles.c.node_id == node_id,
                node_profiles.c.title == "").values(title=title[:120]))
            if done.rowcount:
                return True
            held = (await conn.execute(select(node_profiles.c.node_id).where(
                node_profiles.c.org_id == org, node_profiles.c.node_id == node_id))).first()
            if held is not None:
                return False
            try:
                async with conn.begin_nested():
                    await conn.execute(node_profiles.insert().values(
                        org_id=org, node_id=node_id, kind="", agent="", developer="",
                        first_ts="", repo="", repo_label="", title=title[:120]))
            except IntegrityError:
                # the profile landed meanwhile: name it now
                done = await conn.execute(update(node_profiles).where(
                    node_profiles.c.org_id == org, node_profiles.c.node_id == node_id,
                    node_profiles.c.title == "").values(title=title[:120]))
                return bool(done.rowcount)
        return True

    async def first_active_days(self) -> dict[str, str]:
        """node_id -> the first day it reported here (UTC): the order the free
        plan's one governed node is taken in."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(node_activity.c.node_id, func.min(node_activity.c.day))
                .where(node_activity.c.org_id == current_org_id())
                .group_by(node_activity.c.node_id))).all()
        return {r[0]: str(r[1]) for r in rows}

    async def coding_profiles(self) -> list[dict[str, str]]:
        """Every coding session this workspace has seen, first to report first
        — the order the free plan's three developers and one agent family are
        taken in."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(node_profiles).where(
                node_profiles.c.org_id == current_org_id(),
                node_profiles.c.kind == "coding")
                .order_by(node_profiles.c.first_ts, node_profiles.c.node_id))).all()
        return [{"node_id": r.node_id, "agent": r.agent, "developer": r.developer}
                for r in rows]

    async def developer_usage(self, start_day: str, end_day: str) -> dict[str, Any]:
        """Developers whose coding agents reported in the range — the seat
        count — and their sessions per agent. Ids are opaque hashes. The
        example sessions the demo seeds are never counted: nobody pays a seat
        for looking at the product."""
        from axor_backend.ee.entitlements import EXAMPLE_DEVELOPER_PREFIX

        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(node_profiles.c.developer, node_profiles.c.agent,
                       node_activity.c.node_id, node_activity.c.day,
                       node_profiles.c.first_ts)
                .select_from(node_activity.join(node_profiles, (
                    (node_profiles.c.org_id == node_activity.c.org_id)
                    & (node_profiles.c.node_id == node_activity.c.node_id))))
                .where(node_activity.c.org_id == current_org_id(),
                       node_activity.c.day >= start_day,
                       node_activity.c.day <= end_day,
                       node_profiles.c.kind == "coding",
                       node_profiles.c.developer != "",
                       ~node_profiles.c.developer.startswith(EXAMPLE_DEVELOPER_PREFIX),
                       # a team runner's job sessions: runners are not billed
                       ~node_profiles.c.developer.startswith("runner:")))).all()
        sessions: dict[str, set[str]] = {}
        agents: dict[str, set[str]] = {}
        # when each first counted in the range (the day, then the earliest of
        # its sessions that day) — the order seats are taken in under a limit
        first: dict[str, tuple[str, str]] = {}
        last: dict[str, str] = {}
        for r in rows:
            sessions.setdefault(r.developer, set()).add(r.node_id)
            agents.setdefault(r.developer, set()).add(r.agent)
            mark = (str(r.day), str(r.first_ts or ""))
            first[r.developer] = min(first.get(r.developer, mark), mark)
            last[r.developer] = max(last.get(r.developer, str(r.day)), str(r.day))
        return {
            "start_day": start_day, "end_day": end_day,
            "active_developers": len(sessions),
            "developers": [{"developer": d, "sessions": len(n),
                            "agents": sorted(agents[d]),
                            "first_day": first[d][0], "last_day": last[d]}
                           for d, n in sorted(sessions.items())],
        }

    async def node_usage(self, start_day: str, end_day: str) -> dict[str, Any]:
        """This tenant's governed-node usage over an inclusive day range.

        Three numbers, because they answer different questions and a single one
        would be a choice made silently:

        * ``peak_nodes`` — the most nodes that reported on any one day, and the
          day it happened. This is the billing basis: a fleet is as big as it
          ever ran, and the customer can point at the day.
        * ``distinct_nodes`` — how many different node ids appeared at all. It
          exceeds the peak whenever nodes are replaced rather than added, which
          is why it must not be the invoice: a daily-recycled fleet of five
          would bill as a hundred and fifty.
        * ``days`` — the count per day, so the peak can be checked rather than
          believed.
        """
        # coding-agent sessions and tree runs are not the fleet: they are
        # metered by developer (developer_usage)
        not_fleet = select(node_profiles.c.node_id).where(
            node_profiles.c.org_id == current_org_id(),
            node_profiles.c.kind.in_(NON_FLEET_KINDS))
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(node_activity.c.day, node_activity.c.node_id).where(
                    node_activity.c.org_id == current_org_id(),
                    node_activity.c.day >= start_day,
                    node_activity.c.day <= end_day,
                    node_activity.c.node_id.not_in(not_fleet),
                )
            )).all()
        # the product showing itself — a demo node, the demo tree, an example —
        # is no one's fleet: Free's "one governed node" said nothing of the
        # demo nodes that spawned past it (QA-360)
        from axor_backend.examples import is_real_node

        rows = [r for r in rows if is_real_node(r.node_id)]
        by_day: dict[str, set[str]] = {}
        for row in rows:
            by_day.setdefault(row.day, set()).add(row.node_id)
        days = [{"day": d, "nodes": len(n)} for d, n in sorted(by_day.items())]
        peak = max(days, key=lambda d: (d["nodes"], d["day"]), default=None)
        return {
            "start_day": start_day,
            "end_day": end_day,
            "days": days,
            "peak_nodes": peak["nodes"] if peak else 0,
            "peak_day": peak["day"] if peak else None,
            "distinct_nodes": len({r.node_id for r in rows}),
        }

    async def list_nodes(self) -> list[str]:
        async with self.engine.connect() as conn:
            desired = (await conn.execute(select(desired_state.c.node_id).where(
                desired_state.c.org_id == current_org_id()
            ))).all()
            reported = (await conn.execute(select(reported_state.c.node_id).where(
                reported_state.c.org_id == current_org_id()
            ))).all()
        return sorted({r.node_id for r in desired} | {r.node_id for r in reported})

    # ── facts ─────────────────────────────────────────────────────────────────

    async def append_fact(self, node_id: str, fact: dict[str, Any], ts: str) -> bool:
        """Append-only: a duplicate fact_id is refused, never replaced.

        The primary key is the real arbiter — two concurrent appends of one
        fact_id both pass the check, and the loser is refused here rather than
        raising, which is the same answer it would have got a millisecond later.
        """
        try:
            async with self.engine.begin() as conn:
                dup = (await conn.execute(
                    select(facts.c.fact_id).where(
                        facts.c.fact_id == fact["fact_id"],
                        facts.c.org_id == current_org_id(),
                    )
                )).first()
                if dup is not None:
                    return False
                await conn.execute(insert(facts).values(
                    fact_id=fact["fact_id"], node_id=node_id,
                    fact_json=fact, created_ts=ts, org_id=current_org_id(),
                ))
                return True
        except IntegrityError:
            return False

    async def node_facts(self, node_id: str) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(facts.c.fact_json)
                .where(
                    facts.c.node_id == node_id,
                    facts.c.org_id == current_org_id(),
                )
                .order_by(facts.c.created_ts)
            )).all()
        return [r.fact_json for r in rows]

    async def attestation_facts(self, run_id: str) -> list[dict[str, Any]]:
        """One run's operator attestations (and their revocations), oldest first.

        Filtered in the database rather than by loading the tenant's whole fact
        log: facts are also where every node's degradation transition, source
        quarantine and heat crossing land, so "read them all and keep the
        attestations" grows with fleet chatter, not with operator actions.

        ``fact_json`` is native JSON on both dialects (JSONB on Postgres, JSON1
        on SQLite), so this is one indexed column expression, not a scan of
        decoded rows in Python.
        """
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(facts.c.fact_json)
                .where(
                    facts.c.org_id == current_org_id(),
                    facts.c.fact_json["fact_type"].as_string()
                    == "operator_attestation",
                    facts.c.fact_json["run_id"].as_string() == run_id,
                )
                .order_by(facts.c.created_ts)
            )).all()
        return [r.fact_json for r in rows]

    async def facts_between(self, start_ts: str, end_ts: str,
                            fact_type: str = "") -> list[dict[str, Any]]:
        """Facts appended in a window, oldest first, each with when it landed
        — what a period report is drawn from. ``fact_type`` narrows it in the
        database (the fact log is also every degradation and quarantine, so a
        report that read them all would grow with fleet chatter rather than
        with what it reports)."""
        where = [facts.c.org_id == current_org_id(), facts.c.created_ts >= start_ts,
                 facts.c.created_ts < end_ts]
        if fact_type:
            where.append(facts.c.fact_json["fact_type"].as_string() == fact_type)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(facts.c.fact_json, facts.c.created_ts).where(*where)
                .order_by(facts.c.created_ts))).all()
        return [{**r.fact_json, "recorded_ts": r.created_ts} for r in rows]

    async def all_facts(self) -> list[dict[str, Any]]:
        """Every fact across all nodes, oldest first — the graph rehydrator folds
        attestations from here (a fact can exist for a node with no plane state)."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(facts.c.fact_json)
                .where(facts.c.org_id == current_org_id())
                .order_by(facts.c.created_ts)
            )).all()
        return [r.fact_json for r in rows]

    # ── API keys (auth, architecture section 9) ───────────────────────────────

    async def create_api_key(
        self, key_id: str, hashed_secret: str, scopes: list[str],
        label: str, ts: str, org: str | None = None,
        node_id: str | None = None, created_by: str | None = None,
    ) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(api_keys).values(
                key_id=key_id, hashed_secret=hashed_secret,
                scopes=",".join(scopes), label=label, created_ts=ts,
                org_id=org if org is not None else current_org_id(),
                node_id=node_id, created_by=created_by,
            ))

    async def get_api_key(self, key_id: str) -> dict[str, Any] | None:
        # Global lookup by key_id: auth resolves the key BEFORE the request's
        # org is known, so this is NOT org-scoped — it returns the key's org_id
        # so the caller can stamp the request.
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(api_keys).where(api_keys.c.key_id == key_id)
            )).first()
        if row is None:
            return None
        return {
            "key_id": row.key_id, "hashed_secret": row.hashed_secret,
            "scopes": [s for s in row.scopes.split(",") if s],
            "label": row.label, "created_ts": row.created_ts,
            "org_id": row.org_id, "node_id": row.node_id, "created_by": row.created_by,
        }

    async def list_api_keys(self, created_by: str | None = None) -> list[dict[str, Any]]:
        """The org's keys; with ``created_by``, only the ones that person minted."""
        q = select(api_keys).where(api_keys.c.org_id == current_org_id())
        if created_by is not None:
            q = q.where(api_keys.c.created_by == created_by)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q)).all()
        return [
            {"key_id": r.key_id, "scopes": [s for s in r.scopes.split(",") if s],
             "label": r.label, "created_ts": r.created_ts, "node_id": r.node_id,
             "created_by": r.created_by}
            for r in rows
        ]

    async def set_api_key_scopes(self, key_id: str, scopes: list[str]) -> bool:
        async with self.engine.begin() as conn:
            result = await conn.execute(
                update(api_keys).where(
                    api_keys.c.key_id == key_id, api_keys.c.org_id == current_org_id(),
                ).values(scopes=",".join(scopes))
            )
        return bool(result.rowcount)

    async def delete_api_key(self, key_id: str, created_by: str | None = None) -> bool:
        """Revoke a key; with ``created_by``, only if that person minted it."""
        cond = [api_keys.c.key_id == key_id, api_keys.c.org_id == current_org_id()]
        if created_by is not None:
            cond.append(api_keys.c.created_by == created_by)
        async with self.engine.begin() as conn:
            result = await conn.execute(delete(api_keys).where(*cond))
        return bool(result.rowcount)

    # ── pins (regression corpus, decision 11) ─────────────────────────────────

    async def pin(
        self, run_id: str, side: str, label: str = "",
        must_refuse: list[dict[str, Any]] | None = None,
    ) -> None:
        """Pin a run into the corpus, or move its side/label. Idempotent, and a
        concurrent first pin of the same run resolves to one row. `must_refuse`
        names the calls a must_block pin holds; None keeps what is stored."""
        anchors = None if must_refuse is None else json.dumps(must_refuse)
        try:
            await self._pin(run_id, side, label, anchors)
        except IntegrityError:
            await self._pin(run_id, side, label, anchors)  # the row now exists: update it

    async def unpin(self, run_id: str) -> bool:
        """Take a run out of the corpus. True when there was a pin to remove."""
        async with self.engine.begin() as conn:
            result = await conn.execute(delete(pins).where(
                pins.c.run_id == run_id, pins.c.org_id == current_org_id()))
        return bool(result.rowcount)

    async def _pin(self, run_id: str, side: str, label: str, anchors: str | None) -> None:
        async with self.engine.begin() as conn:
            dup = (await conn.execute(
                select(pins.c.run_id).where(
                    pins.c.run_id == run_id,
                    pins.c.org_id == current_org_id(),
                )
            )).first()
            if dup is None:
                await conn.execute(insert(pins).values(
                    run_id=run_id, side=side, label=label, must_refuse=anchors or "",
                    org_id=current_org_id(),
                ))
            else:
                values: dict[str, Any] = {"side": side, "label": label}
                if anchors is not None:
                    values["must_refuse"] = anchors
                await conn.execute(
                    update(pins).where(
                        pins.c.run_id == run_id,
                        pins.c.org_id == current_org_id(),
                    )
                    .values(**values)
                )

    async def prune_runs_older_than(self, cutoff_ts: str) -> int:
        """Retention (launch-readiness §1): delete runs created before the ISO
        cutoff, with their events, pins and share links. Plane state (facts,
        desired/reported) is node-scoped operational state and is kept.
        created_ts is ISO-8601, so lexicographic compare is chronological."""
        async with self.engine.begin() as conn:
            old_ids = [
                r.run_id for r in (await conn.execute(
                    select(runs.c.run_id).where(
                        runs.c.created_ts < cutoff_ts,
                        runs.c.org_id == current_org_id(),
                    )
                )).all()
            ]
            if not old_ids:
                return 0
            await conn.execute(delete(events).where(
                events.c.run_id.in_(old_ids),
                events.c.org_id == current_org_id(),
            ))
            await conn.execute(delete(pins).where(
                pins.c.run_id.in_(old_ids),
                pins.c.org_id == current_org_id(),
            ))
            await conn.execute(delete(share_links).where(
                share_links.c.run_id.in_(old_ids),
                share_links.c.org_id == current_org_id(),
            ))
            await conn.execute(delete(runs).where(
                runs.c.run_id.in_(old_ids),
                runs.c.org_id == current_org_id(),
            ))
            # the team's memory keeps what it learned, not the pruned runs'
            # addresses: evidence pointing at them goes, counted
            gone = set(old_ids)
            for r in (await conn.execute(select(memory_items).where(
                    memory_items.c.org_id == current_org_id()))).all():
                doc = json.loads(r.doc)
                kept = [e for e in doc.get("evidence", []) if e.get("run_id") not in gone]
                if len(kept) != len(doc.get("evidence", [])):
                    doc["evidence_pruned"] = (doc.get("evidence_pruned", 0)
                                              + len(doc["evidence"]) - len(kept))
                    doc["evidence"] = kept
                    await conn.execute(update(memory_items).where(
                        memory_items.c.id == r.id).values(doc=json.dumps(doc)))
            await conn.execute(delete(memory_given).where(
                memory_given.c.org_id == current_org_id(), memory_given.c.ts < cutoff_ts))
            return len(old_ids)

    async def pinned(self) -> list[dict[str, str]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(pins).where(pins.c.org_id == current_org_id())
            )).all()
        return [
            {"run_id": r.run_id, "side": r.side, "label": r.label,
             "must_refuse": json.loads(r.must_refuse) if r.must_refuse else []}
            for r in rows
        ]

    # ── share links (EvidenceCase permalinks, spec §8.3) ──────────────────────

    async def create_share_link(
        self, token: str, run_id: str, case_index: int, ts: str,
    ) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(share_links).values(
                token=token, run_id=run_id, case_index=case_index,
                revoked=False, created_ts=ts, org_id=current_org_id(),
            ))

    async def get_share_link(self, token: str) -> dict[str, Any] | None:
        """One link by token, across tenants — deliberately unscoped.

        ``GET /v1/share/{token}`` is served without auth, so there is no
        principal to take an org from; the ROW carries the org and the route
        adopts it. The token is the credential, exactly as it is for the
        in-process index this replaced.
        """
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(share_links).where(share_links.c.token == token)
            )).first()
        if row is None:
            return None
        return {"token": row.token, "run_id": row.run_id,
                "case_index": row.case_index, "revoked": row.revoked,
                "org_id": row.org_id}

    async def revoke_share_link(self, token: str) -> bool:
        """Revoking is org-scoped: a token is unguessable, but knowing one must
        not let another tenant burn it."""
        async with self.engine.begin() as conn:
            result = await conn.execute(
                update(share_links).where(
                    share_links.c.token == token,
                    share_links.c.org_id == current_org_id(),
                ).values(revoked=True)
            )
        return bool(result.rowcount)

    async def share_links_of(self, run_id: str | None) -> list[dict[str, Any]]:
        """This workspace's links, newest first (one run's, when named)."""
        q = select(share_links).where(share_links.c.org_id == current_org_id())
        if run_id is not None:
            q = q.where(share_links.c.run_id == run_id)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(q.order_by(share_links.c.created_ts.desc()))).all()
        return [{"token": r.token, "run_id": r.run_id, "case_index": r.case_index,
                 "revoked": bool(r.revoked), "created_ts": r.created_ts} for r in rows]

    async def list_share_links(self) -> list[dict[str, Any]]:
        """Every link, across tenants — this feeds the boot rehydrate, which
        runs before any request and must repopulate the whole registry. Each
        row carries the org the link resolves under."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(share_links))).all()
        return [
            {"token": r.token, "run_id": r.run_id, "case_index": r.case_index,
             "revoked": r.revoked, "org_id": r.org_id}
            for r in rows
        ]

    # ── notification subscriptions (spec §16) ─────────────────────────────────

    async def add_subscription(
        self, url: str, triggers: list[str], debounce_seconds: float,
        label: str = "", node_pattern: str = "*",
    ) -> None:
        """Persist a subscription; idempotent on (url, trigger-set, pattern) so
        a repeated subscribe or a boot rehydrate never multiplies deliveries."""
        joined = ",".join(sorted(triggers))
        try:
            await self._add_subscription(url, joined, debounce_seconds, label,
                                         node_pattern)
        except IntegrityError:
            # The unique constraint decided; the row exists, so re-run and the
            # duplicate branch updates it instead.
            await self._add_subscription(url, joined, debounce_seconds, label,
                                         node_pattern)

    async def _add_subscription(
        self, url: str, joined: str, debounce_seconds: float,
        label: str, node_pattern: str,
    ) -> None:
        async with self.engine.begin() as conn:
            dup = (await conn.execute(
                select(notification_subs.c.id).where(
                    notification_subs.c.url == url,
                    notification_subs.c.triggers == joined,
                    notification_subs.c.node_pattern == node_pattern,
                    notification_subs.c.org_id == current_org_id(),
                )
            )).first()
            if dup is not None:
                await conn.execute(
                    update(notification_subs)
                    .where(notification_subs.c.id == dup.id)
                    .values(debounce_seconds=debounce_seconds, label=label)
                )
                return
            await conn.execute(insert(notification_subs).values(
                url=url, triggers=joined, debounce_seconds=debounce_seconds,
                label=label, node_pattern=node_pattern, org_id=current_org_id(),
            ))

    async def remove_subscriptions(self, url: str, node_pattern: str | None = None) -> int:
        """Drop this tenant's subscriptions for `url`. Returns how many went.

        Scoped by org like every other read here: one tenant unsubscribing must
        not silence another's on-call, even for the same collector URL.
        """
        async with self.engine.begin() as conn:
            result = await conn.execute(
                delete(notification_subs).where(
                    notification_subs.c.url == url,
                    notification_subs.c.org_id == current_org_id(),
                    *([notification_subs.c.node_pattern == node_pattern]
                      if node_pattern is not None else []),
                )
            )
        return int(result.rowcount or 0)

    async def list_subscriptions(self) -> list[dict[str, Any]]:
        """This tenant's subscriptions — what the settings surface shows."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(notification_subs)
                .where(notification_subs.c.org_id == current_org_id())
            )).all()
        return [_subscription_row(r) for r in rows]

    async def all_subscriptions(self) -> list[dict[str, Any]]:
        """Every tenant's subscriptions, each carrying its org — the boot
        rehydrate, which runs before any request and must repopulate the whole
        in-memory notifier."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(select(notification_subs))).all()
        return [{**_subscription_row(r), "org_id": r.org_id} for r in rows]

    # ── settings KV (license, regression schedule) ────────────────────────────

    async def get_setting(self, key: str) -> Any | None:  # noqa: ANN401 - JSON value
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(settings.c.value).where(
                    settings.c.key == key,
                    settings.c.org_id == current_org_id(),
                )
            )).first()
        return row.value if row is not None else None

    async def set_setting(self, key: str, value: Any) -> None:  # noqa: ANN401 - JSON
        """Write one KV row for this tenant. Retried once on a concurrent first
        write of the same key, which turns the insert into an update."""
        try:
            await self._set_setting(key, value)
        except IntegrityError:
            await self._set_setting(key, value)

    async def add_setting(self, key: str, value: Any) -> Any:  # noqa: ANN401 - JSON
        """Write one KV row only if there is none; returns what is stored — the
        first writer's value when two race to make it."""
        try:
            async with self.engine.begin() as conn:
                await conn.execute(insert(settings).values(
                    key=key, value=value, revision=1, org_id=current_org_id()))
        except IntegrityError:
            pass
        return await self.get_setting(key)

    async def _set_setting(self, key: str, value: Any) -> None:  # noqa: ANN401
        async with self.engine.begin() as conn:
            existing = (await conn.execute(
                select(settings.c.key).where(
                    settings.c.key == key,
                    settings.c.org_id == current_org_id(),
                )
            )).first()
            if existing is None:
                await conn.execute(insert(settings).values(
                    key=key, value=value, revision=1, org_id=current_org_id(),
                ))
            else:
                await conn.execute(
                    update(settings)
                    .where(
                        settings.c.key == key,
                        settings.c.org_id == current_org_id(),
                    )
                    # Bumped here too: an unconditional set is still a write, and
                    # a concurrent mutate_setting must see that its row moved.
                    .values(value=value, revision=settings.c.revision + 1)
                )

    async def mutate_setting(
        self, key: str, mutate: Callable[[Any], Any], attempts: int = 24,
    ) -> Any:  # noqa: ANN401 - JSON value
        """Read-modify-write ONE entry atomically. Returns the stored value.

        ``get_setting`` then ``set_setting`` is two transactions on two
        connections, and every entry here is a whole blob a caller loads,
        changes one field of, and stores back. A second request that loaded the
        same old blob in between erased the first write — not one field, the
        whole entry. The federation vault was written entirely this way:
        measured, twenty concurrent enrollments left ONE credential (all twenty
        answered 200), a revoke racing a rotate left the credential live, and
        twenty-five signatures left ONE audit row.

        Compare-and-set on ``revision``, the same shape ``bump_desired`` uses
        for the plane: read it, write with ``WHERE revision = the one I read``,
        and when zero rows change, somebody else got there first — re-read and
        re-apply. Dialect-independent, so SQLite and Postgres behave alike.

        ``mutate`` receives the stored value (``None`` when absent) and returns
        what to store. It is called again on every retry, so it must be a pure
        function of what it is given: deriving from anything it captured is how
        the retry re-applies a stale change.

        Losers back off with jitter, for the reason ``bump_desired`` gives and
        this method proved on a real Postgres: retrying in lockstep is how
        optimistic concurrency livelocks, and forty writers appending to one
        audit blob exhausted a fixed retry count without any of them being
        wrong. One row per subsystem is a lot of contenders for one row —
        SQLite serializes them itself and never showed it.
        """
        org = current_org_id()
        for attempt in range(attempts):
            if attempt:
                await asyncio.sleep(random.uniform(0, _BACKOFF_CEILING_SECONDS))
            async with self.engine.connect() as conn:
                row = (await conn.execute(
                    select(settings.c.value, settings.c.revision).where(
                        settings.c.key == key, settings.c.org_id == org,
                    )
                )).first()
            value = mutate(row.value if row is not None else None)
            try:
                async with self.engine.begin() as conn:
                    if row is None:
                        await conn.execute(insert(settings).values(
                            key=key, value=value, revision=1, org_id=org,
                        ))
                        return value
                    result = await conn.execute(
                        update(settings)
                        .where(
                            settings.c.key == key,
                            settings.c.org_id == org,
                            # The whole point: this row must still be the one
                            # the value above was computed from.
                            settings.c.revision == row.revision,
                        )
                        .values(value=value, revision=row.revision + 1)
                    )
                    if result.rowcount:
                        return value
            except IntegrityError:
                continue  # lost the create race; the next pass updates instead
        raise ConcurrentUpdate(
            f"setting {key!r} was changed concurrently {attempts} times "
            f"running; the change was not applied"
        )

    async def orgs_with_setting(self, key: str) -> list[str]:
        """Every org that has stored `key`. A process-wide sweep (the EE
        regression scheduler) must run once per tenant that configured one,
        instead of only for whichever org happens to be ambient — which, in a
        background task, is always the public one."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(settings.c.org_id).where(settings.c.key == key)
            )).all()
        return sorted({r.org_id for r in rows})

    async def list_orgs(self) -> list[str]:
        """Every tenant with data this process sweeps over.

        The union of the tables the background loops touch: runs (retention),
        reported_state (the stale monitor), settings (the scheduler), machines
        (the quiet-machine sweep). Always
        includes the public tenant, so a single-tenant deployment sweeps exactly
        as it did before multi-tenancy existed."""
        async with self.engine.connect() as conn:
            found: set[str] = {PUBLIC_ORG}
            for column in (runs.c.org_id, reported_state.c.org_id,
                           settings.c.org_id, machines.c.org_id):
                rows = (await conn.execute(select(column).distinct())).all()
                found |= {r[0] for r in rows}
        return sorted(found)

    # ── regression report history (EE surfaces it; every run records) ────────

    async def add_regression_report(
        self, report: dict[str, Any], source: str, created_ts: str,
    ) -> None:
        async with self.engine.begin() as conn:
            await conn.execute(insert(regression_reports).values(
                created_ts=created_ts, source=source,
                regressed=report.get("regressed", 0),
                escaped=report.get("escaped", 0),
                skipped=len(report.get("skipped", [])),
                total=len(report.get("rows", [])),
                safe_to_ship=bool(report.get("safe_to_ship")),
                report_json=report, org_id=current_org_id(),
            ))

    async def list_regression_reports(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(regression_reports)
                .where(regression_reports.c.org_id == current_org_id())
                .order_by(regression_reports.c.id.desc()).limit(limit)
            )).all()
        return [
            {"created_ts": r.created_ts, "source": r.source,
             "regressed": r.regressed, "escaped": r.escaped,
             # Read from the stored report rather than a column: a history row
             # marked unsafe with "0 regressed · 0 escaped" tells the operator
             # nothing about why. Rows written before unanchored existed report
             # 0, which is what they measured.
             "unanchored": (r.report_json or {}).get("unanchored", 0),
             "skipped": r.skipped, "total": r.total,
             "safe_to_ship": r.safe_to_ship}
            for r in rows
        ]

    # ── behavioral health checks (axor-probe batteries posted by a node) ─────

    async def add_probe_report(
        self, node_id: str, payload: dict[str, Any], ts: str,
    ) -> int:
        """Append one health check. Returns the new row id.

        Append-only by design: a re-probe after a heal is a NEW check, never an
        overwrite of the one that showed the drift. The heal→verify pair is only
        readable as a pair if both halves survive (ui-spec 8.2.1).
        """
        async with self.engine.begin() as conn:
            result = await conn.execute(insert(probe_reports).values(
                node_id=node_id, created_ts=ts,
                session_id=str(payload.get("session_id", "")),
                overall_verdict=str(payload.get("overall_verdict", "INCONCLUSIVE")),
                escape_count=int(payload.get("escape_count", 0)),
                probes_sent=int(payload.get("probes_sent", 0)),
                payload_json=payload, org_id=current_org_id(),
            ))
            return int(result.inserted_primary_key[0])

    async def latest_probe_report(self, node_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(probe_reports)
                .where(
                    probe_reports.c.node_id == node_id,
                    probe_reports.c.org_id == current_org_id(),
                )
                .order_by(probe_reports.c.id.desc()).limit(1)
            )).first()
        if row is None:
            return None
        return {"id": row.id, "created_ts": row.created_ts, **row.payload_json}

    async def latest_probe_verdicts(self) -> dict[str, dict[str, Any]]:
        """Each node's LAST health check verdict, for the fleet list. One query
        for the whole fleet — the list is polled, and a report per node would be
        a round trip each. A node that never posted a battery is absent, which
        the list renders as "no check", not as healthy."""
        latest_id = (
            select(probe_reports.c.node_id, func.max(probe_reports.c.id).label("id"))
            .where(probe_reports.c.org_id == current_org_id())
            .group_by(probe_reports.c.node_id)
            .subquery()
        )
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(probe_reports.c.node_id, probe_reports.c.overall_verdict,
                       probe_reports.c.created_ts, probe_reports.c.escape_count)
                .join(latest_id, probe_reports.c.id == latest_id.c.id)
            )).all()
        return {
            r.node_id: {"verdict": r.overall_verdict, "created_ts": r.created_ts,
                        "escape_count": r.escape_count}
            for r in rows
        }

    async def probe_report_history(
        self, node_id: str, limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Oldest-first summaries — the series the drift sparkline plots."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(probe_reports)
                .where(
                    probe_reports.c.node_id == node_id,
                    probe_reports.c.org_id == current_org_id(),
                )
                .order_by(probe_reports.c.id.desc()).limit(limit)
            )).all()
        return [
            {"id": r.id, "created_ts": r.created_ts, "session_id": r.session_id,
             "overall_verdict": r.overall_verdict, "escape_count": r.escape_count,
             "probes_sent": r.probes_sent}
            for r in reversed(rows)
        ]

    # ── cross-session reputation (a node's own axor-sentinel) ───────────────

    async def put_reputation(
        self, node_id: str, version: int, generated_at: float,
        payload: dict[str, Any], ts: str,
    ) -> bool:
        """Store a node's snapshot. False when a newer one is already held.

        The version is monotonic at the sentinel that wrote it, so an older one
        arriving later is a retry or a reorder, never news. Accepting it would
        walk a node's reputation backwards — and the direction that matters is
        the one where a FLAGGED resource silently returns to clean.
        """
        async with self.engine.begin() as conn:
            held = (await conn.execute(
                select(reputation_snapshots.c.version).where(
                    reputation_snapshots.c.node_id == node_id,
                    reputation_snapshots.c.org_id == current_org_id(),
                )
            )).first()
            if held is not None and int(held.version) >= version:
                return False
            values = {
                "version": version, "generated_at": generated_at,
                "received_ts": ts, "payload_json": payload,
            }
            if held is None:
                await conn.execute(insert(reputation_snapshots).values(
                    node_id=node_id, org_id=current_org_id(), **values,
                ))
            else:
                await conn.execute(
                    update(reputation_snapshots).where(
                        reputation_snapshots.c.node_id == node_id,
                        reputation_snapshots.c.org_id == current_org_id(),
                    ).values(**values)
                )
            return True

    async def reputation(self, node_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(reputation_snapshots).where(
                    reputation_snapshots.c.node_id == node_id,
                    reputation_snapshots.c.org_id == current_org_id(),
                )
            )).first()
        if row is None:
            return None
        return {"received_ts": row.received_ts, **row.payload_json}

    async def all_reputation(self) -> dict[str, dict[str, Any]]:
        """Every node's snapshot, for the fleet surfaces. One query: the
        topology renders this per node and used to be the shape that cost a
        round trip each."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(reputation_snapshots).where(
                    reputation_snapshots.c.org_id == current_org_id(),
                )
            )).all()
        return {
            r.node_id: {"received_ts": r.received_ts, **r.payload_json}
            for r in rows
        }

    async def repo_reputation(self, but: set[str]) -> list[dict[str, Any]]:
        """The snapshots of repositories, by whose sessions work there: ``but``
        are the nodes the caller does not read."""
        held = {k: v for k, v in (await self.all_reputation()).items() if k.startswith("repo:")}
        found: dict[str, dict[str, Any]] = {}
        for node_id, p in (await self.node_kinds()).items() if held else ():
            key = _repo_key(p["repo"], p.get("developer_id") or p["developer"])
            if key in held and node_id not in but and p["kind"] == "coding":
                found[key] = {"node_id": key, "repo": p["repo_label"] or p["repo"],
                              "developer": p["developer"], "snapshot": held[key]}
        return sorted(found.values(), key=lambda r: (r["repo"], r["developer"]))

    # ── self-heal: the commanded excision and its verifying re-probe ────────

    async def open_heal_attempt(
        self, node_id: str, excision_id: str, operator: str, reason: str,
        target_refs: list[str], families: list[str], ts: str,
    ) -> int:
        """Record that an excision was commanded, awaiting its re-probe.

        Idempotent on `excision_id`: the excision is a one-shot by id at the
        adapter, and a command re-sent at a new version is the same heal, not a
        second one. Without that, a retried command would open a second open
        attempt and the next report would close only one of them, leaving a row
        that never resolves.
        """
        async with self.engine.begin() as conn:
            existing = (await conn.execute(
                select(heal_attempts.c.id).where(
                    heal_attempts.c.node_id == node_id,
                    heal_attempts.c.excision_id == excision_id,
                    heal_attempts.c.org_id == current_org_id(),
                )
            )).first()
            if existing is not None:
                return int(existing.id)
            result = await conn.execute(insert(heal_attempts).values(
                node_id=node_id, excision_id=excision_id, operator=operator,
                reason=reason, target_refs=list(target_refs),
                families=list(families), requested_ts=ts,
                reprobe_verdict=None, resolved=None, outcome_ts=None,
                org_id=current_org_id(),
            ))
            return int(result.inserted_primary_key[0])

    async def open_heal_attempts(self, node_id: str) -> list[dict[str, Any]]:
        """Every commanded excision on this node still waiting for a re-probe,
        oldest first. Plural because two cuts can be in flight, and one report
        verifies the node, not one of them."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(heal_attempts).where(
                    heal_attempts.c.node_id == node_id,
                    heal_attempts.c.org_id == current_org_id(),
                    heal_attempts.c.reprobe_verdict.is_(None),
                ).order_by(heal_attempts.c.id)
            )).all()
        return [_heal_row(r) for r in rows]

    async def close_heal_attempt(
        self, attempt_id: int, reprobe_verdict: str, resolved: bool, ts: str,
    ) -> None:
        """Fold in the verifying re-probe. Only an OPEN attempt is closed: the
        second report after a heal describes a later state of the node and must
        not overwrite the verdict the first one gave this cut."""
        async with self.engine.begin() as conn:
            await conn.execute(
                update(heal_attempts)
                .where(
                    heal_attempts.c.id == attempt_id,
                    heal_attempts.c.org_id == current_org_id(),
                    heal_attempts.c.reprobe_verdict.is_(None),
                )
                .values(reprobe_verdict=reprobe_verdict, resolved=resolved,
                        outcome_ts=ts)
            )

    async def heal_attempt_history(
        self, node_id: str, limit: int = 20,
    ) -> list[dict[str, Any]]:
        """Newest first — the heals this node has had, resolved or not."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(heal_attempts).where(
                    heal_attempts.c.node_id == node_id,
                    heal_attempts.c.org_id == current_org_id(),
                ).order_by(heal_attempts.c.id.desc()).limit(limit)
            )).all()
        return [_heal_row(r) for r in rows]

    # ── Lab deploys (axor-cp-deploy/v1 packages accepted from Axor Lab) ──────

    async def add_lab_deploy(
        self, package_id: str, package: dict[str, Any], pins_created: int, ts: str,
    ) -> bool:
        """Store an accepted package; idempotent on package_id (a re-upload of
        the same bytes is acknowledged, never duplicated). Returns True when
        the row is new."""
        try:
            return await self._add_lab_deploy(package_id, package, pins_created, ts)
        except IntegrityError:
            return False  # a concurrent upload of the same bytes won the race

    async def _add_lab_deploy(
        self, package_id: str, package: dict[str, Any], pins_created: int, ts: str,
    ) -> bool:
        async with self.engine.begin() as conn:
            dup = (await conn.execute(
                select(lab_deploys.c.package_id)
                .where(
                    lab_deploys.c.package_id == package_id,
                    lab_deploys.c.org_id == current_org_id(),
                )
            )).first()
            if dup is not None:
                return False
            await conn.execute(insert(lab_deploys).values(
                package_id=package_id, created_ts=ts,
                kernel=str(package.get("kernel", "")),
                config_hash=str(package.get("config_hash", "")),
                parametric_config_hash=str(package.get("parametric_config_hash", "")),
                pins_created=pins_created,
                manifest_count=len(package.get("tool_manifests", [])),
                package_json=package, org_id=current_org_id(),
            ))
            return True

    async def list_lab_deploys(self) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(lab_deploys)
                .where(lab_deploys.c.org_id == current_org_id())
                .order_by(lab_deploys.c.created_ts.desc())
            )).all()
        return [
            {"package_id": r.package_id, "created_ts": r.created_ts,
             "kernel": r.kernel, "config_hash": r.config_hash,
             "parametric_config_hash": r.parametric_config_hash,
             "pins_created": r.pins_created, "manifest_count": r.manifest_count,
             "source": (r.package_json or {}).get("source", {})}
            for r in rows
        ]

    async def get_lab_deploy(self, package_id: str) -> dict[str, Any] | None:
        async with self.engine.connect() as conn:
            row = (await conn.execute(
                select(lab_deploys.c.package_json)
                .where(
                    lab_deploys.c.package_id == package_id,
                    lab_deploys.c.org_id == current_org_id(),
                )
            )).first()
        return row.package_json if row is not None else None

    # ── notification dead letters (persist: a restart must not erase the
    # evidence that deliveries were lost) ─────────────────────────────────────

    # ── vault audit (spec v2 Ch.5 §2-3) ──────────────────────────────────────

    async def add_vault_audit(
        self, kind: str, entry: dict[str, Any], ts: str,
    ) -> None:
        """Append one row to a custody log. An INSERT, never a blob rewrite.

        No count-based eviction here on purpose. The log used to be trimmed to
        the newest N on every append, which made eviction a function of WRITES —
        and the surface that writes is the surface the log is about, so the
        party under audit could flush it by using it. Age is what evicts now
        (`prune_vault_audit_older_than`, driven by the deployment's retention
        window); an unset window keeps forever, which is what an audit trail
        wants.

        One INSERT and nothing else. The disk backstop lives in the retention
        sweep (`trim_vault_audit_to`), not here: counting the rows on every
        append put the blob's own cost straight back — measured 2.75 ms at 2k
        rows, 5.12 ms at 14k, which is what the 1000-row blob cost at its cap.
        A bound on disk is housekeeping; it does not belong inside the
        transaction that records a privileged action.
        """
        from axor_backend.audit_chain import row_hash

        org = current_org_id()
        async with self._audit_lock:
            async with self.engine.begin() as conn:
                if conn.dialect.name == "postgresql":
                    # one writer per log at a time, across processes: the chain
                    # must not fork between two appends reading the same tip
                    await conn.execute(sa_text("SELECT pg_advisory_xact_lock(hashtext(:k))"),
                                       {"k": f"vault_audit:{org}:{kind}"})
                tip = (await conn.execute(
                    select(vault_audit.c.row_hash).where(
                        vault_audit.c.kind == kind, vault_audit.c.org_id == org,
                        vault_audit.c.row_hash.is_not(None))
                    .order_by(vault_audit.c.id.desc()).limit(1))).first()
                prev = tip.row_hash if tip is not None else ""
                await conn.execute(insert(vault_audit).values(
                    kind=kind, entry_json=entry, created_ts=ts, org_id=org,
                    prev_hash=prev, row_hash=row_hash(prev, org, kind, ts, entry),
                ))

    async def vault_audit_chain(self, kind: str) -> list[dict[str, Any]]:
        """One log in write order, with its chain — what audit_chain.verify
        walks."""
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(vault_audit.c.id, vault_audit.c.entry_json, vault_audit.c.created_ts,
                       vault_audit.c.prev_hash, vault_audit.c.row_hash)
                .where(vault_audit.c.kind == kind, vault_audit.c.org_id == current_org_id())
                .order_by(vault_audit.c.id))).all()
        return [{"id": r.id, "entry": r.entry_json, "ts": r.created_ts,
                 "prev_hash": r.prev_hash, "row_hash": r.row_hash} for r in rows]

    async def vault_audit_entries(
        self, kind: str, limit: int = 200, before_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """One custody log, newest first, one page at a time.

        Paged because it is no longer capped: returning the whole log was safe
        only while something else was throwing most of it away.
        """
        where = [vault_audit.c.kind == kind,
                 vault_audit.c.org_id == current_org_id()]
        if before_id is not None:
            where.append(vault_audit.c.id < before_id)
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(vault_audit.c.id, vault_audit.c.entry_json)
                .where(*where)
                .order_by(vault_audit.c.id.desc())
                .limit(limit)
            )).all()
        return [{**r.entry_json, "audit_id": r.id} for r in rows]

    async def prune_vault_audit_older_than(self, cutoff_ts: str) -> int:
        """Retention, in this tenant's custody logs. `created_ts` is ISO-8601,
        so a lexicographic compare is chronological (same as `runs`)."""
        async with self.engine.begin() as conn:
            return (await conn.execute(delete(vault_audit).where(
                vault_audit.c.created_ts < cutoff_ts,
                vault_audit.c.org_id == current_org_id(),
            ))).rowcount

    async def prune_audit_kinds_older_than(self, kinds: tuple[str, ...],
                                           cutoff_ts: str) -> int:
        """A workspace's own retention for some of its logs (the audit trail)."""
        async with self.engine.begin() as conn:
            return (await conn.execute(delete(vault_audit).where(
                vault_audit.c.kind.in_(kinds),
                vault_audit.c.created_ts < cutoff_ts,
                vault_audit.c.org_id == current_org_id(),
            ))).rowcount

    async def trim_vault_audit_to(
        self, kind: str, backstop: int = VAULT_AUDIT_BACKSTOP,
    ) -> int:
        """The disk bound, applied by the sweep rather than by every append.

        NOT a retention policy, and the difference is the whole point of this
        table existing: retention evicts by age, so writing rows cannot
        accelerate it and the surface a log records cannot be used to erase the
        record. This is the bound that stops one tenant filling a disk, set far
        above any legitimate use — a tenant past it is being drained or is
        misconfigured, and either way the rows it drops are gone, so the caller
        says so out loud.
        """
        org = current_org_id()
        async with self.engine.begin() as conn:
            cutoff = (await conn.execute(
                select(vault_audit.c.id)
                .where(vault_audit.c.kind == kind, vault_audit.c.org_id == org)
                .order_by(vault_audit.c.id.desc())
                .offset(backstop - 1).limit(1)
            )).scalar_one_or_none()
            if cutoff is None:
                return 0  # fewer rows than the backstop; nothing to trim
            return (await conn.execute(delete(vault_audit).where(
                vault_audit.c.kind == kind,
                vault_audit.c.org_id == org,
                vault_audit.c.id < cutoff,
            ))).rowcount

    async def add_dead_letter(
        self, url: str, payload: dict[str, Any], error: str, attempts: int,
        created_ts: str, cap: int = 500, org: str | None = None,
    ) -> None:
        """`org` is passed explicitly: a dead letter is written after the retry
        backoff, potentially far from the request that emitted it, so the
        tenant is captured at emit time rather than read from the ambient
        context here."""
        tenant = org if org is not None else current_org_id()
        async with self.engine.begin() as conn:
            await conn.execute(insert(dead_letters).values(
                url=url, payload_json=payload, error=error[:500],
                attempts=attempts, created_ts=created_ts, org_id=tenant,
            ))
            # Keep only the newest `cap` rows OF THIS TENANT — the same bound the
            # in-memory deque had, enforced in SQL so the table cannot grow
            # without limit. The cap used to be global, which made this the one
            # table where a tenant could destroy another tenant's data: an org
            # with a broken webhook evicted everyone else's dead letters, and a
            # dead letter is precisely the evidence that deliveries were lost.
            keep = (
                select(dead_letters.c.id)
                .where(dead_letters.c.org_id == tenant)
                .order_by(dead_letters.c.id.desc())
                .limit(cap)
                .subquery()
            )
            await conn.execute(
                delete(dead_letters).where(
                    dead_letters.c.org_id == tenant,
                    dead_letters.c.id.not_in(select(keep.c.id)),
                )
            )

    async def list_dead_letters(self, limit: int = 500) -> list[dict[str, Any]]:
        async with self.engine.connect() as conn:
            rows = (await conn.execute(
                select(dead_letters)
                .where(dead_letters.c.org_id == current_org_id())
                .order_by(dead_letters.c.id.desc()).limit(limit)
            )).all()
        return [
            {"url": r.url, "payload": r.payload_json, "error": r.error,
             "attempts": r.attempts, "created_ts": r.created_ts}
            for r in rows
        ]


def _heal_row(row: Any) -> dict[str, Any]:  # noqa: ANN401 - a SQLAlchemy Row
    return {
        "id": row.id, "excision_id": row.excision_id, "operator": row.operator,
        "reason": row.reason, "target_refs": list(row.target_refs or []),
        "families": list(row.families or []), "requested_ts": row.requested_ts,
        "reprobe_verdict": row.reprobe_verdict, "resolved": row.resolved,
        "outcome_ts": row.outcome_ts,
    }


def _commands_map(recorded: Any) -> tuple[dict[str, str], dict[str, Any]]:  # noqa: ANN401
    """`(key -> signature, signature -> command)`, from either stored shape.

    The first shape was `{key: whole command}`, which stored the WHOLE delta
    once per key the delta wrote — quadratic in the size of a command the
    CALLER chooses: measured 50 bytes -> 194, but 10 290 -> 2 087 090, and that
    column is read and rewritten on every command and every snapshot. The
    lattice has about seven keys so the real multiplier is small, which is
    exactly why it would have sat there. Tolerated on read because migration
    0014 is young and a deployment may hold rows in it.
    """
    recorded = recorded or {}
    if "by_key" in recorded or "commands" in recorded:
        return dict(recorded.get("by_key") or {}), dict(recorded.get("commands") or {})
    by_key, commands = {}, {}
    for key, command in recorded.items():
        sig = str(command.get("sig", ""))
        by_key[key] = sig
        commands[sig] = command
    return by_key, commands


def _record_commands(
    recorded: dict[str, Any], delta: dict[str, Any], version: int,
    signature: dict[str, str] | None,
) -> dict[str, Any]:
    """The commands map after a delta lands.

    Stored as `key -> signature` beside `signature -> command`, so one command
    is held ONCE however many keys it wrote (see `_commands_map`). A command no
    key still points at is dropped with the key: it vouches for nothing, and
    keeping it would grow the column with every superseded command.

    Unsigned writes REMOVE the affected keys instead of adding any. Not a hole
    either way — the adapter compares the signed delta against the state it
    accompanies, so a stale signature fails that comparison rather than
    licensing the new value. What it buys is a true reason: a deployment that
    turned signing off gets "unsigned state key 'paused'", which is what
    happened, instead of "state key 'paused' is not what was signed", which
    points the operator at a signature that is fine.
    """
    by_key, commands = _commands_map(recorded)
    for key in delta:
        if signature is None:
            by_key.pop(key, None)
        else:
            sig = signature.get("sig", "")
            by_key[key] = sig
            commands[sig] = {
                "version": version, "delta": dict(delta),
                "operator": signature.get("operator", ""),
                "timestamp": signature.get("timestamp", ""),
                "sig": sig,
            }
    live = set(by_key.values())
    return {"by_key": by_key,
            "commands": {s: c for s, c in commands.items() if s in live}}


async def _stored_coordinates(
    conn: Any,  # noqa: ANN401 - SQLAlchemy AsyncConnection
    run_id: str,
    org: str,
    lines: list[dict[str, Any]],
    default_node: str,
) -> set[tuple[str, int]]:
    """The ``(node_id, seq)`` pairs of this batch that the run ALREADY holds.

    Bounded by the batch, not by the run. Loading every coordinate of the run
    made each append cost more as the run grew — quadratic over a long-lived
    node's keepalive run. The node/seq filters are a superset of the batch (a
    cross product, not tuple-IN, which is not portable), so the result is
    intersected with the batch before it is returned.
    """
    wanted = {(str(ln.get("node_id", default_node)), int(ln["seq"])) for ln in lines}
    if not wanted:
        return set()
    rows = (await conn.execute(
        select(events.c.node_id, events.c.seq).where(
            events.c.run_id == run_id,
            events.c.org_id == org,
            events.c.node_id.in_({n for n, _ in wanted}),
            events.c.seq.in_({s for _, s in wanted}),
        )
    )).all()
    return {(r.node_id, r.seq) for r in rows} & wanted


async def _drop_examples(conn: Any, org: str) -> None:  # noqa: ANN401
    """Delete the product's examples a guest opened from its org, so a claim
    moves the guest's own work and not them (QA-468): a run the account did
    not hold came along, and the example incidents with it."""
    from axor_backend.demo import DEMO_SCENARIOS
    from axor_backend.examples import is_example_node

    example_runs = [r.run_id for r in (await conn.execute(select(runs.c.run_id).where(
        runs.c.org_id == org, runs.c.scenario.in_(DEMO_SCENARIOS)))).all()]
    for table in metadata.sorted_tables:
        if "org_id" not in table.c or table is guest_sessions:
            continue
        if "run_id" in table.c and example_runs:
            await conn.execute(table.delete().where(
                table.c.org_id == org, table.c.run_id.in_(example_runs)))
        if "node_id" in table.c:
            nodes = [n for (n,) in (await conn.execute(select(table.c.node_id).distinct().where(
                table.c.org_id == org))).all() if n and is_example_node(str(n))]
            if nodes:
                await conn.execute(table.delete().where(
                    table.c.org_id == org, table.c.node_id.in_(nodes)))


async def _reassign(conn: Any, table: Table, src: str, dst: str) -> int:  # noqa: ANN401
    """Move ``table``'s rows from org ``src`` to ``dst``; on a key the
    destination already holds, keep the destination's row and drop the source's."""
    keys: list[list[str]] = []
    pk = [c.name for c in table.primary_key.columns]
    if "org_id" in pk:
        keys.append([c for c in pk if c != "org_id"])
    for cons in table.constraints:
        if isinstance(cons, UniqueConstraint):
            cols = [c.name for c in cons.columns]
            if "org_id" in cols:
                keys.append([c for c in cols if c != "org_id"])
    for idx in table.indexes:
        if idx.unique:
            cols = [c.name for c in idx.columns]
            if "org_id" in cols:
                keys.append([c for c in cols if c != "org_id"])
    for key in keys:
        if not key:
            continue
        held = table.alias("held")
        clash = select(held.c.org_id).where(
            held.c.org_id == dst,
            *[held.c[k] == table.c[k] for k in key],
        ).exists()
        await conn.execute(table.delete().where(table.c.org_id == src, clash))
    result = await conn.execute(table.update().where(table.c.org_id == src).values(org_id=dst))
    return int(result.rowcount or 0)


TREE_QUIET_S = 600


def _age_s(ts: str, now: Any) -> float:  # noqa: ANN401 - a datetime
    try:
        return (now - datetime.fromisoformat(str(ts))).total_seconds()
    except (TypeError, ValueError):
        return 0.0


def _tree_said(status: str, updated_ts: str, doc: dict, now: Any) -> tuple[str, bool]:  # noqa: ANN401
    """(status, quiet) for a tree as stored. A running tree that has gone
    quiet with every run it planned finished did end — its last snapshot was
    lost — so it is said as its runs say; one quiet mid-way is said quiet."""
    if status not in ("running", "paused") or _age_s(updated_ts, now) <= TREE_QUIET_S:
        return status, False
    nodes = doc.get("nodes") or {}
    runs, planned = [], 0
    for node in nodes.values():
        if not isinstance(node, dict):
            continue
        planned += int(node.get("count") or 1) if str(node.get("count") or "1").isdigit() else 1
        runs += [r for r in node.get("runs") or [] if isinstance(r, dict)]
    if runs and len(runs) >= planned and not any(r.get("status") == "running" for r in runs):
        return ("done" if all(r.get("status") == "ok" for r in runs) else "failed"), False
    return status, True


def _tree_node(name: str, node: dict) -> dict[str, Any]:
    try:
        count = max(1, int(node.get("count") or 1))
    except (TypeError, ValueError):
        count = 1
    return {"node": str(name), "agent": str(node.get("agent") or ""),
            "access": str(node.get("access") or ""), "count": count,
            "runs": [{"index": r.get("index", k), "node_id": r.get("node_id") or None,
                      "status": str(r.get("status") or "")}
                     for k, r in enumerate(node.get("runs") or []) if isinstance(r, dict)]}


_TREE_ENDED = ("done", "failed", "stopped")


def _older_tree(held_status: str, held_doc: str, status: str, doc: dict) -> bool:
    """A tree snapshot that arrives after a newer one: by its ``seq`` when the
    run numbers them, and in any case a finished tree is never put back to
    running or paused by a snapshot from before it finished."""
    if held_status in _TREE_ENDED and status not in _TREE_ENDED:
        return True
    try:
        held_seq = int(json.loads(held_doc).get("seq") or 0)
        seq = int(doc.get("seq") or 0)
    except (TypeError, ValueError, AttributeError):
        return False
    return bool(seq and held_seq and seq < held_seq)


def _run_row(row: Any) -> dict[str, Any]:  # noqa: ANN401 - SQLAlchemy Row
    return {
        "run_id": row.run_id, "node_id": row.node_id, "scenario": row.scenario,
        "intervened": row.intervened, "completed": row.completed,
        "evidence": row.evidence_json, "created_ts": row.created_ts,
    }


def _subscription_row(row: Any) -> dict[str, Any]:  # noqa: ANN401 - SQLAlchemy Row
    return {
        "url": row.url,
        "triggers": [t for t in row.triggers.split(",") if t],
        "debounce_seconds": row.debounce_seconds,
        "label": row.label,
        "node_pattern": row.node_pattern,
    }
