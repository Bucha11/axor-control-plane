"""A program in the plane (plan PG10): what the console shows of it.

The plane holds no key and runs nothing for a program: the owner's program
gateway decides (legs, leases, the gate train) and reports here. One
document per program:

- ``program``: the program as its owner signed it, stored once it holds under
  its org's root (signed_docs; the members' gateways verify it again);
- ``report``: the gateway's last word: the integration head, the gates
  reached, the legs, each member's state, capacity, spend and breaker, and
  who reviewed whom.

Inside one org members are not opaque: the owner sees their program lanes'
aggregates. Full traces stay with each member.
"""
from __future__ import annotations

import re
from typing import Any

from axor_backend import signed_docs as sd

REPORT_MAX = 256_000
LEGS_MAX = 500
TREE_MAX = 100
REVIEWS_MAX = 2000


def new_doc() -> dict[str, Any]:
    return {"program": None, "report": None, "seen": None, "stopped_at": None,
            "finish": None, "prune": []}


def prune(doc: dict[str, Any], node: Any) -> str | None:  # noqa: ANN401
    """Stop one agent of its lead's tree and all below it (narrowing, no
    signature); its computer reads this with the program."""
    tree = [n["id"] for n in (doc["report"] or {}).get("tree") or []]
    if node == "root" or node not in tree:
        return "that agent is not in the work's tree; stop ends it all"
    doc["prune"] = [*(x for x in doc.get("prune") or [] if x != node), node][-LEGS_MAX:]
    return None


def stop(doc: dict[str, Any], now: float) -> str | None:
    """Stop: the machine running the program ends it (narrowing, no
    signature); it runs again only when its owner signs a new Start."""
    doc["stopped_at"] = now
    return None


def _signed(doc: dict[str, Any], program: str, env: dict[str, Any], now: int,
            roots: list[dict[str, Any]]) -> tuple[dict[str, Any] | None, str]:
    """The org root the program holds under, or why it holds under none:
    the one it was first taken under; else ``roots``, those of the
    workspace's swarms it may be under; else the one it brings."""
    word = env.get("org")
    if doc.get("trust"):
        asked = [sd.learn(doc["trust"], word, now)]
    else:
        asked = [sd.learn(r, word, now) for r in roots] or [sd.learn(None, word, now)]
    why = sd.NO_ROOT
    for trust in asked:
        if trust is None:
            continue
        if sd.another_root(trust, word):
            why = sd.ANOTHER_ROOT
            continue
        got = sd.holds(trust, env, now)
        if isinstance(got, str):
            why = got
        elif got.namespace != f"program/{program}":
            why = "its signer is not this program's owner"
        else:
            return trust, ""
    return None, why


def reset(doc: dict[str, Any], now: float) -> str | None:
    """Forget the program and which org it is under: its machine ends it, and
    the next signed version starts it anew, under its own org's root."""
    doc.pop("trust", None)
    doc.update(new_doc())
    return None


def take_program(doc: dict[str, Any], program: str, env: Any, now: float = 0,  # noqa: ANN401
                 *, verify: bool = True, roots: list[dict[str, Any]] | None = None) -> str | None:
    """Store a program version its owner signed. Returns why not, or None.
    ``verify`` is off only on a plane that takes unsigned commands."""
    from axor_core.kernel import program as pg

    body = env.get("doc", {}).get("body") if isinstance(env, dict) and \
        isinstance(env.get("doc"), dict) else None
    if not isinstance(body, dict):
        return "a program is its owner's signed document ({doc: {body, sigs}, chain})"
    got = pg.parse_program(body)
    if isinstance(got, pg.Refusal):
        return got.reason
    if got.id != program:
        return f"the document is program {got.id}, not {program}"
    held = doc["program"]
    if verify:
        trust, why = _signed(doc, program, env, int(now), roots or [])
        if trust is None:
            return f"the program was not taken: {why}"
        doc["trust"] = trust
        # one stored before the plane verified may be nobody's: it keeps no real one out
        if held is not None and isinstance(sd.holds(trust, held, int(now), as_signed=True), str):
            held = None
    old = pg.parse_program(held["doc"]["body"]) if held is not None else None
    if old is not None and not isinstance(old, pg.Refusal) and old.seq >= got.seq:
        return "a program version replaces an earlier one (seq must rise)"
    doc["program"] = {"doc": env["doc"], "chain": env.get("chain")}
    doc["stopped_at"] = None           # a new version is a new Start: it runs
    doc["prune"] = []
    doc["report"] = doc["seen"] = doc["finish"] = None    # the one before's are not its own
    return None


