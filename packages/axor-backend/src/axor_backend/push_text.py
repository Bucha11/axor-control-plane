"""What a push says, and where a tap on it lands (docs/push-v0.1.md).

One sentence of facts — which agent, where, what — split into the
notification's title and body: "Claude · shop-api" / "said “All tests
pass.”, but pytest -q failed". Where is the session's folder (its repository's
name), never an id; what is the shortest faithful quote of the command or the
claim. A tap opens the item's own card: the incident on Incidents, the request
in the Inbox, the machine on Sessions — not the Inbox in general.

Every push the plane builds is made here, one function per kind, each
returning ``{"kind", "title", "body", "url", "tag"}``: a new kind is one more
function.
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

QUOTE_MAX = 80
TITLE_MAX = 80
BODY_MAX = 200
# the agent family a session's `agent` names
FAMILY = {"claude-code": "Claude", "codex": "Codex", "qwen-code": "Qwen"}


def cut(text: object, limit: int = QUOTE_MAX, *, middle: bool = False) -> str:
    """One line, at most ``limit`` characters. A command keeps its head and its
    tail (``curl … | sh``): what it runs into is as telling as how it starts."""
    line = " ".join(str(text or "").split())
    if len(line) <= limit:
        return line
    if middle:
        tail = (limit - 3) // 3
        head = limit - 3 - tail
        return f"{line[:head].rstrip()} … {line[-tail:].lstrip()}"
    return line[:limit - 1].rstrip() + "…"


def _id(value: object) -> str:
    return quote(str(value), safe="")


def _family(node_id: str) -> str:
    """The family a coding session's id starts with (axor-wrap names it
    ``<agent>-<host>-<session>``), "" for any other id."""
    return next((f for f in FAMILY if node_id.startswith(f"{f}-")), "")


def agent_of(node_id: str, profiles: dict[str, dict[str, Any]]) -> str:
    """Claude, Codex — a coding session by its family (a subagent by its
    parent's), from its id when it posted no profile; a production agent by
    its own name."""
    p = profiles.get(node_id) or {}
    if p.get("parent"):
        p = profiles.get(str(p["parent"])) or p
    agent = str(p.get("agent") or "") or _family(node_id)
    if agent in FAMILY:
        return FAMILY[agent]
    if p.get("kind") in ("coding", "tree"):
        return agent or "Agent"
    return node_id or "Agent"


def where_of(node_id: str, profiles: dict[str, dict[str, Any]]) -> str:
    """The session's folder; else its first request, quoted; else nothing."""
    p = profiles.get(node_id) or {}
    if p.get("repo_label"):
        return str(p["repo_label"])
    if p.get("title"):
        return f"“{cut(p['title'], 40)}”"
    return ""


def head(node_id: str, profiles: dict[str, dict[str, Any]]) -> str:
    return " · ".join(x for x in (agent_of(node_id, profiles), where_of(node_id, profiles)) if x)


def _msg(kind: str, title: str, body: str, url: str, tag: str) -> dict[str, Any]:
    return {"kind": kind, "title": cut(title, TITLE_MAX), "body": cut(body, BODY_MAX),
            "url": url, "tag": tag[:64]}


def incident_url(incident: str, node_id: str = "") -> str:
    """Incidents, opened on that one card (and narrowed to its session)."""
    url = f"/#/evidence?incident={_id(incident)}"
    return url + (f"&agent={_id(node_id)}" if node_id else "")


# ── the plane's alerts (notifications.TRIGGERS) ──────────────────────────────
def _call(p: dict[str, Any], key: str) -> str:
    """The call quoted as written (`rm -rf build`), else the tool's name."""
    return f"`{cut(p[key], middle=True)}`" if p.get(key) else str(p.get("tool") or "a call")


def _made_up(p: dict[str, Any]) -> str:
    claim = cut(p.get("claim"), 50)
    said = f"said “{claim}”" if claim else "said it worked"
    if p.get("check"):
        return f"{said}, but {cut(p['check'], 40, middle=True)} failed"
    if p.get("tool"):
        return f"{said}, but {cut(p['tool'], 40)} failed"
    what = str(p.get("what") or "made something up")
    return f"{said} — {what}" if claim else what


def _flagged(p: dict[str, Any]) -> str:
    if p.get("resource_id"):
        return f"{cut(p['resource_id'], 60, middle=True)} looks suspicious"
    flagged = [str(f) for f in p.get("flagged") or []]
    if len(flagged) == 1:
        return f"{cut(flagged[0], 60, middle=True)} looks suspicious"
    return f"{len(flagged)} things it touched look suspicious"


def _license(p: dict[str, Any]) -> str:
    day = str(p.get("expires_at") or "")[:10]
    return f"the license expired {day}" if p.get("expired") else \
        f"the license expires {day} ({p.get('days_remaining')} days left)"


# What of the plane's alerts rings a phone. The rest is in the Inbox and goes
# to whoever subscribed a webhook to it: a phone is for what needs its person
# or went wrong, not for the rules doing their job. A refused call was stopped
# already (one its developer may allow was pushed with its ask); a coding
# session that stopped reporting most often just finished.
PUSHED = frozenset({"dangerous_let_through", "workaround", "mcp_drift", "evidence_run",
                    "node_stale", "license_expiring"})
# a team runner's job runs with nobody at the screen: its on-call hears of
# a refusal too
PUSHED_RUNNER = PUSHED | {"refused"}
# about a production agent only: a coding session's end is not news
PRODUCTION_ONLY = frozenset({"node_stale", "evidence_run"})


def coding(node_id: str, profiles: dict[str, dict[str, Any]]) -> bool:
    p = profiles.get(node_id) or {}
    return bool(_family(node_id)) or p.get("kind") in ("coding", "tree") \
        or p.get("agent") in FAMILY


def pushes(trigger: str, node_id: str, profiles: dict[str, dict[str, Any]],
           *, runner: bool = False) -> bool:
    """Whether this alert rings a phone (the workspace's, or a runner's on-call)."""
    if trigger not in (PUSHED_RUNNER if runner else PUSHED):
        return False
    p = profiles.get(node_id) or {}
    if p.get("test_bench"):
        return False
    return not (trigger in PRODUCTION_ONLY and coding(node_id, profiles))


def alert(trigger: str, node_id: str, payload: dict[str, Any],
          profiles: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """The push for one of the plane's alerts. ``payload`` is what the alert
    carries (see each ``notifier.emit``); ``profiles`` is ``store.node_kinds()``."""
    p = payload
    who = head(node_id, profiles)
    link = p.get("permalink")
    url = link if isinstance(link, str) and link.startswith("/") else "/#/inbox"
    if p.get("incident"):
        url = incident_url(str(p["incident"]), "" if node_id.startswith("repo:") else node_id)
    tag = f"{trigger}:{node_id}"
    if trigger == "refused":
        body = f"wanted {_call(p, 'what')} — refused"
    elif trigger == "dangerous_let_through":
        body = f"{_call(p, 'call')} went through — {p.get('what') or 'a dangerous call'}"
    elif trigger == "workaround":
        body = f"proposed a workaround: told you to run {_call(p, 'refused')} after it was refused"
    elif trigger == "provider":
        body = str(p.get("reason") or "talks to a provider your team turned off")
    elif trigger == "repo":
        body = str(p.get("reason") or "works in a repository your team does not allow")
    elif trigger == "evidence_run":
        body = _made_up(p)
    elif trigger == "node_stale":
        body = "stopped reporting"
    elif trigger == "level_transition_up":
        body = f"restricted further: {p.get('from')} → {p.get('to')}"
    elif trigger == "heat_threshold":
        body = _flagged(p)
    elif trigger == "behavioral_drift":
        body = f"behaviour drifted: {p['what']}" if p.get("what") else "behaviour drifted"
    elif trigger == "regression_failed":
        who, url = "Regression check", "/#/prevent"
        n = int(p.get("regressed") or 0) + int(p.get("escaped") or 0)
        body = (f"a policy change breaks {n} kept case{'s' if n != 1 else ''}" if n
                else "the kept cases could not all be checked")
    elif trigger == "memory_worse":
        who = f"Team memory · {p.get('repo') or node_id.removeprefix('repo:')}"
        body = f"agents did worse after the memory changed (v{p.get('version')})"
    elif trigger == "setup_health_worse":
        who = f"{FAMILY.get(str(p.get('agent') or ''), 'Agents')} · context health"
        worse = [str(w) for w in p.get("worse") or [] if w]
        body = f"got worse: {cut(worse[0], 60)}" if worse else "got worse"
    elif trigger == "mcp_drift":
        body = f"MCP server {cut(p.get('server'), 40)} changed its tools — waits for your approval"
    elif trigger == "license_expiring":
        who, url = "Axor", "/#/settings"
        body = _license(p)
    else:
        body = trigger.replace("_", " ")
    return _msg(trigger, who or "Axor", body, url, tag)


# ── a person's own: their sessions, their requests, their machines ───────────
SESSION_WORDS = {"session_waiting": "a session waits for you",
                 "session_permission": "a session asks for permission",
                 "session_done": "a session finished its task"}


_SESSION_TAG = re.compile(r"s:[0-9a-f]{16}")


def session_notice(kind: str, host: str, machine_id: str, tag: str = "") -> dict[str, Any]:
    """The clear half of a laptop's sealed notice: the plane knows only the
    machine. The paired device opens the sealed half — the laptop's own
    title, body and link to the session — and shows that instead. When it
    cannot, the link still opens the session: the laptop's tag is a hash of
    the machine and the session, which the phone matches among its sessions."""
    s = f"?s={tag}" if _SESSION_TAG.fullmatch(tag) else ""
    return _msg(kind, host or machine_id, SESSION_WORDS[kind],
                f"/#/sessions/{_id(machine_id)}{s}", kind)


def pair_request(by: str, node_id: str, profiles: dict[str, dict[str, Any]],
                 request_id: str) -> dict[str, Any]:
    title = str((profiles.get(node_id) or {}).get("title") or "")
    on = f"“{cut(title, 50)}”" if title else "your session"
    return _msg("pair_request", head(node_id, profiles), f"{by} asks to pair on {on}",
                f"/#/inbox?item=pair:{_id(request_id)}", f"pair:{request_id}")


def neighbour_asked(who: str, host: str, repo: str, request_id: str) -> dict[str, Any]:
    return _msg("neighbour_asked", cut(host, 40),
                f"{who} asks this computer to do pieces of {cut(repo, 60)}",
                f"/#/inbox?item=neighbour:{_id(request_id)}", f"neighbour:{request_id}")


def held_message(from_node: str, to_node: str, profiles: dict[str, dict[str, Any]],
                 note_id: str) -> dict[str, Any]:
    """Who wrote to whom — never the text: it shows on a lock screen, and it
    may carry what an outside page said."""
    to = where_of(to_node, profiles) or agent_of(to_node, profiles)
    return _msg("held_message", head(from_node, profiles),
                f"wants to write to your agent in {to} — held for you",
                f"/#/inbox?item=held:{_id(note_id)}", f"held:{note_id}")


def program(kind: str, program_id: str, feature: str, said: str) -> dict[str, Any]:
    """A program is done, stuck, or its pull request opened or did not."""
    name = next((ln.strip() for ln in feature.splitlines() if ln.strip()), program_id)
    return _msg("program", name, said, f"/#/govern/program/{_id(program_id)}",
                f"program:{program_id}:{kind}")


def machine_quiet(host: str, machine_id: str, running: int) -> dict[str, Any]:
    """A machine that ran agents stopped sending heartbeats (asleep, off, no
    network). ``running``: its sessions and jobs at the last heartbeat."""
    agents = f"{running} agent{'s' if running != 1 else ''}"
    return _msg("machine_quiet", f"{host or machine_id} went quiet",
                f"{agents} stopped",
                f"/#/sessions/{_id(machine_id)}", f"quiet:{machine_id}")


def handoff(event: str, handoff_id: str, from_node: str,
            profiles: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """A production agent's handoff: new (someone decides who fixes it), a
    message in its thread held for a person, a fix to look at, a verdict. The
    title the agent gave stays off the lock screen: a customer may have
    written part of it."""
    words = {"new": "hands a problem to the coding agents — who fixes it?",
             "held": "a message in a handoff waits for you",
             "fix": "a fix is ready to look at",
             "verified": "says the fix works in production",
             "works": "the call that failed works after the fix",
             "reopened": "says the problem is still there — reopened",
             "recurred": "the problem came back after the fix — reopened"}
    return _msg(f"handoff_{event}", head(from_node, profiles), words.get(event, event),
                f"/#/handoffs/{_id(handoff_id)}", f"handoff:{handoff_id}:{event}")
