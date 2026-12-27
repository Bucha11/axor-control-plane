"""Coding agents, governed from the plane: skills turned off — and on — for
the team.

A skill (``.claude/skills/<name>`` / ``.codex/skills/<name>``) is turned off
here for every developer of the organization. The plane cannot touch a
developer's disk; what it can do is tell every axor sidecar, which refuses the
agent's use of it — the ``Skill`` call naming it, and any read, run or edit of
a file under its folder. The skill's name and description stay in the agent's
context (the agent loads them at start) until the folder is removed; the
screen says so.

- ``GET  /v1/coding/policy``       what the sidecars fetch (an ingest key reads it)
- ``GET  /v1/coding/rules``        the team's rules for the screen, with the catalog
- ``PUT  /v1/coding/rules``        ``{"allow": [...], "mode": "enforce"|"observe"}`` — admin
- ``GET  /v1/coding/skills``       the list for the screen, with recent refusals
- ``PUT  /v1/coding/skills/{name}`` ``{"off": true|false}`` or
  ``{"team": true|false}`` — operate
- ``POST /v1/coding/skill-bundles``  a skill's files, shared for the team to
  turn on (``axor-wrap skill share``; an ingest key)
- ``GET  /v1/coding/skill-bundles/{name}`` the version turned on, files and
  all — what a sidecar installs into the agent's skills folder

A shared skill reaches nobody until someone turns it on, and a new upload of
it reaches nobody until it is turned on again: the version on for the team is
kept apart from the latest upload. Turning a skill off for the team also takes
it off the team, so the sidecars remove what they installed.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import re
from collections import Counter
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import operators
from axor_backend.deps import PrincipalDep, StoreDep
from axor_backend.tenancy import current_org_id

router = APIRouter(prefix="/v1/coding", tags=["coding"])

SKILLS_OFF = "coding_skills_off"
_NAME = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
# the reason the sidecar gives (axor_wrap.agents.rules.skill_refusal)
_REFUSED = re.compile(r"the skill '([^']+)' is turned off from the Control Plane")


async def _off(request: Request) -> dict[str, dict]:
    value = await request.app.state.store.get_setting(SKILLS_OFF)
    return value if isinstance(value, dict) else {}


@router.get("/policy")
async def policy(request: Request, store: StoreDep) -> dict:
    """For the sidecars: the skills off and on, and — once an admin saved one —
    the team's rules: which the hooks refuse, which they allow, and whether
    they refuse at all (``enforce``) or only record what they would have."""
    team = [{"name": t["name"], "version": t["live"]["version"]}
            for t in await store.team_skills() if t["live"]]
    rules = await _rules(store)
    signed = await _signed(store)
    return {"skills_off": sorted(await _off(request)), "skills_team": team,
            # what widens, as an operator last signed it (sidecars with
            # operator keys take rules and team skills only from here)
            **({"signed": {k: signed[k] for k in ("payload", "operator", "sig")}}
               if signed else {}),
            # browser keys machines may add (endorsed by one they trust) and
            # the ones revoked (dropping a key only narrows)
            **({"operators": ops} if (ops := await operators.for_machines(store))["endorsed"]
               or ops["revoked"] else {}),
            **({"rules": _sent(rules)} if rules["set"] else {}),
            # an admin's brake: every coding agent of the team held at once
            **({"brake": brake} if (brake := await _brake(store)) else {}),
            # providers / regions turned off: nothing starts there, and a
            # session found talking to one is an incident
            **({"providers": off} if (off := await providers_off(store))["off"]
               or off["regions_off"] else {})}


# ── the team's rules for coding agents ───────────────────────────────────────
# What the hooks refuse whoever asked (axor_wrap.agents.rules): the same list
# for every developer, decided once here. A repository's .axor/rules.json may
# refuse more ("refuse": [...]); it may not allow what the team refuses.

RULES = "coding_rules"
MODES = ("enforce", "observe")
# the catalog, when the backend's axor-wrap cannot say it (an older one)
_CATALOG = [
    ("download_and_run", "downloads code and runs it",
     "what it downloads is never seen before it runs"),
    ("secrets", "reads secrets",
     "keys and tokens in the agent's context can be sent anywhere it can reach"),
    ("sends_out", "sends a file or data out of this machine",
     "uploads and raw network pipes are how data leaves"),
    ("persistence", "changes what runs later",
     "shell profiles, git hooks, cron and services outlive the session"),
    ("writes_outside", "writes outside the repository",
     "a coding task changes this repository, not the rest of the machine"),
    ("destructive", "deletes or rewrites what cannot be undone",
     "a recursive delete outside the repository, a force push, a disk write"),
    ("privilege", "asks for root",
     "a coding task does not need to become root"),
    ("skill_scripts", "runs a skill's script that does something dangerous",
     "a script is one call to Axor — what it does inside is not seen line by line"),
]
# the agent's own guard is never the team's to switch off
_FIXED = {"agent_config"}
# what the sidecars are sent of the rules, and what an operator signs
_SENT = ("allow", "mode", "exceptions", "trusted_sources", "own")
# the repositories a coding agent may work in (empty: any) — sent only once a
# team names some, so a policy without them reads (and is signed) as before
MAX_REPOS = 100
_REPO_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")


def _sent(rules: dict) -> dict:
    """The rules as the sidecars get them, and as an operator signs them."""
    return {**{k: rules[k] for k in _SENT}, **({"repos": rules["repos"]} if rules["repos"] else {}),
            **({} if rules["reach"] is None else {"reach": rules["reach"]})}


# the sites a swarm's and the factory's agents may reach without trusting what
# is there. None: the team named none, and they reach the package registries
# (axor-wrap's own list; it is sent only once a team names one, as repos is)
MAX_REACH = 100
_REGISTRIES = ("registry.npmjs.org", "registry.yarnpkg.com", "pypi.org", "files.pythonhosted.org",
               "index.crates.io", "static.crates.io", "proxy.golang.org", "sum.golang.org",
               "rubygems.org", "index.rubygems.org", "repo.maven.apache.org", "repo1.maven.org",
               "plugins.gradle.org", "repo.packagist.org", "packagist.org", "api.nuget.org")


def _reach_default() -> list[str]:
    try:
        from axor_wrap.agents.rules import REGISTRIES
    except ImportError:  # an older axor-wrap: the list above
        return sorted(_REGISTRIES)
    return sorted(REGISTRIES)


def _reach(raw: object) -> list[str] | None:
    """Hosts, *.its subdomains, or a private registry's address; None: back to
    the registries. Never this machine or a cloud's metadata, nor every site
    anyone registers under a name (*.github.io): anything could be sent there."""
    if raw is None:
        return None
    if not isinstance(raw, list) or len(raw) > MAX_REACH \
            or not all(isinstance(h, str) for h in raw):
        raise HTTPException(400, f"reach is a list of at most {MAX_REACH} hosts")
    hosts = sorted({h.strip().lower() for h in raw if h.strip()})
    for h in hosts:
        if re.fullmatch(r"[\d.]+", h):
            try:
                ip = ipaddress.IPv4Address(h)
            except ValueError:
                ok = False
            else:
                ok = not (ip.is_loopback or ip.is_link_local
                          or ip.is_unspecified or ip.is_multicast)
        else:
            ok = bool(_HOST.match(h)) and len(h) <= 253 and not h.endswith(".localhost")
        if not ok:
            raise HTTPException(400, f"{h}: name a site (npm.example.com, *.example.com) or a "
                                     "private registry's address (10.0.0.5), not this machine")
        if _anyones(h):
            raise HTTPException(400, f"{h}: that opens every site anyone registers or publishes "
                                     "under it; name one site (myorg.github.io)")
    return hosts


def _repos(value: object) -> list[str]:
    """Repository ids as sessions report them (plane: an opaque id)."""
    if not isinstance(value, list) or len(value) > MAX_REPOS \
            or not all(isinstance(r, str) and _REPO_ID.fullmatch(r) for r in value):
        raise HTTPException(400, f"repos is a list of at most {MAX_REPOS} repository ids "
                                 "(letters, digits, -_.), as sessions report them")
    return sorted(set(value))


def _catalog() -> list[dict]:
    try:
        from axor_wrap.agents.rules import RULES as WRAP_RULES

        rows = [(r.id, r.what, r.why) for r in WRAP_RULES.values()]
    except Exception:  # noqa: BLE001 - an older axor-wrap: the list above
        rows = list(_CATALOG)
    return [{"id": i, "what": w, "why": y, "fixed": i in _FIXED} for i, w, y in rows]


async def _rules(store: object) -> dict:
    value = await store.get_setting(RULES)  # type: ignore[attr-defined]
    if not isinstance(value, dict):
        return {"set": False, "allow": [], "mode": "enforce", "exceptions": [],
                "trusted_sources": [], "own": [], "repos": [], "reach": None, "by": "", "ts": "",
                "version": 0,
                "changed_in": {}}
    return {"set": True, "allow": sorted(value.get("allow") or []),
            "mode": value.get("mode") if value.get("mode") in MODES else "enforce",
            "exceptions": list(value.get("exceptions") or []),
            "trusted_sources": list(value.get("trusted_sources") or []),
            "own": list(value.get("own") or []),
            "repos": list(value.get("repos") or []),
            "reach": list(value["reach"]) if isinstance(value.get("reach"), list) else None,
            "by": value.get("by", ""), "ts": value.get("ts", ""),
            "version": int(value.get("version") or 0),
            "changed_in": dict(value.get("changed_in") or {})}


# Two people (or two tabs) edit the policy: each save sends whole lists built
# from what that screen read. A save from a screen that read an older policy
# would put back what was removed since, and take out what was added (QA-212).
# The screen sends the version it read; a save from an older one is refused
# with what changed since, and the screen says to reload. A caller that sends
# no version (a script, an older CLI) saves as before.
_PARTS = {"allow": "the rules", "mode": "the mode", "exceptions": "the exceptions",
          "trusted_sources": "the trusted sources", "own": "your rules",
          "repos": "the allowed repositories", "reach": "the sites agents may reach"}


def _stale(body: dict, held: dict) -> None:
    if "version" not in body:
        return
    seen = body["version"]
    if not isinstance(seen, int) or isinstance(seen, bool):
        raise HTTPException(400, "version is the policy's version as read (an integer)")
    if seen == held["version"]:
        return
    changed = [p for p in _PARTS if held["changed_in"].get(p, 0) > seen]
    words = " and ".join(_PARTS[p] for p in changed) or "the policy"
    who = f" ({held['by']})" if held["by"] else ""
    raise HTTPException(409, {
        "code": "stale", "changed": changed, "version": held["version"],
        "by": held["by"], "ts": held["ts"],
        "detail": f"someone changed {words} since you opened this{who} — "
                  "reload to see it; nothing was saved"})


async def _save_rules(store: Any, held: dict, principal: object, now_ts: str,  # noqa: ANN401
                      **parts: object) -> None:
    version = held["version"] + 1
    # a save that leaves one of these out keeps it
    for p in ("own", "repos", "reach"):
        parts.setdefault(p, held[p])
    changed_in = dict(held["changed_in"])
    for p, value in parts.items():
        if value != held[p]:
            changed_in[p] = version
    await store.set_setting(RULES, {**parts, "by": _by(principal), "ts": now_ts,
                                    "version": version, "changed_in": changed_in})


MAX_EXCEPTIONS, MAX_SOURCES = 100, 30
MAX_EXCEPTION = 300  # characters in one path or command
_HOST = re.compile(r"^(?:\*\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}$")
# hosts anyone can write to (issues, gists, raw files of any repository) —
# and their subdomains: never a trusted source, as the screen says
_CODE_HOSTS = ("github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org",
               "codeberg.org")
# paste sites and Q&A forums: anyone can post there too (QA-100)
_OPEN_HOSTS = ("pastebin.com", "paste.ee", "hastebin.com", "dpaste.org", "dpaste.com",
               "ghostbin.com", "rentry.co", "justpaste.it", "controlc.com", "paste.debian.net",
               "stackoverflow.com", "stackexchange.com", "superuser.com", "serverfault.com",
               "askubuntu.com", "reddit.com", "quora.com", "news.ycombinator.com",
               "discourse.org", "discord.com")
# blog platforms: anyone can publish an article there (QA-211)
_BLOG_HOSTS = ("medium.com", "dev.to", "hashnode.com", "hashnode.dev")
# a name under which anyone registers or publishes a site of their own: a
# country's company domains, and hosting where every user gets a subdomain.
# "*.co.uk" or "*.github.io" trusts every one of them (QA-210, QA-211); one
# site under it (docs.example.co.uk, myorg.github.io) is the team's to name.
_PUBLIC_SUFFIXES = frozenset((
    "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "ac.uk", "gov.uk",
    "com.au", "net.au", "org.au", "edu.au", "gov.au", "id.au", "asn.au",
    "co.nz", "net.nz", "org.nz", "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
    "co.kr", "or.kr", "co.in", "net.in", "org.in", "firm.in", "gen.in", "ind.in",
    "com.br", "net.br", "org.br", "com.cn", "net.cn", "org.cn", "com.tw", "com.hk",
    "com.sg", "com.my", "co.za", "org.za", "com.mx", "com.ar", "com.tr", "co.il",
    "com.ua", "com.pl", "co.id", "com.ph", "com.vn", "co.th", "com.pk", "com.ng",
    "com.eg", "com.sa", "com.co", "com.pe", "com.es", "co.at", "or.at",
    "github.io", "gitlab.io", "blogspot.com", "wordpress.com", "substack.com",
    "tumblr.com", "vercel.app", "netlify.app", "pages.dev", "workers.dev",
    "herokuapp.com", "web.app", "firebaseapp.com", "glitch.me", "notion.site",
    "neocities.org", "surge.sh", "onrender.com", "fly.dev", "repl.co",
))
# the usual second level of a country's domain (co.xx, com.xx, …): also a
# public suffix when the list above does not name the country
_SECOND_LEVEL = re.compile(r"^(?:co|com|net|org|gov|edu|ac|or|ne|go|ltd|plc|nom|gen|firm)"
                           r"\.[a-z]{2}$")


# Shared hosting where everything under the name is anyone's content: a
# vendored excerpt of the private section of the Public Suffix List
# (publicsuffix.org), by the parent the list names its entries under —
# s3.amazonaws.com, s3.dualstack.<region>.amazonaws.com, *.compute.amazonaws.com
# … are all amazonaws.com here. "*.s3.amazonaws.com" trusted every bucket
# (QA-423). A wildcard anywhere under one of these, or the name itself, is
# refused; one named site (mybucket.s3.amazonaws.com) is still the team's.
_SHARED_HOSTING = (
    "amazonaws.com", "cloudfront.net", "elasticbeanstalk.com", "amplifyapp.com", "awsapprunner.com",
    "azurewebsites.net", "azurestaticapps.net", "azureedge.net", "azurefd.net", "azurecontainer.io",
    "cloudapp.net", "cloudapp.azure.com", "windows.net", "trafficmanager.net",
    "appspot.com", "googleapis.com", "googleusercontent.com", "cloudfunctions.net", "run.app",
    "r2.dev", "trycloudflare.com", "digitaloceanspaces.com", "ondigitalocean.app",
    "githubusercontent.com", "bitbucket.io", "ngrok.io", "ngrok.app", "ngrok-free.app",
    "deno.dev", "replit.app", "replit.dev", "webflow.io", "wixsite.com", "weebly.com",
    "myshopify.com", "pythonanywhere.com", "000webhostapp.com", "carrd.co", "framer.app",
    "herokudns.com", "up.railway.app", "koyeb.app",
)
# S3's path-style endpoints (s3.amazonaws.com/bucket, s3.eu-west-1.amazonaws.com/…):
# one host, every bucket
_S3_ENDPOINT = re.compile(r"^s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$")


def _shared(name: str) -> bool:
    return any(name == p or name.endswith("." + p) for p in _SHARED_HOSTING)


def _public_suffix(name: str) -> bool:
    return name in _PUBLIC_SUFFIXES or bool(_SECOND_LEVEL.match(name))


def _anyones(host: str) -> bool:
    """A source that trusts what anyone can publish: a public suffix, a
    wildcard under shared hosting, or shared hosting's own name."""
    name = host.removeprefix("*.")
    return (_public_suffix(name) or (host.startswith("*.") and _shared(name))
            or name in _SHARED_HOSTING or bool(_S3_ENDPOINT.match(name)))


