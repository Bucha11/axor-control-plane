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
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException, Request

from axor_backend import audit, permissions
from axor_backend import auth as auth_mod
from axor_backend.auth import hash_secret
from axor_backend.clock import now
from axor_backend.deps import PrincipalDep, StoreDep
from axor_backend.routers.keys import _audit as key_audit
from axor_backend.routers.machines_api import ONLINE_SECONDS, team_owner

router = APIRouter(prefix="/v1/runners", tags=["runners"])

# what a runner's agents need: report, and read what a connected agent reads
RUNNER_SCOPES = ["read", "ingest"]
LABEL = "team runner"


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
    cutoff = (datetime.now(UTC) - timedelta(seconds=ONLINE_SECONDS)).isoformat()
    machines = await store.list_machines()
    return {"runners": [
        {"key_id": k["key_id"], "created_ts": k["created_ts"],
         "machines": [{"machine_id": m["machine_id"], "host": m["host"],
                       "platform": m["platform"], "last_seen": m["last_seen"],
                       "online": m["last_seen"] >= cutoff}
                      for m in machines if m["key_id"] == k["key_id"]]}
        for k in sorted(await store.list_api_keys(created_by=team_owner()),
                        key=lambda k: k["created_ts"])
    ]}


@router.delete("/{key_id}")
async def remove_runner(key_id: str, request: Request, store: StoreDep,
                        principal: PrincipalDep) -> dict:
    permissions.require_admin(principal)
    if not await store.delete_api_key(key_id, created_by=team_owner()):
        raise HTTPException(404, "no runner with that key")
    await key_audit(store, "revoke", request, key_id=key_id, runner=True)
    dropped = await store.drop_machines_of_key(key_id, now())
    await audit.record(store, request, "runner_removed", key_id, machines=dropped)
    return {"revoked": key_id, "machines": dropped}
