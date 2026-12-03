"""What waits for the person, in one request — the phone's first screen.

``GET /v1/inbox`` (contract: docs/remote-sessions-protocol-v0.1.md, "Inbox").
Each part is what an existing surface already shows, read the same way and
narrowed to the caller: held agent messages and pair requests for THEIR
sessions, the incidents that need a look, and — for an owner or admin — the
operator keys nobody has vouched for yet. Sessions running on a laptop are not
here: they are end-to-end encrypted, and the phone adds them itself.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Request

from axor_backend import incidents
from axor_backend.examples import is_real_node, without_examples
from axor_backend.routers.pair_api import PAIR_TTL, _mine, _person
from axor_backend.routers.runs import SEARCH_SCAN

router = APIRouter(tags=["inbox"])

MAX_ITEMS = 50
MAX_TEXT = 500


def _title(profiles: dict[str, dict], node_id: str | None) -> str:
    p = profiles.get(node_id or "") or {}
    return str(p.get("title") or p.get("repo_label") or node_id or "")


def _may_vouch(principal: Any) -> bool:  # noqa: ANN401
    if principal is None or getattr(principal, "kind", None) == "master":
        return True
    if getattr(principal, "kind", None) == "user":
        return getattr(principal, "role", None) in ("owner", "admin")
    return principal.may("admin")


@router.get("/v1/inbox")
async def inbox(request: Request) -> dict:
    store = request.app.state.store
    principal = getattr(request.state, "principal", None)
    profiles = await store.node_kinds()

    # someone else's sessions left out in the query, before its limit
    held = await store.held_notes(not_to=[node for node, p in profiles.items()
                                          if not _mine(principal, p)])
    held_out = [{"id": n["id"], "node_id": n["node_id"], "title": _title(profiles, n["node_id"]),
                 "from_node": n["from_node"], "from_title": _title(profiles, n["from_node"]),
                 "text": n["text"][:MAX_TEXT], "ts": n["ts"], "taint": n["taint"]}
                for n in held[:MAX_ITEMS]]

    since = (datetime.now(UTC) - PAIR_TTL).isoformat()
    if _person(principal):
        requests = await store.pair_requests_of(developer=str(principal.email), since=since)
    else:
        requests = await store.pair_requests_of(since=since)
    pair_out = [{"id": r["id"], "node_id": r["node_id"], "title": _title(profiles, r["node_id"]),
                 "by": r["by"], "ts": r["ts"]}
                for r in requests if r["status"] == "pending"][:MAX_ITEMS]

    items = await without_examples(store, await incidents.incidents(store, SEARCH_SCAN))
    # what the workspace's own agents did: an example's or the demo node's
    # incident is the product showing itself, not a decision waiting for anyone
    fresh = [i for i in items if i["status"] == "new" and i["kind"] in incidents.NEEDS_A_LOOK
             and is_real_node(str(i.get("node_id") or ""))]

    keys = []
    # a key nobody vouched for holds nothing back from a machine connected after
    # it was made (connect pins every key listed then); only one connected
    # earlier waits for a vouch, and only another person's key can give it. So
    # asked only when something checks signatures (a machine, an agent of the
    # workspace's own) and someone else holds a key: alone, nobody could answer
    checked = (await store.list_machines()
               or any(is_real_node(n) for n in await store.all_reported()))
    live = [k for k in await store.operator_keys_list() if not k["revoked_ts"]]
    if checked and _may_vouch(principal):
        keys = [{"operator_id": k["operator_id"], "label": k["label"], "email": k["email"],
                 "created_ts": k["created_ts"]}
                for k in live if not k["endorsement"]
                and any(o["email"] != k["email"] for o in live)][:MAX_ITEMS]

    return {"held_messages": held_out, "pair_requests": pair_out,
            "incidents": {"new": len(fresh), "items": fresh[:5]},
            "operator_keys": keys,
            "total": len(held_out) + len(pair_out) + len(fresh) + len(keys)}
