"""The hosted swarm controller (plans M2, M3, M13).

The plane runs the controller's rounds. It holds no key, so it signs nothing.

**Inputs:**
- the operator's signed spec and narrowing commands. They are stored as the
  operator signed them, once they hold under their org's root (signed_docs);
  that grants nothing: the client's signer verifies them again under the root
  its machine pins;
- hosts' reports: free capacity, and the heartbeat, turns and tokens of the
  attempts they run. A report never names a slot's identity: the lane,
  variant, attempt and labels come from the controller's own spawn trace (M4).
  A host is the key that reports as it, until it falls silent.

**Each round** runs ``axor_core.kernel.controller.reconcile`` and turns its
events into orders that wait for the client's signer:
- ``spawn_order`` for a ``slot_spawn``;
- ``lease_order`` to renew a running attempt before its lease ends;
- a ``fence`` notice for a ``slot_fence`` or ``slot_recycle``, so the signer
  stops leasing that attempt.

**Hosts** take only signed orders. A slot whose spawn the signer refused is
not proposed again for ``REFUSAL_BACKOFF_S``; its lane's other slots go on.

One document per swarm holds the state (kept in rows: swarm_state). Every round
appends its events to a bounded trace, from which a run's decisions replay.
"""
from __future__ import annotations

import json
import logging
import re
import uuid
from typing import Any

from axor_core.kernel import swarm as sw
from axor_core.kernel.controller import Host, Slot, reconcile
from axor_core.kernel.org import Refusal

from axor_backend import signed_docs as sd
from axor_backend.swarm_state import TRACE_MAX

log = logging.getLogger(__name__)

LEASE_S = 900                 # the signer's lease_max
LEASE_ASK_S = 870             # what a renewal asks for: within lease_max with clock slack
LEASE_RENEW_S = 600           # renewed once less than this is left: a signer away ~10 min
LEASE_RETRY_S = 60.0          # a refused renewal is asked again no sooner
HOST_FORGET_S = 86_400.0
LOCAL_RUNTIMES = ("claude-code", "codex")     # the CLIs a laptop's swarm runs (axor-wrap)
STALE_S = 300.0               # a host or a heartbeat silent this long is gone
REFUSAL_BACKOFF_S = 600.0
REQUESTS_MAX = 20             # waiting for axor Keys at once, per swarm
ORDERS_MAX = 2000
ORDER_KEEP_S = 2 * LEASE_S    # an answered order this old orders nothing: its leases ended


def new_doc() -> dict[str, Any]:
    return {"spec": None, "commands": [], "hosts": {}, "slots": {}, "orders": [],
            "next": 1, "pub": 0, "rounds": 0, "backoff": {}, "trace": [], "refusals": [],
            "gates": []}


def effective(doc: dict[str, Any], *, capped: bool = True) -> Any:  # noqa: ANN401
    """The spec in force with the commands since, as the plane reads them,
    under the org ceiling (O2) unless ``capped`` is off: a command is checked
    against the spec's own numbers, as the signer checks it."""
    env = doc.get("spec")
    if not env:
        return Refusal("no spec")
    body = env["doc"]["body"]
    spec = sw.parse_signed_spec(body)
    if isinstance(spec, Refusal):
        return spec
    eff = sw.effective(spec)
    for cmd in doc.get("commands", []):
        got = sw.apply_command(eff, cmd["doc"]["body"])
        if not isinstance(got, Refusal):
            eff = got
    ceiling = doc.get("ceiling")
    if capped and ceiling:
        cap = sw.parse_ceiling(ceiling["doc"]["body"].get("ceiling"))
        eff = sw.cap(eff, None if isinstance(cap, Refusal) else cap)
    return eff


HOUR_S, SLICE_S = 3600.0, 300


