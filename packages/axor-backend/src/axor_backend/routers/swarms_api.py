"""Mass swarms (docs/swarm-fleet-v0.1.md §2a, §9, §10): the plane's part.

The plane stores the operator-signed spec and shows the swarm. It does not
verify that signature and holds no key: the client's signer and each host
verify every spec, order and command themselves, so a plane that lies can
delay and drop, not widen (§2a "if we are breached").

* ``POST /v1/swarms/{swarm}/spec`` — an operator launches or changes the swarm
  (a newer signed version only).
* ``POST /v1/swarms/{swarm}/commands`` — an operator's signed narrowing
  command, put in the ``commands`` box for the controller and every host.
* ``/v1/swarms/{swarm}/mail/{box}`` — the relay between the controller (here),
  the client's signer, its hosts and its gate runners: ``controller``,
  ``signer``, ``host.<name>``, ``gate.<name>``, ``commands``. Outbound only
  from the client's machines.
  In memory, bounded, per process: a lost order is re-issued by the next
  reconcile, a lost lease by the next renewal.
* ``POST /v1/swarms/{swarm}/report`` — lane aggregates every T, exceptions at
  once, inbox entries (proposals, breakers, signer refusals).
"""
from __future__ import annotations

import json
import re
import time
from collections import deque
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/swarms", tags=["swarms"])

_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
_BOX = re.compile(r"^(controller|signer|commands|(?:host|gate|main)\.[A-Za-z0-9_.:-]{1,64})$")
BOX_MAX = 2000           # messages kept per box
BODY_BYTES = 256_000     # one message
INBOX_MAX = 500          # inbox entries kept per swarm
EXCEPTIONS_MAX = 200


class Mailboxes:
    def __init__(self) -> None:
        self._boxes: dict[tuple[str, str, str], deque[dict[str, Any]]] = {}
        self._seq: dict[tuple[str, str, str], int] = {}
        # when each box was last read: a host, gate or signer polling its box
        # is the plane's evidence that it is up (the pre-launch check)
        self._polled: dict[tuple[str, str, str], float] = {}

    def polled_ago(self, org: str, swarm: str, box: str) -> float | None:
        at = self._polled.get((org, swarm, box))
        return None if at is None else round(time.monotonic() - at, 1)

    def post(self, org: str, swarm: str, box: str, body: dict) -> int:
        key = (org, swarm, box)
        seq = self._seq.get(key, 0) + 1
        self._seq[key] = seq
        q = self._boxes.setdefault(key, deque(maxlen=BOX_MAX))
        q.append({"seq": seq, "body": body})
        return seq

    def last(self, org: str, swarm: str, box: str) -> dict | None:
        q = self._boxes.get((org, swarm, box))
        return q[-1]["body"] if q else None

    def read(self, org: str, swarm: str, box: str, after: int, limit: int) -> dict:
        key = (org, swarm, box)
        self._polled[key] = time.monotonic()
        items = [m for m in self._boxes.get(key, ()) if m["seq"] > after][:limit]
        return {"messages": items, "last": self._seq.get(key, 0)}


def _mail(request: Request) -> Mailboxes:
    boxes = getattr(request.app.state, "swarm_mail", None)
    if boxes is None:
        boxes = request.app.state.swarm_mail = Mailboxes()
    return boxes


def _check(swarm: str, body: Any) -> None:  # noqa: ANN401 - a JSON body
    if not _ID.match(swarm):
        raise HTTPException(400, "swarm must be a plain id")
    if len(json.dumps(body)) > BODY_BYTES:
        raise HTTPException(413, f"at most {BODY_BYTES} bytes")


def _signed(body: dict) -> dict:
    if not isinstance(body.get("doc"), dict) or not isinstance(body.get("sig"), str) \
            or not isinstance(body.get("pubkey"), str):
        raise HTTPException(400, "a signed document is {doc, pubkey, sig}")
    return body["doc"]


def _now() -> str:
    return datetime.now(UTC).isoformat()


@router.post("/{swarm}/spec", status_code=201)
async def put_spec(swarm: str, body: dict, request: Request) -> dict:
    _check(swarm, body)
    doc = _signed(body)
    version = doc.get("version")
    if doc.get("swarm") != swarm:
        raise HTTPException(400, f"the spec is for swarm {doc.get('swarm')!r}")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise HTTPException(400, "version is an integer >= 1")
    if not await request.app.state.store.put_swarm_spec(swarm, version, body, _now()):
        raise HTTPException(409, "a spec version only moves forward")
    # the controller and the signer take it from their boxes like any order
    for box in ("controller", "signer"):
        _mail(request).post(current_org_id(), swarm, box, {"kind": "spec", "signed": body})
    return {"swarm": swarm, "version": version}


ONLINE_SECONDS = 60