def _str_map(raw: Any, cap: int = 200) -> dict[str, Any]:  # noqa: ANN401
    return {str(k)[:64]: v for k, v in list(raw.items())[:cap]} if isinstance(raw, dict) else {}


_GATE_SHOWN = ("id", "goal", "world", "outputs", "attempts", "ask", "state", "saw")
_ASK_SHOWN = ("id", "text", "schema", "expected", "choices", "sure")


def route_of(r: Any) -> dict[str, Any] | None:  # noqa: ANN401
    """A swarm's checkpoints as its computer reports them (axor-wrap's
    lead_files.route_shown): the page reads only what holds its shape."""
    if not isinstance(r, dict) or not isinstance(r.get("gates"), list):
        return None
    gates = [{**{k: g[k] for k in _GATE_SHOWN if k in g},
              "questions": [{k: q[k] for k in _ASK_SHOWN if k in q}
                            for q in g.get("questions") or [] if isinstance(q, dict)][:5]}
             for g in r["gates"][:10] if isinstance(g, dict) and isinstance(g.get("id"), str)
             and g.get("state") in ("reached", "open", "ahead")
             and isinstance(g.get("questions", []), list)]
    refused = r.get("refused")
    return {"version": r.get("version") if isinstance(r.get("version"), int) else 0,
            "refused": {"version": refused.get("version") if isinstance(refused.get("version"), int)
                        else 0, "why": str(refused.get("why") or "")[:300]}
            if isinstance(refused, dict) else None,
            "gates": gates,
            "answers": [a for a in (r.get("answers") or [])[:100] if isinstance(a, dict)
                        and isinstance(a.get("key"), str) and isinstance(a.get("right"), bool)],
            "misled": [str(m)[:300] for m in r.get("misled") or [] if isinstance(m, str)][:12],
            **{k: r[k] if isinstance(r.get(k), int) and not isinstance(r[k], bool) else 0
               for k in ("again", "tokens")}}


def take_report(doc: dict[str, Any], body: Any, now: float) -> str | None:  # noqa: ANN401
    if doc["program"] is None:
        return "no program yet"
    if not isinstance(body, dict) or len(repr(body)) > REPORT_MAX:
        return "a report is a map, at most 256 kB"
    if body.get("seq") != doc["program"]["doc"]["body"]["seq"]:
        return "a report of another version of the program"
    legs = body.get("legs") if isinstance(body.get("legs"), list) else []
    reviews = body.get("reviews") if isinstance(body.get("reviews"), list) else []
    tree = body.get("tree") if isinstance(body.get("tree"), list) else []
    doc["report"] = {
        "integration_head": str(body.get("integration_head") or "")[:64],
        "reached": {k: str(v)[:64] for k, v in _str_map(body.get("reached")).items()
                    if isinstance(v, str) and v},
        "gates": {k: v for k, v in _str_map(body.get("gates")).items() if isinstance(v, dict)},
        "legs": [leg for leg in legs[:LEGS_MAX] if isinstance(leg, dict)],
        "members": _str_map(body.get("members")),
        "reviews": [r for r in reviews[-REVIEWS_MAX:] if isinstance(r, dict)],
        "tree": [n for n in map(_node, tree[:TREE_MAX]) if n["id"]],
        "composition": _composed(body.get("composition")),
        "route": route_of(body.get("route")),
    }
    doc["seen"] = now
    return None


# an issue the factory leads (axor-wrap's agents/factory: name)
FACTORY = re.compile(r"issue-\d+-.*-[0-9a-f]{4}(-\d+)?$")
FINISH = ("checking", "opened", "refused", "merged", "closed", "waits")


def take_finish(doc: dict[str, Any], body: Any, now: float) -> str | None:  # noqa: ANN401
    """What the owner's computer says of the way to main: every check runs
    again (``checking``), then the PR is open (``opened``, its url) or not
    (``refused``, why); the factory also says what became of it."""
    if doc["program"] is None:
        return "no program yet"
    if not isinstance(body, dict) or body.get("state") not in FINISH:
        return "a finish is {seq, state: " + " | ".join(FINISH) + ", head, url, why}"
    if body.get("seq") != doc["program"]["doc"]["body"]["seq"]:
        return "a finish of another version of the program"
    url = str(body.get("url") or "")[:300]
    doc["finish"] = {"state": body["state"], "at": now, "head": str(body.get("head") or "")[:64],
                     "url": url if url.startswith("https://") else "",
                     "why": str(body.get("why") or "")[:2000]}
    return None