def _take_spent(doc: dict[str, Any], host: str, total: Any, now: float) -> None:  # noqa: ANN401
    """The tokens a host's agents took: ``total`` since that host began (one
    that lost its count begins anew), here added up over all hosts."""
    if not isinstance(total, int) or isinstance(total, bool) or total < 0:
        return
    held = doc.setdefault("spent", {"total": 0, "slices": {}, "by": {}})
    was = held["by"].get(host, 0)
    new = total - was if total >= was else total
    held["by"][host] = total
    held["slices"] = {at: n for at, n in held["slices"].items() if int(at) > now - HOUR_S - SLICE_S}
    if new:
        at = str(int(now) // SLICE_S * SLICE_S)
        held["total"] += new
        held["slices"][at] = held["slices"].get(at, 0) + new


def spent(doc: dict[str, Any], now: float) -> dict[str, int]:
    """Tokens of the whole swarm, without cache reads: in the last hour and in all."""
    held = doc.get("spent") or {"total": 0, "slices": {}}
    return {"hour": sum(n for at, n in held["slices"].items() if int(at) > now - HOUR_S),
            "total": held["total"]}


def _limits(eff: Any) -> dict[str, int]:  # noqa: ANN401
    # an axor-core from before budgets were in tokens has none
    return {"hour": getattr(eff, "tokens_per_hour", 0),
            "total": getattr(eff.spec, "tokens_total", 0)}


def _at_limit(doc: dict[str, Any], eff: Any, now: float) -> str:  # noqa: ANN401
    """Which token limit is reached: "hour", "total" or ""."""
    took, limits = spent(doc, now), _limits(eff)
    return next((k for k in ("total", "hour") if limits[k] and took[k] >= limits[k]), "")


def trust_of(doc: dict[str, Any], now: float) -> dict[str, Any] | None:
    """The org root this swarm is under: pinned with its first spec. A swarm
    from before roots were pinned is under its spec's, if the spec holds."""
    if doc.get("trust") is None and doc.get("spec"):
        old = sd.learn(None, doc.get("org"), int(now))
        if old and not isinstance(sd.holds(old, doc["spec"], int(now), as_signed=True), str):
            doc["trust"] = old
    return doc.get("trust")


def _stands(doc: dict[str, Any], what: str, now: float) -> dict[str, Any] | None:
    """The spec or ceiling held, if it holds: one stored before the plane
    verified may be nobody's, and its ``seq`` then keeps no real one out."""
    held, trust = doc.get(what), doc.get("trust")
    if not held or trust is None or isinstance(
            sd.holds(trust, held, int(now), as_signed=True), str):
        return None
    return held


CEILINGS_WAITING = 5


def take_ceiling(doc: dict[str, Any], env: Any, now: float,  # noqa: ANN401
                 *, verify: bool = True) -> str | None:
    """The org ceiling, as an org admin signed it: a newer version only. A
    new swarm's ceiling comes before its spec, and with it the org's root: it
    waits for the spec, and is checked then."""
    try:
        body = env["doc"]["body"]
        seq = body["seq"]
    except (TypeError, KeyError):
        return "not a signed document"
    if body.get("kind") != "org_ceiling" or not isinstance(seq, int) or isinstance(seq, bool):
        return "not an org ceiling with its seq"
    parsed = sw.parse_ceiling(body.get("ceiling"))
    if isinstance(parsed, Refusal):
        return parsed.reason
    kept = {"doc": env["doc"], "chain": env.get("chain")}
    held = doc.get("ceiling")
    if verify:
        trust = trust_of(doc, now)
        if trust is None:
            waiting = [c for c in doc.get("ceilings_waiting", []) if c != kept]
            doc["ceilings_waiting"] = [*waiting, kept][-CEILINGS_WAITING:]
            return None
        got = sd.holds(trust, env, int(now))
        if isinstance(got, str):
            return f"the org ceiling was not taken: {got}"
        held = _stands(doc, "ceiling", now)
    if held and seq == held["doc"]["body"]["seq"]:
        return None                       # posted again (a new swarm's spec brings it)
    if held and seq < held["doc"]["body"]["seq"]:
        return "not newer than the ceiling in force"
    doc["ceiling"] = kept
    return None


def take_spec(doc: dict[str, Any], swarm: str, env: Any, now: float,  # noqa: ANN401
              *, verify: bool = True) -> str | None:
    """Store a spec version its operator signed. Returns why not, or None.
    ``verify`` is off only on a plane that takes unsigned commands
    (AXOR_ALLOW_UNSIGNED, a development plane)."""
    try:
        body = env["doc"]["body"]
        seq = body["seq"]
    except (TypeError, KeyError):
        return "a spec is a signed document {doc, chain}"
    if body.get("kind") != "spec" or body.get("swarm") != swarm:
        return "not this swarm's spec"
    if not isinstance(seq, int) or isinstance(seq, bool):
        return "a spec names its seq"
    held, trust, first = doc.get("spec"), None, False
    if verify:
        pinned = trust_of(doc, now)
        first = pinned is None
        trust = sd.learn(pinned, env.get("org"), int(now))
        if trust is None:
            return f"the spec was not taken: {sd.NO_ROOT}"
        if not first:
            doc["trust"] = trust          # what its own org's keys signed since
            if sd.another_root(trust, env.get("org")):
                return f"the spec was not taken: {sd.ANOTHER_ROOT}"
        got = sd.holds(trust, env, int(now))
        if isinstance(got, str):
            return f"the spec was not taken: {got}"
        if body.get("namespace") != f"{got.namespace}/swarm/{swarm}":
            return "the spec was not taken: it is outside its signer's namespace for this swarm"
        held = _stands(doc, "spec", now)
        if held and held["doc"]["body"]["namespace"] != body["namespace"]:
            owner = str(held["doc"]["body"]["namespace"]).split("/")[1]
            return (f"swarm {swarm} is {owner}'s: they sign its versions, or an owner or admin "
                    "of the workspace resets it on its page")
    if held and seq <= held["doc"]["body"]["seq"]:
        return "not newer than the version in force"
    parsed = sw.parse_signed_spec(body, seq)
    if isinstance(parsed, Refusal):
        return parsed.reason
    doc["spec"] = {"doc": env["doc"], "chain": env.get("chain")}
    if isinstance(env.get("org"), dict):
        doc["org"] = env["org"]     # the org's word that it is current, for the signer
    doc["commands"] = []          # commands are bound to the version they were signed for
    if first:
        doc["trust"] = trust
        # what came before the root was known is checked now, the newest standing
        came = [c for c in (doc.pop("ceiling", None), *doc.pop("ceilings_waiting", [])) if c]
        for c in came:
            why = take_ceiling(doc, c, now)
            if why:
                log.warning("swarm %s: a ceiling that waited for its spec: %s", swarm, why)
    return None


def take_command(doc: dict[str, Any], env: Any, now: float,  # noqa: ANN401
                 *, verify: bool = True) -> str | None:
    eff = effective(doc, capped=False)
    if isinstance(eff, Refusal):
        return eff.reason
    try:
        body = env["doc"]["body"]
    except (TypeError, KeyError):
        return "a command is a signed document {doc, chain}"
    if body.get("kind") != "command":
        return "not a command"
    if verify:
        trust = trust_of(doc, now)
        if trust is None or _stands(doc, "spec", now) is None:
            return "the command was not taken: the spec in force is not signed; sign it again"
        got = sd.holds(trust, env, int(now))
        if isinstance(got, str):
            return f"the command was not taken: {got}"
        why = _outside(doc, body)
        if why:
            return f"the command was not taken: {why}"
    got = sw.apply_command(eff, body)
    if isinstance(got, Refusal):
        return got.reason
    doc["commands"].append({"doc": env["doc"], "chain": env.get("chain")})
    return None


def _outside(doc: dict[str, Any], body: dict[str, Any]) -> str | None:
    """Why a command that holds is not this swarm's, as its signer says it: it
    is the swarm owner's or the org's brake, and one whose signer is bound to
    a scope commands only that."""
    of = doc["spec"]["doc"]["body"]
    if not (sd.within(body.get("namespace"), of["namespace"])
            or sd.within(body.get("namespace"), "org")):
        return "it is outside the swarm's namespace"
    scope, selector = body.get("scope") or {}, body.get("selector")
    if not isinstance(scope, dict) or not isinstance(selector, dict):
        return "its scope and selector are maps"
    if scope.get("swarm", of["swarm"]) != of["swarm"]:
        return "its signer is bound to another swarm"
    for k, v in scope.items():
        if k in sw.SELECTOR_KEYS and selector.get(k) != v:
            return f"it is outside its signer's {k}"
    if set(scope) & sw.SELECTOR_KEYS and body.get("action") == "halt_merge_train":
        return "a signer bound to a selector cannot halt the whole swarm's merges"
    return None


def reset(doc: dict[str, Any]) -> None:
    """Forget what was signed for this name and which org it is under: the
    next signed spec starts it anew, under its own org's root. What runs is
    fenced; the slots keep their place, so a lane of the new spec goes on
    from the attempts the signer knows."""
    for s in doc["slots"].values():
        if s["state"] in ("ordered", "signed"):
            _fence(doc, s, s["attempt"])
    for k in ("trust", "org", "ceiling", "ceilings_waiting", "spent"):
        doc.pop(k, None)
    doc["spec"], doc["commands"], doc["hosts"] = None, [], {}


class Taken(ValueError):  # noqa: N818 - said to the host as it is
    """Another key reports as this host."""


def report(doc: dict[str, Any], host: str, body: dict[str, Any], now: float,
           key: str = "", *, gone: str | None = None) -> None:
    """A host's word: its capacity, and how its attempts are doing. Only the
    attempts the controller placed on this host are updated.

    ``key`` is what it reports with. The first to report as a host is that
    host: another key takes the name only once it has been silent for
    ``STALE_S`` (its agents are given up by then) or its key was revoked
    (``gone``). Raises :class:`Taken` otherwise: one computer never speaks
    for another's agents, nor ends them."""
    free, said_slots = body.get("free", 0), body.get("slots") or {}
    if not isinstance(free, int) or isinstance(free, bool) or not isinstance(said_slots, dict):
        raise ValueError("a report is {pool, free: int, gate, slots: {slot: {...}}}")
    held = doc["hosts"].get(host) or {}
    if held.get("key", key) not in (key, gone) and now - held["seen"] <= STALE_S:
        raise Taken(f"another computer reports as {host} in this swarm: give this one its own "
                    f"name, or wait {int(STALE_S // 60)} minutes after that one stops")
    doc["hosts"][host] = {"pool": str(body.get("pool", ""))[:64], "free": max(0, free),
                          "gate": bool(body.get("gate", False)), "seen": now, "key": key}
    _take_spent(doc, host, body.get("spent"), now)
    for s in doc["slots"].values():
        if s["host"] == host:              # in any attempt: its place there is taken
            s["here"] = s["slot"] in said_slots
    for name, said in said_slots.items():
        s = doc["slots"].get(name)
        if s is None or s["host"] != host or s["state"] != "signed" or \
                not isinstance(said, dict) or said.get("attempt") != s["attempt"]:
            continue
        s["heartbeat"] = now
        s["started"] = s["started"] or now
        for k in ("turns", "tokens"):
            v = said.get(k, 0)
            if isinstance(v, int) and not isinstance(v, bool):
                s[k] = max(s[k], v)
    if body.get("fresh") is True:
        # a host that just started: what ran under the one before it is gone,
        # and its slots are placed again now, not after its silence
        for s in doc["slots"].values():
            if s["host"] == host and s["state"] == "signed" and s["slot"] not in said_slots:
                _fence(doc, s, s["attempt"])


def _order(doc: dict[str, Any], kind: str, body: dict[str, Any], host: str) -> None:
    doc["orders"].append({"n": doc["next"], "kind": kind, "host": host, "status": "pending",
                          "order": {"kind": kind, **body}})
    doc["next"] += 1
    if kind == "fence":
        _publish(doc, doc["orders"][-1])
    # what is answered goes first; a pending order is never dropped
    done = [o["n"] for o in doc["orders"] if o["status"] != "pending"]
    over = set(done[:max(0, len(doc["orders"]) - ORDERS_MAX)])
    if over:
        doc["orders"] = [o for o in doc["orders"] if o["n"] not in over]


def _forget_orders(doc: dict[str, Any], now: float) -> None:
    """Drop the answered orders that no host has a use for: refused ones, a
    renewal a later one of the same attempt replaced, and those older than any
    lease (a host away that long has ended its agents by itself)."""
    renewed: dict[tuple[Any, Any], int] = {}
    for o in doc["orders"]:
        if o["status"] != "pending":
            o.setdefault("at", now)              # one from before they were dated
        if o["kind"] == "lease_order" and o["status"] == "signed":
            of = (o["order"]["slot"], o["order"]["attempt"])
            renewed[of] = max(renewed.get(of, 0), o["pub"])

    def of_use(o: dict[str, Any]) -> bool:
        if o["status"] == "pending":
            return True
        if o["status"] == "refused" or now - o["at"] > ORDER_KEEP_S:
            return False
        return o["kind"] != "lease_order" or \
            o["pub"] == renewed[o["order"]["slot"], o["order"]["attempt"]]

    doc["orders"] = [o for o in doc["orders"] if of_use(o)]


def _publish(doc: dict[str, Any], o: dict[str, Any]) -> None:
    """What a host may now read gets the next place in the hosts' feed: a
    host's cursor never passes an order that was still waiting."""
    doc["pub"] = doc.get("pub", 0) + 1
    o["pub"] = doc["pub"]


def _fence(doc: dict[str, Any], s: dict[str, Any], attempt: int) -> None:
    s["state"] = "fenced"
    _order(doc, "fence", {"slot": s["slot"], "attempt": attempt}, s["host"])


def _coming(doc: dict[str, Any], host: str) -> int:
    """The agents ordered for this host that it has not reported yet: each
    takes one of the places its last report calls free. One whose slot the
    host still runs in an older attempt takes that one's place."""
    return sum(1 for s in doc["slots"].values()
               if s["host"] == host and s["state"] in ("ordered", "signed")
               and not s["started"] and not s.get("here"))


def advance(doc: dict[str, Any], now: float) -> list[dict[str, Any]]:
    """One controller round. Returns its events."""
    _forget_orders(doc, now)
    eff = effective(doc)
    if isinstance(eff, Refusal):
        return []
    if _at_limit(doc, eff, now):
        eff.held.append(("drain", {}))     # what runs is finished, nothing new begins
    hosts = [Host(h, v["pool"], max(0, v["free"] - _coming(doc, h))
                  if now - v["seen"] <= STALE_S else 0, v["gate"])
             for h, v in sorted(doc["hosts"].items())]
    # An attempt waiting for a signature counts as running until a lease's
    # span passes. A fenced or refused slot is passed as dead: it keeps its
    # place, and its next attempt follows the last one the signer signed.
    # An attempt still waiting for its signature is alive: nothing runs yet,
    # and the signer may be away (a closed laptop).
    # So is one held back after a refusal: it keeps its place in the lane, is
    # not placed again yet and takes no room on a host from the others.
    backoff = doc["backoff"] = {k: until for k, until in doc["backoff"].items() if now < until}

    def back(s: dict[str, Any]) -> bool:
        return s["slot"] in backoff and s["state"] in ("fenced", "refused")

    def dead(s: dict[str, Any]) -> bool:
        return s["state"] in ("fenced", "refused") and not back(s)

    waiting = {s["slot"] for s in doc["slots"].values() if s["state"] == "ordered" or back(s)}
    slots = [Slot(s["slot"], s["lane"], s["variant"], s["attempt"], s["host"],
                  lease_until=0.0 if dead(s) else (now + LEASE_S if s["slot"] in waiting
                                                  else s["lease_until"]),
                  heartbeat=0.0 if dead(s) else (now if s["slot"] in waiting
                                                 else s["heartbeat"]),
                  # one held back has no lifetime to reach
                  **({} if back(s) else {k: s[k] for k in ("turns", "tokens", "started")}))
             for s in doc["slots"].values()]
    rnd = reconcile(eff, slots, hosts, now, stale_after=STALE_S)
    events = []
    for e in rnd.events:
        s = doc["slots"].get(e["slot"])
        if e["kind"] in ("slot_fence", "slot_recycle"):
            if s is None or s["attempt"] != e["attempt"]:
                continue
            # a fenced slot keeps its place (its next attempt follows the
            # signer's), so a lane scaled down and back up resumes it
            if s["state"] in ("ordered", "signed"):
                _fence(doc, s, e["attempt"])
                events.append(e)
        elif e["kind"] == "slot_spawn":
            doc["slots"][e["slot"]] = {
                "slot": e["slot"], "lane": e["lane"], "variant": e["variant"],
                "attempt": e["attempt"], "host": e["host"], "state": "ordered",
                "labels": e["labels"], "heartbeat": now, "lease_until": now + LEASE_S,
                "started": 0.0, "turns": 0, "tokens": 0,
                "here": bool(s and s["host"] == e["host"] and s.get("here"))}
            _order(doc, "spawn_order", {
                "slot": e["slot"], "lane": e["lane"], "variant": e["variant"],
                "attempt": e["attempt"], "host": e["host"],
                "template": e["labels"]["template"]}, e["host"])
            events.append(e)
    pending = {(o["order"].get("slot"), o["kind"]) for o in doc["orders"]
               if o["status"] == "pending"}
    for s in doc["slots"].values():
        if s["state"] == "signed" and s["lease_until"] - now < LEASE_RENEW_S and \
                (s["slot"], "lease_order") not in pending and \
                now - s.get("lease_refused", 0.0) >= LEASE_RETRY_S:
            _order(doc, "lease_order", {"slot": s["slot"], "attempt": s["attempt"],
                                        "until": int(now + LEASE_ASK_S)}, s["host"])
    for h in [h for h, v in doc["hosts"].items() if now - v["seen"] > HOST_FORGET_S]:
        del doc["hosts"][h]
    if events:
        doc["rounds"] = doc.get("rounds", 0) + 1
        doc["trace"].append({"n": doc["rounds"], "ts": now, "events": events,
                             "unplaced": rnd.unplaced})
        del doc["trace"][:-TRACE_MAX]
    return events


def signed(doc: dict[str, Any], n: int, answer: dict[str, Any], now: float) -> str | None:
    """The signer's answer to order ``n``: ``{signed: envelope}`` or
    ``{refused: why}``. The plane checks only that a signed envelope is the
    order it asked for. The host verifies the signature."""
    o = next((x for x in doc["orders"] if x["n"] == n), None)
    if o is None or o["status"] != "pending":
        return "no such pending order"
    if o["kind"] == "fence":
        o["status"] = "seen"
        return None
    s = doc["slots"].get(o["order"].get("slot", ""))
    if "refused" in answer:
        o["status"], o["why"] = "refused", str(answer["refused"])[:300]
        doc["refusals"].append({"ts": now, "n": n, "kind": o["kind"], "why": o["why"]})
        del doc["refusals"][:-200]
        if s is not None:
            _follow(doc, s, o, answer.get("held"), now)
        return None
    env = answer.get("signed")
    try:
        body = env["doc"]["body"]
    except (TypeError, KeyError):
        return "an answer is {signed: envelope} or {refused: why}"
    want = o["order"]
    if body.get("kind") != o["kind"] or any(
            body.get(k) != want[k] for k in ("slot", "attempt") if k in want):
        return "the envelope is not this order"
    o["status"], o["envelope"] = "signed", env
    _publish(doc, o)
    if s is None:
        return None
    current = s["attempt"] == want.get("attempt")
    if o["kind"] == "spawn_order":
        if current and s["state"] == "ordered":
            s["state"] = "signed"
            s["lease_until"] = min(_num(body.get("not_after")), now + LEASE_S)
            s["heartbeat"] = now
        else:
            # signed for an attempt the plane has fenced or moved past: the
            # signer now holds it live, so it is fenced again
            _order(doc, "fence", {"slot": s["slot"], "attempt": want["attempt"]}, o["host"])
    elif o["kind"] == "lease_order" and current and s["state"] == "signed":
        s["lease_until"] = min(_num(body.get("until")), now + LEASE_S)
    return None


def _num(value: Any) -> float:  # noqa: ANN401
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) \
        else 0.0