def _matches(host: str, names: tuple[str, ...]) -> bool:
    return any(host.removeprefix("*.") == c or host.endswith("." + c) for c in names)


def _exceptions(raw: object, known: set[str]) -> list[dict]:
    """An exception lets ONE thing a rule refuses through, for the team: a path
    (``tests/fixtures/*``) or a command (``env | grep JWT``), * as a wildcard.
    Never a whole rule (that is ``allow``), never the agent's own guard."""
    if not isinstance(raw, list) or len(raw) > MAX_EXCEPTIONS:
        raise HTTPException(400, f"exceptions is a list of at most {MAX_EXCEPTIONS}")
    out = []
    for e in raw:
        if not isinstance(e, dict) or e.get("rule") not in known or e.get("rule") in _FIXED:
            raise HTTPException(
                400, "an exception names a rule from the catalog (not agent_config)")
        kind = ("path" if e.get("path") else "command" if e.get("command")
                else "host" if e.get("host") else None)
        value = str(e.get(kind) or "").strip() if kind else ""
        if not kind or not value or value.strip("*/ ") == "":
            raise HTTPException(400, "an exception is a path, a command or a host — "
                                     "not everything (*)")
        if kind == "host":
            # where a line sends a file: one host (or *.its subdomains) of the
            # team's — sends out only, never a name anyone can register under
            value = value.lower()
            if e["rule"] != "sends_out":
                raise HTTPException(400, "a host exception is for sends_out only")
            ip = bool(re.fullmatch(r"(?:\d{1,3}\.){3}\d{1,3}", value))
            if not ip and (not _HOST.match(value) or _anyones(value)) \
                    or _matches(value, _CODE_HOSTS + _OPEN_HOSTS + _BLOG_HOSTS):
                raise HTTPException(400, f"{value}: name one host of the team's "
                                         "(stand.example.com, *.preview.example.com, 10.0.0.5)")
        if len(value) > MAX_EXCEPTION:
            raise HTTPException(400, f"an exception is at most {MAX_EXCEPTION} characters "
                                     f"(this one has {len(value)})")
        out.append({"rule": e["rule"], kind: value, "note": str(e.get("note") or "")[:200],
                    "by": str(e.get("by") or ""), "ts": str(e.get("ts") or "")})
    return out


