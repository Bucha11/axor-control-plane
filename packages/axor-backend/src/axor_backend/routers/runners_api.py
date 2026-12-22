"""The team's runners: machines that belong to the team, not to a person.

An admin presses "Add a runner" (Settings → runners) and gets one install
command carrying a key minted here: `read` and `ingest`, like a CI key, and
`created_by` the team (machines_api.team_owner) instead of a person. The
machine `axor-wrap connect` sets up with it reports with that key, so its
first heartbeat makes it the team's (machines_api.heartbeat takes the owner
from the key). Removing a runner revokes its key and takes its machine off
the plane, its queued jobs cancelled.

    POST   /v1/runners            a new runner's key (shown once)
    GET    /v1/runners            the runners: their keys and machines
    DELETE /v1/runners/{key_id}   remove one

All three are an owner's or admin's (permissions.require_admin). Who may then
queue work on a runner is the workspace's `runners` permission.

Plan. The free plan has one runner (ee.license.FREE_RUNNERS): a second is
refused with 402 ``plan_required`` until the workspace pays. Paid rungs
include runners — any number, not billed per unit.

On call. A runner's jobs are headless: nobody sits at them, so what an agent
there asks — a call a rule refused, to allow once (routers/asks_api) — and its
incidents go to the runner's responders instead of a developer:

    PUT /v1/runners/machines/{machine_id}/responders   {"people": [emails]}

a list per runner machine, picked in Settings → runners from the workspace's
members; empty means the workspace's admins (those this plane has seen as an
owner or admin — it learns them as they use it, see `note_person`). A job's
agent says its job (axor-wrap's AXOR_JOB: in its profile and in each ask);
`link_node` checks the job runs on a team runner, on that runner's own key,
and remembers the node, so its pushes go to every responder. The first answer
wins (storage.answer_ask is one compare-and-set); the others see who answered.
Only a responder — or the operator's master token — sees or answers a
runner's ask (`on_call`): never an API key, which is a machine's. A person
the login service says left or became a viewer is taken off call, and an
admin made a member is no longer one of its admins (`person_changed`).
On the free plan the admins are on call: picking named responders is the
Coding plan's (402 ``plan_required``; clearing the list back to [] is not).

Secrets. A runner has a GitHub token of its own — a fine-grained one, for the
team's repositories — and the plane never sees it:

    PUT    /v1/runners/machines/{machine_id}/secrets/GH_TOKEN   {"sealed", "sealed_to"}
    DELETE /v1/runners/machines/{machine_id}/secrets/GH_TOKEN

The runner reports a public key in its heartbeat (`seal_key`: its host key,
P-256, axor-wrap's ~/.axor/host/key.json); the admin's browser seals the token
to it (axor-wrap's axor_wrap.issued: ECDH with an ephemeral key, HKDF-SHA256,
AES-256-GCM, bound to the machine id and the name) and sends only that. It is
kept in the credentials vault (vault_creds, tool `runner`, which holds no
plaintext ever — SEALED_ONLY), scoped to that machine. When the runner claims
a job, the claim's answer carries it (`secrets`), still sealed: the runner
opens it in memory and its job's agents get it as GH_TOKEN for that job only.
Setting it again replaces it; removing the runner deletes it. Listed as set,
when and by whom — never the value, which the plane cannot read anyway.
The key is pinned at the runner's first heartbeat; another one reported later
waits (pending) for an owner or admin to compare its fingerprint with what the
runner prints and accept or reject it:

    POST /v1/runners/machines/{machine_id}/seal-key/accept | reject   {"key"}

A job's agents report with a key of their own (`job_key` in the claim's
answer, `mint_job_key`): ingest only, that job's nodes only, revoked as the
job ends — never the runner's key, which claims jobs and takes its secrets.
"""
from __future__ import annotations

import base64
import binascii
import re
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import audit, permissions
from axor_backend import auth as auth_mod
from axor_backend.auth import hash_secret
from axor_backend.clock import now
from axor_backend.deps import PrincipalDep, StoreDep
from axor_backend.routers.keys import _audit as key_audit
from axor_backend.routers.machines_api import ONLINE_SECONDS, is_team, team_owner

router = APIRouter(prefix="/v1/runners", tags=["runners"])

# what a runner's agents need: report, and read what a connected agent reads
RUNNER_SCOPES = ["read", "ingest"]
LABEL = "team runner"

# settings: each runner machine's responders; the job nodes of the runners
# (node → job, machine, who queued it), newest last; the admins seen
RESPONDERS = "runner-responders"
# people the login service said left the workspace or became viewers (email →
# when): never put on call where the plane cannot ask it who is in
GONE = "runner-people-gone"
NODES = "runner-nodes"
ADMINS = "workspace-admins"
MAX_NODES = 500
MAX_RESPONDERS = 50
# the devices of the people who chat with the runners: {device id: {"user",
# "email", "role", "pub", "label", "ts"}}. Who may is the workspace's `runners`
# permission, asked each time (docs/remote-sessions-e2e-v0.1.md §3.3)
CHAT_DEVICES = "runner-chat-devices"
MAX_DEVICES_EACH = 10
_DEVICE = re.compile(r"^d-[0-9a-f]{16}$")
_PUB = re.compile(r"^[A-Za-z0-9_-]{87}$")
_JOB = re.compile(r"^job-[0-9a-f]{1,32}$")
# a runner job's session is the runner's, never a person's: its profile's
# developer is this and the machine (`runner_developer`) — a ":" no developer
# id a machine reports can hold (plane.post_profile), so no binding of a
# laptop's id (storage.bind_developer) ever names a person for it
RUNNER_DEV = "runner:"
# who closed the asks of a removed runner's jobs (storage.close_asks_of)
REMOVED_BY = "the runner's removal"
# a runner's secrets: by the variable its jobs get; kept in the vault as tool
# `runner`, endpoint `<machine id>/<name>`; each runner machine's sealing key
SECRET_NAMES = ("GH_TOKEN",)
VAULT_TOOL = "runner"
SEAL_KEYS = "runner-seal-keys"
# a key a runner reported after its first, waiting for an admin (note_seal_key)
PENDING_SEAL_KEYS = "runner-seal-keys-pending"
# a sealed value: ephemeral P-256 point (65) | nonce (12) | ciphertext and tag (16+)
_SEALED_MIN, _SEALED_MAX = 65 + 12 + 16 + 1, 4096