def _follow(doc: dict[str, Any], s: dict[str, Any], o: dict[str, Any], held: Any,  # noqa: ANN401
            now: float) -> None:
    """After a refusal the plane follows what the signer holds for the slot:
    its last signed attempt, fenced first if the signer still holds it live."""
    if o["kind"] == "lease_order":
        s["lease_refused"] = now
    if o["kind"] != "spawn_order":
        return
    doc["backoff"][s["slot"]] = now + REFUSAL_BACKOFF_S
    if isinstance(held, dict) and isinstance(held.get("attempt"), int):
        s["attempt"] = held["attempt"]
        if held.get("live"):
            _fence(doc, s, held["attempt"])
            return
    elif s["attempt"] == o["order"]["attempt"]:
        s["attempt"] -= 1
    s["state"] = "refused"


GATES_MAX = 200


CHECKS_MAX = 50


def take_gate(doc: dict[str, Any], env: Any) -> str | None:  # noqa: ANN401
    """A gate runner's signed result (M7), kept for the console (U8). The
    plane checks its shape and keeps only what the console shows, bounded;
    the signer verifies the signature before a merge."""
    try:
        body = env["doc"]["body"]
    except (TypeError, KeyError):
        return "a gate result is a signed document {doc, chain}"
    if not isinstance(body, dict) or body.get("kind") != "gate_result" or \
            body.get("verdict") not in ("pass", "fail"):
        return "not a gate result"

    def text(k: str, need: bool) -> str | None:
        v = body.get(k)
        if isinstance(v, str) and v:
            return v[:120]
        if need:
            raise ValueError(f"a gate result names its {k}")
        return None

    try:
        kept = {"doc_id": text("doc_id", True), "head_sha": text("head_sha", True),
                "base_sha": text("base_sha", True), "repo": text("repo", False),
                "lane": text("lane", False), "isolation": text("isolation", False),
                "verdict": body["verdict"],
                "issued_at": body.get("issued_at") if isinstance(body.get("issued_at"), int)
                else None}
    except ValueError as exc:
        return str(exc)
    checks = body.get("checks")
    if not isinstance(checks, list) or not all(
            isinstance(c, dict) and isinstance(c.get("kind"), str)
            and isinstance(c.get("holds"), bool) and isinstance(c.get("reason"), str)
            for c in checks):
        return "checks are a list of {kind, holds, reason}"
    kept["checks"] = [{"kind": c["kind"][:40], "holds": c["holds"], "reason": c["reason"][:300]}
                      for c in checks[:CHECKS_MAX]]
    gates = doc.setdefault("gates", [])
    held = next((g for g in gates if g["doc_id"] == kept["doc_id"]), None)
    if held is not None:
        return None if held == kept else "another result under the same doc_id"
    gates.append(kept)
    del gates[:-GATES_MAX]
    return None


