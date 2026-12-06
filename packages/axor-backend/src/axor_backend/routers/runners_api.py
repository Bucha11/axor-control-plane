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
"""
from __future__ import annotations

import base64
import binascii
import re
from datetime import UTC, datetime, timedelta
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
NODES = "runner-nodes"
ADMINS = "workspace-admins"
MAX_NODES = 500
MAX_RESPONDERS = 50
_JOB = re.compile(r"^job-[0-9a-f]{1,32}$")
# a runner's secrets: by the variable its jobs get; kept in the vault as tool
# `runner`, endpoint `<machine id>/<name>`; each runner machine's sealing key
SECRET_NAMES = ("GH_TOKEN",)
VAULT_TOOL = "runner"
SEAL_KEYS = "runner-seal-keys"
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


async def note_seal_key(store: Any, machine_id: str, value: Any) -> None:  # noqa: ANN401
    """Keep a team runner's sealing key as its heartbeat says it (written only
    when it changed)."""
    key = seal_key(value)
    held = await _dict(store, SEAL_KEYS)
    if key and held.get(machine_id) != key:
        await store.set_setting(SEAL_KEYS, {**held, machine_id: key})


@router.post("", status_code=201)
async def add_runner(request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    key_id, secret = auth_mod.generate_key()
    await store.create_api_key(key_id, hash_secret(secret), RUNNER_SCOPES, LABEL, now(),
                               created_by=team_owner())
    await key_audit(store, "mint", request, key_id=key_id, scopes=RUNNER_SCOPES,
                    node_id=None, label=LABEL, runner=True)
    await audit.record(store, request, "runner_added", key_id)
    return {"key_id": key_id, "secret": secret}


@router.get("")
async def list_runners(request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    await note_person(store, principal)
    cutoff = (datetime.now(UTC) - timedelta(seconds=ONLINE_SECONDS)).isoformat()
    machines = await store.list_machines()
    held = await _dict(store, RESPONDERS)
    seal_keys = await _dict(store, SEAL_KEYS)
    secrets = await _vault(store).held(VAULT_TOOL)
    from axor_backend.routers.github_api import github_repo, hooks_by_machine

    github = await hooks_by_machine(request, store)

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
    held = await _dict(store, RESPONDERS)
    held[machine_id] = chosen
    await store.set_setting(RESPONDERS, held)
    await audit.record(store, request, "runner_responders", machine["host"] or machine_id,
                       people=chosen)
    return {"machine_id": machine_id, "responders": chosen}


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
    return {"revoked": key_id, "machines": await runner_gone(store, request, key_id)}


async def runner_gone(store: Any, request: Request, key_id: str) -> list[str]:  # noqa: ANN401
    """A runner's key was revoked — here or by DELETE /v1/keys/{key}: its
    machine taken off the plane, its queued jobs cancelled, a running one
    asked to stop. The machine ids dropped."""
    dropped = await store.drop_machines_of_key(key_id, now())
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
    # and its GitHub repositories' connections (routers/github_api)
    if dropped:
        await store.remove_github_hooks(machine_ids=dropped)
    keys = await _dict(store, SEAL_KEYS)
    if any(m in keys for m in dropped):
        await store.set_setting(SEAL_KEYS, {m: k for m, k in keys.items() if m not in dropped})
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
    admins = await _admins(store)
    admin = principal.role in ("owner", "admin")
    if admin != (email in admins):
        await store.set_setting(ADMINS, sorted({*admins, email} if admin
                                               else set(admins) - {email}))


async def responders(store: Any, machine_id: str) -> list[str]:  # noqa: ANN401
    """Who is on call for a runner machine: its list, or the admins."""
    return (await _dict(store, RESPONDERS)).get(machine_id) or await _admins(store)


async def link_node(request: Request, node_id: str, job_id: Any) -> dict | None:  # noqa: ANN401
    """A node said it runs for ``job_id``: remembered as a runner's when that
    job runs on a team runner and the caller is that runner (its own key).
    The link, or None — a laptop's job, or one that is not the caller's."""
    store = request.app.state.store
    if not isinstance(job_id, str) or not _JOB.match(job_id):
        return await runner_of(store, node_id)
    job = await store.get_machine_job(job_id)
    machine = await store.get_machine(job["machine_id"]) if job else None
    if job is None or machine is None or not is_team(machine["owner"]):
        return None
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind != "master" and p.key_id != machine["key_id"]:
        return None
    link = {"job": job_id, "machine_id": machine["machine_id"], "host": machine["host"],
            "asked_for": job["created_by"]}
    nodes = await _dict(store, NODES)
    if nodes.get(node_id) != link:
        nodes.pop(node_id, None)
        nodes[node_id] = link
        await store.set_setting(NODES, dict(list(nodes.items())[-MAX_NODES:]))
    return {**link, "responders": await responders(store, link["machine_id"])}


async def runner_of(store: Any, node_id: str) -> dict | None:  # noqa: ANN401
    """The runner job a node runs for — with its responders — or None."""
    link = (await _dict(store, NODES)).get(node_id)
    if not isinstance(link, dict):
        return None
    return {**link, "responders": await responders(store, link["machine_id"])}


async def runner_nodes(store: Any) -> dict[str, dict]:  # noqa: ANN401
    """Every runner job node, with its responders (the Inbox's filter)."""
    held = await _dict(store, RESPONDERS)
    admins = await _admins(store)
    return {node: {**link, "responders": held.get(link["machine_id"]) or admins}
            for node, link in (await _dict(store, NODES)).items() if isinstance(link, dict)}


def on_call(principal: Any, link: dict) -> bool:  # noqa: ANN401
    """Whether this caller answers for a runner's node: a responder — or the
    operator, an open plane, a key (its scopes decide, as elsewhere)."""
    if getattr(principal, "kind", None) != "user":
        return True
    return str(principal.email or "").lower() in link["responders"]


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