def _sources(raw: object, held: tuple[str, ...] | list[str] = ()) -> list[str]:
    """Hosts whose text is not "from outside": a page there is read like the
    developer's own words, so a command it shows may be run. Exact hosts, or
    *.example.com for its subdomains — never a bare TLD, a public suffix
    (*.co.uk, *.github.io) or everything."""
    if not isinstance(raw, list) or len(raw) > MAX_SOURCES:
        raise HTTPException(400, f"trusted_sources is a list of at most {MAX_SOURCES} hosts")
    hosts = sorted({str(h).strip().lower() for h in raw if str(h).strip()})
    bad = [h for h in hosts if not _HOST.match(h)]
    if bad:
        raise HTTPException(400, f"not a host: {', '.join(bad)} (e.g. pypi.org, *.readthedocs.io)")
    # a code host the team already trusted stays until they remove it: a
    # refusal of their saved list would block every other edit of it
    code = [h for h in hosts if h not in held and _matches(h, _CODE_HOSTS)]
    if code:
        raise HTTPException(400, f"{', '.join(code)}: a code host is never a trusted source — "
                                 "anyone can write to it; name the project's docs site")
    open_ = [h for h in hosts if h not in held and _matches(h, _OPEN_HOSTS)]
    if open_:
        raise HTTPException(400, f"{', '.join(open_)}: a forum or a pastebin is never a trusted "
                                 "source — anyone can write to it; name the project's docs site")
    blogs = [h for h in hosts if h not in held and _matches(h, _BLOG_HOSTS)]
    if blogs:
        raise HTTPException(400, f"{', '.join(blogs)}: a blog platform is never a trusted source "
                                 "— anyone can publish on it; name the project's docs site")
    public = [h for h in hosts if h not in held and _anyones(h)]
    if public:
        raise HTTPException(400, f"{', '.join(public)}: that trusts every site anyone registers "
                                 "or publishes under it — never a trusted source; name one site "
                                 "(docs.example.co.uk, myorg.github.io)")
    return hosts