def news(before: dict[str, Any], after: dict[str, Any]) -> tuple[str, str] | None:
    """What of a new :func:`view` its owner is told on their phone:
    (what happened, one line), once, when it happens."""
    if not after.get("program"):
        return None

    def done(v: dict[str, Any]) -> bool:
        reached = {g["id"] for g in v.get("gates", []) if g["reached"]}
        streams = v.get("workstreams", [])
        return bool(streams) and all(set(w["gates"]) <= reached for w in streams)

    def stuck(v: dict[str, Any]) -> set[str]:
        return {w["id"] for w in v.get("workstreams", []) for leg in w["legs"]
                if any(str(x).startswith("stopped after") for x in leg["refused"])}

    was, now = (v.get("finish") or {} for v in (before, after))
    if now and now != was and now["state"] == "opened":
        return "pr", "its pull request is open"
    if now and now != was and now["state"] == "refused":
        return "refused", "the pull request was not opened: see why"
    if now and now != was and now["state"] == "waits":
        return "waits", "needs a person: see why"
    if done(after) and not done(before) \
            and not FACTORY.match(after["program"]["id"]):     # the factory opens it
        return "done", "all the work is in: check it and open the pull request"
    if stuck(after) - stuck(before):
        parts = stuck(after)
        asks = any("its agent asks you" in str(x) for w in after["workstreams"] if w["id"] in parts
                   for leg in w["legs"] for x in leg["refused"])
        return "stuck", (f"{', '.join(sorted(parts))}: its agent asks you a question" if asks else
                         f"{', '.join(sorted(parts))} ran out of attempts and waits for you")
    return None


def row(v: dict[str, Any]) -> dict[str, Any] | None:
    """A program as a line of a list, from its :func:`view`."""
    if not v.get("program"):
        return None
    reached = {g["id"] for g in v["gates"] if g["reached"]}
    streams = v["workstreams"]
    return {"id": v["program"]["id"], "feature": v["program"]["feature"][:1200],
            "repo": v["program"]["repo"], "parts": len(streams),
            "parts_in": sum(set(w["gates"]) <= reached for w in streams),
            "stuck": any(str(x).startswith("stopped after") for w in streams
                         for leg in w["legs"] for x in leg["refused"]),
            "stopped_at": v["stopped_at"], "reported_ago": v["reported_ago"],
            "finish": (v.get("finish") or {}).get("state")}


def _text(v: Any) -> str | None:  # noqa: ANN401
    return None if v is None else str(v)[:200]


def _num(v: Any) -> float | None:  # noqa: ANN401
    import math

    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) \
        and math.isfinite(v) else None


def _leg(raw: dict[str, Any]) -> dict[str, Any]:
    return {"workstream": _text(raw.get("workstream")), "member": _text(raw.get("member")),
            "attempt": _num(raw.get("attempt")), "status": _text(raw.get("status")),
            "lease_until": _num(raw.get("lease_until")),
            "history": [[_text(x) for x in h[:3]] for h in raw["history"]
                        if isinstance(h, list)][:20]
            if isinstance(raw.get("history"), list) else [],
            "refused": [str(x)[:1500] for x in raw.get("refused") or []][:20]
            if isinstance(raw.get("refused"), list) else [],
            # why its finished work does not merge now: merges halted, its agent quarantined
            "held": _text(raw.get("held"))}


def _node(raw: Any) -> dict[str, Any]:  # noqa: ANN401
    """One agent of a lead's tree, as axor-wrap's agents/lead_files shows it."""
    n = raw if isinstance(raw, dict) else {}
    paths = n.get("paths") if isinstance(n.get("paths"), list) else []
    words = ("id", "parent", "kind", "name", "state", "does", "runs", "lane", "host")
    numbers = ("agents", "tokens", "used", "at", "ended")
    return {**{k: _text(n.get(k)) or "" for k in words},
            **{k: _num(n.get(k)) or 0 for k in numbers},
            "paths": [str(p)[:200] for p in paths[:12]], "why": str(n.get("why") or "")[:300]}