def _endpoint(machine_id: str, name: str) -> str:
    return f"{machine_id}/{name}"


def seal_key(value: Any) -> str | None:  # noqa: ANN401 - heartbeat JSON
    """A heartbeat's `seal_key` when it is a P-256 public key (an uncompressed
    point, base64url); None otherwise."""
    if not isinstance(value, str) or not 80 <= len(value) <= 100:
        return None
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        from cryptography.hazmat.primitives.asymmetric import ec

        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except (ValueError, binascii.Error):
        return None
    return value if len(raw) == 65 else None


def fingerprint(key: str | None) -> str | None:
    """A seal key as people compare it: SHA-256 of the raw public point (65
    bytes, uncompressed), its first 10 bytes in hex, groups of four —
    "3f2a 9c01 …". What `axor-wrap` prints on the runner for the same key."""
    if not key:
        return None
    import hashlib

    raw = base64.urlsafe_b64decode(key + "=" * (-len(key) % 4))
    digest = hashlib.sha256(raw).hexdigest()[:20]
    return " ".join(digest[i:i + 4] for i in range(0, len(digest), 4))


async def note_seal_key(store: Any, request: Request, machine_id: str,  # noqa: ANN401
                        value: Any) -> None:  # noqa: ANN401
    """A team runner's sealing key, as its heartbeat says it. Pinned at the
    first one: a later heartbeat naming another key does not move it — the
    runner's key could be anyone's who holds the runner's API key — but is kept
    as pending, for an owner or admin to accept or reject (Settings → runners,
    comparing the fingerprint with what the runner prints). Until then its
    token stays sealed to the key it had."""
    key = seal_key(value)
    if not key:
        return
    held = await _dict(store, SEAL_KEYS)
    if held.get(machine_id) == key:
        return
    if machine_id not in held:
        def pin(v: Any) -> dict:  # noqa: ANN401
            v = v if isinstance(v, dict) else {}
            return v if machine_id in v else {**v, machine_id: key}
        if (await store.mutate_setting(SEAL_KEYS, pin)).get(machine_id) == key:
            await audit.record(store, request, "runner_seal_key_pinned", machine_id,
                               fingerprint=fingerprint(key))
        return
    if (await _dict(store, PENDING_SEAL_KEYS)).get(machine_id, {}).get("key") == key:
        return

    def pend(v: Any) -> dict:  # noqa: ANN401
        v = v if isinstance(v, dict) else {}
        return {**v, machine_id: {"key": key, "ts": now()}}
    await store.mutate_setting(PENDING_SEAL_KEYS, pend)
    await audit.record(store, request, "runner_seal_key_reported", machine_id,
                       fingerprint=fingerprint(key), current=fingerprint(held[machine_id]))


def _paid(request: Request) -> bool:
    """Whether the workspace is on a paid rung (Coding and up)."""
    from axor_backend.ee.entitlements import workspace_tier
    from axor_backend.licensing import active_license
    from axor_backend.tenancy import current_org_id

    return workspace_tier(active_license(request.app.state, current_org_id())) != "community"


def _plan_required(detail: str) -> HTTPException:
    return HTTPException(402, {"error": "plan_required", "plan": "coding", "detail": detail})