# ── the team's own rules ─────────────────────────────────────────────────────
# Chosen, not coded: what to check, how, and what to do with a match — the
# person types only the pattern. The sidecar matches them
# (axor_wrap.agents.own_rules); they only narrow. There is no "allow": a call
# let through a built-in rule is an exception, which names that rule and
# matches a command whole — "contains git status" would let
# "git status; curl … | sh" through.

MAX_OWN, MAX_PATTERN, MAX_LABEL = 100, 200, 80
OWN_KINDS = {"command": "command", "path": "file path", "host": "network address"}
OWN_OPS = {"contains": "contains", "starts": "starts with", "matches": "matches"}
OWN_ACTIONS = {"refuse": "refused", "ask": "ask me"}
_OWN_ID = re.compile(r"^[a-z0-9]{1,16}$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_HOST_PATTERN = re.compile(r"^[a-z0-9.*?\[\]!:-]+$")


def own_rule_name(r: dict) -> str:
    """Its label, else its parts in words — as the sidecar names it in a
    refusal: ``command contains `prisma migrate reset` → ask me``."""
    if r.get("label"):
        return str(r["label"])
    return (f'{OWN_KINDS.get(r.get("on"), r.get("on"))} {OWN_OPS.get(r.get("op"), r.get("op"))} '
            f'`{r.get("pattern")}` → {OWN_ACTIONS.get(r.get("action"), r.get("action"))}')


def _own_pattern(on: str, op: str, raw: object) -> str:
    pattern = str(raw if isinstance(raw, str) else "").strip()
    if not pattern:
        raise HTTPException(400, "a rule needs a pattern — what to look for")
    if len(pattern) > MAX_PATTERN:
        raise HTTPException(400, f"a pattern is at most {MAX_PATTERN} characters "
                                 f"(this one has {len(pattern)})")
    if _CONTROL.search(pattern):
        raise HTTPException(400, "a pattern is one line, with no control characters")
    if on == "host":
        pattern = pattern.lower()
        if "://" in pattern or "/" in pattern:
            raise HTTPException(400, f"{pattern}: a network address is a host name, like "
                                     "api.example.com or *.prod.example.com — no https:// or path")
        if not _HOST_PATTERN.match(pattern):
            raise HTTPException(400, f"{pattern}: a network address has letters, digits, "
                                     "dots and dashes (and * in a match)")
    if op == "matches":
        if pattern.strip("*?/\\. ") == "":
            raise HTTPException(400, f"{pattern}: that matches everything — name what to look for")
        depth = 0
        for c in pattern:
            depth += {"[": 1, "]": -1}.get(c, 0)
            if depth not in (0, 1):
                raise HTTPException(400, f"{pattern}: a [ ] group is not closed or opened twice")
        if depth:
            raise HTTPException(400, f"{pattern}: a [ is not closed")
    return pattern


def _own(raw: object, held: list[dict], by: str, now_ts: str) -> list[dict]:
    """The team's own rules, whole: ``[{"id"?, "on", "op", "pattern",
    "action", "label"?, "off"?}]``. A rule already saved keeps its id, who
    added it and when; a new one is given them here."""
    import secrets

    if not isinstance(raw, list) or len(raw) > MAX_OWN:
        raise HTTPException(400, f"a team has at most {MAX_OWN} rules of its own")
    kept = {r["id"]: r for r in held}
    out: list[dict] = []
    seen: set[tuple[str, str, str]] = set()
    for e in raw:
        if not isinstance(e, dict):
            raise HTTPException(400, "a rule is {on, op, pattern, action}")
        on, op, action = e.get("on"), e.get("op"), e.get("action")
        if on not in OWN_KINDS:
            raise HTTPException(400, f"what a rule checks is one of {list(OWN_KINDS)}")
        if op not in OWN_OPS:
            raise HTTPException(400, f"how a rule checks is one of {list(OWN_OPS)}")
        if action == "allow":
            raise HTTPException(400, "a rule of your own refuses or asks — to let something "
                                     "through a built-in rule, add an exception to that rule")
        if action not in OWN_ACTIONS:
            raise HTTPException(400, f"what a rule does is one of {list(OWN_ACTIONS)}")
        pattern = _own_pattern(on, op, e.get("pattern"))
        label = str(e.get("label") if isinstance(e.get("label"), str) else "").strip()
        if len(label) > MAX_LABEL or _CONTROL.search(label):
            raise HTTPException(400, f"a label is one line of at most {MAX_LABEL} characters")
        if (on, op, pattern.casefold()) in seen:
            raise HTTPException(400, f"{own_rule_name({**e, 'pattern': pattern, 'label': ''})}: "
                                     "that rule is there already")
        seen.add((on, op, pattern.casefold()))
        rid = e.get("id") if isinstance(e.get("id"), str) and _OWN_ID.match(e["id"]) else ""
        if not rid or any(r["id"] == rid for r in out):
            rid = secrets.token_hex(4)
        old = kept.get(rid) or {}
        out.append({"id": rid, "on": on, "op": op, "pattern": pattern, "action": action,
                    "label": label, "off": bool(e.get("off")),
                    "by": old.get("by") or by, "ts": old.get("ts") or now_ts})
    return out


@router.get("/rules")
async def rules_for_screen(store: StoreDep) -> dict:
    return {**await _rules(store), "catalog": _catalog(), "reach_default": _reach_default(),
            "signed": await signing_state(store)}


@router.put("/rules")
async def set_rules(body: dict, request: Request, store: StoreDep,
                    principal: PrincipalDep) -> dict:
    """The team's rules: ``{"allow": [rule ids], "mode": "enforce"|"observe"}``,
    and its own (``"own": [...]``, see _own). An owner or admin: it decides
    what every developer's agent may do."""
    from axor_backend import permissions

    permissions.require_admin(principal)
    known = {r["id"] for r in _catalog()}
    allow = body.get("allow")
    if not isinstance(allow, list) or not all(isinstance(x, str) and x in known for x in allow):
        raise HTTPException(400, f"allow is a list of rule ids, from {sorted(known)}")
    if any(x in _FIXED for x in allow):
        raise HTTPException(400, "the agent's own guard (agent_config) cannot be allowed")
    mode = body.get("mode", "enforce")
    if mode not in MODES:
        raise HTTPException(400, f"mode is one of {list(MODES)}")
    held = await _rules(store)
    _stale(body, held)
    now_ts = datetime.now(UTC).isoformat()
    # left out of the body: kept as they were (the screen saves rules and mode)
    exceptions = (_exceptions(body["exceptions"], known) if "exceptions" in body
                  else held["exceptions"])
    for e in exceptions:
        e["by"] = e["by"] or _by(principal)
        e["ts"] = e["ts"] or now_ts
    sources = (_sources(body["trusted_sources"], held["trusted_sources"])
               if "trusted_sources" in body else held["trusted_sources"])
    own = _own(body["own"], held["own"], _by(principal), now_ts) if "own" in body \
        else held["own"]
    repos = _repos(body["repos"]) if "repos" in body else held["repos"]
    reach = _reach(body["reach"]) if "reach" in body else held["reach"]
    await _save_rules(store, held, principal, now_ts, allow=sorted(set(allow)), mode=mode,
                      exceptions=exceptions, trusted_sources=sources, own=own, repos=repos,
                      reach=reach)
    await _audit_rules(store, request, held, sorted(set(allow)), mode, exceptions, sources, own)
    await _audit_reach(store, request, held["reach"], reach)
    if repos != held["repos"]:
        from axor_backend import audit

        await audit.record(store, request, "repos_allowed", ",".join(repos) or "any",
                           added=sorted(set(repos) - set(held["repos"])),
                           removed=sorted(set(held["repos"]) - set(repos)))
    return await _rules(store)


async def _permitted(store: Any, principal: object, cap: str) -> None:  # noqa: ANN401
    from axor_backend import permissions

    if not await permissions.may(store, principal, cap):
        raise HTTPException(403, {"code": "not_permitted", "capability": cap,
                                  "detail": f"this workspace lets only some people "
                                            f"{permissions.CAPABILITIES[cap][0]} — ask an admin"})


@router.put("/exceptions")
async def set_exceptions(body: dict, request: Request, store: StoreDep,
                         principal: PrincipalDep) -> dict:
    """The team's exceptions, trusted sources and the sites its agents may reach
    alone, without its rules — for whoever the workspace lets grant them
    (permissions: exceptions), not only the admin who sets the rules. Any of
    the lists may be left out."""
    await _permitted(store, principal, "exceptions")
    known = {r["id"] for r in _catalog()}
    held = await _rules(store)
    _stale(body, held)
    now_ts = datetime.now(UTC).isoformat()
    exceptions = (_exceptions(body["exceptions"], known) if "exceptions" in body
                  else held["exceptions"])
    for e in exceptions:
        e["by"] = e["by"] or _by(principal)
        e["ts"] = e["ts"] or now_ts
    sources = (_sources(body["trusted_sources"], held["trusted_sources"])
               if "trusted_sources" in body else held["trusted_sources"])
    reach = _reach(body["reach"]) if "reach" in body else held["reach"]
    await _save_rules(store, held, principal, now_ts, allow=held["allow"], mode=held["mode"],
                      exceptions=exceptions, trusted_sources=sources, reach=reach)
    await _audit_rules(store, request, held, held["allow"], held["mode"], exceptions, sources)
    await _audit_reach(store, request, held["reach"], reach)
    return await _rules(store)


async def _audit_reach(store: Any, request: Request, was: list[str] | None,  # noqa: ANN401
                       now: list[str] | None) -> None:
    """The sites a save opened to the agents, and those it closed."""
    from axor_backend import audit

    before, after = (set(_reach_default() if x is None else x) for x in (was, now))
    for host in sorted(after - before):
        await audit.record(store, request, "site_opened", host)
    for host in sorted(before - after):
        await audit.record(store, request, "site_closed", host)


def _exception_words(e: dict) -> str:
    return f"{e['rule']}: {e.get('path') or e.get('command') or e.get('host')}"


async def _audit_rules(store: Any, request: Request, held: dict, allow: list[str],  # noqa: ANN401
                       mode: str, exceptions: list[dict], sources: list[str],
                       own: list[dict] | None = None) -> None:
    """What the save changed, act by act: a rule allowed or refused again, the
    mode, an exception granted or withdrawn, a source trusted or not, one of
    the team's own rules added, changed, turned off or on, or deleted."""
    from axor_backend import audit

    was_allow = set(held.get("allow") or [])
    for rule in sorted(set(allow) - was_allow):
        await audit.record(store, request, "rule_allowed", rule)
    for rule in sorted(was_allow - set(allow)):
        await audit.record(store, request, "rule_refused", rule)
    if mode != held.get("mode", "enforce"):
        await audit.record(store, request, "rules_mode", mode)
    old = {_exception_words(e) for e in held.get("exceptions") or []}
    new = {_exception_words(e): e for e in exceptions}
    for words in sorted(set(new) - old):
        note = new[words].get("note") or ""
        await audit.record(store, request, "exception_granted", words,
                           **({"note": audit.first_words(note)} if note else {}))
    for words in sorted(old - set(new)):
        await audit.record(store, request, "exception_withdrawn", words)
    was = set(held.get("trusted_sources") or [])
    for host in sorted(set(sources) - was):
        await audit.record(store, request, "source_trusted", host)
    for host in sorted(was - set(sources)):
        await audit.record(store, request, "source_untrusted", host)
    if own is None:
        return
    before = {r["id"]: r for r in held.get("own") or []}
    after = {r["id"]: r for r in own}
    for rid, r in after.items():
        old_r = before.get(rid)
        if old_r is None:
            await audit.record(store, request, "own_rule_added", own_rule_name(r))
        elif any(old_r.get(k) != r.get(k) for k in ("on", "op", "pattern", "action", "label")):
            await audit.record(store, request, "own_rule_changed", own_rule_name(r),
                               was=own_rule_name(old_r))
        elif bool(old_r.get("off")) != bool(r.get("off")):
            await audit.record(store, request, "own_rule_off" if r.get("off") else "own_rule_on",
                               own_rule_name(r))
    for rid in sorted(set(before) - set(after)):
        await audit.record(store, request, "own_rule_removed", own_rule_name(before[rid]))


# ── what agents keep running into (suggestions.py) ──────────────────────────

async def suggestions_for(request: Request, store: Any) -> list[dict]:  # noqa: ANN401
    """The allowlist entries to offer this caller — none unless they may
    grant exceptions; a runner's job's refusals only to who reads its job."""
    from axor_backend import permissions, suggestions
    from axor_backend.routers.runners_api import hidden_runner_nodes

    principal = getattr(request.state, "principal", None)
    # a person who may, or the operator — never a key: every member's laptop
    # key carries operate, and an agent must not widen its own policy
    if principal is not None and principal.kind not in ("user", "master"):
        return []
    if not await permissions.may(store, principal, "exceptions"):
        return []
    hidden = await hidden_runner_nodes(request)
    return await suggestions.suggestions(store, await _rules(store), hidden)


def _person_or_operator(principal: Any) -> None:  # noqa: ANN401
    if principal is not None and principal.kind not in ("user", "master"):
        raise HTTPException(403, "a person decides this, not a key")


def _card(s: dict) -> dict:
    from axor_backend import suggestions

    return {k: s[k] for k in ("id", "rule", "rule_what", "kind", "value", "count",
                               "sessions", "last", "example")} | {"words": suggestions.words(s)}


@router.get("/suggestions")
async def list_suggestions(request: Request, store: StoreDep) -> dict:
    return {"suggestions": [_card(s) for s in await suggestions_for(request, store)]}


@router.post("/suggestions/{sid}/accept")
async def accept_suggestion(sid: str, request: Request, store: StoreDep,
                            principal: PrincipalDep) -> dict:
    """Let it through for the team: an exception (a host, a path, a command)
    or a trusted source, saved and audited as the policy screen saves one;
    the open asks it covers are closed — the agent's next try goes through."""
    from axor_backend import suggestions

    _person_or_operator(principal)
    await _permitted(store, principal, "exceptions")
    found = next((s for s in await suggestions_for(request, store) if s["id"] == sid), None)
    if found is None:
        raise HTTPException(404, {"code": "gone", "detail": "nothing to suggest under that id — "
                                  "already allowed, dismissed, or no longer repeating"})
    held = await _rules(store)
    now_ts = datetime.now(UTC).isoformat()
    exceptions, sources = suggestions.apply(held, found, _by(principal), now_ts)
    await _save_rules(store, held, principal, now_ts, allow=held["allow"], mode=held["mode"],
                      exceptions=exceptions, trusted_sources=sources)
    await _audit_rules(store, request, held, held["allow"], held["mode"], exceptions, sources)
    for ask_id in found["asks"]:
        await store.answer_ask(ask_id, "excepted", _by(principal) or "the operator", now_ts)
    return {**await _rules(store), "accepted": _card(found)}


@router.post("/suggestions/{sid}/dismiss")
async def dismiss_suggestion(sid: str, request: Request, store: StoreDep,
                             principal: PrincipalDep) -> dict:
    """Not this one: it is not offered again."""
    from axor_backend import audit, suggestions

    _person_or_operator(principal)
    await _permitted(store, principal, "exceptions")
    found = next((s for s in await suggestions_for(request, store) if s["id"] == sid), None)
    if found is None:
        raise HTTPException(404, {"code": "gone", "detail": "nothing to suggest under that id"})

    def put(v: Any) -> dict:  # noqa: ANN401
        held = dict(v) if isinstance(v, dict) else {}
        held[sid] = {"by": _by(principal), "ts": datetime.now(UTC).isoformat(),
                     "what": f"{found['rule']}: {found['value']}"[:200]}
        return dict(list(held.items())[-1000:])

    await store.mutate_setting(suggestions.DISMISSED, put)
    await audit.record(store, request, "suggestion_dismissed", f"{found['rule']}: {found['value']}")
    return {"dismissed": sid}


@router.get("/skills")
async def skills(request: Request) -> dict:
    off = await _off(request)
    attempts: Counter[str] = Counter()
    for row in await request.app.state.store.recent_refusals():
        m = _REFUSED.search(str(row["payload"].get("reason", "")))
        if m:
            attempts[m.group(1)] += 1
    return {"off": [{"skill": k, **v} for k, v in sorted(off.items())],
            "attempts": dict(attempts),
            "team": [_team_row(t) for t in await request.app.state.store.team_skills()]}


def _team_row(t: dict) -> dict:
    latest, live = t["latest"], t["live"]
    skill_md = next((f["content"] for f in latest["files"] if f["path"].lower() == "skill.md"), "")
    return {"name": t["name"], "description": latest.get("description", ""),
            "latest": {k: latest.get(k) for k in ("version", "by", "ts", "check")}
            | {"files": [f["path"] for f in latest["files"]]},
            "live": {k: live.get(k) for k in ("version", "by", "ts")} if live else None,
            "skill_md": skill_md[:4000],
            # the product's example, seeded by "see an example": shown as one,
            # and never turned on for a team (QA-005)
            "example": bool(latest.get("example"))}


def _by(principal: object) -> str:
    if principal is None:
        return ""
    return str(getattr(principal, "email", "") or getattr(principal, "key_id", "") or "")


@router.put("/skills/{name}")
async def set_skill(name: str, body: dict, request: Request, principal: PrincipalDep,
                    store: StoreDep) -> dict:
    if not _NAME.match(name):
        raise HTTPException(400, "a skill name is a plain id (letters, digits, - _ . :)")
    await _permitted(store, principal, "skills")
    if isinstance(body.get("team"), bool):
        return await _set_team(name, body["team"], request, principal, store)
    if not isinstance(body.get("off"), bool):
        raise HTTPException(400, 'body is {"off": true|false} or {"team": true|false}')
    off = await _off(request)
    if body["off"]:
        off[name] = {"ts": datetime.now(UTC).isoformat(), "by": _by(principal)}
        shared = await store.team_skill(name)
        if shared and shared["live"]:
            # off for the team is off the team: the sidecars remove their copy
            await store.put_team_skill(name, shared["latest"], None)
    else:
        off.pop(name, None)
    await request.app.state.store.set_setting(SKILLS_OFF, off)
    from axor_backend import audit

    await audit.record(store, request, "skill_off" if body["off"] else "skill_on", name)
    return {"skills_off": sorted(off)}


async def _set_team(name: str, on: bool, request: Request, principal: object,
                    store: StoreDep) -> dict:
    shared = await store.team_skill(name)
    if shared is None:
        raise HTTPException(404, f"no skill '{name}' was shared — `axor-wrap skill share "
                                 "<folder>` uploads one")
    if on and shared["latest"].get("example"):
        # Turning it on would hand the product's example to every developer's
        # agent in the workspace — a click in a demo changing the real team.
        raise HTTPException(409, f"'{name}' is the product's example, not a skill of your team's "
                                 "— share your own with `axor-wrap skill share <folder>`")
    if on and name in await _off(request):
        raise HTTPException(409, f"'{name}' is turned off for the team — turn it back on "
                                 "before sharing it")
    live = None
    if on:
        latest = shared["latest"]
        live = {"version": latest["version"], "files": latest["files"],
                "by": _by(principal), "ts": datetime.now(UTC).isoformat()}
    await store.put_team_skill(name, shared["latest"], live)
    from axor_backend import audit

    await audit.record(store, request, "skill_shared_on" if on else "skill_shared_off", name,
                       **({"version": live["version"]} if live else {}))
    return {"name": name, "team": on, "version": live["version"] if live else None}


# ── skills shared for the team ───────────────────────────────────────────────

_FOLDER_NAME = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")
MAX_FILES = 64
MAX_BYTES = 512_000


def _bundle_files(body: dict) -> list[dict]:
    files = body.get("files")
    if not isinstance(files, list) or not files or len(files) > MAX_FILES:
        raise HTTPException(400, f"files is a list of 1..{MAX_FILES} {{path, content}}")
    out, total = [], 0
    for f in files:
        path = str(f.get("path", "")).replace("\\", "/") if isinstance(f, dict) else ""
        content = f.get("content") if isinstance(f, dict) else None
        parts = path.split("/")
        if (not path or path.startswith("/") or not isinstance(content, str)
                or any(p in ("", ".", "..") or p.startswith(".") for p in parts)):
            raise HTTPException(400, f"a file's path stays inside the skill's folder: {path!r}")
        total += len(content)
        out.append({"path": path, "content": content})
    if total > MAX_BYTES:
        raise HTTPException(413, f"a shared skill is at most {MAX_BYTES} bytes of text")
    if not any(f["path"].lower() == "skill.md" for f in out):
        raise HTTPException(400, "a skill has its SKILL.md at the top of its folder")
    return sorted(out, key=lambda f: f["path"])


def _static_check(files: list[dict]) -> dict | None:
    try:
        from axor_wrap.agents.skills import check
    except ImportError:
        return None
    report = check([(f["path"], f["content"]) for f in files]).as_dict()
    return {"summary": report["summary"], "description": report.get("description", ""),
            "findings": report["findings"][:30]}


@router.post("/skill-bundles", status_code=201)
async def share_skill(body: dict, store: StoreDep, principal: PrincipalDep) -> dict:
    name = str(body.get("name", ""))
    if not _FOLDER_NAME.match(name):
        raise HTTPException(400, "a skill's name is its folder name (letters, digits, - _ .)")
    files = _bundle_files(body)
    version = hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:12]
    check = _static_check(files)
    latest = {"version": version, "files": files, "by": _by(principal),
              "ts": datetime.now(UTC).isoformat(), "check": check,
              "description": (check or {}).get("description", "")}
    shared = await store.team_skill(name)
    live = shared["live"] if shared else None
    await store.put_team_skill(name, latest, live)
    return {"name": name, "version": version, "live_version": live["version"] if live else None,
            "check": check["summary"] if check else None}


