"""A person's devices for push notifications (docs/push-v0.1.md).

Registering, listing, changing and removing a device is the person's own
business: a device belongs to whoever registered it (the same owner a machine
has), and nobody else sees its endpoint or keys — the endpoint is a bearer
address anyone could push to.
"""
from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.push import TOPICS, new_device_id, push_endpoint_ok
from axor_backend.routers.machines_api import _owner

router = APIRouter(prefix="/v1/notifications/push", tags=["push"])

_B64 = re.compile(r"^[A-Za-z0-9_-]+={0,2}$")
_DEVICE = re.compile(r"^d-[0-9a-f]{16}$")


def _person(request: Request) -> Any:  # noqa: ANN401
    p = getattr(request.state, "principal", None)
    if p is not None and p.kind not in ("user", "master"):
        raise HTTPException(403, "push devices are a signed-in person's own, "
                                 "not an API key's")
    return p


def _topics(raw: Any) -> list[str]:  # noqa: ANN401
    if raw is None:
        return list(TOPICS)
    if not isinstance(raw, list) or not all(t in TOPICS for t in raw):
        raise HTTPException(400, f"topics are some of {', '.join(TOPICS)}")
    return [t for t in TOPICS if t in raw]


def _public(d: dict[str, Any]) -> dict[str, Any]:
    return {k: d[k] for k in ("id", "label", "topics", "remote_device", "created_ts",
                              "last_ok_ts")}


async def _mine(request: Request, device_id: str) -> dict[str, Any]:
    owner = await _owner(request)
    found = next((d for d in await request.app.state.store.push_devices_list()
                  if d["id"] == device_id and d["owner"] == owner), None)
    if found is None:
        raise HTTPException(404, "no such device of yours")
    return found


@router.get("/key")
async def key(request: Request) -> dict:
    return {"vapid_public_key": (await request.app.state.push.vapid())["public"]}


@router.post("/devices", status_code=201)
async def register(body: dict, request: Request) -> dict:
    p = _person(request)
    endpoint, keys = body.get("endpoint"), body.get("keys") or {}
    if not isinstance(endpoint, str) or len(endpoint) > 1000 or not push_endpoint_ok(endpoint):
        raise HTTPException(400, "endpoint is the https:// address of a browser's push "
                                 "service (Google, Mozilla, Apple, Microsoft)")
    p256dh, auth = keys.get("p256dh"), keys.get("auth")
    if not isinstance(p256dh, str) or not _B64.match(p256dh) or not 80 <= len(p256dh) <= 100:
        raise HTTPException(400, "keys.p256dh is the browser's P-256 key, base64url")
    if not isinstance(auth, str) or not _B64.match(auth) or not 16 <= len(auth) <= 32:
        raise HTTPException(400, "keys.auth is the 16-byte auth secret, base64url")
    remote = body.get("remote_device")
    if remote is not None and (not isinstance(remote, str) or not _DEVICE.match(remote)):
        raise HTTPException(400, "remote_device is this browser's paired device id, or null")
    label = body.get("label") or ""
    if not isinstance(label, str):
        raise HTTPException(400, "label is text")
    device_id = await request.app.state.store.push_device_upsert(
        new_device_id(), owner=await _owner(request),
        email=str(getattr(p, "email", "") or ""), endpoint=endpoint, p256dh=p256dh,
        auth=auth, label=label[:60], remote_device=remote, topics=_topics(body.get("topics")),
        ts=datetime.now(UTC).isoformat())
    if device_id is None:
        raise HTTPException(409, "this push subscription is registered to someone else")
    from axor_backend.routers.runners_api import note_person

    # an admin's device: on call for a team runner that names nobody
    await note_person(request.app.state.store, p)
    request.app.state.push.changed()
    return {"id": device_id}


@router.get("/devices")
async def devices(request: Request) -> dict:
    _person(request)
    owner = await _owner(request)
    return {"devices": [_public(d) for d in await request.app.state.store.push_devices_list()
                        if d["owner"] == owner]}


@router.put("/devices/{device_id}")
async def update(device_id: str, body: dict, request: Request) -> dict:
    _person(request)
    await _mine(request, device_id)
    values: dict[str, Any] = {}
    if "topics" in body:
        values["topics"] = _topics(body["topics"])
    if "label" in body:
        if not isinstance(body["label"], str):
            raise HTTPException(400, "label is text")
        values["label"] = body["label"][:60]
    if values:
        await request.app.state.store.push_device_update(device_id, **values)
    return _public(await _mine(request, device_id))


@router.delete("/devices/{device_id}")
async def remove(device_id: str, request: Request) -> dict:
    _person(request)
    await _mine(request, device_id)
    await request.app.state.store.push_device_remove(device_id)
    return {"removed": device_id}


@router.post("/devices/{device_id}/test")
async def test(device_id: str, request: Request) -> dict:
    _person(request)
    device = await _mine(request, device_id)
    await request.app.state.push.to_device(device, {
        "kind": "test", "title": "Axor", "body": "Notifications work", "url": "/#/inbox",
        "tag": "test"})
    return {"sent": device_id}
