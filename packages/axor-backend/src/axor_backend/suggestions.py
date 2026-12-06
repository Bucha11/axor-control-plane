"""What the team's agents keep running into — an allowlist entry to offer.

An agent refused the same thing again and again (the team's own stand that
nobody put on the list, a docs site whose pages read as outside text) is a
policy that was never finished, not an attack: after ``AT`` refusals of one
thing in ``WINDOW`` the Inbox offers whoever may grant exceptions
(permissions: exceptions) to let exactly that through — one host a line sends
to, one site to read like the team's own words, one command or path. Accepted,
it is an ordinary exception or trusted source (routers/coding_api), on the
audit trail like any other; dismissed, it is not offered again.

Never offered: reading a secret, the agent's own guard, a download run, root.
A repeated ``printenv GH_TOKEN`` is what an injected instruction looks like,
not a forgotten allowlist entry.

Each suggestion is read off the asks the sidecars already send when a rule
refuses a call (routers/asks_api): the rule, the call, and — a call built from
outside text — the hosts its session read pages from.
"""
from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime, timedelta
from typing import Any

WINDOW = timedelta(days=14)
AT = 3
DISMISSED = "exception-suggestions-dismissed"
NEVER = frozenset(("secrets", "agent_config", "download_and_run", "privilege"))
MAX_VALUE = 300
_COPY = re.compile(r"\b(?:scp|rsync)\b[^\n]*?\s(?:[\w.-]+@)?([\w-]+(?:\.[\w-]+)+):")
_URL = re.compile(r"\b[a-z][a-z0-9+.-]*://(?:[^/@\s'\"]*@)?([^/:?#\s'\"]+)", re.I)


def _send_hosts(command: str) -> set[str] | None:
    """Where a line sends to, as the sidecar reads it (axor_wrap.agents.rules)
    — the URLs on it when this plane has no axor-wrap."""
    try:
        from axor_wrap.agents.rules import send_hosts
    except Exception:  # noqa: BLE001 - an older or absent axor-wrap
        if "$" in command or "`" in command or re.search(r"\b(?:nc|ncat|netcat|socat)\b", command):
            return None
        return ({h.lower() for h in _URL.findall(command)}
                | {h.lower() for h in _COPY.findall(command)}) or None
    return send_hosts(command)


def _id(rule: str, kind: str, value: str) -> str:
    return hashlib.sha256(f"{rule}\n{kind}\n{value}".encode()).hexdigest()[:16]


def what_of(ask: dict[str, Any]) -> tuple[str, str] | None:
    """``(kind, value)`` this refusal would be let through by, or None: a host
    (sends out), a source (outside text from one site), a path or a command."""
    rule, detail = str(ask.get("rule") or ""), " ".join(str(ask.get("detail") or "").split())
    if rule in NEVER or not detail:
        return None
    if rule == "sends_out":
        hosts = _send_hosts(detail)
        return ("host", next(iter(hosts))) if hosts and len(hosts) == 1 else None
    if rule == "outside_text":
        hosts = {str(h).lower() for h in ask.get("hosts") or [] if str(h).strip()}
        # read from more than one site: which one it came from is not known
        return ("source", next(iter(hosts))) if len(hosts) == 1 else None
    if len(detail) > MAX_VALUE or "*" in detail:
        return None
    return ("path", detail) if ask.get("tool") in ("write", "read", "edit") else ("command", detail)


def _covered(rule: str, kind: str, value: str, policy: dict) -> bool:
    if kind == "source":
        return value in (policy.get("trusted_sources") or [])
    return any(e.get("rule") == rule and str(e.get(kind) or "") == value
               for e in policy.get("exceptions") or [])


def _usable(rule: str, kind: str, value: str) -> bool:
    """What the policy screen would take: the same validation, so accepting
    never fails on a value it refuses (a code host, a public suffix)."""
    from fastapi import HTTPException

    from axor_backend.routers.coding_api import _catalog, _exceptions, _sources

    try:
        if kind == "source":
            _sources([value])
        else:
            _exceptions([{"rule": rule, kind: value}], {r["id"] for r in _catalog()})
    except HTTPException:
        return False
    return True


async def suggestions(store: Any, policy: dict, hidden: set[str] = frozenset(),  # noqa: ANN401
                      now: datetime | None = None) -> list[dict[str, Any]]:
    """What repeats, most refused first — none already allowed or dismissed.
    ``hidden``: sessions this caller does not see (a runner's job)."""
    now = now or datetime.now(UTC)
    asks = await store.asks_since((now - WINDOW).isoformat())
    dismissed = await store.get_setting(DISMISSED)
    dismissed = dismissed if isinstance(dismissed, dict) else {}
    groups: dict[str, dict[str, Any]] = {}
    for ask in asks:
        if ask["node_id"] in hidden:
            continue
        found = what_of(ask)
        if found is None:
            continue
        kind, value = found
        rule = "outside_text" if kind == "source" else ask["rule"]
        sid = _id(rule, kind, value)
        g = groups.setdefault(sid, {
            "id": sid, "rule": rule, "rule_what": ask.get("rule_what") or "", "kind": kind,
            "value": value, "count": 0, "sessions": set(), "last": ask["ts"],
            "example": ask["detail"][:300], "asks": []})
        g["count"] += 1
        g["sessions"].add(ask["node_id"])
        g["asks"].append(ask["id"])
    out = []
    for g in groups.values():
        if g["count"] < AT or g["id"] in dismissed \
                or _covered(g["rule"], g["kind"], g["value"], policy) \
                or not _usable(g["rule"], g["kind"], g["value"]):
            continue
        out.append({**g, "sessions": len(g["sessions"])})
    out.sort(key=lambda g: (g["count"], g["last"]), reverse=True)
    return out


def apply(policy: dict, s: dict[str, Any], by: str, ts: str) -> tuple[list[dict], list[str]]:
    """The policy's exceptions and trusted sources with this suggestion in."""
    exceptions = [dict(e) for e in policy.get("exceptions") or []]
    sources = list(policy.get("trusted_sources") or [])
    if s["kind"] == "source":
        sources = sorted({*sources, s["value"]})
    else:
        exceptions.append({"rule": s["rule"], s["kind"]: s["value"],
                           "note": f"suggested: refused {s['count']} times in "
                                   f"{s['sessions']} session{'s' if s['sessions'] != 1 else ''}",
                           "by": by, "ts": ts})
    return exceptions, sources


def words(s: dict[str, Any]) -> str:
    """One line for a card or a lock screen."""
    times = f"{s['count']} times in {s['sessions']} session{'s' if s['sessions'] != 1 else ''}"
    if s["kind"] == "host":
        return f"Agents were refused sending to {s['value']} {times}. Allow sending there?"
    if s["kind"] == "source":
        return f"Pages from {s['value']} were treated as outside text {times}. Trust that site?"
    return f"Agents were refused `{s['value'][:60]}` ({s['rule']}) {times}. Allow exactly that?"