@router.post("/{swarm}/check")
async def check(swarm: str, body: dict, request: Request) -> dict:
    """Before launch: which of the spec's machines are polling their boxes
    now, and whether the pools hold the replicas. The spec's own rules are
    checked again by the signer and every host; this is what only the plane
    can see."""
    _check(swarm, body)
    org, boxes = current_org_id(), _mail(request)
    doc = body.get("doc", body)

    def seen(box: str) -> dict:
        ago = boxes.polled_ago(org, swarm, box)
        return {"seen_seconds_ago": ago, "online": ago is not None and ago <= ONLINE_SECONDS}

    pools = [p for p in doc.get("pools") or () if isinstance(p, dict)]
    hosts = {str(h): seen(f"host.{h}") for p in pools for h in p.get("hosts") or ()}
    per = {str(h): int(p.get("slots_per_host") or 0) for p in pools for h in p.get("hosts") or ()}
    replicas = sum(int(ln.get("replicas") or 0) for ln in doc.get("lanes") or ()
                   if isinstance(ln, dict))
    # what each gate last signed about main: the browser verifies it against
    # the spec's gate_key; the plane only carries it
    main = {str(g): boxes.last(org, swarm, f"main.{g}") for g in doc.get("gate_pool") or ()}
    return {
        "hosts": hosts,
        "main": {g: m.get("signed") for g, m in main.items() if isinstance(m, dict)},
        "gates": {str(g): seen(f"gate.{g}") for g in doc.get("gate_pool") or ()},
        "signer": seen("signer"),
        "controller": seen("controller"),
        "replicas": replicas,
        "capacity": sum(per.values()),
        "capacity_online": sum(n for h, n in per.items() if hosts[h]["online"]),
    }


@router.get("/{swarm}/spec")
async def get_spec(swarm: str, request: Request) -> dict:
    found = await request.app.state.store.get_swarm(swarm)
    if found is None:
        raise HTTPException(404, f"no swarm {swarm!r}")
    return found["spec"]


@router.post("/{swarm}/commands", status_code=202)
async def post_command(swarm: str, body: dict, request: Request) -> dict:
    _check(swarm, body)
    _signed(body)
    if await request.app.state.store.get_swarm(swarm) is None:
        raise HTTPException(404, f"no swarm {swarm!r}")
    seq = _mail(request).post(current_org_id(), swarm, "commands",
                              {"kind": "command", "signed": body})
    return {"seq": seq}


@router.post("/{swarm}/mail/{box}", status_code=202)
async def post_mail(swarm: str, box: str, body: dict, request: Request) -> dict:
    _check(swarm, body)
    if not _BOX.match(box):
        raise HTTPException(400, "box: controller, signer, commands, host.<name>, gate.<name> "
                                 "or main.<gate>")
    if box == "commands":
        raise HTTPException(403, "commands come from an operator (POST …/commands)")
    return {"seq": _mail(request).post(current_org_id(), swarm, box, body)}


@router.get("/{swarm}/mail/{box}")
async def read_mail(swarm: str, box: str, request: Request, after: int = 0,
                    limit: int = 200) -> dict:
    if not _ID.match(swarm) or not _BOX.match(box):
        raise HTTPException(400, "bad swarm or box")
    return _mail(request).read(current_org_id(), swarm, box, after, max(1, min(limit, 500)))


@router.post("/{swarm}/report", status_code=204)
async def report(swarm: str, body: dict, request: Request) -> None:
    _check(swarm, body)
    store = request.app.state.store
    held = await store.get_swarm(swarm)
    if held is None:
        raise HTTPException(404, f"no swarm {swarm!r}")
    state = held["state"] or {"inbox": [], "exceptions": []}
    if isinstance(body.get("lanes"), dict):
        state["lanes"] = body["lanes"]
    for key in ("slots", "cohorts", "main", "sources", "exfil", "peers", "spend", "commands"):
        if isinstance(body.get(key), dict):
            state[key] = body[key]
    for key, cap in (("exceptions", EXCEPTIONS_MAX), ("inbox", INBOX_MAX)):
        new = [e for e in body.get(key) or () if isinstance(e, dict)]
        state[key] = (state.get(key, []) + [{**e, "ts": _now()} for e in new])[-cap:]
    if "spec_version" in body:
        state["controller_spec_version"] = body["spec_version"]
    state["reported_ts"] = _now()
    await store.put_swarm_state(swarm, state, _now())


@router.get("")
async def list_swarms(request: Request) -> dict:
    return {"swarms": await request.app.state.store.list_swarms()}


@router.get("/{swarm}")
async def get_swarm(swarm: str, request: Request) -> dict:
    found = await request.app.state.store.get_swarm(swarm)
    if found is None:
        raise HTTPException(404, f"no swarm {swarm!r}")
    return found