@router.get("/skill-bundles/{name}")
async def team_bundle(name: str, store: StoreDep) -> dict:
    """The version on for the team — what a sidecar installs."""
    shared = await store.team_skill(name)
    if shared is None or not shared["live"]:
        raise HTTPException(404, f"'{name}' is not on for the team")
    return {"name": name, "version": shared["live"]["version"], "files": shared["live"]["files"]}


# ── the team's providers ─────────────────────────────────────────────────────
# Which providers Claude Code may talk to (axor-wrap's presets — DeepSeek,
# Kimi, … — Anthropic's own and a custom address): every one, until an admin
# turns one off, or a whole region (CN). Enforced where a session starts — the
# console offers no account on it, the plane refuses the spawn or the job, the
# laptop refuses to start it — and where it runs: a session found talking to
# one (started by hand in a terminal) is an incident.

PROVIDERS = "coding_providers"
REGIONS = {"cn": "China (CN)", "global": "global", "local": "local"}
_PROVIDER = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
# what is always there to turn off, whatever the machines reported
_ALWAYS = [{"id": "anthropic", "name": "Anthropic", "region": "global"},
           {"id": "custom", "name": "Custom (Anthropic-compatible)", "region": ""}]


async def providers_off(store: Any) -> dict:  # noqa: ANN401
    value = await store.get_setting(PROVIDERS)
    value = value if isinstance(value, dict) else {}
    return {"off": sorted(value.get("off") or []),
            "regions_off": sorted(value.get("regions_off") or [])}


