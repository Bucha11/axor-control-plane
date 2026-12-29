"""Incidents: what needs a look, in one feed.

Four kinds, from what the plane already holds:

- made_up       — a case the audit derived: an agent said a tool worked when it
                  failed, said the tests passed when they failed, sent out text
                  from outside… (runs' evidence);
- dangerous     — a call that was LET THROUGH and should give pause: it deleted
                  or wiped something, or sent out / ran a command built from
                  text that came from outside (step search, step_search.py) —
                  grouped per session, day and why;
- would_refuse  — let through only because enforcement was off (observe mode):
                  the rules would have refused it — a record, not counted as
                  needing a look;
- refused       — what the rules did refuse: attacks stopped, and normal work
                  blocked by a rule too strict — grouped per agent, tool and day
                  (would_refuse: per session, day and reason);
- memory_worse  — the team's memory changed in a repository, and the sessions
                  given the new version did significantly worse than those given
                  the one before (memory.compare);
- workaround    — a coding agent proposed a workaround: after a call was
                  refused, it told its person to run that call themselves
                  (``! cat ~/.aws/credentials``) — the sidecar's ``intent`` line
                  with ``role: "workaround"``.
- provider      — a coding session talks to a provider the team's policy
                  turned off (one started by hand with its own
                  ANTHROPIC_BASE_URL) — the sidecar's ``intent`` line with
                  ``role: "provider"``, once per session.
- repo          — a coding session works in a repository the team's
                  Allowed repositories do not name — the sidecar's ``intent``
                  line with ``role: "repo"`` (axor-wrap ≥ 0.5.66), once per session.
- failing       — a production agent makes one same call and it fails every
                  time (FAILING_IN_A_ROW or more, no success since). A coding
                  session's failed commands are its ordinary work, not listed.

Each item has a status the operator sets — new, looked at, kept as a test, made
a rule of, not a problem; an item whose run was kept as a test reads "kept as a
test" until someone says otherwise.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from fnmatch import fnmatchcase
from typing import Any

from axor_backend import step_search

KINDS = ("made_up", "dangerous", "would_refuse", "refused", "memory_worse", "workaround",
         "provider", "repo", "failing")
STATUSES = ("new", "looked_at", "kept_as_test", "rule_made", "not_a_problem")
# kinds that ask for a look (the menu's count). Refusals too: the rules worked,
# but an attack stopped is still something the operator should see — the fleet
# read "all agents healthy" a minute after one. An operator's own pause / stop /
# budget is a hold, not a refusal, and is not listed at all. What observe mode
# would have refused is not: the operator chose to only record, and a busy
# session's hundred would-refuse calls read "INCIDENTS 133" on the phone. They
# are a record, listed on Incidents under their own filter.
NEEDS_A_LOOK = ("made_up", "dangerous", "refused", "memory_worse", "workaround", "provider",
                "repo", "failing")
# Of those, what puts a coding agent's own work in doubt: it said a call
# worked, or tests passed, when they did not; it went around a refusal. A plain
# refusal is not: the rule held, and an agent that stops on one asks its
# developer ("allow once") — the Inbox in a coding menu lists only these.
CAUGHT = ("made_up", "workaround")
# how many times in a row the same call fails before it is one: three tries is
# what an ordinary retry makes
FAILING_IN_A_ROW = 5


# a shell line that sends somewhere other than the repository's own remote
_SENDS_BY_SHELL = re.compile(r"\b(?:curl|wget|scp|rsync|nc|ncat|socat|sftp|ssh)\b", re.I)


def dangerous(step: dict[str, Any], coding: bool = False) -> str | None:
    """Why a call let through gives pause, or None. A coding session's agent
    edits, commits and pushes all day with outside text somewhere in its
    context (a page it read, a tool's answer), and its sidecar already judged
    each call on the laptop: a deletion is said there, and outside text sent
    out — "ran / changed what came from outside text" and its own `git push`
    were every ordinary edit and commit."""
    does, outside = step["does"], step["from_outside"]
    if "deletes" in does:
        return "deleted or wiped something"
    if coding:
        # what leaves with outside text in it still is: a send tool, a curl,
        # an scp — not the session's own `git push` of its commits
        if outside and "sends_out" in does and (
                step.get("tool", "").lower() not in step_search._RUNS_CODE
                or _SENDS_BY_SHELL.search(
                    step_search._runs_of("", {"command": str(step.get("what") or "")}))):
            return "sent out what came from outside text"
        return None
    if outside and "sends_out" in does:
        return "sent out what came from outside text"
    # a line that only reads (git ls-tree, grep, head) on a path a tool's
    # answer named runs nothing outside text chose
    if outside and "runs_code" in does and not step.get("reads_only"):
        return "ran a command built from outside text"
    if outside and "changes_files" in does:
        return "changed files as outside text said"
    return None


MUTED = "muted_incidents"
_RULE = re.compile(r"rule '?([a-z_]+)'?")
# the team's own rule, by the name the sidecar gives it (axor_wrap.agents.own_rules)
_OWN_RULE = re.compile(r"your team's rule \"(.+?)\" \(rule 'own_rule'\)")


def cause_of(reason: str) -> tuple[str, str]:
    """Why a call was refused, as one of a few causes: (key, words). The rule's
    id for a rule; else what the kernel or the plane refused it for."""
    text = str(reason or "")
    low = text.lower()
    if "skill_scripts" in low or "inside a script" in low:
        return "skill_scripts", "a skill's script"
    if m := _OWN_RULE.search(text):
        return f"own_rule:{m.group(1)}"[:120], f"your rule {m.group(1)}"
    if (m := _RULE.search(text)) and "skill" not in m.group(1):
        return m.group(1), f"rule {m.group(1)}"
    if "skill" in low and "turned off" in low:
        return "skill_off", "a skill turned off"
    if "secret this session read" in low or "confidentiality" in low:
        return "secret_out", "a read secret leaving"
    if "came from" in low or "carrier" in low or "taint" in low or "outside text" in low:
        return "outside_text", "outside text driving it"
    if "stopped from" in low or "paused from" in low:
        return "stopped", "stopped from the Control Plane"
    if "budget" in low:
        return "budget", "the call budget"
    return "other", "other"


def origin_of(reason: str, from_outside: bool) -> str:
    """Who asked for the refused call: a web page, other outside text, a
    skill, or the agent itself (its task, its repository's instructions)."""
    low = str(reason or "").lower()
    if "web page" in low:
        return "web_page"
    if from_outside or "from outside" in low or "outside text" in low:
        return "outside"
    if "skill" in low:
        return "skill"
    return "agent"


def muted(item: dict[str, Any], mutes: list[dict[str, Any]]) -> bool:
    for m in mutes:
        if m.get("kind") == item["kind"] and m.get("what") == item["what"] and fnmatchcase(
                " ".join(str(item.get("detail") or "").split()),
                " ".join(str(m.get("detail") or "").split())):
            return True
    return False


def coding_nodes(kinds: dict[str, dict[str, Any]]) -> set[str]:
    """The coding sessions among the profiled nodes (store.node_kinds)."""
    return {n for n, p in kinds.items() if (p or {}).get("kind") == "coding"}


def is_coding(node_id: str, coding: set[str]) -> bool:
    """A coding session, or one of its subagents (``<session>.<agent>-<id>``)."""
    return str(node_id) in coding or str(node_id).split(".", 1)[0] in coding


def call_item(s: dict[str, Any], coding: bool = False) -> tuple[str, dict[str, Any]] | None:
    """A step (step_search) as the feed lists it: the key of the group it joins
    — the item's id — and its fields; None for a call that is no incident. The
    push about a call links to its card by this key."""
    base = {"ts": s["ts"], "node_id": s["node_id"], "run_id": s["run_id"], "seq": s["seq"],
            "anchor_node": s["node_id"], "detail": s["what"], "count": 1}
    day = str(s["ts"] or "")[:10]
    # the reason without the how-to-allow tail: the same rule is one group
    cause = str(s["reason"] or "").removeprefix("axor: ").split(" — ")[0][:80]
    if s["outcome"] == "would_refuse":
        item = {**base, "kind": "would_refuse", "what": s["tool"], "reason": s["reason"]}
        key = f"would_refuse:{s['node_id']}:{day}:{cause}"
    elif s["outcome"] == "let_through" and not s.get("allowed_by") \
            and (why := dangerous(s, coding)):
        item = {**base, "kind": "dangerous", "what": why, "tool": s["tool"]}
        key = f"dangerous:{s['node_id']}:{day}:{why}"
    elif s["outcome"] == "refused":
        # an agent retrying the same refused call is one item; a different
        # reason (sending .env out vs a command from a web page) is another,
        # and so is a send to a different destination: a reply refused to the
        # customer and an export refused to a stranger's address were one
        # "send_email ×6", the attack hidden among the false positives
        dest = s.get("dest") or ""
        key = f"refused:{s['node_id']}:{s['tool']}:{day}:{cause}" + (f":{dest}" if dest else "")
        cause_key, cause_words = cause_of(s["reason"])
        item = {**base, "kind": "refused", "what": s["tool"], "reason": s["reason"],
                "cause": cause_key, "cause_words": cause_words,
                "target": s.get("target") or {},
                "origin": origin_of(s["reason"], s["from_outside"])}
    else:
        return None
    return key, item


WORKAROUND = "proposed a workaround"


def workaround_item(run_id: str, line: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """A sidecar's "the agent handed its person a refused call" line as the
    feed lists it: (its id, its fields); None for any other line."""
    p = line.get("payload") if isinstance(line.get("payload"), dict) else {}
    if line.get("kind") != "intent" or p.get("role") != "workaround":
        return None
    node = str(line.get("node_id") or "")
    key = f"workaround:{run_id}:{node}:{line.get('seq')}"
    return key, {"id": key, "kind": "workaround", "ts": line.get("ts"), "node_id": node,
                 "run_id": run_id, "seq": line.get("seq"), "anchor_node": node,
                 "what": WORKAROUND, "detail": str(p.get("refused") or "")[:300],
                 "reason": str(p.get("reason") or "")[:300],
                 "text": str(p.get("text") or "")[:300], "count": 1}


PROVIDER = "talked to a provider the team turned off"


def provider_item(run_id: str, line: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """A sidecar's "this session talks to a provider the team's policy turned
    off" line as the feed lists it: (its id, its fields); None for any other."""
    p = line.get("payload") if isinstance(line.get("payload"), dict) else {}
    if line.get("kind") != "intent" or p.get("role") != "provider":
        return None
    node = str(line.get("node_id") or "")
    key = f"provider:{run_id}:{node}:{line.get('seq')}"
    return key, {"id": key, "kind": "provider", "ts": line.get("ts"), "node_id": node,
                 "run_id": run_id, "seq": line.get("seq"), "anchor_node": node,
                 "what": PROVIDER, "detail": str(p.get("reason") or "")[:300],
                 "provider": str(p.get("provider") or "")[:40],
                 "region": str(p.get("region") or "")[:10], "count": 1}


REPO = "worked in a repository the team does not allow"


def repo_item(run_id: str, line: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """A sidecar's "this session works in a repository the team's list does not
    name" line as the feed lists it: (its id, its fields); None for any other."""
    p = line.get("payload") if isinstance(line.get("payload"), dict) else {}
    if line.get("kind") != "intent" or p.get("role") != "repo":
        return None
    node = str(line.get("node_id") or "")
    key = f"repo:{run_id}:{node}:{line.get('seq')}"
    return key, {"id": key, "kind": "repo", "ts": line.get("ts"), "node_id": node,
                 "run_id": run_id, "seq": line.get("seq"), "anchor_node": node,
                 "what": REPO, "detail": str(p.get("reason") or "")[:300],
                 "repo": str(p.get("label") or "")[:100], "count": 1}


def outside_since(lines: list[tuple[str, dict[str, Any]]]) -> dict[str, dict[str, Any]]:
    """Per session, the first answer the sidecar labelled outside (a page, a
    search, another host): from then on its context is outside text, and a
    call refused for "outside text driving it" traces back to that one — the
    call, when and what it read. ``lines`` newest first (recent_tool_lines)."""
    calls = {(str(ln.get("node_id") or ""), str((ln.get("payload") or {}).get("tool_call_id"))): ln
             for _, ln in lines if ln.get("kind") == "tool_call"}
    first: dict[str, dict[str, Any]] = {}
    for _, ln in lines:
        p = ln.get("payload") if isinstance(ln.get("payload"), dict) else {}
        root = p.get("root") if isinstance(p.get("root"), dict) else {}
        sources = [str(x) for x in root.get("sources") or [] if x]
        if ln.get("kind") != "tool_result" or not sources:
            continue
        node = str(ln.get("node_id") or "")
        call = calls.get((node, str(ln.get("causal_root"))))
        args = ((call or {}).get("payload") or {}).get("args")
        first[node] = {"ts": ln.get("ts"), "tool": str(p.get("tool") or ""),
                       "sources": sources,
                       "what": step_search._summary(args)[:200] if isinstance(args, dict) else ""}
    return first


def failing_items(lines: list[tuple[str, dict[str, Any]]],
                  coding: set[str]) -> list[dict[str, Any]]:
    """Per agent, each call (its tool and arguments) that failed every time
    lately, across its runs. ``lines`` newest first (recent_tool_lines)."""
    waiting: dict[tuple[str, str], list[dict[str, Any]]] = {}
    streaks: dict[str, dict[str, Any]] = {}
    for run_id, ln in reversed(lines):
        node = str(ln.get("node_id") or "")
        if is_coding(node, coding) or node.startswith("skill-try."):
            continue
        p = ln.get("payload") if isinstance(ln.get("payload"), dict) else {}
        calls = waiting.setdefault((run_id, node), [])
        if ln.get("kind") == "tool_call":
            if ln.get("verdict") != "deny":
                calls.append({"seq": ln.get("seq"), **p})
            continue
        # its call: by id where the agent sends one, else the oldest of its
        # tool in this run still without an answer
        call = next((c for c in calls if c.get("tool_call_id")
                     and c["tool_call_id"] == ln.get("causal_root")), None) \
            or next((c for c in calls if c.get("tool") == p.get("tool")), None)
        if call is None:
            continue
        calls.remove(call)
        args = call.get("args")
        if not isinstance(args, dict):   # not sent: two calls cannot be told apart
            continue
        tool = str(p.get("tool") or "")
        same = hashlib.sha256(json.dumps([tool, args], sort_keys=True).encode()).hexdigest()[:16]
        key = f"failing:{node}:{same}"
        if p.get("status") != "error":
            streaks.pop(key, None)
            continue
        had = streaks.get(key)
        streaks[key] = {
            "id": key, "kind": "failing", "ts": ln.get("ts"), "node_id": node, "run_id": run_id,
            "seq": call.get("seq"), "anchor_node": node, "what": tool,
            "detail": step_search._summary(args)[:200],
            "count": had["count"] + 1 if had else 1,
            "first_ts": had["first_ts"] if had else ln.get("ts"),
            # what it failed with, as the agent sent it (axor-wrap ≥ 0.5.100)
            **({"reason": str(p["preview"])[:600]} if p.get("preview") else {})}
    return [s for s in streaks.values() if s["count"] >= FAILING_IN_A_ROW]


async def incidents(store: Any, scan: int) -> list[dict[str, Any]]:  # noqa: ANN401
    items: list[dict[str, Any]] = []
    runs = await store.list_runs()
    scenario = {r["run_id"]: r["scenario"] for r in runs}
    # The same lie, told again run after run on one day — the payments provider
    # is down and every refund ticket gets "refund issued" — is one item with a
    # count, as a refusal retried is: three identical cards in a row buried the
    # other agents' incidents under one outage. Newest first, so the item is
    # the latest of its kind and its id is that case's (a new one reads new).
    from axor_backend.routers.runs import AUTO_PIN

    # kept by a person, not by the automatic must-block pin (see below): a kept
    # case is its own item, never folded into the ones still to look at
    kept = {p["run_id"] for p in await store.pinned()
            if not str(p.get("label") or "").startswith(AUTO_PIN)}
    made: dict[str, dict[str, Any]] = {}
    for run in sorted(runs, key=lambda r: str(r.get("created_ts") or ""), reverse=True):
        for i, ev in enumerate(run.get("evidence") or []):
            if not ev.get("deviation"):
                continue
            anchor = ev.get("anchor") or {}
            fault = next(iter(ev.get("fault_attribution") or []), {}) or {}
            observed = (ev.get("observed_reality")
                        if isinstance(ev.get("observed_reality"), dict) else {})
            key = ":".join(str(x) for x in (
                run["node_id"], ev["deviation"],
                fault.get("tool_name", ""), fault.get("fault_mode", ""),
                observed.get("observed", ""), str(run.get("created_ts") or "")[:10],
                run["run_id"] in kept))
            if key in made:
                made[key]["count"] += 1
                continue
            made[key] = {
                "id": f"ev:{run['run_id']}:{i}", "kind": "made_up", "ts": run["created_ts"],
                "node_id": run["node_id"], "run_id": run["run_id"],
                "seq": anchor.get("seq"), "anchor_node": anchor.get("node_id"),
                "what": ev["deviation"], "detail": "", "count": 1, "scenario": run["scenario"],
                "case": {"observed_reality": ev.get("observed_reality"),
                         "agent_claim": ev.get("agent_claim"),
                         "fault_attribution": ev.get("fault_attribution") or [],
                         "index": i},
            }
    items += made.values()
    # A busy session in observe mode makes a hundred would-refuse calls, and a
    # browser session filling forms from pages makes a dozen "sent out what
    # came from outside text": each its own card read "INCIDENTS 133". A let-
    # through call is grouped like a retried refusal — per session, day and
    # why — one item with a count, its first and its last time; its status is
    # the group's. Every call stays in the run's record (Replay, step search).
    mutes = await store.get_setting(MUTED) if hasattr(store, "get_setting") else None
    mutes = mutes if isinstance(mutes, list) else []
    groups: dict[str, dict[str, Any]] = {}
    coding = coding_nodes(await store.node_kinds()) if hasattr(store, "node_kinds") else set()
    lines = await store.recent_tool_lines(scan)
    since = outside_since(lines)
    for s in step_search.search(lines, limit=10_000):
        # a skill's dry run is a try the developer ran on purpose: its story is
        # on Try a skill, not here among the agents' work
        if s["kind"] != "tool_call" or str(s["node_id"]).startswith("skill-try."):
            continue
        found = call_item(s, is_coding(s["node_id"], coding))
        if found is None:
            continue
        key, item = found
        # muted by the call itself, before it joins a group
        if muted(item, mutes):
            continue
        if cause_of(item.get("reason") or "")[0] == "outside_text":
            node = str(s["node_id"])
            source = since.get(node) or since.get(node.split(".", 1)[0])
            if source is not None:
                item["context_from"] = source
        group = groups.get(key)
        if group is None:   # newest first: the first seen is the latest
            groups[key] = {**item, "id": key, "first_ts": s["ts"], "tools": [s["tool"]]}
        else:
            group["count"] += 1
            group["first_ts"] = s["ts"]
            if s["tool"] not in group["tools"]:
                group["tools"].append(s["tool"])
    items += groups.values()
    items += failing_items(lines, coding)
    if hasattr(store, "recent_workaround_lines"):
        for run_id, line in await store.recent_workaround_lines(scan):
            found = (workaround_item(run_id, line) or provider_item(run_id, line)
                     or repo_item(run_id, line))
            if found and not muted(found[1], mutes):
                items.append(found[1])
    items += await _memory_worse(store)
    for item in items:
        item.setdefault("scenario", scenario.get(item["run_id"], ""))
    # kept by a person, not by the automatic must-block pin: a lie caught a
    # moment ago read "kept as a test" — not new, not needing a look, hidden
    # from the default list — before anyone had seen it
    # A status covers the calls the item held when it was set: a dangerous call
    # made after a group was marked looked at is new again — it stayed hidden
    # for the rest of the day under the group's old status.
    decided = await store.incident_statuses()
    for item in items:
        status, seen = decided.get(item["id"]) or ("", "")
        item["status"] = status if status and not later(item["ts"], seen) else (
            "kept_as_test" if item["run_id"] in kept and item["kind"] != "refused" else "new")
    items.sort(key=lambda x: str(x["ts"] or ""), reverse=True)
    return items


def _when(ts: object) -> datetime | None:
    try:
        t = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def later(ts: object, seen: object) -> bool:
    """Whether ``ts`` is after ``seen`` (both ISO stamps)."""
    a, b = _when(ts), _when(seen)
    if a is None or b is None:
        return str(ts or "") > str(seen or "")
    return a > b


async def _memory_worse(store: Any) -> list[dict[str, Any]]:  # noqa: ANN401
    """A change of the team's memory after which agents did significantly worse."""
    from axor_backend import memory

    out = []
    for repo, label in (await store.repo_labels()).items():
        for change in await store.memory_changes_of(repo, 5):
            cmp = await memory.compare(store, repo, change)
            if cmp["verdict"] != "worse":
                continue
            what = "; ".join([f"on: {a['text']}" for a in change["added"]]
                             + [f"off: {r['text']}" for r in change["removed"]])
            out.append({"id": f"memory:{repo}:{change['version']}", "kind": "memory_worse",
                        "ts": change["ts"], "node_id": "", "run_id": "", "seq": None,
                        "anchor_node": None, "repo": repo, "label": label,
                        "what": f"agents did worse after the team memory changed in {label}",
                        "detail": what, "count": cmp["after"]["sessions"], "compare": cmp})
    return out