def for_signer(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """What waits for the client's signer, in order: a ``fence`` is for its
    ``fenced()``, the rest for its ``sign()``."""
    return [{"n": o["n"], "order": o["order"]} for o in doc["orders"]
            if o["status"] == "pending"]


def ask(doc: dict[str, Any], swarm: str, body: Any, now: float) -> str:  # noqa: ANN401
    """A signing request the console composed (U4, U5, U7): a spec version or
    a narrowing command, checked as the signer will check it, waiting for
    axor Keys. Keys shows it in its own words and signs it; nothing here is
    authority. Returns its id; raises ValueError when it would not hold."""


    if not isinstance(body, dict) or body.get("kind") not in (
            "spec", "command", "launch", "finish", "factory", "go", "route"):
        raise ValueError("a signing request is {kind: spec | command | launch | finish | "
                         "factory | go | route, ...}")
    item: dict[str, Any]
    if body["kind"] == "route":              # a new version of its checkpoints, over the one walked
        item = {"kind": "route", "gates": _gates(body.get("gates"))}
    elif body["kind"] == "factory":
        item = _factory(body)
    elif body["kind"] == "go":               # an issue the factory waits with goes on
        n, work = body.get("issue"), body.get("item")
        if work is not None:
            # work from the person's own tools (docs/outside-tools-v0.1.md §4):
            # a go is a person's, signed as an issue's is
            if not isinstance(work, str) or not re.fullmatch(r"w-[a-z0-9]{4,32}", work) \
                    or n is not None:
                raise ValueError("a go names the issue by its number, or the work from your "
                                 "tools by its id (w-…)")
            item = {"kind": "go", "repo": _repo(body), "item": work}
        else:
            if not isinstance(n, int) or isinstance(n, bool) or n < 1:
                raise ValueError("a go names the issue by its number")
            item = {"kind": "go", "repo": _repo(body), "issue": n}
        for r in doc.get("requests") or []:  # pressed again, or on another device
            if r["status"] == "pending" and all(r.get(k) == v for k, v in item.items()):
                return r["id"]
    elif body["kind"] in ("spec", "launch"):
        spec, got = _spec(body.get("spec"), swarm)
        item = {"kind": "spec", "spec": spec}
        if body["kind"] == "launch":
            if not any(v.get("runtime") in LOCAL_RUNTIMES for v in got.variants.values()):
                raise ValueError("say which agent the lanes run: give a variant the runtime "
                                 + " or ".join(LOCAL_RUNTIMES))
            agents = sum(n for lane in got.lanes.values() for n in lane.replicas.values())
            item = {"kind": "launch", "spec": spec,
                    **_launch(swarm, {"slots": min(64, max(1, agents)), **body}),
                    # its checkpoints as its owner writes them; none: its lead's planner writes them
                    **({"route": _gates(body["route"])} if body.get("route") else {})}
    elif body["kind"] == "finish":           # its program's checks again, then the PR to main
        item = {"kind": "finish"}
    else:
        eff = effective(doc, capped=False)
        if isinstance(eff, Refusal):
            raise ValueError("no spec in force: nothing to command")
        cmd = {"action": body.get("action"), "selector": body.get("selector"),
               "params": body.get("params") or {}}
        # an axor-core from before it could tell takes them as it did
        why = getattr(sw, "not_enforced", lambda _p: "")(cmd["params"])
        if why:
            raise ValueError(why)
        got = sw.apply_command(eff, {**cmd, "swarm": swarm, "spec_seq": eff.spec.seq,
                                     "doc_id": "request"})
        if isinstance(got, Refusal):
            raise ValueError(got.reason)
        item = {"kind": "command", **cmd}
    waiting = doc.setdefault("requests", [])
    waiting[:] = [r for r in waiting if r["status"] == "pending"][-(REQUESTS_MAX - 1):]
    rid = uuid.uuid4().hex[:12]
    waiting.append({"id": rid, "status": "pending", "asked_at": now, **item})
    return rid


ROUTES_MAX = 20                # versions of a swarm's checkpoints kept
_WORLD = ("tests_pass", "test_fails_at_base", "file_exists")
_SCHEMAS = ("yesno", "number", "path", "enum")


def _gates(gates: Any) -> list[dict[str, Any]]:  # noqa: ANN401
    """Checkpoints as the console wrote them: their shape. Whether they hold is
    the signer's word (agents/checkpoints.held), and the kernel's when it walks them."""
    if not isinstance(gates, list) or not 1 <= len(gates) <= 5:
        raise ValueError("a route is 1 to 5 checkpoints, in order")
    return [_gate(g) for g in gates]


def _words(v: Any, most: int) -> str:  # noqa: ANN401
    if not isinstance(v, str) or not v.strip() or len(v) > most or not v.isprintable():
        raise ValueError(f"a checkpoint's words are one line of at most {most} characters")
    return v.strip()


def _gate(g: Any) -> dict[str, Any]:  # noqa: ANN401
    if not isinstance(g, dict) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", str(g.get("id") or "")):
        raise ValueError("a checkpoint has an id of letters, digits, - and _")
    world = g.get("world")
    if not isinstance(world, list) or not 1 <= len(world) <= 4 or any(
            not isinstance(w, dict) or w.get("kind") not in _WORLD
            or not isinstance(w.get("args", {}), dict) for w in world):
        raise ValueError(f"checkpoint {g['id']}: checked by one to four of {', '.join(_WORLD)}")
    qs = g.get("questions") or []
    if not isinstance(qs, list) or len(qs) > 3 or any(
            not isinstance(q, dict) or q.get("schema") not in _SCHEMAS for q in qs):
        raise ValueError(f"checkpoint {g['id']}: up to three questions, each answered as "
                         f"one of {', '.join(_SCHEMAS)}")
    attempts = g.get("attempts", 2)
    if not isinstance(attempts, int) or isinstance(attempts, bool) or not 1 <= attempts <= 10:
        raise ValueError(f"checkpoint {g['id']}: 1 to 10 attempts")
    return {"id": g["id"], "goal": _words(g.get("goal"), 400),
            "world": [{"kind": w["kind"], "args": {str(k): _words(v, 300)
                                                   for k, v in (w.get("args") or {}).items()}}
                      for w in world],
            "outputs": [{"name": _words(o.get("name"), 40), "kind": o.get("kind")}
                        for o in g.get("outputs") or []
                        if isinstance(o, dict) and o.get("kind") in ("test", "file")],
            "questions": [_question(i, q) for i, q in enumerate(qs)],
            "attempts": attempts, **({"ask": False} if g.get("ask") is False else {})}


def _question(i: int, q: dict[str, Any]) -> dict[str, Any]:
    return {"id": f"q{i}", "text": _words(q.get("text"), 300), "schema": q["schema"],
            "expected": _words(str(q.get("expected") or ""), 200),
            **({"choices": [_words(c, 100) for c in q.get("choices") or []]}
               if q["schema"] == "enum" else {}),
            **({"sure": True} if q.get("sure") is True else {})}


def take_route(doc: dict[str, Any], env: Any, now: float,  # noqa: ANN401
               *, verify: bool = True) -> str | None:
    """A version of a swarm's checkpoints its owner signed. Over which version
    it goes, the swarm's own computer says (axor_core.kernel.route.revise)."""
    from axor_core.contracts.route import Route

    try:
        body = env["doc"]["body"]
    except (TypeError, KeyError):
        return "a route is a signed document {doc, chain}"
    if body.get("kind") != "route" or not body.get("run_id") or not body.get("previous"):
        return "not a version of a route: it names the run and the version it replaces"
    try:
        Route.from_body(body.get("route") or {})
    except ValueError as exc:
        return f"not a route: {exc}"
    if verify:
        trust = trust_of(doc, now)
        if trust is None or _stands(doc, "spec", now) is None:
            return "the route was not taken: the spec in force is not signed; sign it again"
        got = sd.holds(trust, env, int(now))
        if isinstance(got, str):
            return f"the route was not taken: {got}"
        if not sd.within(body.get("namespace"), doc["spec"]["doc"]["body"]["namespace"]):  # noqa: E501
            return "the route was not taken: it is outside the swarm's namespace"
    kept = [*(doc.get("routes") or []), {"doc": env["doc"], "chain": env.get("chain")}]
    doc["routes"] = kept[-ROUTES_MAX:]
    return None


def _spec(spec: Any, swarm: str) -> tuple[dict[str, Any], Any]:  # noqa: ANN401
    """A spec as it would be signed for ``swarm``, and as the kernel reads it."""
    if not isinstance(spec, dict):
        raise ValueError("a spec request carries the spec")
    spec = {**{k: v for k, v in spec.items() if k in sw._SPEC_KEYS}, "swarm": swarm}
    got = sw.parse_spec(spec, 1)
    if isinstance(got, Refusal):
        raise ValueError(got.reason)
    return spec, got


def lanes_of(spec: Any) -> dict[str, Any]:  # noqa: ANN401
    """The lanes a new swarm starts with, for no swarm yet: they hold."""
    kept, got = _spec(spec, "settings")
    if got.composition is None:
        raise ValueError("a swarm's settings are the lanes its lead starts agents in")
    return {k: v for k, v in kept.items() if k != "swarm"}


def _repo(body: dict[str, Any]) -> str:
    repo = body.get("repo")
    if not isinstance(repo, str) \
            or not re.fullmatch(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}", repo):
        raise ValueError("the repository is owner/name")
    return repo


def _factory(body: dict[str, Any]) -> dict[str, Any]:
    """Lead a repository's labelled issues to pull requests, or stop: the
    machine whose Keys signs it does it by itself from then on (axor-wrap's
    agents/factory). That machine reads the settings strictly and says them in
    its own words; here they are only a map of a sane size."""
    if not body.get("on"):
        return {"kind": "factory", "repo": _repo(body), "on": False}
    settings = body.get("settings")
    if not isinstance(settings, dict) or len(json.dumps(settings)) > 8000:
        raise ValueError("a factory carries its settings")
    return {"kind": "factory", "repo": _repo(body), "on": True, "settings": settings,
            **_where(body, unchecked=True)}


def _where(body: dict[str, Any], *, unchecked: bool = False) -> dict[str, str]:
    """``unchecked``: an empty check is the machine's to find (a factory's)."""
    checkout, check = body.get("checkout"), body.get("check")
    if not isinstance(checkout, str) or not checkout.strip() or len(checkout) > 1000:
        raise ValueError("a launch names the checkout on the machine (a path)")
    if not isinstance(check, str) or not (check.strip() or unchecked) or len(check) > 1000:
        raise ValueError("a launch names the gate's check command, e.g. pytest -q")
    return {"checkout": checkout.strip(), "check": check.strip()}


def _launch(swarm: str, body: dict[str, Any]) -> dict[str, Any]:
    """Start: the swarm runs a program of its own (a program of one member),
    on the machine whose Keys signs it, in its checkout there, its gate
    running ``check``."""
    from axor_core.kernel import program as pg

    task = body.get("program")
    if not isinstance(task, dict):
        raise ValueError("a launch names its program: feature, repo and workstreams")
    work = {"feature": str(task.get("feature") or ""), "repo": str(task.get("repo") or ""),
            "workstreams": task.get("workstreams"),
            **{k: task.get(k) or {} for k in ("after", "checks", "asks")}}
    why = pg.single_swarm_holds(swarm, **work)
    if why:
        raise ValueError(why)
    where, slots = _where(body), body["slots"]
    if not isinstance(slots, int) or not 1 <= slots <= 64:
        raise ValueError("slots is 1 to 64 agents at once")
    return {"program": work, **where, "slots": slots}


def close(doc: dict[str, Any], rid: str, status: Any) -> str | None:  # noqa: ANN401
    """axor Keys signed (``done``) or declined a request."""
    if status not in ("done", "declined"):
        raise ValueError("a request closes as done or declined")
    for r in doc.get("requests", []):
        if r["id"] == rid and r["status"] == "pending":
            r["status"] = status
            return None
    return "no such request waiting"


def documents(doc: dict[str, Any]) -> dict[str, Any]:
    """What the operator signed, as signed: for the client's signer and for
    axor Keys to show a change against."""
    return {"spec": doc.get("spec"), "commands": doc.get("commands", []),
            "org": doc.get("org"), "ceiling": doc.get("ceiling"), "routes": doc.get("routes") or []}


def for_host(doc: dict[str, Any], host: str, after: int) -> list[dict[str, Any]]:
    """The signed orders for a host, and the fences: only what a signer
    signed reaches a host."""
    out = [{"pub": o["pub"], "kind": o["kind"],
            **({"fence": o["order"]} if o["kind"] == "fence" else {"signed": o["envelope"]})}
           for o in doc["orders"] if o["host"] == host and o.get("pub", 0) > after]
    return sorted(out, key=lambda x: x["pub"])


def _composed(eff: Any) -> dict[str, Any]:  # noqa: ANN401
    """The lanes a lead starts agents in, as commands and the org's ceiling
    leave them; who runs in them its own computer tells (programs.view)."""
    from axor_core.kernel import composition as comp

    c, caps = eff.composition, comp.lane_caps(eff.composition)
    lanes = [{
        "name": k, "template": r.template, "runs": c.templates[r.template].get("runtime", ""),
        "model": c.templates[r.template].get("model", ""),
        "cap": caps[k], "tokens": comp.lane_tokens(c, k),
        "share": r.share, "min": r.min, "part": r.tokens,
        "hosts": list(r.hosts), "paths": list(r.paths), "into": list(r.spawn_into),
        "reads": k == c.review, "held": bool(eff.lane_held.get(k))} for k, r in c.lanes.items()]
    return {"agents": c.agents, "spawns_total": c.spawns_total, "run_tokens": c.run_tokens,
            "lanes": lanes}


def view(doc: dict[str, Any], now: float) -> dict[str, Any]:
    """What the console shows (U5): the spec in force and its narrowing, the
    slots, the hosts, the refusals."""
    eff = effective(doc)
    lanes = {} if isinstance(eff, Refusal) else {
        name: {"replicas": dict(st.replicas), "paused": "pause" in st.held,
               "draining": "drain" in st.held, "stopped": "stop" in st.held,
               "quarantined": "quarantine" in st.held, "open_prs": st.open_prs}
        for name, st in sorted(eff.lanes.items())}
    return {
        "spec_seq": None if isinstance(eff, Refusal) else eff.spec.seq,
        "merge_halted": False if isinstance(eff, Refusal) else eff.merge_halted,
        "lanes": lanes,
        **({"composition": _composed(eff)}
           if not isinstance(eff, Refusal) and eff.composition else {}),
        "tokens": {**spent(doc, now), **({} if isinstance(eff, Refusal) else {
            "limits": _limits(eff), "reached": _at_limit(doc, eff, now)})},
        "slots": [{**{k: s[k] for k in ("slot", "lane", "variant", "attempt", "host", "state",
                                        "turns", "tokens", "labels")},
                   **({"state": "silent"} if s["state"] == "signed" and (
                       s["lease_until"] < now or
                       now - doc["hosts"].get(s["host"], {}).get("seen", 0) > STALE_S) else {})}
                  for _, s in sorted(doc["slots"].items())],
        "hosts": [{"host": h, **{k: x for k, x in v.items() if k != "key"},
                   "stale": now - v["seen"] > STALE_S}
                  for h, v in sorted(doc["hosts"].items())],
        "pending": len(for_signer(doc)),
        "refusals": doc["refusals"][-20:],
        "gates": list(reversed(doc.get("gates", [])[-50:])),
        "requests": [r for r in doc.get("requests", []) if r["status"] == "pending"],
    }