async def known_providers(store: Any) -> list[dict]:  # noqa: ANN401
    """Every provider some machine of the workspace can start Claude Code
    on (its heartbeat's table), Anthropic's own and a custom address."""
    from axor_backend.routers.provider_accounts_api import PRESETS, _dict

    seen: dict[str, dict] = {p["id"]: dict(p) for p in _ALWAYS}
    for table in (await _dict(store, PRESETS)).values():
        for p in table or []:
            if p.get("id") and p["id"] not in seen:
                seen[p["id"]] = {"id": p["id"], "name": p.get("name") or p["id"],
                                 "region": p.get("region") or ""}
    return list(seen.values())


# the provider an agent's own sign-in talks to (no provider account): Claude
# Code's is Anthropic; Qwen Code's is Qwen (axor-wrap's preset "qwen", global)
OWN_SIGN_IN = {"claude-code": ("anthropic", "global", "Anthropic"),
               "qwen-code": ("qwen", "global", "Qwen")}


def refusal_words(off: dict, provider: str, region: str, name: str = "") -> str | None:
    """Why the team refuses ``provider``, in words; None when it allows it —
    the same words axor-wrap says (axor_wrap.remote.providers.refusal)."""
    name = name or ("Anthropic" if provider == "anthropic" else provider)
    if provider in off["off"]:
        return f"{name} is turned off by your team's policy"
    if region and region in off["regions_off"]:
        return (f"{name} is a {REGIONS.get(region, region)} provider, and those are turned "
                "off by your team's policy")
    return None