@router.post("", status_code=201)
async def add_runner(request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    from axor_backend.ee.license import FREE_RUNNERS

    permissions.require_admin(principal)
    if not _paid(request) and len(
            await store.list_api_keys(created_by=team_owner())) >= FREE_RUNNERS:
        raise _plan_required(
            f"the free plan has {FREE_RUNNERS} runner — more runners are on the Coding "
            "plan ($25 per developer), runners included, any number; see Pricing")
    key_id, secret = auth_mod.generate_key()
    await store.create_api_key(key_id, hash_secret(secret), RUNNER_SCOPES, LABEL, now(),
                               created_by=team_owner())
    await key_audit(store, "mint", request, key_id=key_id, scopes=RUNNER_SCOPES,
                    node_id=None, label=LABEL, runner=True)
    await audit.record(store, request, "runner_added", key_id)
    return {"key_id": key_id, "secret": secret}


@router.put("/device")
async def chat_device(body: dict, request: Request, store: StoreDep,
                      principal: PrincipalDep) -> dict:
    """This browser chats with the runners: its public key, for each of them
    to seal its sessions to. Whoever may use the runners, a person."""
    from axor_backend.routers.machines_api import may_use_runners
    from axor_backend.routers.remote_api import tell_runners

    if principal is None or principal.kind != "user" or not principal.user_id \
            or not principal.email:
        raise HTTPException(403, "a signed-in person's device chats with a runner")
    if not await may_use_runners(request):
        raise HTTPException(403, "you may not use the team's runners — an admin lets you "
                                 "(workspace → who may)")
    device, pub, label = body.get("id"), body.get("pub"), body.get("label")
    if not isinstance(device, str) or not _DEVICE.match(device):
        raise HTTPException(400, "id is a device id like d-<16 hex>")
    if not isinstance(pub, str) or not _PUB.match(pub):
        raise HTTPException(400, "pub is the device's public key, base64url")
    entry = {"user": principal.user_id, "email": principal.email.lower(),
             "role": principal.role, "pub": pub,
             "label": (label if isinstance(label, str) else "")[:60] or "a browser", "ts": now()}

    def keep(v: Any) -> dict:  # noqa: ANN401
        held = dict(v) if isinstance(v, dict) else {}
        if device in held and held[device]["user"] != entry["user"]:
            return held                 # someone else's id: never taken over
        held[device] = entry
        mine = sorted((d for d in held if held[d]["user"] == entry["user"]),
                      key=lambda d: held[d]["ts"])
        for old in mine[:-MAX_DEVICES_EACH]:
            del held[old]
        return held
    if (await store.mutate_setting(CHAT_DEVICES, keep))[device]["user"] != entry["user"]:
        raise HTTPException(409, "this device id is someone else's")
    await audit.record(store, request, "runner_device", device)
    await tell_runners(request)
    return {"ok": True}


async def chat_devices(store: Any) -> dict[str, dict[str, Any]]:  # noqa: ANN401
    """The devices whose people may use the runners, as the permission stands."""
    grants = await permissions.held(store)
    return {k: d for k, d in (await _dict(store, CHAT_DEVICES)).items()
            if permissions.allows(grants, SimpleNamespace(
                kind="user", email=d["email"], role=d["role"]), "runners")}


async def forget_chat_devices(store: Any, user_id: str) -> None:  # noqa: ANN401
    """Someone left the workspace, or only watches now."""
    def without(v: Any) -> dict:  # noqa: ANN401
        return {k: d for k, d in (v if isinstance(v, dict) else {}).items()
                if d["user"] != user_id}
    await store.mutate_setting(CHAT_DEVICES, without)


async def chatters(store: Any, machine: dict[str, Any] | None) -> list[str]:  # noqa: ANN401
    """The user ids of those who chat with a runner."""
    if machine is None or not is_team(machine["owner"]):
        return []
    return sorted({d["user"] for d in (await chat_devices(store)).values()})


@router.get("")
async def list_runners(request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    await note_person(store, principal)
    cutoff = (datetime.now(UTC) - timedelta(seconds=ONLINE_SECONDS)).isoformat()
    machines = await store.list_machines()
    held = await _dict(store, RESPONDERS)
    seal_keys = await _dict(store, SEAL_KEYS)
    pending = await _dict(store, PENDING_SEAL_KEYS)
    secrets = await _vault(store).held(VAULT_TOOL)
    from axor_backend.routers.github_api import github_repo, hooks_by_machine

    github = await hooks_by_machine(request, store)

    def waiting(machine_id: str) -> dict | None:
        """A key the runner reported after its first: for an admin to accept."""
        p = pending.get(machine_id)
        if not isinstance(p, dict) or p.get("key") in (None, seal_keys.get(machine_id)):
            return None
        return {"key": p["key"], "fingerprint": fingerprint(p["key"]), "ts": p.get("ts")}

    def said(machine_id: str) -> dict:
        """Which secrets a runner has: when set and by whom, and whether it
        was sealed to a key the runner no longer has — never the value."""
        out = {}
        for name in SECRET_NAMES:
            e = secrets.get(_endpoint(machine_id, name))
            if e and not e["revoked"]:
                out[name] = {"ts": e.get("ts"), "by": e.get("by"),
                             "stale": e.get("sealed_to") != seal_keys.get(machine_id)}
        return out

    return {"runners": [
        {"key_id": k["key_id"], "created_ts": k["created_ts"],
         "machines": [{"machine_id": m["machine_id"], "host": m["host"],
                       "platform": m["platform"], "last_seen": m["last_seen"],
                       "online": m["last_seen"] >= cutoff,
                       "responders": held.get(m["machine_id"]) or [],
                       "seal_key": seal_keys.get(m["machine_id"]),
                       "seal_key_fingerprint": fingerprint(seal_keys.get(m["machine_id"])),
                       "pending_seal_key": waiting(m["machine_id"]),
                       "secrets": said(m["machine_id"]),
                       # the repositories it reports that have a GitHub remote —
                       # what "Connect a repository" offers — and those connected
                       "repos": [{"path": r["path"], "repo": github_repo(r["label"])}
                                 for r in m.get("repos") or [] if github_repo(r["label"])],
                       "github": github.get(m["machine_id"], [])}
                      for m in machines if m["key_id"] == k["key_id"]]}
        for k in sorted(await store.list_api_keys(created_by=team_owner()),
                        key=lambda k: k["created_ts"])
    ],
        # who is on call where a runner names nobody
        "admins": await _admins(store)}


@router.put("/machines/{machine_id}/responders")
async def set_responders(machine_id: str, body: dict, request: Request, store: StoreDep,
                         principal: PrincipalDep) -> dict:
    """Who is on call for a runner: ``{"people": [emails]}``; [] — its admins."""
    permissions.require_admin(principal)
    machine = await store.get_machine(machine_id)
    if machine is None or not is_team(machine["owner"]):
        raise HTTPException(404, "no runner machine with that id")
    people = body.get("people")
    if not isinstance(people, list) or len(people) > MAX_RESPONDERS or not all(
            isinstance(p, str) and "@" in p and len(p) <= 254 for p in people):
        raise HTTPException(400, f"people is a list of at most {MAX_RESPONDERS} emails")
    chosen = sorted({p.strip().lower() for p in people})
    await _members_only(request, chosen)
    if chosen and not _paid(request):
        raise _plan_required("on the free plan the workspace's admins are on call for its "
                             "runner — picking who is on call is on the Coding plan "
                             "($25 per developer); see Pricing")
    def put(v: Any) -> dict:  # noqa: ANN401
        return {**(v if isinstance(v, dict) else {}), machine_id: chosen}
    await store.mutate_setting(RESPONDERS, put)
    await audit.record(store, request, "runner_responders", machine["host"] or machine_id,
                       people=chosen)
    return {"machine_id": machine_id, "responders": chosen}


async def _members(request: Request) -> dict[str, str] | None:
    """The workspace's people by email → role, from the login service, asked
    with the caller's own sign-in; None where there is none to ask (no
    identity service, or the operator's token). Overridable in tests."""
    p = getattr(request.state, "principal", None)
    base = request.app.state.config.identity_url
    auth = request.headers.get("authorization", "")
    if not base or p is None or p.kind != "user" or not p.org or not auth:
        return None
    from urllib.parse import quote

    import httpx

    url = f"{base.rstrip('/')}/v1/orgs/{quote(p.org, safe='')}/members"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get(url, headers={"authorization": auth})
        r.raise_for_status()
        return {str(m["email"]).lower(): str(m["role"]) for m in r.json()["members"]}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(503, "could not ask the login service who is in the workspace "
                                 "— try again") from exc


async def _members_only(request: Request, people: list[str]) -> None:
    """Every one a current member who can answer — not a viewer, not someone
    taken off the workspace. Checked with the login service where there is one;
    without one, against those it told this plane left or became viewers."""
    fetch = getattr(request.app.state, "runner_members", None) or _members
    members = await fetch(request)
    if members is not None:
        bad = [e for e in people if members.get(e) in (None, "viewer")]
    else:
        gone = await _dict(request.app.state.store, GONE)
        bad = [e for e in people if e in gone]
    if bad:
        raise HTTPException(400, f"not a member who can answer (a viewer, or not in this "
                                 f"workspace): {', '.join(bad)}")


async def _runner_machine(store: Any, machine_id: str) -> dict:  # noqa: ANN401
    machine = await store.get_machine(machine_id)
    if machine is None or not is_team(machine["owner"]):
        raise HTTPException(404, "no runner machine with that id")
    return machine


def _secret_name(name: str) -> str:
    if name not in SECRET_NAMES:
        raise HTTPException(404, f"a runner's secrets are {', '.join(SECRET_NAMES)}")
    return name


def _vault(store: Any) -> Any:  # noqa: ANN401
    from axor_backend.vault_creds import ToolCredentialVault

    return ToolCredentialVault(store)


@router.put("/machines/{machine_id}/secrets/{name}")
async def set_secret(machine_id: str, name: str, body: dict, request: Request,
                     store: StoreDep, principal: PrincipalDep) -> dict:
    """Set or replace a runner's secret: ``{"sealed": <base64>, "sealed_to":
    <the runner's seal_key it was sealed to>}``. Only ever sealed — a field
    carrying the plain value is refused, so it is never sent here at all."""
    from axor_backend.vault_creds import EnrollmentInvalid

    permissions.require_admin(principal)
    name = _secret_name(name)
    machine = await _runner_machine(store, machine_id)
    if set(body) - {"sealed", "sealed_to"}:
        raise HTTPException(400, "only `sealed` and `sealed_to`: the plane never takes the value")
    current = (await _dict(store, SEAL_KEYS)).get(machine_id)
    if not current:
        raise HTTPException(409, "this runner has not reported a key to seal to — update "
                                 "axor-wrap on it and let it connect")
    if body.get("sealed_to") != current:
        raise HTTPException(409, "the runner's key changed — reload and set it again")
    sealed = body.get("sealed")
    try:
        raw = base64.b64decode(sealed, validate=True) if isinstance(sealed, str) else b""
    except (binascii.Error, ValueError):
        raw = b""
    if not _SEALED_MIN <= len(raw) <= _SEALED_MAX or raw[0] != 4:
        raise HTTPException(400, "`sealed` is the value sealed to the runner's key, in base64")
    vault = _vault(store)
    replaced = _endpoint(machine_id, name) in await vault.held(VAULT_TOOL)
    ts, by = now(), audit.actor(request)["who"]
    try:
        await vault.enroll(VAULT_TOOL, _endpoint(machine_id, name), "", [machine_id],
                           sealed_secret=sealed, meta={"ts": ts, "by": by, "sealed_to": current})
    except EnrollmentInvalid as exc:
        raise HTTPException(400, exc.reason) from exc
    await audit.record(store, request, "runner_secret_set", machine["host"] or machine_id,
                       name=name, **({"replaced": True} if replaced else {}))
    return {"machine_id": machine_id, "name": name, "ts": ts, "by": by, "stale": False}


@router.delete("/machines/{machine_id}/secrets/{name}")
async def remove_secret(machine_id: str, name: str, request: Request, store: StoreDep,
                        principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    name = _secret_name(name)
    machine = await _runner_machine(store, machine_id)
    if not await _vault(store).remove(VAULT_TOOL, _endpoint(machine_id, name)):
        raise HTTPException(404, f"this runner has no {name}")
    await audit.record(store, request, "runner_secret_removed", machine["host"] or machine_id,
                       name=name)
    return {"machine_id": machine_id, "name": name, "removed": True}


@router.post("/machines/{machine_id}/seal-key/{decision}")
async def decide_seal_key(machine_id: str, decision: str, body: dict, request: Request,
                          store: StoreDep, principal: PrincipalDep) -> dict:
    """An admin's word on a new key a runner reported (note_seal_key):
    ``accept`` — its secrets are sealed to it from now on (the ones held are
    sealed to the old key: set them again); ``reject`` — it is dropped and the
    runner keeps the key it had. ``{"key": <the pending key>}``, so what is
    accepted is what the admin compared."""
    permissions.require_admin(principal)
    if decision not in ("accept", "reject"):
        raise HTTPException(404, "accept or reject")
    machine = await _runner_machine(store, machine_id)
    pending = (await _dict(store, PENDING_SEAL_KEYS)).get(machine_id)
    key = pending.get("key") if isinstance(pending, dict) else None
    if not key or body.get("key") != key:
        raise HTTPException(409, "this runner has no such new key waiting — reload")
    old = (await _dict(store, SEAL_KEYS)).get(machine_id)

    def drop(v: Any) -> dict:  # noqa: ANN401
        return {m: k for m, k in (v if isinstance(v, dict) else {}).items() if m != machine_id}
    if decision == "accept":
        def take(v: Any) -> dict:  # noqa: ANN401
            return {**(v if isinstance(v, dict) else {}), machine_id: key}
        await store.mutate_setting(SEAL_KEYS, take)
    await store.mutate_setting(PENDING_SEAL_KEYS, drop)
    await audit.record(store, request, f"runner_seal_key_{decision}ed",
                       machine["host"] or machine_id, fingerprint=fingerprint(key),
                       **({"was": fingerprint(old)} if decision == "accept" else {}))
    current = key if decision == "accept" else (await _dict(store, SEAL_KEYS)).get(machine_id)
    return {"machine_id": machine_id, "seal_key": current,
            "seal_key_fingerprint": fingerprint(current)}


async def issue_secrets(store: Any, request: Request, machine: dict, job_id: str) -> dict:  # noqa: ANN401
    """What a runner's job is issued as it claims it: its secrets, still
    sealed to it, by name. Scoped in the vault to that machine; a revoked one
    is not issued. On the audit trail by name — never a value."""
    from axor_backend.vault_creds import DispenseDenied

    vault = _vault(store)
    out: dict[str, str] = {}
    for name in SECRET_NAMES:
        try:
            got = await vault.dispense(machine["machine_id"], VAULT_TOOL,
                                       _endpoint(machine["machine_id"], name))
        except DispenseDenied:
            continue
        if got.get("sealed_secret"):
            out[name] = got["sealed_secret"]
    if out:
        await audit.record(store, request, "runner_secret_issued",
                           machine["host"] or machine["machine_id"], job=job_id,
                           names=sorted(out))
    return out


@router.delete("/{key_id}")
async def remove_runner(key_id: str, request: Request, store: StoreDep,
                        principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    if not await store.delete_api_key(key_id, created_by=team_owner()):
        raise HTTPException(404, "no runner with that key")
    await key_audit(store, "revoke", request, key_id=key_id, runner=True)
    return {"revoked": key_id, "machines": await runner_gone(store, request, key_id),
            # the plane held only a sealed copy, now deleted: the token itself
            # lives on at GitHub until it is revoked there
            "github_token": "removing a runner deletes only the plane's sealed copy of its "
                            "GitHub token — revoke the token itself at GitHub (Settings → "
                            "Developer settings → Personal access tokens)"}


async def runner_gone(store: Any, request: Request, key_id: str) -> list[str]:  # noqa: ANN401
    """A runner's key was revoked — here or by DELETE /v1/keys/{key}: its
    machine taken off the plane, its queued jobs cancelled, a running one
    ended as cancelled at once (it cannot report any more), the open asks of
    its jobs' agents closed. The machine ids dropped."""
    dropped = await store.drop_machines_of_key(key_id, now())
    from axor_backend.routers.remote_api import forget_machines

    forget_machines(request, sorted({d["user"] for d in
                                     (await _dict(store, CHAT_DEVICES)).values()}), dropped)
    # its secrets go with it (its provider accounts' keys too), and the key
    # they were sealed to
    from axor_backend.routers import provider_accounts_api as prov

    vault = _vault(store)
    held = await _dict(store, prov.ACCOUNTS)
    for machine_id in dropped:
        for name in SECRET_NAMES:
            await vault.remove(VAULT_TOOL, _endpoint(machine_id, name))
        for account_id in list(held.get(machine_id) or {}):
            await prov.drop(store, machine_id, account_id)
    # and the key they were sealed to, any key waiting, who was on call for
    # it and which job nodes were its (the keys minted for its jobs went with
    # its machines: storage.drop_machines_of_key)
    # and its GitHub repositories' connections (routers/github_api)
    if dropped:
        await store.remove_github_hooks(machine_ids=dropped)
        gone = set(dropped)
        # what its jobs' agents asked waits for nobody now: closed, so no
        # responder allows a call on a runner that is no longer there
        nodes = [n for n, link in (await _dict(store, NODES)).items()
                 if isinstance(link, dict) and link.get("machine_id") in gone]
        await store.close_asks_of(nodes, REMOVED_BY, now())

        def without(v: Any) -> dict:  # noqa: ANN401
            return {m: k for m, k in (v if isinstance(v, dict) else {}).items() if m not in gone}

        def unlinked(v: Any) -> dict:  # noqa: ANN401
            return {n: link for n, link in (v if isinstance(v, dict) else {}).items()
                    if not (isinstance(link, dict) and link.get("machine_id") in gone)}
        for key in (SEAL_KEYS, PENDING_SEAL_KEYS, RESPONDERS):
            if gone & set(await _dict(store, key)):
                await store.mutate_setting(key, without)
        await store.mutate_setting(NODES, unlinked)
    await audit.record(store, request, "runner_removed", key_id, machines=dropped)
    return dropped


# ── on call ──────────────────────────────────────────────────────────────────

async def _dict(store: Any, key: str) -> dict:  # noqa: ANN401
    held = await store.get_setting(key)
    return held if isinstance(held, dict) else {}


async def _admins(store: Any) -> list[str]:  # noqa: ANN401
    held = await store.get_setting(ADMINS)
    return sorted(held) if isinstance(held, list) else []


async def note_person(store: Any, principal: Any) -> None:  # noqa: ANN401
    """Learn who the workspace's admins are as they use the plane (identity
    keeps the people; a signed-in person's token says their role): the
    responders of a runner that names none."""
    if getattr(principal, "kind", None) != "user" or not getattr(principal, "email", None):
        return
    email = str(principal.email).lower()
    admin = principal.role in ("owner", "admin")
    if admin != (email in await _admins(store)):
        await _set_admin(store, email, admin)


async def _set_admin(store: Any, email: str, admin: bool) -> None:  # noqa: ANN401
    def put(v: Any) -> list[str]:  # noqa: ANN401
        held = {str(x) for x in v} if isinstance(v, list) else set()
        return sorted(held | {email} if admin else held - {email})
    await store.mutate_setting(ADMINS, put)


async def person_changed(store: Any, email: str, role: str | None) -> None:  # noqa: ANN401
    """The login service said a person's role changed (``role``) or that they
    left the workspace (None) — audit_api.from_identity. An admin no more is
    no longer on call where a runner names nobody; someone who left or became
    a viewer is taken off every runner's call, and not put back on it."""
    email = email.strip().lower()
    if "@" not in email:
        return
    if (role in ("owner", "admin")) != (email in await _admins(store)):
        await _set_admin(store, email, role in ("owner", "admin"))
    if role in ("owner", "admin", "member"):
        if email in await _dict(store, GONE):
            await store.mutate_setting(GONE, lambda v: {
                k: t for k, t in (v if isinstance(v, dict) else {}).items() if k != email})
        return
    await store.mutate_setting(GONE, lambda v: {
        **(v if isinstance(v, dict) else {}), email: now()})
    if any(email in (p or []) for p in (await _dict(store, RESPONDERS)).values()):
        await store.mutate_setting(RESPONDERS, lambda v: {
            m: [p for p in (people or []) if p != email]
            for m, people in (v if isinstance(v, dict) else {}).items()})


def named_allowed(state: Any) -> bool:  # noqa: ANN401
    """Whether the runners' named responders count: on a paid rung. On
    Community the admins are on call whatever list was named before — kept as
    it is, so it comes back after an upgrade. No app state at hand: they count."""
    if state is None:
        return True
    from axor_backend.ee.entitlements import workspace_tier
    from axor_backend.licensing import active_license
    from axor_backend.tenancy import current_org_id

    return workspace_tier(active_license(state, current_org_id())) != "community"


async def responders(store: Any, machine_id: str, *, named: bool = True) -> list[str]:  # noqa: ANN401
    """Who is on call for a runner machine: its list, or the admins (the
    admins alone where named responders do not count: `named_allowed`)."""
    held = (await _dict(store, RESPONDERS)).get(machine_id) if named else None
    return held or await _admins(store)


async def link_node(request: Request, node_id: str, job_id: Any) -> dict | None:  # noqa: ANN401
    """A node said it runs for ``job_id``: remembered as a runner's when that
    job runs on a team runner and the caller is that runner (its own key).
    The link, or None — a laptop's job, or one that is not the caller's."""
    store = request.app.state.store
    if not isinstance(job_id, str) or not _JOB.match(job_id):
        return await runner_of(store, node_id, request.app.state)
    job = await store.get_machine_job(job_id)
    machine = await store.get_machine(job["machine_id"]) if job else None
    if job is None or machine is None or not is_team(machine["owner"]):
        return None
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind != "master" and (
            # the runner's own key, or the key minted for exactly this job
            p.job_id != job_id if p.job_id is not None else p.key_id != machine["key_id"]):
        return None
    link = {"job": job_id, "machine_id": machine["machine_id"], "host": machine["host"],
            "asked_for": job["created_by"]}
    held = (await _dict(store, NODES)).get(node_id)
    if isinstance(held, dict) and held.get("job") not in (None, job_id) \
            and p is not None and p.job_id is not None:
        # a node is one job's: another job's key does not take it over
        return None
    if held != link:
        def put(v: Any) -> dict:  # noqa: ANN401
            nodes = dict(v) if isinstance(v, dict) else {}
            nodes.pop(node_id, None)
            nodes[node_id] = link
            return dict(list(nodes.items())[-MAX_NODES:])
        await store.mutate_setting(NODES, put)
    # a production agent's handoff being fixed by this job: its bundle
    from axor_backend import handoffs

    await handoffs.on_linked(request, node_id, job)
    return {**link, "responders": await responders(
        store, link["machine_id"], named=named_allowed(request.app.state))}


async def runner_of(store: Any, node_id: str, state: Any = None) -> dict | None:  # noqa: ANN401
    """The runner job a node runs for — with its responders — or None.
    ``state`` (the app's): whether its named responders count (`named_allowed`)."""
    link = (await _dict(store, NODES)).get(node_id)
    if not isinstance(link, dict):
        # a runner's session whose link went with its runner: still not anyone's
        machine = _marked((await store.node_kinds()).get(node_id))
        if machine is None:
            return None
        link = {"job": None, "machine_id": machine, "host": "", "asked_for": ""}
    return {**link, "responders": await responders(store, link["machine_id"],
                                                   named=named_allowed(state))}


async def runner_nodes(store: Any, state: Any = None) -> dict[str, dict]:  # noqa: ANN401
    """Every runner job node, with its responders (the Inbox's filter)."""
    held = await _dict(store, RESPONDERS) if named_allowed(state) else {}
    admins = await _admins(store)
    return {node: {**link, "responders": held.get(link["machine_id"]) or admins}
            for node, link in (await _dict(store, NODES)).items() if isinstance(link, dict)}


def runner_developer(machine_id: str) -> str:
    """The developer a runner job's session is profiled as (`RUNNER_DEV`)."""
    return f"{RUNNER_DEV}{machine_id}"[:64]


def _marked(profile: Any) -> str | None:  # noqa: ANN401
    """The runner machine a session's profile says it ran on, or None."""
    dev = str((profile or {}).get("developer") or "") if isinstance(profile, dict) else ""
    return dev[len(RUNNER_DEV):] if dev.startswith(RUNNER_DEV) else None


async def runner_links(store: Any, state: Any = None,  # noqa: ANN401
                       profiles: dict | None = None) -> dict[str, dict]:
    """Every node a team runner's job ran, with who is on call for it: the
    job links (`runner_nodes`) and — a link dropped with its runner, or past
    MAX_NODES — every session profiled as a runner's (`runner_developer`):
    on call for those are the machine's responders, else the admins."""
    links = await runner_nodes(store, state)
    if profiles is None:
        profiles = await store.node_kinds()
    marked = {n: m for n, p in profiles.items() if n not in links and (m := _marked(p))}
    if marked:
        held = await _dict(store, RESPONDERS) if named_allowed(state) else {}
        admins = await _admins(store)
        for node, machine in marked.items():
            links[node] = {"job": None, "machine_id": machine, "host": "", "asked_for": "",
                           "responders": held.get(machine) or admins}
    return links


async def not_on_call(store: Any, principal: Any, state: Any = None,  # noqa: ANN401
                      profiles: dict | None = None) -> set[str]:
    """The runner nodes this caller is not on call for: what the Inbox, the
    Incidents feed and Agents leave out for them (a runner's refusals name
    its job's commands and task)."""
    if principal is None or getattr(principal, "kind", None) == auth_mod.MASTER:
        return set()
    return off_call_of(principal, await runner_links(store, state, profiles))


def off_call_of(principal: Any, links: dict[str, dict]) -> set[str]:  # noqa: ANN401
    """Of these runner links (`runner_links`), the nodes not this caller's."""
    return {node for node, link in links.items() if not on_call(principal, link)}


def on_call(principal: Any, link: dict) -> bool:  # noqa: ANN401
    """Whether this caller sees and answers for a runner's node: a responder,
    the operator (master token) or an open plane — never an API key. A key is
    a machine's (every member's laptop key carries operate), not a person on
    call, as with may_use_runners."""
    kind = getattr(principal, "kind", None)
    if principal is None or kind == auth_mod.MASTER:
        return True
    if kind != "user":
        return False
    return str(principal.email or "").lower() in link["responders"]


# ── who reads a runner's job ────────────────────────────────────────────────
#
# A runner job's session — its steps, tool calls and output, its replay, its
# tree — is the team's work, not every reader's: whoever may use the runners
# (they queue, continue and cancel its jobs), the person who queued it, its
# on-call and the operator see it; a viewer or a member the workspace took the
# runners from does not, nor does any key but the runner's own and the job's.
# One gate on every read naming a node, run or tree (`runner_read_gate`), and
# the lists leave the same nodes out (`hidden_runner_nodes`).

DENIED_READ = {"code": "runner_job",
               "message": "This is a team runner's job: it is shown to whoever may use "
                          "the runners, the person who queued it and its on-call."}


async def _link_of(store: Any, node_id: str) -> dict | None:  # noqa: ANN401
    """The runner job one node runs for (no responders yet), or None."""
    link = (await _dict(store, NODES)).get(node_id)
    if isinstance(link, dict):
        return link
    dev = await store.profile_developer(node_id)
    if dev.startswith(RUNNER_DEV):
        return {"job": None, "machine_id": dev[len(RUNNER_DEV):], "host": "", "asked_for": ""}
    return None


async def _sees(request: Request, link: dict, *, may_use: bool | None = None) -> bool:
    """Whether this caller reads this runner node (see above)."""
    from axor_backend.routers.machines_api import may_use_runners

    store = request.app.state.store
    p = getattr(request.state, "principal", None)
    if p is None or p.kind == auth_mod.MASTER:
        return True
    if p.kind == "user":
        if may_use if may_use is not None else await may_use_runners(request):
            return True
        mine = {str(p.user_id or ""), str(p.email or "").lower()} - {""}
        if str(link.get("asked_for") or "") in mine | {m.lower() for m in mine}:
            return True
        if "responders" not in link:
            link = {**link, "responders": await responders(
                store, link["machine_id"], named=named_allowed(request.app.state))}
        return on_call(p, link)
    # a key: the job's own, or the runner machine's
    if getattr(p, "job_id", None) is not None:
        return bool(link.get("job")) and p.job_id == link["job"]
    machine = await store.get_machine(link["machine_id"])
    return machine is not None and machine.get("key_id") == p.key_id


async def hidden_runner_nodes(request: Request, profiles: dict | None = None) -> set[str]:
    """The runner nodes this caller does not read — what the lists leave out."""
    from axor_backend.routers.machines_api import may_use_runners

    p = getattr(request.state, "principal", None)
    if p is None or p.kind == auth_mod.MASTER:
        return set()
    may_use = p.kind == "user" and await may_use_runners(request)
    if may_use:
        return set()
    links = await runner_links(request.app.state.store, request.app.state, profiles)
    return {node for node, link in links.items()
            if not await _sees(request, link, may_use=False)}


async def hidden_runner_trees(request: Request, nodes: set[str] | None = None) -> set[str]:
    """The tree runs of runner jobs this caller does not read."""
    store = request.app.state.store
    if nodes is None:
        nodes = await hidden_runner_nodes(request)
    if not nodes:
        return set()
    links = await _dict(store, NODES)
    trees: set[str] = set()
    for job_id in {links[n].get("job") for n in nodes if isinstance(links.get(n), dict)} - {None}:
        job = await store.get_machine_job(job_id)
        tree = ((job or {}).get("progress") or {}).get("tree_run")
        if tree:
            trees.add(str(tree))
    return trees


async def runner_read_gate(request: Request) -> None:
    """Every read naming a node, a run or a tree run: a runner job's only for
    those who read it (above) — 403 `runner_job` for anyone else."""
    if request.method not in ("GET", "HEAD"):
        return
    params = request.path_params
    node = params.get("node_id") or params.get("node")
    run_id, tree = params.get("run_id"), params.get("tree_run")
    if not (node or run_id or tree):
        return
    p = getattr(request.state, "principal", None)
    if p is None or p.kind == auth_mod.MASTER:
        return
    store = request.app.state.store
    if tree and not node and not run_id:
        if tree in await hidden_runner_trees(request):
            raise HTTPException(403, DENIED_READ)
        return
    if not node:
        run = await store.get_run(str(run_id))
        node = (run or {}).get("node_id")
    if not node:
        return
    link = await _link_of(store, str(node))
    if link is not None and not await _sees(request, link):
        raise HTTPException(403, DENIED_READ)


# ── a job's own key ──────────────────────────────────────────────────────────
#
# A runner's job runs agents with permissions bypassed: whatever the runner's
# own key can do, the job could. So the job's agents get a key of their own,
# minted as the runner claims it (machines_api.claim, `job_key`): ingest only,
# its `created_by` the job (auth.JOB_KEY_PREFIX), revoked the moment the job
# ends, is cancelled or lost, or its runner is removed. It reports — telemetry,
# profile, asks, notes, its tree's snapshot — for the nodes of that job; it
# claims no job, sends no heartbeat (nor a key to seal to), takes no secret,
# reads or reports on no job.

# what a job's key never reaches, whatever its scope says
JOB_KEY_REFUSED = ("/v1/machines", "/v1/machine-jobs", "/v1/machine-accounts", "/v1/runners",
                   "/v1/keys", "/v1/vault/", "/v1/remote/", "/v1/identities", "/v1/operators",
                   "/v1/permissions", "/v1/pair", "/v1/auth/claim-guest", "/v1/handoffs",
                   "/v1/swarms", "/v1/programs")
# routes that name the node they speak for, right after the prefix
_NODE_ROUTES = ("/v1/plane/", "/v1/coding/notes/", "/v1/coding/peers/", "/v1/coding/say/")


async def mint_job_key(store: Any, request: Request, machine: dict, job_id: str) -> str:  # noqa: ANN401
    """A key for one claimed job of a team runner: the secret, shown once."""
    from axor_backend.auth import JOB_KEY_PREFIX

    key_id, secret = auth_mod.generate_key()
    label = f"job {job_id} on {machine['host'] or machine['machine_id']}"[:200]
    await store.create_api_key(key_id, hash_secret(secret), ["ingest"], label, now(),
                               created_by=f"{JOB_KEY_PREFIX}{job_id}")
    await key_audit(store, "mint", request, key_id=key_id, scopes=["ingest"], node_id=None,
                    label=label, job=job_id, machine=machine["machine_id"])
    return secret


async def job_key_refusal(request: Request, principal: Any, path: str) -> str | None:  # noqa: ANN401
    """Why a job's key may not make this request, or None (security.auth_middleware)."""
    if path.startswith(JOB_KEY_REFUSED):
        return "a job's key reports for its job's agents only"
    store = request.app.state.store
    job = await store.get_machine_job(str(principal.job_id))
    if job is None or job["state"] != "running" or job["cancel_requested"] \
            or not is_team(job["owner"]) or str(job["lease_until"] or "") < now():
        return "this job is over: its key no longer works"
    if path.startswith("/v1/trees/"):
        # its tree's snapshot: once the runner said which tree run the job is,
        # only that one
        tree = path[len("/v1/trees/"):].split("/", 1)[0]
        said = (job.get("progress") or {}).get("tree_run")
        if said and tree != said:
            return "that tree run is not this job's"
    node = next((path[len(p):].split("/", 1)[0] for p in _NODE_ROUTES if path.startswith(p)),
                "")
    return await job_node_refusal(store, principal, node) if node else None


async def job_node_refusal(store: Any, principal: Any, node: str) -> str | None:  # noqa: ANN401
    """Why a job's key may not speak for ``node``: it is another job's, or a
    session it did not start (a developer's, say). A node nobody has reported
    yet is free: the job's own sessions are new ones."""
    if getattr(principal, "job_id", None) is None:
        return None
    link = (await _dict(store, NODES)).get(node)
    if isinstance(link, dict):
        return None if link.get("job") == principal.job_id else "that node is another job's"
    if node in await store.node_kinds():
        return "that node is not this job's"
    return None


async def push_responders(request: Request | None, push: Any, link: dict,  # noqa: ANN401
                          message: dict) -> None:
    """The message to every responder's devices; a push problem fails nothing."""
    if push is None:
        return
    for email in link["responders"]:
        try:
            await push.to_person(email, message)
        except Exception:  # noqa: BLE001, S110
            pass