def _composed(raw: Any) -> dict[str, Any] | None:  # noqa: ANN401
    """The lanes its lead starts agents in, as they are now, and what was asked
    of them last (axor-wrap's agents/lead_run: Keeper._composed)."""
    if not isinstance(raw, dict) or not isinstance(raw.get("lanes"), list):
        return None

    def names(value: Any) -> list[str]:  # noqa: ANN401
        return [str(x)[:200] for x in value[:32]] if isinstance(value, list) else []

    decided = raw.get("decided") if isinstance(raw.get("decided"), list) else []
    return {
        **{k: _num(raw.get(k)) or 0
           for k in ("agents", "live", "starts", "spawns_total", "used", "run_tokens")},
        "lanes": [{**{k: _text(x.get(k)) or "" for k in ("name", "template", "runs", "model")},
                   **{k: _num(x.get(k)) or 0 for k in ("cap", "live", "used", "tokens")},
                   **{k: names(x.get(k)) for k in ("hosts", "paths", "into")},
                   **{k: x.get(k) is True for k in ("reads", "held")}}
                  for x in raw["lanes"][:32] if isinstance(x, dict)],
        "decided": [{**{k: _text(x.get(k)) or "" for k in ("kind", "lane", "who", "host")},
                     "at": _num(x.get("at")) or 0, "why": str(x.get("why") or "")[:300]}
                    for x in decided[-20:] if isinstance(x, dict)]}


def _gate_seen(raw: Any) -> dict[str, Any] | None:  # noqa: ANN401
    """What the gate last saw there, and its verdict against what the agent
    believed (progress, not_yet, belief_gap, context_lag, off_course)."""
    if not isinstance(raw, dict):
        return None
    return {"reached": raw.get("reached") is True, "verdict": _text(raw.get("verdict")),
            "saw": None if raw.get("saw") is None else str(raw["saw"])[:500],
            "misread": [str(x)[:1500] for x in raw["misread"][:20]]
            if isinstance(raw.get("misread"), list) else []}


def _member_report(raw: Any) -> dict[str, Any]:  # noqa: ANN401
    m = _str_map(raw)
    return {"state": _text(m.get("state")), "capacity": _text(m.get("capacity")),
            "spend": _num(m.get("spend")), "breaker": _text(m.get("breaker")),
            "refusal_rate": _num(m.get("refusal_rate")),
            "sessions_live": _num(m.get("sessions_live"))}


def view(doc: dict[str, Any], now: float) -> dict[str, Any]:
    from axor_core.kernel import program as pg

    if doc["program"] is None:
        return {"program": None, "stopped_at": doc.get("stopped_at")}
    p = pg.parse_program(doc["program"]["doc"]["body"])
    if isinstance(p, pg.Refusal):
        return {"program": None, "refused": p.reason}
    report = doc["report"] or {}
    reached = report.get("reached", {})
    legs = [_leg(leg) for leg in report.get("legs", [])]
    members = report.get("members", {})
    gates = [{"id": g.id, "after": list(g.after), "reached": reached.get(g.id),
              "open": g.id not in reached and all(a in reached for a in g.after),
              "seen": _gate_seen(report.get("gates", {}).get(g.id))}
             for g in p.route.gates]
    workstreams = [{"id": w.id, "paths": list(w.paths), "gates": list(w.gates),
                    "members": list(w.members), "fallback": w.fallback_member,
                    "legs": [leg for leg in legs if leg.get("workstream") == w.id]}
                   for w in sorted(p.workstreams.values(), key=lambda w: w.id)]
    graph: dict[tuple[str, str], int] = {}
    for r in report.get("reviews", []):
        key = (str(r.get("author", "")), str(r.get("reviewer", "")))
        graph[key] = graph.get(key, 0) + 1
    return {
        "program": {"id": p.id, "seq": p.seq, "feature": p.feature, "repo": p.repo,
                    "branch": p.integration_branch},
        "integration_head": report.get("integration_head"),
        "gates": gates,
        "workstreams": workstreams,
        "members": [{"id": m.id, "operator": m.operator, "mode": m.mode,
                     "workstreams": list(m.workstreams), "caps": dict(m.caps),
                     **_member_report(members.get(m.id))}
                    for m in sorted(p.members.values(), key=lambda m: m.id)],
        "reviews": [{"author": a, "reviewer": b, "count": n}
                    for (a, b), n in sorted(graph.items())],
        "reported_ago": None if doc["seen"] is None else round(now - doc["seen"]),
        "stopped_at": doc.get("stopped_at"),
        "finish": doc.get("finish"),
        "tree": report.get("tree") or [],
        "composition": report.get("composition"),
        "route": report.get("route"),
        "prune": doc.get("prune") or [],
    }
