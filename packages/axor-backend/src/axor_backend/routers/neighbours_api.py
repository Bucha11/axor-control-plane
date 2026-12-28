"""A colleague's computer added to one's own from the console: what the two
computers say to each other on the way (axor-wrap's neighbours.py).

    the console      POST /v1/neighbours              {machine_id, repo, asker_machine}
                     POST /v1/neighbours/end          {machine_id, name}
                     GET  /v1/neighbours
    the computers    GET  /v1/neighbours/{id}
                     POST /v1/neighbours/{id}/offer   {code}         the colleague's yes
                     POST /v1/neighbours/{id}/answer  {code, name}   the yes of who asked
                     POST /v1/neighbours/{id}/joined
                     POST /v1/neighbours/{id}/again   {why}          a yes more is needed there
                     POST /v1/neighbours/{id}/close                  no; or taken back

Nothing here is authority: each computer shows its owner, in its own words,
what a yes would do, and signs with its own keys. The codes hold public keys
and certificates, no secret, and only the two see them.
"""
from __future__ import annotations

import asyncio
import re
import secrets
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.routers.machines_api import ONLINE_SECONDS, _owner, is_team
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/neighbours", tags=["neighbours"])

HELD = "neighbour_asks"
PEOPLE = "people_by_id"
MOST = 100
CODE = 100_000
KEPT_S = 7 * 86_400
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_REPO = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")
# what a computer may say in which state, whose it is, and what it is then
STEPS = {"offer": ("to", ("asked",), "offered"), "answer": ("from", ("offered",), "answered"),
         "joined": ("to", ("answered", "again"), "joined"), "again": ("to", ("answered",), "again")}
OPEN = ("asked", "offered", "answered", "again", "ending")


def _lock(request: Request) -> asyncio.Lock:
    locks = getattr(request.app.state, "neighbour_locks", None)
    if locks is None:
        locks = request.app.state.neighbour_locks = {}
    return locks.setdefault(current_org_id(), asyncio.Lock())


async def _held(request: Request) -> dict[str, dict[str, Any]]:
    """The requests, without those that are over a week."""
    held = await request.app.state.store.get_setting(HELD)
    now = time.time()
    return {k: v for k, v in (held if isinstance(held, dict) else {}).items()
            if v["at"] > now - KEPT_S}


async def _keep(request: Request, held: dict[str, dict[str, Any]]) -> None:
    await request.app.state.store.set_setting(HELD, held)


async def people(request: Request) -> dict[str, str]:
    """Owner -> email. A machine is a user's by an opaque id, and only their
    own sign-in says the email: learned as they open the console."""
    store = request.app.state.store
    got = await store.get_setting(PEOPLE)
    got = got if isinstance(got, dict) else {}
    p = getattr(request.state, "principal", None)
    who, email = getattr(p, "user_id", None), str(getattr(p, "email", None) or "").lower()
    if getattr(p, "kind", None) == "user" and who and email and got.get(who) != email:
        def put(v: Any) -> dict[str, str]:  # noqa: ANN401
            return {**(v if isinstance(v, dict) else {}), who: email}
        await store.mutate_setting(PEOPLE, put)
        got = put(got)
    return got


async def person_of(request: Request, owner: str) -> str:
    """Whose computer it is, as the console names people ("": not known)."""
    return (await people(request)).get(owner, "") if owner else ""


async def _me(request: Request) -> tuple[str, str]:
    owner = await _owner(request)
    return owner, await person_of(request, owner)


def _plain(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:30].strip("-")


def _shown(rid: str, r: dict[str, Any], me: str, *, codes: bool = False) -> dict[str, Any]:
    """As ``me`` is told it: ``who`` is the other one."""
    same = r["to"] == r["from"]
    there = same and r["state"] in ("asked", "answered", "again")
    side = "from" if r["from"] == me and not there else "to"
    other = r["to_who"] if side == "from" else r["from_who"]
    return {"id": rid, **{k: r[k] for k in ("state", "repo", "machine_id", "host", "at", "why",
                                            "name", "asker_machine", "asker_host")},
            "side": side, "who": "your other computer" if same else other or "a colleague",
            **({k: r[k] for k in ("offer", "answer")} if codes else {})}


async def waiting_for(request: Request) -> list[dict[str, Any]]:
    """The requests that wait for the caller's yes on their computer."""
    me = await _owner(request)
    return [_shown(k, r, me) for k, r in (await _held(request)).items()
            if r["state"] in ("asked", "again") and r["to"] == me
            or r["state"] == "offered" and r["from"] == me]


@router.get("")
async def asks(request: Request) -> dict:
    me = await _owner(request)
    return {"asks": [_shown(k, r, me) for k, r in (await _held(request)).items()
                     if me in (r["to"], r["from"]) and r["state"] in (*OPEN, "joined")]}


async def _machine(request: Request, machine_id: Any) -> dict[str, Any]:  # noqa: ANN401
    m = await request.app.state.store.get_machine(machine_id) \
        if isinstance(machine_id, str) and _ID.match(machine_id) else None
    if m is None or is_team(m["owner"]):
        raise HTTPException(404, "no such computer of a person here")
    return m


