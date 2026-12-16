"""The app's bell: what the plane told a person, kept (push.Push._keep) so it
can be read again — also by someone who never turned push on.

A person reads their own (by email, or by user id: what a machine's owner is)
and the whole workspace's, never another's. "Seen" is one instant per person
(a setting): what came after it is unread. Only a signed-in person has a bell;
an operator key or an open plane reads none.
"""
from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException

from axor_backend.clock import now
from axor_backend.deps import PrincipalDep, StoreDep
from axor_backend.storage import NOTICE_KEEP

router = APIRouter(tags=["notices"])

LIMIT = 50


def _person(principal: Any) -> str:  # noqa: ANN401 - Principal | None
    if getattr(principal, "kind", None) != "user":
        return ""
    return str(getattr(principal, "email", "") or "").lower()


def _seen_key(email: str) -> str:
    # a setting's key is at most 64 characters; an email may be longer
    return "notices_seen:" + hashlib.sha256(email.encode()).hexdigest()[:40]


@router.get("/v1/notices")
async def notices(store: StoreDep, principal: PrincipalDep) -> dict:
    email = _person(principal)
    if not email:
        return {"notices": [], "unread": 0, "seen": ""}
    people = [email] + ([principal.user_id] if principal.user_id else [])
    since = (datetime.fromisoformat(now()) - timedelta(days=NOTICE_KEEP)).isoformat()
    rows = await store.notices_for(people, since, LIMIT)
    seen = str(await store.get_setting(_seen_key(email)) or "")
    return {"notices": rows, "unread": sum(1 for r in rows if r["ts"] > seen), "seen": seen}


@router.post("/v1/notices/seen")
async def mark_seen(body: dict, store: StoreDep, principal: PrincipalDep) -> dict:
    """Everything up to ``ts`` (default, and at most: now) is seen; never moved back."""
    email = _person(principal)
    if not email:
        raise HTTPException(403, "sign in: the bell is a person's")
    at = now()
    try:
        when = datetime.fromisoformat(str(body.get("ts") or at))
    except ValueError as exc:
        raise HTTPException(422, "ts: an ISO-8601 time") from exc
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    # one form for every time, so it compares with the kept ones as text
    ts = min(when.astimezone(UTC).isoformat(), at)
    held = str(await store.get_setting(_seen_key(email)) or "")
    if ts > held:
        await store.set_setting(_seen_key(email), ts)
    return {"seen": max(ts, held)}