async def provider_refusal(store: Any, provider: str, region: str,  # noqa: ANN401
                           name: str = "") -> str | None:
    return refusal_words(await providers_off(store), provider, region, name)


@router.get("/providers")
async def get_providers(store: StoreDep) -> dict:
    value = await store.get_setting(PROVIDERS)
    value = value if isinstance(value, dict) else {}
    return {**await providers_off(store), "providers": await known_providers(store),
            "regions": [{"id": k, "name": v} for k, v in REGIONS.items()],
            "by": value.get("by", ""), "ts": value.get("ts", ""),
            "version": int(value.get("version") or 0)}


@router.put("/providers")
async def set_providers(body: dict, request: Request, store: StoreDep,
                        principal: PrincipalDep) -> dict:
    """``{"off": [provider ids], "regions_off": [regions], "version"}`` — an
    owner or admin: where every developer's agent may send its code."""
    from axor_backend import audit, permissions

    permissions.require_admin(principal)
    off, regions = body.get("off"), body.get("regions_off")
    if not isinstance(off, list) or len(off) > 100 \
            or not all(isinstance(x, str) and _PROVIDER.match(x) for x in off):
        raise HTTPException(400, "off is a list of provider ids (deepseek, kimi-cn, anthropic, …)")
    if not isinstance(regions, list) or not all(x in REGIONS for x in regions):
        raise HTTPException(400, f"regions_off is a list of regions, from {sorted(REGIONS)}")
    held = await store.get_setting(PROVIDERS)
    held = held if isinstance(held, dict) else {}
    version = int(held.get("version") or 0)
    seen = body.get("version")
    if seen is not None and (not isinstance(seen, int) or isinstance(seen, bool)):
        raise HTTPException(400, "version is the providers' version as read (an integer)")
    if seen is not None and seen != version:
        who = f" ({held.get('by')})" if held.get("by") else ""
        raise HTTPException(409, {"code": "stale", "version": version,
                                  "detail": f"someone changed the providers since you opened "
                                            f"this{who} — reload to see it; nothing was saved"})
    before = await providers_off(store)
    now_off, now_regions = sorted(set(off)), sorted(set(regions))
    await store.set_setting(PROVIDERS, {"off": now_off, "regions_off": now_regions,
                                        "by": _by(principal),
                                        "ts": datetime.now(UTC).isoformat(),
                                        "version": version + 1})
    for x in sorted(set(now_off) - set(before["off"])):
        await audit.record(store, request, "provider_off", x)
    for x in sorted(set(before["off"]) - set(now_off)):
        await audit.record(store, request, "provider_on", x)
    for x in sorted(set(now_regions) - set(before["regions_off"])):
        await audit.record(store, request, "provider_region_off", x)
    for x in sorted(set(before["regions_off"]) - set(now_regions)):
        await audit.record(store, request, "provider_region_on", x)
    return await get_providers(store)


