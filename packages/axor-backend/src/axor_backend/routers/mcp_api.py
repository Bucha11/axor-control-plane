"""MCP tool pinning on the plane: what each proxy saw its MCP servers list,
what changed since the snapshot it runs with, and the operator's decision.

    proxy (ingest)  POST /v1/mcp/snapshots
    UI (read)       GET  /v1/mcp/servers
                    GET  /v1/mcp/servers/{node}/{server}/drift
    UI (operate)    POST /v1/mcp/servers/{node}/{server}/decision  {hash, decision}

The plane does not open anything itself. An approval here is recorded and
answered with the commands that deliver it — `mcp_pin:<server>` for every node
that sees this same snapshot — which the operator's browser signs and sends
through the ordinary command door. The proxy checks that signature against its
own local keys, so a plane that lied could not approve a tool.

The decision names the hash it approves: one that is no longer what the node
sees (it changed again while the operator was reading) is refused with 409.
"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import audit
from axor_backend.clock import now
from axor_backend.deps import NotifierDep, StoreDep
from axor_backend.mcp_pins import changes, fingerprint

router = APIRouter(tags=["mcp"])

MAX_SNAPSHOT_BYTES = 512 * 1024
MAX_TOOLS = 500
PIN_KEY = "mcp_pin:"
# the node a laptop's MCP gate reports as: `mcp-gate.<machine id>`
GATE = "mcp-gate."


def _text(body: dict, key: str, limit: int) -> str:
    value = body.get(key)
    if not isinstance(value, str) or not value or len(value) > limit:
        raise HTTPException(422, f"`{key}` must be a non-empty string of at most {limit}")
    return value


@router.post("/v1/mcp/snapshots")
async def post_snapshot(body: dict, request: Request, store: StoreDep,
                        notifier: NotifierDep) -> dict:
    if len(json.dumps(body)) > MAX_SNAPSHOT_BYTES:
        raise HTTPException(413, f"a snapshot is at most {MAX_SNAPSHOT_BYTES} bytes")
    node, server = _text(body, "node", 128), _text(body, "server", 200)
    # the node is named in the body, not the path, so the middleware's check
    # that a node-bound key speaks only as its own node is made here
    principal = getattr(request.state, "principal", None)
    if principal is not None and not principal.may_speak_for(node):
        raise HTTPException(403, f"this key is bound to another node and may not "
                                 f"report as {node!r}")
    endpoint, server_hash = _text(body, "endpoint", 500), _text(body, "server_hash", 64)
    tools = body.get("tools")
    if not isinstance(tools, dict) or len(tools) > MAX_TOOLS \
            or not all(isinstance(t, dict) for t in tools.values()):
        raise HTTPException(422, f"`tools` must map at most {MAX_TOOLS} names to definitions")
    # the hashes are what the proxy enforces by: a snapshot whose definitions
    # do not hash to them is not shown as if they did
    computed, tool_hashes = fingerprint(list(tools.values()))
    if computed != server_hash or set(tool_hashes) != set(tools):
        raise HTTPException(422, "the definitions do not hash to `server_hash`")
    approved_hash, approved_endpoint = (
        v if isinstance(v, str) else None
        for v in (body.get("approved_hash"), body.get("approved_endpoint")))
    ts = now()
    local = body.get("local_approved") is True
    new = await store.put_mcp_snapshot(
        endpoint, server_hash, tools, tool_hashes, ts,
        status="approved" if local else "pending",
        decided_by=f"approved at registration on {node}" if local else "")
    await store.put_mcp_server(node, server, endpoint=endpoint, seen_hash=server_hash,
                               approved_endpoint=approved_endpoint,
                               approved_hash=approved_hash, ts=ts)
    status = await _status(store, {"endpoint": endpoint, "seen_hash": server_hash,
                                   "approved_endpoint": approved_endpoint,
                                   "approved_hash": approved_hash})
    if new and status == "pending":
        old = (await store.get_mcp_snapshot(approved_endpoint, approved_hash)
               if approved_hash and approved_endpoint else None)
        await notifier.emit("mcp_drift", node, {
            "server": server, "endpoint_changed": old is not None and approved_endpoint != endpoint,
            "changes": changes(old, {"tools": tools}),
            "permalink": "/#/settings?tab=mcp"})
    return {"status": status}


MODES = ("lock", "notify")
MODE_KEY = "mcp_changed_tools"


@router.get("/v1/mcp/settings")
async def get_settings(store: StoreDep) -> dict:
    """What a laptop's MCP gate does with a tool that changed since it was
    approved: ``lock`` it until someone approves (the default), or only
    ``notify``. A changed description reaches the model before any call, so
    locking is what protects; notify is for a team that reviews after."""
    mode = await store.get_setting(MODE_KEY)
    return {"changed_tools": mode if mode in MODES else "lock"}


@router.put("/v1/mcp/settings")
async def put_settings(body: dict, request: Request, store: StoreDep) -> dict:
    from axor_backend import permissions

    permissions.require_admin(getattr(request.state, "principal", None))
    mode = body.get("changed_tools")
    if mode not in MODES:
        raise HTTPException(422, f"`changed_tools` is one of {', '.join(MODES)}")
    await store.set_setting(MODE_KEY, mode)
    await audit.record(store, request, "mcp_settings", "changed_tools", mode=mode)
    return {"changed_tools": mode}


async def _status(store: Any, row: dict[str, Any]) -> str:  # noqa: ANN401
    if row["approved_hash"] == row["seen_hash"] and row["approved_endpoint"] == row["endpoint"]:
        return "approved"
    snap = await store.get_mcp_snapshot(row["endpoint"], row["seen_hash"])
    if snap is None:
        return "pending"
    if snap["status"] == "rejected":
        return "rejected"
    # decided, not yet delivered to this node (its approval is a signed command)
    return "approved_elsewhere" if snap["status"] == "approved" else "pending"


@router.get("/v1/mcp/servers")
async def list_servers(store: StoreDep) -> dict:
    out = []
    for row in await store.list_mcp_servers():
        seen = await store.get_mcp_snapshot(row["endpoint"], row["seen_hash"])
        approved = (await store.get_mcp_snapshot(row["approved_endpoint"], row["approved_hash"])
                    if row["approved_hash"] and row["approved_endpoint"] else None)
        out.append({**row, "status": await _status(store, row),
                    "tools": len((seen or {}).get("tools", {})),
                    "changes": len(changes(approved, seen)) if seen else 0,
                    "decided_by": (seen or {}).get("decided_by", ""),
                    "decided_ts": (seen or {}).get("decided_ts")})
    return {"servers": out}


async def _row(store: Any, node: str, server: str) -> dict[str, Any]:  # noqa: ANN401
    for row in await store.list_mcp_servers():
        if row["node_id"] == node and row["server"] == server:
            return row
    raise HTTPException(404, f"no MCP server {server!r} on {node!r}")


@router.get("/v1/mcp/servers/{node}/{server}/drift")
async def drift(node: str, server: str, store: StoreDep) -> dict:
    row = await _row(store, node, server)
    seen = await store.get_mcp_snapshot(row["endpoint"], row["seen_hash"])
    approved = (await store.get_mcp_snapshot(row["approved_endpoint"], row["approved_hash"])
                if row["approved_hash"] and row["approved_endpoint"] else None)
    return {**row, "status": await _status(store, row), "approved": approved, "seen": seen,
            "endpoint_changed": approved is not None and approved["endpoint"] != row["endpoint"],
            "changes": changes(approved, seen) if seen else []}


@router.post("/v1/mcp/servers/{node}/{server}/decision")
async def decide(node: str, server: str, body: dict, request: Request,
                 store: StoreDep) -> dict:
    decision, wanted = body.get("decision"), body.get("hash")
    if decision not in ("approve", "reject") or not isinstance(wanted, str):
        raise HTTPException(422, 'send {"hash": "<server_hash>", "decision": "approve"|"reject"}')
    row = await _row(store, node, server)
    if decision == "approve":
        # who may steer this agent may approve what it may call
        from axor_backend.plane import _ctx, _require_yours

        await _require_yours(_ctx(request), request, node)
    if wanted != row["seen_hash"]:
        raise HTTPException(409, "this server's tools changed again since you read them — "
                                 "look at the new change before deciding")
    who = audit.actor(request)["who"]
    status = "approved" if decision == "approve" else "rejected"
    await store.decide_mcp_snapshot(row["endpoint"], row["seen_hash"], status, who, now())
    await audit.record(store, request, f"mcp_{status}", f"{node}:{server}",
                       server=server, hash=wanted[:12], endpoint=row["endpoint"][:200])
    if decision == "reject":
        return {"status": "rejected", "commands": []}
    # every node that sees this same snapshot and does not run with it yet
    commands: list[dict[str, Any]] = []
    versions: dict[str, int] = {}
    for other in await store.list_mcp_servers():
        if other["endpoint"] != row["endpoint"] or other["seen_hash"] != row["seen_hash"]:
            continue
        if other["approved_hash"] == other["seen_hash"] \
                and other["approved_endpoint"] == other["endpoint"]:
            continue
        nid = other["node_id"]
        if nid.startswith(GATE):
            continue  # a laptop's gate takes it from the browser, sealed to it
        if nid not in versions:
            current = await store.get_desired(nid)
            versions[nid] = current[0] if current else 0
        versions[nid] += 1
        commands.append({"node_id": nid, "server": other["server"], "version": versions[nid],
                         "state": {f"{PIN_KEY}{other['server']}": {"endpoint": other["endpoint"],
                                                                    "hash": other["seen_hash"]}}})
    return {"status": "approved", "commands": commands}