async def _add(request: Request, r: dict[str, Any], same: tuple[str, ...]) -> dict:
    async with _lock(request):
        held = await _held(request)
        for k, v in held.items():               # pressed again, or on another device
            if v["state"] in OPEN and all(v[x] == r[x] for x in same):
                return {"id": k}
        if sum(v["state"] in OPEN for v in held.values()) >= MOST:
            raise HTTPException(429, "too many requests about computers wait already")
        rid = secrets.token_hex(8)
        await _keep(request, {**held, rid: r})
    return {"id": rid}


@router.post("")
async def ask(body: dict, request: Request) -> dict:
    """Ask for a colleague's computer. Nothing happens before their yes."""
    me, who = await _me(request)
    to, mine = await _machine(request, body.get("machine_id")), \
        await _machine(request, body.get("asker_machine"))
    repo = body.get("repo")
    if not isinstance(repo, str) or not _REPO.match(repo):
        raise HTTPException(400, "the repository is owner/name")
    if mine["owner"] != me:
        raise HTTPException(403, "the leads that give the pieces run on a computer of yours")
    if to["machine_id"] == mine["machine_id"]:
        raise HTTPException(400, "that is the computer the swarm runs on already")
    if "neighbours" not in (to["capabilities"] or []):
        raise HTTPException(409, f"axor-wrap on {to['host']} is from before this: update it there")
    if to["last_seen"] < (datetime.now(UTC) - timedelta(seconds=ONLINE_SECONDS)).isoformat():
        raise HTTPException(409, f"{to['host']} is not connected now")
    theirs = await person_of(request, to["owner"])
    named = _plain(theirs.partition("@")[0]) or _plain(to["host"]) or "colleague"
    if to["owner"] == me:                       # one's own two computers have a name each
        named = _plain(f"{named}-{to['host']}")
    out = await _add(request, {
        "state": "asked", "from": me, "to": to["owner"], "from_who": who, "to_who": theirs,
        "machine_id": to["machine_id"], "host": to["host"], "asker_machine": mine["machine_id"],
        "asker_host": mine["host"], "repo": repo.lower(), "name": named, "why": "",
        "offer": "", "answer": "", "at": time.time()}, ("machine_id", "asker_machine", "repo"))
    await _tell(request, theirs if to["owner"] != me else "", who, to["host"], repo, out["id"])
    return out


async def _tell(request: Request, email: str, who: str, host: str, repo: str, rid: str) -> None:
    from axor_backend import push_text
    from axor_backend.routers.pair_api import _push_person

    if email:
        await _push_person(request, email,
                           push_text.neighbour_asked(who or "a colleague", host, repo, rid))


@router.post("/end")
async def end(body: dict, request: Request) -> dict:
    """Ask one's own computer to end it with ``name``: signed there."""
    me = await _owner(request)
    m, name = await _machine(request, body.get("machine_id")), body.get("name")
    if m["owner"] != me:
        raise HTTPException(403, "each of the two ends it on a computer of their own")
    if not isinstance(name, str) or not re.match(r"^[a-z0-9][a-z0-9._-]{0,63}$", name):
        raise HTTPException(400, "name whom it ends with")
    return await _add(request, {
        "state": "ending", "from": me, "to": me, "from_who": "", "to_who": "", "repo": "",
        "machine_id": m["machine_id"], "host": m["host"], "asker_machine": m["machine_id"],
        "asker_host": m["host"], "name": name, "why": "", "offer": "", "answer": "",
        "at": time.time()}, ("state", "machine_id", "name"))


async def _of(request: Request, held: dict[str, Any], rid: str) -> tuple[dict[str, Any], str]:
    r, me = held.get(rid), await _owner(request)
    if r is None or r["state"] == "closed" or me not in (r["to"], r["from"]):
        raise HTTPException(404, "no such request")
    return r, me


@router.get("/{rid}")
async def one(rid: str, request: Request) -> dict:
    r, me = await _of(request, await _held(request), rid)
    return _shown(rid, r, me, codes=True)


@router.post("/{rid}/{step}", status_code=204)
async def say(rid: str, step: str, body: dict, request: Request) -> None:
    async with _lock(request):
        held = await _held(request)
        r, me = await _of(request, held, rid)
        if step == "close":
            del held[rid]
            return await _keep(request, held)
        if step not in STEPS:
            raise HTTPException(404, "no such step")
        side, before, after = STEPS[step]
        if r[side] != me:
            raise HTTPException(403, "that is the other computer's to say")
        if r["state"] not in before:
            raise HTTPException(409, f"it is {r['state']} already")
        if step in ("offer", "answer"):
            code = body.get("code")
            if not isinstance(code, str) or not code.startswith("axor.") or len(code) > CODE:
                raise HTTPException(400, "a computer says it with its code")
            r[step] = code
        if step == "answer" and isinstance(body.get("name"), str):
            r["name"] = body["name"][:64]
        if step == "again":
            r["why"] = str(body.get("why") or "")[:300]
        r["state"] = after
        if after == "joined":
            r["offer"] = r["answer"] = ""
        await _keep(request, held)