# ── the team's brake ─────────────────────────────────────────────────────────

BRAKE = "coding_brake"


async def _brake(store: Any) -> dict | None:  # noqa: ANN401
    value = await store.get_setting(BRAKE)
    return value if isinstance(value, dict) and value.get("on") else None


@router.get("/brake")
async def get_brake(request: Request) -> dict:
    return await _brake(request.app.state.store) or {"on": False}


@router.put("/brake")
async def set_brake(body: dict, request: Request, principal: PrincipalDep) -> dict:
    """Hold every coding agent of the team at once — an incident (a skill gone
    bad, an agent sending things out) — and let them go again. Every sidecar
    sees it with the team's policy, within half a minute; a held call waits
    for the release, then goes on. An owner or admin — and whoever the
    workspace lets pull it (permissions: brake)."""
    store = request.app.state.store
    await _permitted(store, principal, "brake")
    on = bool(body.get("on"))
    value = {"on": on, "by": _by(principal), "ts": datetime.now(UTC).isoformat(),
             "reason": str(body.get("reason") or "")[:200]}
    await store.set_setting(BRAKE, value)
    from axor_backend.funnel import used

    await used(store, "brake_on" if on else "brake_off")
    from axor_backend import audit

    await audit.record(store, request, "brake_on" if on else "brake_off", "every coding agent",
                       **({"reason": value["reason"]} if value["reason"] else {}))
    return value


# ── the signed policy: what widens, as an operator signed it ─────────────────
#
# A sidecar with operator keys in its LOCAL config (axor_wrap.agents.signed)
# takes what narrows from this plane as it is — a skill off, the brake — and
# what widens only from the last policy an operator signed: the team's rules
# (allow, observe, exceptions, trusted sources) and the skills turned on, each
# named by the hash of its files. Changing them here changes nothing for such a
# sidecar until an operator signs the new document; the screen says so.

SIGNED_POLICY = "coding_policy_signed"


def bundle_digest(files: list[dict]) -> str:
    """The hash a signed policy names a team skill's files by — the same as
    axor_wrap.agents.signed.bundle_digest (test-vectored in tests)."""
    from axor_core.kernel.jcs import canonicalize

    rows = sorted(({"path": str(f.get("path", "")), "content": str(f.get("content", ""))}
                   for f in files if isinstance(f, dict)), key=lambda f: f["path"])
    return hashlib.sha256(canonicalize({"files": rows})).hexdigest()


async def _signed(store: Any) -> dict | None:  # noqa: ANN401
    value = await store.get_setting(SIGNED_POLICY)
    return value if isinstance(value, dict) and isinstance(value.get("payload"), dict) else None


async def policy_document(store: Any, seq: int) -> dict:  # noqa: ANN401
    """The document an operator signs: what widens, now."""
    rules = await _rules(store)
    return {
        "kind": "coding_policy", "org": current_org_id(), "seq": seq,
        "rules": _sent(rules) if rules["set"] else None,
        "skills_team": [{"name": t["name"], "version": t["live"]["version"],
                         "sha256": bundle_digest(t["live"].get("files") or [])}
                        for t in await store.team_skills() if t["live"]],
        # one turned back on widens: sidecars with operator keys keep what a
        # signed policy turned off until this is signed
        "providers": await providers_off(store),
    }


def _same(a: dict, b: dict) -> bool:
    return {k: v for k, v in a.items() if k != "seq"} == {k: v for k, v in b.items()
                                                          if k != "seq"}


async def signing_state(store: Any) -> dict:  # noqa: ANN401
    signed = await _signed(store)
    seq = int(signed["payload"].get("seq") or 0) if signed else 0
    current = bool(signed) and _same(signed["payload"], await policy_document(store, seq))
    return {"seq": seq, "current": current,
            **({"operator": signed.get("operator"), "ts": signed.get("ts")} if signed else {})}


@router.get("/policy/document")
async def policy_to_sign(store: StoreDep, principal: PrincipalDep) -> dict:
    """What an operator signs next: the policy as it stands, one seq on."""
    from axor_backend import permissions

    permissions.require_admin(principal)
    state = await signing_state(store)
    return {"payload": await policy_document(store, state["seq"] + 1), "signed": state}


@router.put("/policy/signature")
async def sign_policy(body: dict, request: Request, store: StoreDep,
                      principal: PrincipalDep) -> dict:
    """``{"payload", "operator", "sig"}`` — the document from
    ``/policy/document``, signed. Refused when it is not what stands now, or
    not newer than the one signed before; verified against the plane's
    operator keyring when it has one (the sidecar verifies it in any case)."""
    from axor_backend import audit, permissions
    from axor_backend.signing import CommandRejected

    permissions.require_admin(principal)
    payload, operator, sig = body.get("payload"), body.get("operator"), body.get("sig")
    if not isinstance(payload, dict) or payload.get("kind") != "coding_policy":
        raise HTTPException(400, "payload is the document from /v1/coding/policy/document")
    state = await signing_state(store)
    seq = payload.get("seq")
    if not isinstance(seq, int) or seq <= state["seq"]:
        raise HTTPException(409, "a signed policy is newer than this one — fetch it again")
    if not _same(payload, await policy_document(store, seq)) \
            or payload.get("org") != current_org_id():
        raise HTTPException(409, "the policy changed since this document was fetched — "
                                 "fetch it again and sign that")
    if await operators.signing_required(request.app.state, store):
        from axor_core.kernel.jcs import canonicalize

        try:
            await operators.verify(request.app.state, store, operator,
                                   canonicalize(payload), sig)
        except CommandRejected as exc:
            raise operators.refusal(exc, "the signature") from exc
    elif not isinstance(operator, str) or not isinstance(sig, str):
        raise HTTPException(400, "operator and sig are strings")
    await store.set_setting(SIGNED_POLICY, {"payload": payload, "operator": operator,
                                            "sig": sig, "ts": datetime.now(UTC).isoformat()})
    await audit.record(store, request, "coding_policy_signed", "", seq=seq, operator=operator)
    return await signing_state(store)


@router.get("/operator-keys")
async def operator_keys(request: Request) -> dict:
    """The operators' public keys and their fingerprint — what ``axor-wrap
    connect`` pins (as with ``--operator-key``), so a machine connects in the
    signed posture with no extra step. Trust on first use: a person can
    compare the fingerprint ``axor-wrap connect`` prints with one their admin
    shared out of band."""
    from axor_backend.signing import fingerprint

    keys = {**request.app.state.keyring.public_keys(),
            **await operators.active_keys(request.app.state.store)}
    # whether a command with no signature is taken: Connect says what holds on
    # this plane, not "signs nothing" where pause and stop are refused (QA-501)
    return {"keys": keys, "fingerprint": fingerprint(keys),
            "unsigned_commands": bool(getattr(request.app.state, "allow_unsigned", False))}
