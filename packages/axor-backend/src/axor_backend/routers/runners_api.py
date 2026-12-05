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
"""
from __future__ import annotations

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
async def list_runners(store: StoreDep, principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    await note_person(store, principal)
    cutoff = (datetime.now(UTC) - timedelta(seconds=ONLINE_SECONDS)).isoformat()
    machines = await store.list_machines()
    held = await _dict(store, RESPONDERS)
    return {"runners": [
        {"key_id": k["key_id"], "created_ts": k["created_ts"],
         "machines": [{"machine_id": m["machine_id"], "host": m["host"],
                       "platform": m["platform"], "last_seen": m["last_seen"],
                       "online": m["last_seen"] >= cutoff,
                       "responders": held.get(m["machine_id"]) or []}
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
