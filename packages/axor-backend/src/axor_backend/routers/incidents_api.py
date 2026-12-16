"""The Incidents feed (incidents.py) and the status an operator gives an item."""
from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request

from axor_backend import incidents
from axor_backend.clock import now
from axor_backend.deps import StoreDep
from axor_backend.examples import is_example_node, is_real_node, without_examples
from axor_backend.routers.runs import SEARCH_SCAN

router = APIRouter(prefix="/v1/incidents", tags=["incidents"])


def _when(ts: object) -> datetime | None:
    try:
        t = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


async def _off_call(request: Request, store: object) -> set[str]:
    """A team runner's job's sessions this caller is not on call for: their
    incidents (the job's commands and task) are its on-call's alone
    (routers/runners_api), as its asks are."""
    from axor_backend.routers.runners_api import not_on_call

    return await not_on_call(store, getattr(request.state, "principal", None),
                             request.app.state)


@router.get("")
async def list_incidents(request: Request, store: StoreDep, kind: str = "", status: str = "",
                         agent: str = "", since: str = "", examples: str = "") -> dict:
    # the product's examples stop counting once the workspace's own agents report
    items = await without_examples(store, await incidents.incidents(store, SEARCH_SCAN))
    if off_call := await _off_call(request, store):
        items = [i for i in items if str(i.get("node_id") or "") not in off_call]
    # the examples' and the demo node's incidents are the product showing
    # itself: a guest's session carried them into an account that connected
    # nothing. Listed only when this person asked for an example (?examples=1)
    if not examples:
        items = [i for i in items if is_real_node(str(i.get("node_id") or ""))]
    # the menu's count is the workspace's own: an example opened (the memory
    # example, the tour) lit it with the example's incidents (QA-440, QA-466)
    new = {k: sum(1 for i in items if i["kind"] == k and i["status"] == "new"
                  and not is_example_node(str(i.get("node_id") or "")))
           for k in incidents.KINDS}
    lo = _when(since) if since else None
    if lo is not None:
        items = [i for i in items if (w := _when(i["ts"])) is None or w >= lo]
    if status:
        wanted = set(status.split(","))
        items = [i for i in items if i["status"] in wanted]
    if agent:
        items = [i for i in items if agent.lower() in i["node_id"].lower()]
    # each kind's count under this status and session, as the list would show
    # it: the chips counted the workspace's new items whatever the session
    # picked, and read "dangerous 1" over an empty list
    counts = {k: sum(1 for i in items if i["kind"] == k) for k in incidents.KINDS}
    if kind:
        wanted = set(kind.split(","))
        items = [i for i in items if i["kind"] in wanted]
    return {"items": items[:500], "new": new, "counts": counts,
            "needs_a_look": sum(new[k] for k in incidents.NEEDS_A_LOOK)}


@router.put("/status")
async def set_status(body: dict, request: Request, store: StoreDep) -> dict:
    item, status = body.get("id"), body.get("status")
    if not isinstance(item, str) or not item or len(item) > 240:
        raise HTTPException(400, "id names an item of the feed")
    if status not in incidents.STATUSES:
        raise HTTPException(400, f"status is one of {', '.join(incidents.STATUSES)}")
    # the status covers the calls the item holds now; a later one reopens it
    held = next((i for i in await incidents.incidents(store, SEARCH_SCAN) if i["id"] == item), None)
    if held is not None and str(held.get("node_id") or "") in await _off_call(request, store):
        raise HTTPException(403, {"code": "not_on_call",
                                  "detail": "this is a team runner's job — its on-call "
                                            "looks at it"})
    await store.set_incident_status(item, status, str((held or {}).get("ts") or now()))
    from axor_backend import audit

    await audit.record(store, request, f"incident_{status}", item)
    return {"id": item, "status": status}


@router.put("/status/all")
async def set_status_all(body: dict, request: Request, store: StoreDep) -> dict:
    """Every new item of a kind at once — "Mark as seen" on the Inbox's line of
    what observe mode would have refused: one item per session and day, more
    than the Inbox lists, and each set one by one scanned the feed again."""
    kind, status = body.get("kind"), body.get("status")
    if kind not in incidents.KINDS:
        raise HTTPException(400, f"kind is one of {', '.join(incidents.KINDS)}")
    if status not in incidents.STATUSES or status == "new":
        raise HTTPException(400, "status is one an operator gives an item, not new")
    off = await _off_call(request, store)
    items = await without_examples(store, await incidents.incidents(store, SEARCH_SCAN))
    mine = [i for i in items if i["kind"] == kind and i["status"] == "new"
            and is_real_node(str(i.get("node_id") or ""))
            and str(i.get("node_id") or "") not in off]
    for i in mine:
        await store.set_incident_status(i["id"], status, str(i.get("ts") or now()))
    from axor_backend import audit

    await audit.record(store, request, f"incident_{status}", f"{kind} ×{len(mine)}")
    return {"kind": kind, "status": status, "set": len(mine)}


MAX_MUTES = 200


@router.get("/mute")
async def list_mutes(store: StoreDep) -> dict:
    value = await store.get_setting(incidents.MUTED)
    return {"muted": value if isinstance(value, list) else []}


@router.put("/mute")
async def set_mute(body: dict, request: Request, store: StoreDep) -> dict:
    """"Not a problem — don't flag this again": a let-through call of this kind,
    what and detail (``*`` as a wildcard in the detail) stops being an item.
    ``{"on": false}`` lifts it."""
    kind, what = body.get("kind"), body.get("what")
    detail = " ".join(str(body.get("detail") or "").split())
    if kind not in ("dangerous", "would_refuse") or not isinstance(what, str) or not what:
        raise HTTPException(400, "only a dangerous or would-refuse item is muted, by kind and what")
    if not detail or detail.strip("* ") == "" or len(detail) > 300:
        raise HTTPException(400, "detail names the call — not everything (*)")
    held = await store.get_setting(incidents.MUTED)
    mutes = [m for m in (held if isinstance(held, list) else [])
             if (m.get("kind"), m.get("what"), m.get("detail")) != (kind, what, detail)]
    if body.get("on", True):
        if len(mutes) >= MAX_MUTES:
            raise HTTPException(400, f"at most {MAX_MUTES} muted calls")
        mutes.append({"kind": kind, "what": what, "detail": detail, "ts": now()})
    await store.set_setting(incidents.MUTED, mutes)
    from axor_backend import audit

    await audit.record(store, request, "muted" if body.get("on", True) else "unmuted",
                       f"{what}: {detail}", kind=kind)
    return {"muted": mutes}
