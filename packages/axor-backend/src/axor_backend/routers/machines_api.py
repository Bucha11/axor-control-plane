"""Machines that run work for their owner, and the work the owner queues.

A machine is a developer's `axor-wrap worker`, started by hand in a repository.
It reports with the developer's personal key, and the key's minter is the
machine's owner — decided here, never taken from what the machine says.

The owner queues work for their own machine from the UI — a skill eval, a
tree of coding agents, a context health check — and only that owner's machine
is offered it. Running one starts a coding agent with permissions bypassed
(and, for a skill eval, a "done when" shell command the owner wrote): a plane
that handed it to anyone's machine would run code on every developer's laptop.
So a job names its owner, a machine names its owner, and the two must be the
same person on every route: queueing, listing, claiming.

    machine (ingest)   POST /v1/machines/heartbeat
                       GET  /v1/machines/{machine}/jobs
                       POST /v1/machines/{machine}/jobs/{job}/claim | progress | complete
    UI (operate)       GET  /v1/machines              (read)
                       POST /v1/machine-jobs
                       GET  /v1/machine-jobs[/{job}]   (read)
                       POST /v1/machine-jobs/{job}/cancel

A running job holds a lease the machine extends; a lapsed lease is `lost`,
never re-run on its own — the runs cost the owner's tokens.

A worker says in its heartbeat which kinds of job it runs, and is offered only
those; one that never said (an older axor-wrap) is offered skill evals alone.
It also says its system and what it offers beyond jobs: the first axor-wrap
builds for native Windows leave out `remote_sessions`, and the console says
sessions from the phone are not there yet; later ones offer them, and the
console says what to type there for PowerShell. One that never said offers
them.

`axor-wrap daemon` runs for the whole machine, so its heartbeat also lists the
repositories it knows and their skills. A job that works in one names it by
the path the machine reported, and a skill job one of that repository's
skills: checked against the report, so no path comes from the browser. A
tree may instead ask for a new folder by its name (`new_folder`), which the
laptop makes under its projects folder.

A heartbeat may say how many sessions run there (`sessions`). A machine that
ran sessions or jobs and stops sending heartbeats is pushed to its owner once
("<host> went quiet — 2 agents stopped", lifecycle.quiet_machines_once); its
next heartbeat clears that, and the console says it is back.

A heartbeat also lists the machine's agent accounts (axor_wrap.remote.accounts:
each Claude Code config folder, each Codex home — an id, the agent, a suggested
name and the names of the skills in its own skills folder; never a path, key or
email). Its owner names and colours them, picks the
default per agent and gives folders to the others in the console
(`PUT /v1/machine-accounts/{machine}`, operate): what New session preselects.
Every job the machine is offered carries the defaults and folders
(`account_rules`), and its agents run under the account they pick for the
folder the job runs in — the rule New session follows, applied on the laptop,
which alone knows a new folder's path.

A tree queued from a recipe (routers/recipes_api) says which (`recipe`), may
give a node a fallback agent, and may wait for its owner after its plan
(`pause_after`; the console's continue is `POST /v1/machine-jobs/{job}/continue`,
which the laptop hears on its next progress report). A step that asks its
person a question waits the same way (`question` in the progress); continue
carries their words (`text`): the answer to the question — required — or
what to change in the plan. Each wait has an id of its own (`wait`): a go is
heard for that wait alone, never for the next.

A team runner (routers/runners_api) is a machine whose key an admin minted for
the team, not for a person: its owner is the team (`team_owner()`), so no
person's own-machine check ever matches it. People take turns on it instead:
whoever the workspace lets "queue work on the team's runners"
(permissions.py, `runners`) queues, continues and cancels its jobs, and each
job keeps who queued it (`created_by`). It runs one job at a time (a second
claim while one runs is refused), and its job's agents get a key of their own
(`job_key`, runners_api.mint_job_key) instead of the runner's.

A heartbeat may list the person's own tools there (`tools`, docs/outside-tools-v0.1.md
§12.1): Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad,
Gnomish, Legion and named command engines, each with its
version, whether that version was tested, the level of the guard there (§7),
when it was last checked and what of axor is connected to it. The last list said
is kept (routers/tools_api reads it); "Check again" is a `tool_check` job.
"Add" and "Remove" in Settings are `tool_connect` and `tool_disconnect` jobs
(axor-wrap tools connect|disconnect on that computer, §10): queued only by the
computer's owner, never on a team runner. Each reports its steps, one short
line a step, as it goes (`progress.steps`) and ends with the level it left
(`result.level`); Orca may ask its person to trust the plugin first
(`result.ask`: kind orca_approve, its fingerprint), answered by the same job
again with `approve`.

Who sees which job (`GET /v1/machine-jobs`): a person their own machines' and,
where they may use the runners, the runners'; a key only its own machine's;
the operator every one.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request

router = APIRouter(tags=["machines"])

# a machine is "on line" while its heartbeats keep coming
ONLINE_SECONDS = 60
# a running job's lease; the worker extends it every minute, mid-run included
LEASE_SECONDS = 300
_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
AGENTS = ("claude-code", "codex", "qwen-code")
# the agents axor-eval runs (skill evals, context health): not Qwen Code yet
EVAL_AGENTS = ("claude-code", "codex")
MAX_TRIALS = 50
MAX_TASKS = 20
MAX_SKILLS = 10
MAX_TEXT = 4000
KINDS = ("skill_eval", "tree_run", "setup_health", "skill_check", "skill_try", "skill_share",
         "recipe_draft", "tool_check", "tool_connect", "tool_disconnect", "route_plan")
# what a machine may offer beyond jobs: remote sessions; trees with recipes
# (fallback agents, a new folder, waiting after the plan — axor-wrap 0.5.1);
# a tree's attempts each in a git worktree of its own (tree_worktrees)
# a tree step on an account of its own (step_accounts)
# a job asked for on GitHub runs only for who may write to the repository: the
# runner asks GitHub, before it starts (github_writers)
CAPABILITIES = ("remote_sessions", "tree_worktrees", "step_accounts", "github_writers",
                "neighbours")
_PLATFORM = re.compile(r"^[a-z0-9_.-]{1,20}$")
# what the UI calls each kind, for "its axor-wrap does not run … yet"
KIND_WORDS = {"skill_eval": "skill evals", "tree_run": "trees", "setup_health": "health checks",
              "skill_check": "skill checks", "skill_try": "skill tries",
              "skill_share": "skill sharing", "recipe_draft": "recipes from words",
              "tool_check": "checks of your tools",
              "tool_connect": "adding your tools from here",
              "tool_disconnect": "removing your tools from here",
              "route_plan": "checkpoints suggested for a swarm"}
# a heartbeat's repositories: absolute paths, no "..", skills by folder name
MAX_REPOS = 50
MAX_REPO_SKILLS = 100
# a repository's own files that can switch an agent's hooks off, Axor's with
# them (axor_wrap.agents.hooks_on): the only ones a heartbeat may name
HOOK_SWITCHES = (".claude/settings.json", ".claude/settings.local.json", ".codex/config.toml",
                 ".qwen/settings.json", ".qwen/.env")
MAX_PATH = 400
# a heartbeat's accounts: "<agent>:<folder name>"; what the owner sets for them
MAX_ACCOUNTS = 20
MAX_ACCOUNT_NAME = 40
MAX_ACCOUNT_FOLDERS = 100
_ACCOUNT = re.compile(r"^(claude-code|codex|qwen-code):[A-Za-z0-9._-]{1,60}$")
# a skill job's result, as stored with the job
MAX_RESULT = 256_000
_SKILL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
# a context health check (axor_eval.setup_health) on the worker's repository
MAX_HEALTH_TRIALS = 10
# a tree of agents (axor_wrap.agents.tree.parse_tree), as the UI may queue it
MAX_NODES = 8
MAX_COUNT = 8
MAX_CHECK = 500
_NODE_NAME = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
_MODEL = re.compile(r"^[A-Za-z0-9._:/-]{1,64}$")
NODE_KEYS = ("agent", "model", "count", "access", "out", "after", "shard", "prompt",
             "fallback", "fallback_model", "fallback_account", "account")
OUTS = ("text", "plan", "findings")
# a new folder's name, as axor_wrap.folders makes it on any system
_FOLDER = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._ -]{0,62}[A-Za-z0-9_-])?$")
_DEVICES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)),
            *(f"lpt{i}" for i in range(1, 10))}


# the person's own tools (docs/outside-tools-v0.1.md §7, §12.1): those axor
# has an adapter for, and the command engines a repository's factory settings
# name (engines.<name>.command) — a plain lowercase name, not one of the tools
TOOLS = ("orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad",
         "gnomish", "legion")
# the tools whose agents are the person's own Claude Code and Codex: Add says which
# to guard, of the agents each runs (Symphony runs Codex only)
GUARDED: dict[str, tuple[str, ...]] = {
    "orca": ("claude-code", "codex"), "bb": ("claude-code", "codex"),
    "t3code": ("claude-code", "codex"), "paseo": ("claude-code", "codex"),
    "vibekanban": ("claude-code", "codex"), "symphony": ("codex",),
    "gastown": ("claude-code", "codex"), "claudesquad": ("claude-code", "codex")}
# the tools that do not run on Windows
NOT_ON_WINDOWS = ("symphony",)
_ENGINE_NAME = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
# what holds where an agent of the tool runs, the strongest first (§7)
LEVELS = ("per_call", "per_call_in_box", "contained", "result", "none")
CONNECTED = ("entry", "guard", "engine")
MAX_TOOLS = 20
_VERSION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$")
MAX_TOOL_NOTE = 300
# the agent a check runs through (axor-wrap tools check --runtime)
CHECK_RUNTIMES = ("claude-code", "codex")


def level_rank(level: str) -> int:
    """How much holds: none 0 … per_call 4."""
    return len(LEVELS) - 1 - LEVELS.index(level) if level in LEVELS else 0


def tool_name(name: Any) -> str | None:  # noqa: ANN401 - heartbeat JSON
    """A tool's name as a heartbeat or a job may give it, or None."""
    if not isinstance(name, str):
        return None
    return name if name in TOOLS or _ENGINE_NAME.match(name) else None


def _tools(value: Any) -> list[dict[str, Any]] | None:  # noqa: ANN401 - heartbeat JSON
    """A heartbeat's tools, as far as each holds: a known name or a command
    engine's, a level of §7, the parts connected. One that does not hold is
    dropped, as a repository is. None when the heartbeat did not say."""
    if not isinstance(value, list):
        return None
    out: list[dict[str, Any]] = []
    for t in value[:MAX_TOOLS]:
        if not isinstance(t, dict):
            continue
        name = tool_name(t.get("name"))
        if name is None or name in {x["name"] for x in out} or t.get("level") not in LEVELS:
            continue
        version = t.get("version")
        checked = t.get("checked_ts")
        checked = float(checked) if isinstance(checked, int | float) and not isinstance(
            checked, bool) and 0 < checked < 1e11 else None
        connected = t.get("connected") if isinstance(t.get("connected"), list) else []
        note = t.get("note") if isinstance(t.get("note"), str) else ""
        out.append({"name": name, "kind": "tool" if name in TOOLS else "command",
                    "version": version if isinstance(version, str) and _VERSION.match(version)
                    else "",
                    "tested": t.get("tested") is True, "level": t["level"],
                    "checked_ts": checked,
                    "connected": [c for c in CONNECTED if c in connected],
                    **({"note": "".join(c for c in note if c.isprintable())[:MAX_TOOL_NOTE]}
                       if note.strip() else {})})
    return out


def _tool_check_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """One of the machine's tools checked again (axor-wrap tools check): a tool
    its heartbeat named, and the agent the check runs through."""
    spec = _keys(spec, {"tool", "runtime"}, "a tool check takes tool and runtime")
    tool = spec.get("tool")
    if tool not in {t["name"] for t in machine.get("tools") or []}:
        raise HTTPException(400, "tool must be one of the tools that machine reported")
    out: dict[str, Any] = {"tool": tool}
    if spec.get("runtime") not in (None, ""):
        if spec["runtime"] not in CHECK_RUNTIMES:
            raise HTTPException(400, f"runtime must be one of {', '.join(CHECK_RUNTIMES)}")
        out["runtime"] = spec["runtime"]
    return out


# "Add" and "Remove" from the console (axor-wrap tools connect|disconnect)
TOOL_CHANGES = ("tool_connect", "tool_disconnect")
_IMAGE = re.compile(r"^[a-z0-9][a-z0-9._/:@-]{0,199}$")
_FINGERPRINT = re.compile(r"^[A-Za-z0-9:+/=_-]{8,200}$")
MAX_STEPS = 20
MAX_STEP = 200
MAX_PLUGIN = 100
MAX_WHY = 300


def _reported(spec: dict[str, Any], machine: dict[str, Any]) -> str:
    tool = spec.get("tool")
    if tool not in TOOLS:
        raise HTTPException(400, f"tool must be one of {', '.join(TOOLS)}")
    if tool not in {t["name"] for t in machine.get("tools") or []}:
        raise HTTPException(400, "tool must be one of the tools that machine reported")
    return tool


def _tool_connect_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """One of the machine's tools connected (axor-wrap tools connect, §6, §8.3,
    §11.3): for Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony (Codex only), Gas Town
    and Claude Squad the agents whose guard goes in; for Gnomish the
    image to build from and whether its project file is changed; for Orca the
    plugin's fingerprint its person trusts; for Legion that they read its words."""
    spec = _keys(spec, {"tool", "runtimes", "image", "write", "approve", "read_words"},
                 "adding a tool takes tool, runtimes, image, write, approve and read_words")
    tool = _reported(spec, machine)
    out: dict[str, Any] = {"tool": tool}
    if tool in NOT_ON_WINDOWS and str(machine.get("platform") or "").startswith("win"):
        raise HTTPException(400, f"{tool} does not run on Windows")
    if "runtimes" in spec:
        runtimes = spec["runtimes"]
        if tool not in GUARDED:
            raise HTTPException(400, "runtimes are for the tools that run your Claude Code "
                                     "and Codex")
        allowed = GUARDED[tool]
        if not isinstance(runtimes, list) or len(set(map(str, runtimes))) != len(runtimes) \
                or any(r not in allowed for r in runtimes):
            raise HTTPException(400, f"runtimes is a list of {', '.join(allowed)}, "
                                     "each once")
        missing = [r for r in runtimes if r not in (machine.get("agents") or [])]
        if missing:
            raise HTTPException(400, f"that machine has no {', '.join(missing)}")
        out["runtimes"] = [r for r in allowed if r in runtimes]
    if "image" in spec and spec["image"] not in (None, ""):
        if tool != "gnomish":
            raise HTTPException(400, "image is for Gnomish")
        if not isinstance(spec["image"], str) or not _IMAGE.match(spec["image"]):
            raise HTTPException(400, "image is an image name: a-z, 0-9 and ._/:@-, at most "
                                     "200 characters")
        out["image"] = spec["image"]
    if "write" in spec:
        if tool != "gnomish":
            raise HTTPException(400, "write is for Gnomish")
        if not isinstance(spec["write"], bool):
            raise HTTPException(400, "write is true or false")
        out["write"] = spec["write"]
    if "approve" in spec:
        if tool != "orca":
            raise HTTPException(400, "approve is for Orca")
        if not isinstance(spec["approve"], str) or not _FINGERPRINT.match(spec["approve"]):
            raise HTTPException(400, "approve is the fingerprint Orca showed")
        out["approve"] = spec["approve"]
    if tool == "legion":
        if spec.get("read_words") is not True:
            raise HTTPException(400, "Legion is added once its person read what it sends "
                                     "where (read_words: true)")
        out["read_words"] = True
    elif "read_words" in spec:
        raise HTTPException(400, "read_words is for Legion")
    return out


def _tool_disconnect_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """One of the machine's tools disconnected (axor-wrap tools disconnect)."""
    spec = _keys(spec, {"tool"}, "removing a tool takes tool")
    return {"tool": _reported(spec, machine)}


def _short(value: Any, most: int, what: str) -> str:  # noqa: ANN401 - request JSON
    if not isinstance(value, str) or len(value) > most:
        raise HTTPException(400, f"{what} is text of at most {most} characters")
    return "".join(c for c in value if c.isprintable())


def _steps(value: Any) -> list[dict[str, Any]]:  # noqa: ANN401 - request JSON
    """What a tool's connect did, one short line a step."""
    if not isinstance(value, list) or len(value) > MAX_STEPS:
        raise HTTPException(400, f"steps is a list of at most {MAX_STEPS}")
    out = []
    for s in value:
        if not isinstance(s, dict) or set(s) - {"what", "done"} or not isinstance(
                s.get("done"), bool):
            raise HTTPException(400, "a step is {what, done}")
        what = _short(s.get("what"), MAX_STEP, "a step's what").strip()
        if not what:
            raise HTTPException(400, "a step says what it did")
        out.append({"what": what, "done": s["done"]})
    return out


def _tool_change_result(kind: str, tool: str, state: str, value: Any,  # noqa: ANN401
                        error: str) -> dict[str, Any] | None:
    """What a tool_connect or tool_disconnect ended with, strictly: done says
    the level it left and its steps, and may carry Orca's ask to trust the
    plugin; failed says why."""
    if state == "cancelled":
        return None
    if value is None and state == "failed":
        return {"why": error[:MAX_WHY]} if error else None
    if not isinstance(value, dict):
        raise HTTPException(400, "result must be an object")
    allowed = {"level", "steps", "ask", "why"} if state == "done" else {"steps", "why"}
    unknown = sorted(set(value) - allowed)
    if unknown:
        raise HTTPException(400, f"a {state} tool change's result has "
                                 f"{', '.join(sorted(allowed))}, not {', '.join(unknown)}")
    out: dict[str, Any] = {}
    if state == "done":
        if value.get("level") not in LEVELS:
            raise HTTPException(400, "a done tool change says the level it left "
                                     f"(result.level: one of {', '.join(LEVELS)})")
        out["level"] = value["level"]
    out["steps"] = _steps(value.get("steps", []))
    if "ask" in value:
        ask = value["ask"]
        if kind != "tool_connect" or tool != "orca":
            raise HTTPException(400, "only adding Orca asks its person to trust a plugin")
        if not isinstance(ask, dict) or set(ask) != {"kind", "fingerprint", "plugin"} \
                or ask["kind"] != "orca_approve":
            raise HTTPException(400, "ask is {kind: orca_approve, fingerprint, plugin}")
        if not isinstance(ask["fingerprint"], str) or not _FINGERPRINT.match(ask["fingerprint"]):
            raise HTTPException(400, "ask.fingerprint is the plugin's fingerprint")
        plugin = _short(ask["plugin"], MAX_PLUGIN, "ask.plugin").strip()
        if not plugin:
            raise HTTPException(400, "ask.plugin names the plugin")
        out["ask"] = {"kind": "orca_approve", "fingerprint": ask["fingerprint"], "plugin": plugin}
    why = _short(value["why"], MAX_WHY, "result.why").strip() if "why" in value \
        else error.strip()[:MAX_WHY] if state == "failed" else ""
    if why:
        out["why"] = why
    return out


def new_folder_name(folder: Any) -> str:  # noqa: ANN401 - request JSON
    """A new folder's name as axor_wrap.folders makes it, or a 400."""
    if not isinstance(folder, str) or not _FOLDER.match(folder) or ".." in folder \
            or folder.split(".")[0].strip().lower() in _DEVICES:
        raise HTTPException(400, "new_folder is a folder's name: letters, digits, "
                                 "spaces, . _ and -, at most 64")
    return folder


# a progress report's words for the console: a tree waiting after its plan,
# and lines about the run (a node taken over by its fallback)
MAX_PLAN = 4000
# the person's words with continue: an answer to a step's question, or what
# to change in the plan
MAX_ANSWER = 4000
MAX_NOTES = 10
MAX_SAID = 50           # what the owner wrote to a running tree, kept per job
MAX_NOTE = 300


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(t: datetime) -> str:
    return t.isoformat()


def team_owner() -> str:
    """The owner of the workspace's team runners: the team, never a person."""
    from axor_backend.tenancy import current_org_id

    return f"team:{current_org_id()}"[:64]


def is_team(owner: str) -> bool:
    return owner.startswith("team:")


async def may_use_runners(request: Request) -> bool:
    """Whether this caller may queue work on a team runner: a person the
    workspace lets (permissions `runners`), the operator, an open plane —
    never an API key, which is a machine's, not someone taking a turn."""
    from axor_backend import permissions

    p = getattr(request.state, "principal", None)
    if p is None or p.kind == "master":
        return True
    if p.kind != "user":
        return False
    return await permissions.may(request.app.state.store, p, "runners")


async def _may_steer(request: Request, job: dict[str, Any]) -> bool:
    """Its owner's — or, on a team runner, anyone who may use the runners."""
    if is_team(job["owner"]):
        return await may_use_runners(request)
    return job["owner"] == await _owner(request)


async def _owner(request: Request) -> str:
    """Whose this caller is: a signed-in person's user id, a personal key's
    minter, or "" for the operator (master token) and an open plane."""
    p = getattr(request.state, "principal", None)
    if p is None or p.kind == "master":
        return ""
    if p.kind == "user":
        return p.user_id or ""
    key = await request.app.state.store.get_api_key(p.key_id)
    return str((key or {}).get("created_by") or "")


def _plain_id(value: Any, what: str) -> str:  # noqa: ANN401 - request JSON
    if not isinstance(value, str) or not _ID.match(value):
        raise HTTPException(400, f"{what} must be a plain id (letters, digits, . _ : -)")
    return value


def _text(value: Any, what: str, *, required: bool = True) -> str:  # noqa: ANN401
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()):
        raise HTTPException(400, f"{what} must be a non-empty string")
    if len(value) > MAX_TEXT:
        raise HTTPException(400, f"{what} is at most {MAX_TEXT} characters")
    return value


def _skill_eval_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """What axor-eval's skill eval takes (axor_eval.skills.spec), checked, in
    one of the machine's repositories: `repo` is a path it reported, or "."
    for the one it was connected in."""
    if not isinstance(spec, dict):
        raise HTTPException(400, "spec must be an object")
    skills = spec.get("skills")
    if not isinstance(skills, list) or not 1 <= len(skills) <= MAX_SKILLS:
        raise HTTPException(400, f"skills must list 1 to {MAX_SKILLS} skill folders")
    tasks = spec.get("tasks")
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= MAX_TASKS:
        raise HTTPException(400, f"tasks must list 1 to {MAX_TASKS} tasks")
    trials = spec.get("trials", 3)
    if not isinstance(trials, int) or isinstance(trials, bool) or not 1 <= trials <= MAX_TRIALS:
        raise HTTPException(400, f"trials must be 1 to {MAX_TRIALS}")
    agent = spec.get("agent", "claude-code")
    if agent not in EVAL_AGENTS:
        raise HTTPException(400, f"agent must be one of {', '.join(EVAL_AGENTS)}")
    out: dict[str, Any] = {
        "skills": [_text(s, "a skill") for s in skills],
        "repo": (_repo(spec, machine, required=False) or {"path": "."})["path"],
        "agent": agent,
        "trials": trials,
        "tasks": [
            {"name": _text(t.get("name") or f"task-{i + 1}", "a task's name"),
             "prompt": _text(t.get("prompt"), "a task's prompt"),
             "check": _text(t.get("check"), "a task's check")}
            for i, t in enumerate(tasks) if isinstance(t, dict)
        ],
    }
    if len(out["tasks"]) != len(tasks):
        raise HTTPException(400, "every task must be an object with a prompt and a check")
    if spec.get("model"):
        # passed to the agent's CLI as --model / -m: a plain name, as a tree node's
        if not isinstance(spec["model"], str) or not _MODEL.match(spec["model"]):
            raise HTTPException(400, "model is a plain name (letters, digits, . _ : / -), "
                                     "at most 64")
        out["model"] = spec["model"]
    return out


def _tree_run_spec(spec: Any, machine: dict[str, Any] | None = None) -> dict[str, Any]:  # noqa: ANN401
    """An axor.tree.yaml as data — what parse_tree takes — checked here, and
    no more of it than the UI builds: no `command` (a node is Claude Code or
    Codex, never a program of the queuer's choosing), no timeouts. With a
    machine, it may name one of its repositories (`repo`) or a new folder
    (`new_folder`), which the worker takes off before parse_tree sees the
    tree, and the plan node it waits after (`pause_after`). Its `check` is the
    owner's test command, run by the laptop in each side-by-side attempt's
    worktree: one line, at most MAX_CHECK characters."""
    if not isinstance(spec, dict):
        raise HTTPException(400, "spec must be an object")
    extra = ("repo", "new_folder", "pause_after") if machine else ()
    unknown = sorted(set(spec) - {"task", "nodes", "check", *extra})
    if unknown:
        raise HTTPException(400, f"a tree has a task and nodes, not {', '.join(unknown)}")
    task = _text(spec.get("task"), "task")
    raw = spec.get("nodes")
    if not isinstance(raw, dict) or not 1 <= len(raw) <= MAX_NODES:
        raise HTTPException(400, f"nodes must name 1 to {MAX_NODES} nodes")
    nodes: dict[str, dict[str, Any]] = {}
    for name, node in raw.items():
        if not _NODE_NAME.match(name):
            raise HTTPException(400, f"node name {name[:40]!r}: letters, digits, _ and -, "
                                     "at most 32")
        if not isinstance(node, dict):
            raise HTTPException(400, f"node {name!r} must be an object")
        unknown = sorted(set(node) - set(NODE_KEYS))
        if unknown:
            raise HTTPException(400, f"node {name!r}: unknown keys {', '.join(unknown)}")
        if node.get("agent") not in AGENTS:
            raise HTTPException(400, f"node {name!r}: agent must be one of {', '.join(AGENTS)}")
        out: dict[str, Any] = {"agent": node["agent"]}
        if "model" in node:
            if not isinstance(node["model"], str) or not _MODEL.match(node["model"]):
                raise HTTPException(400, f"node {name!r}: model is a plain name "
                                         "(letters, digits, . _ : / -), at most 64")
            out["model"] = node["model"]
        if "count" in node:
            count = node["count"]
            if not isinstance(count, int) or isinstance(count, bool) \
                    or not 1 <= count <= MAX_COUNT:
                raise HTTPException(400, f"node {name!r}: count must be 1 to {MAX_COUNT}")
            out["count"] = count
        if "access" in node:
            if node["access"] not in ("read", "write"):
                raise HTTPException(400, f"node {name!r}: access is read or write")
            out["access"] = node["access"]
        if "out" in node:
            if node["out"] not in OUTS:
                raise HTTPException(400, f"node {name!r}: out is one of {', '.join(OUTS)}")
            out["out"] = node["out"]
        if "after" in node:
            after = [node["after"]] if isinstance(node["after"], str) else node["after"]
            if not isinstance(after, list) or \
                    any(not isinstance(a, str) or a not in nodes for a in after):
                raise HTTPException(400, f"node {name!r}: after names nodes declared before it")
            out["after"] = list(after)
        if "shard" in node:
            source, _, key = str(node["shard"]).partition(".")
            if key != "questions" or source not in nodes or nodes[source].get("out") != "plan":
                raise HTTPException(400, f"node {name!r}: shard is '<plan node>.questions', "
                                         "for a node before it with out: plan")
            out["shard"] = node["shard"]
        if "prompt" in node:
            out["prompt"] = _text(node["prompt"], f"node {name!r}'s prompt", required=False)
        if node.get("account") not in (None, ""):
            # one of the machine's accounts of the node's agent (work, personal,
            # a provider's); the laptop checks it has it
            if not isinstance(node["account"], str) or not _ACCOUNT.match(node["account"]):
                raise HTTPException(400, f"node {name!r}: its account is one of the machine's "
                                         f"{out['agent']} accounts")
            out["account"] = node["account"]
        if node.get("fallback_account") not in (None, ""):
            # Claude Code on another of the machine's accounts — a provider's
            # (DeepSeek, Kimi, …): "Claude → Kimi"; the laptop checks it has it
            if not isinstance(node["fallback_account"], str) \
                    or not _ACCOUNT.match(node["fallback_account"]) \
                    or not node["fallback_account"].startswith("claude-code:") \
                    or node.get("fallback") not in (None, "", "claude-code"):
                raise HTTPException(400, f"node {name!r}: a fallback account is one of the "
                                         "machine's Claude Code accounts")
            out["fallback"], out["fallback_account"] = "claude-code", node["fallback_account"]
        elif node.get("fallback") not in (None, ""):
            if node["fallback"] not in AGENTS or node["fallback"] == out["agent"]:
                raise HTTPException(400, f"node {name!r}: a fallback is the other agent")
            out["fallback"] = node["fallback"]
        if node.get("fallback_model") not in (None, ""):
            if "fallback" not in out or not isinstance(node["fallback_model"], str) \
                    or not _MODEL.match(node["fallback_model"]):
                raise HTTPException(400, f"node {name!r}: fallback_model is a plain name, "
                                         "with a fallback")
            out["fallback_model"] = node["fallback_model"]
        nodes[name] = out
    tree: dict[str, Any] = {"task": task, "nodes": nodes}
    check = spec.get("check")
    if check not in (None, ""):
        if not isinstance(check, str) or len(check) > MAX_CHECK \
                or any(ord(c) < 32 for c in check):
            raise HTTPException(400, f"check is one command line, at most {MAX_CHECK} "
                                     "characters")
        if check.strip():
            tree["check"] = check.strip()
    if machine is None:
        return tree
    folder = spec.get("new_folder")
    if folder not in (None, ""):
        if spec.get("repo") not in (None, "", "."):
            raise HTTPException(400, "a tree runs in a repository or a new folder, not both")
        tree["new_folder"] = new_folder_name(folder)
    repo = _repo(spec, machine, required=False)
    if repo is not None:
        tree["repo"] = repo["path"]
    pause = spec.get("pause_after")
    if pause not in (None, ""):
        if pause not in nodes or nodes[pause].get("out") != "plan":
            raise HTTPException(400, "pause_after names a node of the tree that answers "
                                     "with a plan")
        tree["pause_after"] = pause
    if "repo" not in tree and "new_folder" not in tree and not machine.get("repo_label"):
        # a laptop set up outside a repository has no default folder: the run
        # would fail there, so it is refused here, in words
        raise HTTPException(400, "pick where the tree runs: one of the laptop's folders, or a "
                                 "new folder — this laptop has no default one")
    return tree


def _repos(value: Any) -> list[dict[str, Any]] | None:  # noqa: ANN401 - heartbeat JSON
    """The repositories a heartbeat lists, as far as they are plain: an
    absolute path with no "..", a label, skills named by their folder. Others
    are dropped, so no job can ever name them. None when it did not say."""
    if not isinstance(value, list):
        return None
    out: list[dict[str, Any]] = []
    for r in value[:MAX_REPOS]:
        path = r.get("path") if isinstance(r, dict) else None
        if not isinstance(path, str) or not 0 < len(path) <= MAX_PATH \
                or not (path.startswith("/") or re.match(r"^[A-Za-z]:[\\/]", path)) \
                or ".." in re.split(r"[\\/]", path) \
                or any(ord(c) < 32 for c in path) or path in {x["path"] for x in out}:
            continue
        skills = r.get("skills") if isinstance(r.get("skills"), list) else []
        off = r.get("hooks_off") if isinstance(r.get("hooks_off"), list) else []
        off = [f for f in HOOK_SWITCHES if f in off]
        out.append({"path": path, "label": str(r.get("label") or "")[:200],
                    "skills": sorted({s for s in skills[:MAX_REPO_SKILLS]
                                      if isinstance(s, str) and _SKILL.match(s)}),
                    **({"hooks_off": off} if off else {}),
                    **({"neighbours": near} if (near := _near(r.get("neighbours"))) else {}),
                    **({"pieces_for": who} if (who := [
                        str(x)[:64] for x in (r.get("pieces_for") or [])[:20]]
                        if isinstance(r.get("pieces_for"), list) else []) else {}),
                    **({"checks": tests} if (tests := _checks(r.get("checks"))) else {}),
                    **({"factory": _factory(r["factory"])}
                       if isinstance(r.get("factory"), dict) else {})})
    return out


def _near(found: Any) -> list[dict[str, Any]]:  # noqa: ANN401 - a laptop's JSON
    """The computers a lead there may give pieces of a repository to."""
    return [{"name": str(n["name"])[:30], "operator": str(n.get("operator") or "")[:64],
             "agents": n["agents"], "box": str(n.get("box") or "")[:64],
             "runs": [x for x in AGENTS if x in (n.get("runs") or [])]}
            for n in (found[:50] if isinstance(found, list) else [])
            if isinstance(n, dict) and isinstance(n.get("name"), str)
            and isinstance(n.get("agents"), int)]


def _checks(found: Any) -> list[dict[str, str]]:  # noqa: ANN401 - a laptop's JSON
    """The commands that can test a repository there: the forms offer them."""
    return [{"run": c["run"], "note": str(c.get("note") or "")[:100]}
            for c in (found[:5] if isinstance(found, list) else [])
            if isinstance(c, dict) and isinstance(c.get("run"), str) and 0 < len(c["run"]) <= 1000]


def _factory(made: dict[str, Any]) -> dict[str, Any]:
    """That a repository's issues are led there (axor-wrap's agents/factory),
    and how; where each issue is comes to routers/factory_api."""
    settings = made.get("settings")
    small = isinstance(settings, dict) and len(json.dumps(settings)) <= 8000
    return {**{k: str(made.get(k) or "")[:300] for k in ("repo", "check", "error")},
            "settings": settings if small else {}}


def _accounts(value: Any) -> list[dict[str, Any]] | None:  # noqa: ANN401 - heartbeat JSON
    """A heartbeat's accounts, as far as they are plain; None when it did not say."""
    if not isinstance(value, list):
        return None
    out: list[dict[str, Any]] = []
    for a in value[:MAX_ACCOUNTS]:
        if not isinstance(a, dict) or not isinstance(a.get("id"), str) \
                or not _ACCOUNT.match(a["id"]) or a.get("agent") != a["id"].split(":")[0] \
                or a["id"] in {x["id"] for x in out}:
            continue
        name = a.get("name") if isinstance(a.get("name"), str) else ""
        # the skills in the account's own skills folder, by name
        skills = a.get("skills") if isinstance(a.get("skills"), list) else []
        out.append({"id": a["id"], "agent": a["agent"],
                    "name": name.strip()[:MAX_ACCOUNT_NAME] or a["id"].split(":", 1)[1],
                    "standard": a.get("standard") is True,
                    "skills": sorted({s for s in skills[:MAX_REPO_SKILLS]
                                      if isinstance(s, str) and _SKILL.match(s)})})
    return out


def _folder(path: Any) -> str:  # noqa: ANN401 - request JSON
    if not isinstance(path, str) or not 0 < len(path) <= MAX_PATH \
            or not (path.startswith("/") or re.match(r"^[A-Za-z]:[\\/]", path)) \
            or ".." in re.split(r"[\\/]", path) or any(ord(c) < 32 for c in path):
        raise HTTPException(400, "a folder is an absolute path the machine reported")
    return path


def account_settings(body: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """What the owner set for a machine's accounts, checked against those it
    reported: ``{"accounts": {id: {"name", "color"}}, "defaults": {agent: id},
    "folders": [{"path", "account"}]}``."""
    if not isinstance(body, dict):
        raise HTTPException(400, "the settings are an object")
    known = {a["id"]: a for a in machine.get("accounts") or []}
    named: dict[str, dict[str, Any]] = {}
    for aid, v in (body.get("accounts") or {}).items() if isinstance(body.get("accounts"),
                                                                     dict) else ():
        if aid not in known or not isinstance(v, dict):
            raise HTTPException(400, "accounts are those the machine reported")
        name, color = v.get("name"), v.get("color")
        if name is not None and (not isinstance(name, str) or len(name) > MAX_ACCOUNT_NAME):
            raise HTTPException(400, f"an account's name is at most {MAX_ACCOUNT_NAME} "
                                     "characters")
        if color is not None and (not isinstance(color, str)
                                  or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)):
            raise HTTPException(400, "an account's colour is #rrggbb")
        named[aid] = {k: x for k, x in (("name", (name or "").strip()), ("color", color)) if x}
    defaults: dict[str, str] = {}
    for agent, aid in (body.get("defaults") or {}).items() \
            if isinstance(body.get("defaults"), dict) else ():
        if agent not in AGENTS or aid not in known \
                or agent not in (known[aid].get("agents") or [known[aid]["agent"]]):
            raise HTTPException(400, "a default is one of that agent's accounts")
        defaults[agent] = aid
    folders: list[dict[str, str]] = []
    raw = body.get("folders") if isinstance(body.get("folders"), list) else []
    if len(raw) > MAX_ACCOUNT_FOLDERS:
        raise HTTPException(400, f"at most {MAX_ACCOUNT_FOLDERS} folders")
    for f in raw:
        if not isinstance(f, dict) or f.get("account") not in known:
            raise HTTPException(400, "a folder goes to one of the machine's accounts")
        path = _folder(f.get("path"))
        agent = known[f["account"]]["agent"]
        if any(x["path"] == path and known[x["account"]]["agent"] == agent for x in folders):
            raise HTTPException(400, "a folder goes to one account of an agent")
        folders.append({"path": path, "account": f["account"]})
    return {"accounts": named, "defaults": defaults, "folders": folders}


def _repo(spec: dict, machine: dict[str, Any], *, required: bool = True) -> dict[str, Any] | None:
    """The machine's repository the spec names: one of the paths it reported
    — or, where the job may run in the machine's default repository (the one
    it was connected in), none: no repo, "" or "."."""
    if not required and spec.get("repo") in (None, "", "."):
        return None
    path = spec.get("repo")
    for r in machine.get("repos") or []:
        if isinstance(path, str) and r["path"] == path:
            return r
    raise HTTPException(400, "repo must be one of the repositories that machine reported")


def _agent(spec: dict, agents: tuple[str, ...] = AGENTS) -> str:
    agent = spec.get("agent", "claude-code")
    if agent not in agents:
        raise HTTPException(400, f"agent must be one of {', '.join(agents)}")
    return str(agent)


def _keys(spec: Any, allowed: set[str], what: str) -> dict:  # noqa: ANN401
    if not isinstance(spec, dict):
        raise HTTPException(400, "spec must be an object")
    unknown = sorted(set(spec) - allowed)
    if unknown:
        raise HTTPException(400, f"{what}, not {', '.join(unknown)}")
    return spec


def _setup_health_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """Which agent, how many runs per test, and in which of the machine's
    repositories (none: the one its worker runs in)."""
    spec = _keys(spec, {"agent", "trials", "repo"},
                 "a health check has an agent, trials and a repo")
    agent = _agent(spec, EVAL_AGENTS)
    trials = spec.get("trials", 3)
    if not isinstance(trials, int) or isinstance(trials, bool) \
            or not 1 <= trials <= MAX_HEALTH_TRIALS:
        raise HTTPException(400, f"trials must be 1 to {MAX_HEALTH_TRIALS}")
    out: dict[str, Any] = {"agent": agent, "trials": trials}
    repo = _repo(spec, machine, required=False)
    if repo is not None:
        out["repo"] = repo["path"]
    return out


def _skill_job_spec(kind: str, spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """A skill of one of the machine's repositories, both as it reported them
    — checked, tried (a dry run, with an agent) or shared with the team."""
    allowed = {"repo", "skill", "agent"} if kind == "skill_try" else {"repo", "skill"}
    spec = _keys(spec, allowed, f"{kind} takes {', '.join(sorted(allowed))}")
    repo = _repo(spec, machine)
    if repo is None:  # required: _repo raised
        raise HTTPException(400, "repo is required")
    if spec.get("skill") not in repo["skills"]:
        raise HTTPException(400, "skill must be one of the skills that repository reported")
    out: dict[str, Any] = {"repo": repo["path"], "skill": spec["skill"]}
    if kind == "skill_try" and "agent" in spec:
        out["agent"] = _agent(spec)
    return out


def _recipe_draft_spec(spec: Any) -> dict[str, Any]:  # noqa: ANN401
    """A tree recipe described in words, for the laptop's agent to draft
    (routers/recipes_api): the words and which agent drafts it. No folder: it
    runs in an empty one, read-only."""
    spec = _keys(spec, {"text", "agent"}, "a recipe draft takes text and agent")
    return {"text": _text(spec.get("text"), "text"), "agent": _agent(spec)}


ROUTE_TEXT = 14_000          # a task as a swarm's lead reads it (axor-wrap lead_files.TEXT)


def _route_plan_spec(spec: Any, machine: dict[str, Any]) -> dict[str, Any]:  # noqa: ANN401
    """Checkpoints for a swarm's task, suggested in one of the machine's
    repositories by its planner and read again by a second agent (axor-wrap
    factory_plan): what the task is, and who plans and who reads it again."""
    spec = _keys(spec, {"repo", "text", "agent", "reader"},
                 "route_plan takes repo, text, agent and reader")
    repo = _repo(spec, machine)
    if repo is None:
        raise HTTPException(400, "repo is required")
    text = spec.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > ROUTE_TEXT:
        raise HTTPException(400, f"text is the task, at most {ROUTE_TEXT} characters")
    agent = _agent(spec)
    reader = _agent({"agent": spec.get("reader") or agent})
    return {"repo": repo["path"], "text": text, "agent": agent, "reader": reader}


def _result(value: Any) -> dict[str, Any]:  # noqa: ANN401 - request JSON
    """What a finished skill job found, kept as the laptop sent it for the
    page to show: a check's report; a try's {node_id, returncode, answer,
    report, check}; a share's {name, version, live_version, check}; a tree's
    {branch, base, head, stat, diff, attempts, notes}; a recipe draft's
    {name, about, nodes, agent}."""
    if not isinstance(value, dict):
        raise HTTPException(400, "result must be an object")
    if len(json.dumps(value)) > MAX_RESULT:
        raise HTTPException(413, f"result is at most {MAX_RESULT} bytes of JSON")
    return value


def _view(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if k != "owner"}


# ── the machine's side ──────────────────────────────────────────────────────

@router.post("/v1/machines/heartbeat")
async def heartbeat(body: dict, request: Request) -> dict:
    store = request.app.state.store
    machine_id = _plain_id(body.get("machine_id"), "machine_id")
    owner = await _owner(request)
    held = await store.get_machine(machine_id)
    if held is not None and held["owner"] != owner:
        # A machine id is one person's: another's key must not take it over
        # and, with it, the jobs queued for it.
        raise HTTPException(409, "this machine id is registered to someone else")
    p = getattr(request.state, "principal", None)
    if held is not None and is_team(owner) and p is not None and p.kind != "master" \
            and held["key_id"] != p.key_id:
        # every runner's key is the team's: one runner never reports as another
        # (nor swaps the key that runner's secrets are sealed to)
        raise HTTPException(409, "this machine id is registered to another runner")
    agents = [a for a in body.get("agents") or [] if a in AGENTS]
    jobs = body.get("jobs")
    jobs = [k for k in jobs if k in KINDS] if isinstance(jobs, list) else None
    repos = _repos(body.get("repos"))
    platform = body.get("platform")
    platform = platform.lower() if isinstance(platform, str) and _PLATFORM.match(platform.lower()) \
        else None
    caps = body.get("capabilities")
    caps = [c for c in CAPABILITIES if c in caps] if isinstance(caps, list) else None
    accounts = _accounts(body.get("accounts"))
    tools = _tools(body.get("tools"))
    # how many of its sessions are running: what "went quiet — 2 agents
    # stopped" counts (lifecycle.quiet_machines_once)
    running = body.get("sessions")
    running = min(running, 1000) if isinstance(running, int) and not isinstance(running, bool) \
        and running >= 0 else None
    now = _now()
    kept = await store.upsert_machine(
        machine_id, owner=owner, key_id=getattr(p, "key_id", "") or "",
        host=str(body.get("host") or "")[:120], repo_label=str(body.get("repo") or "")[:200],
        agents=agents, ts=_iso(now), jobs=jobs, repos=repos, platform=platform,
        capabilities=caps, accounts=accounts, running=running, tools=tools)
    if not kept:
        # another owner's heartbeat registered it between the check above and now
        raise HTTPException(409, "this machine id is registered to someone else")
    if held is not None and held["quiet_ts"]:
        # back after its owner was told it went quiet: said in the app, not pushed
        await store.mark_machine_back(machine_id, _iso(now))
    # the key a machine's secrets are sealed to (a team runner's, a provider
    # account's key: routers/runners_api, routers/provider_accounts_api), the
    # providers its axor-wrap can start Claude Code on, and whether the
    # provider accounts held for it changed (it fetches them again)
    from axor_backend.routers.provider_accounts_api import note_heartbeat

    rev = await note_heartbeat(store, request, machine_id, body, team=is_team(owner))
    await store.expire_machine_jobs(_iso(now))
    answer = {"machine_id": machine_id, "online_seconds": ONLINE_SECONDS,
              "lease_seconds": LEASE_SECONDS, "provider_rev": rev}
    if is_team(owner):
        from axor_backend.routers.runners_api import chat_devices

        # whose devices chat with it: whoever may use the runners, right now
        answer["chat_devices"] = [
            {"id": k, "pub": d["pub"], "label": d["label"], "person": d["email"]}
            for k, d in (await chat_devices(store)).items()]
    return answer


async def _own_machine(request: Request, machine_id: str) -> tuple[dict[str, Any], str]:
    owner = await _owner(request)
    machine = await request.app.state.store.get_machine(machine_id)
    if machine is None or machine["owner"] != owner:
        raise HTTPException(404, "no such machine for this key — send a heartbeat first")
    p = getattr(request.state, "principal", None)
    if is_team(owner) and p is not None and p.kind != "master" \
            and p.key_id != machine["key_id"]:
        # every runner's key is the team's: one runner never takes another's jobs
        # (nor the secrets issued with them)
        raise HTTPException(404, "no such machine for this key — send a heartbeat first")
    return machine, owner


@router.get("/v1/machines/{machine_id}/jobs")
async def machine_jobs(machine_id: str, request: Request) -> dict:
    machine, owner = await _own_machine(request, machine_id)
    jobs = await request.app.state.store.list_machine_jobs(
        machine_id=machine_id, owner=owner, state="queued")
    # only the kinds it runs: an older worker would take a tree for a skill eval
    kinds = machine.get("jobs") or ["skill_eval"]
    # which account a job's agents run under is its folder's, as the owner set
    # it now: the laptop picks it, as it alone knows a new folder's path
    rules = _account_rules(machine)
    # a team runner's job runs in a clean environment (axor-wrap: axor_wrap.issued)
    runner = {"runner": True} if is_team(owner) else {}
    return {"jobs": [{**_view(j), "account_rules": rules, **runner}
                     for j in reversed(jobs) if j["kind"] in kinds]}   # oldest first


def _account_rules(machine: dict[str, Any]) -> dict[str, Any]:
    """The default account per agent and the folders given to accounts, as
    the owner set them for the machine: what picks a job's account."""
    settings = machine.get("account_settings") or {}
    return {"defaults": settings.get("defaults") or {}, "folders": settings.get("folders") or []}


@router.post("/v1/machines/{machine_id}/jobs/{job_id}/claim")
async def claim(machine_id: str, job_id: str, request: Request) -> dict:
    """The job, now this machine's. A team runner's comes with its secrets,
    still sealed to the runner (routers/runners_api.issue_secrets): issued as
    the job starts, to the runner that took it, and to nobody else — and with
    a key of its own (`job_key`, runners_api.mint_job_key): ingest only, for
    that job alone, revoked as it ends. Its agents report with that, never
    with the runner's key. A runner takes one job at a time."""
    machine, owner = await _own_machine(request, machine_id)
    store = request.app.state.store
    now = _now()
    ok = await store.claim_machine_job(
        job_id, machine_id=machine_id, owner=owner,
        lease_until=_iso(now + timedelta(seconds=LEASE_SECONDS)), ts=_iso(now),
        exclusive=is_team(owner))
    if not ok:
        raise HTTPException(409, "this job is not waiting for this machine"
                            + (" (or another of its jobs is still running)"
                               if is_team(owner) else ""))
    job = _view(await store.get_machine_job(job_id))
    if is_team(owner):
        from axor_backend.routers.runners_api import issue_secrets, mint_job_key

        return {**job, "runner": True,
                "job_key": await mint_job_key(store, request, machine, job_id),
                "secrets": await issue_secrets(store, request, machine, job_id)}
    return job


@router.post("/v1/machines/{machine_id}/jobs/{job_id}/progress")
async def progress(machine_id: str, job_id: str, body: dict, request: Request) -> dict:
    await _own_machine(request, machine_id)
    store = request.app.state.store
    now = _now()
    report = body.get("progress") if isinstance(body.get("progress"), dict) else {}
    kept = {k: report[k] for k in ("done", "total", "solved", "current", "tree_run")
            if k in report and (k != "tree_run" or _ID.match(str(report[k])))}
    if isinstance(report.get("waiting"), str) and _NODE_NAME.match(report["waiting"]):
        kept["waiting"] = report["waiting"]
        if isinstance(report.get("wait"), str) and _ID.match(report["wait"]):
            kept["wait"] = report["wait"]
        if report.get("question"):
            # a step asks its person: the question, not a plan
            kept["question"] = str(report["question"])[:MAX_PLAN]
        else:
            kept["plan"] = str(report.get("plan") or "")[:MAX_PLAN]
    if isinstance(report.get("notes"), list):
        kept["notes"] = [str(n)[:MAX_NOTE] for n in report["notes"][-MAX_NOTES:]]
    if isinstance(report.get("heard"), list):
        # the owner's messages the tree has taken in, by id
        kept["heard"] = [str(i) for i in report["heard"][-MAX_SAID:] if _ID.match(str(i))]
    if "steps" in report:
        # adding or removing a tool: its steps so far, one short line each
        held = await store.get_machine_job(job_id)
        if (held or {}).get("kind") in TOOL_CHANGES:
            kept["steps"] = _steps(report["steps"])
    ok = await store.report_machine_job(
        job_id, machine_id=machine_id, progress=kept,
        lease_until=_iso(now + timedelta(seconds=LEASE_SECONDS)), ts=_iso(now))
    if not ok:
        raise HTTPException(409, "this job is not running on this machine")
    job = await store.get_machine_job(job_id)
    answer = {"cancel_requested": bool(job and job["cancel_requested"])}
    said = await store.get_setting(_said_key(job_id))
    if isinstance(said, list) and said:
        # what its owner wrote to it while it runs: the laptop takes each once, by id
        answer["messages"] = [{"id": m["id"], "text": m["text"]} for m in said]
    if "waiting" in kept:
        go = await store.get_setting(_go_key(job_id))
        heard = isinstance(go, dict) and go.get("wait") == kept.get("wait", "")
        answer["continue_requested"] = heard
        if heard and go.get("text"):
            answer["answer"] = go["text"]
    return answer


def _said_key(job_id: str) -> str:
    """What the owner wrote to a tree run as it works, oldest first: each
    {id, text, ts}. The laptop hears them on its progress and gives them to
    the steps (the running one goes again with it); the console shows them in
    the run's chat."""
    return f"machine_job_said:{job_id}"


def _go_key(job_id: str) -> str:
    """Where the owner's "continue" for a tree waiting — after its plan, or on
    a step's question — is kept, with the wait it answers and their words (the
    settings KV, one entry per job: written by the console, read by the
    laptop's progress — never lost to a progress report written over it)."""
    return f"job-go:{job_id}"


@router.post("/v1/machines/{machine_id}/jobs/{job_id}/complete")
async def complete(machine_id: str, job_id: str, body: dict, request: Request) -> dict:
    await _own_machine(request, machine_id)
    state = body.get("state")
    if state not in ("done", "failed", "cancelled"):
        raise HTTPException(400, "state must be done, failed or cancelled")
    eval_id = body.get("eval_id")
    if eval_id is not None:
        eval_id = _plain_id(eval_id, "eval_id")
    job = await request.app.state.store.get_machine_job(job_id)
    if state == "done" and eval_id is None \
            and (job or {}).get("kind") in ("skill_eval", "setup_health"):
        raise HTTPException(400, "a done skill eval or health check names the report it "
                                 "posted (eval_id)")
    if state == "done" and (job or {}).get("kind") == "tool_check" and (
            not isinstance(body.get("result"), dict)
            or body["result"].get("level") not in LEVELS):
        raise HTTPException(400, "a done tool check says the level it measured "
                                 f"(result.level: one of {', '.join(LEVELS)})")
    # a skill job's answer is shown on the page as it came: kept with its progress
    progress = None
    if (job or {}).get("kind") in TOOL_CHANGES:
        # adding or removing a tool: what it did and the level it left, strictly
        change = _tool_change_result(job["kind"], str((job.get("spec") or {}).get("tool")),
                                     state, body.get("result"), str(body.get("error") or ""))
        if change is not None:
            progress = {**job.get("progress", {}), "result": change}
    elif body.get("result") is not None:
        progress = {**(job or {}).get("progress", {}), "result": _result(body["result"])}
    ok = await request.app.state.store.finish_machine_job(
        job_id, machine_id=machine_id, state=state, eval_id=eval_id,
        error=str(body.get("error") or ""), ts=_iso(_now()), progress=progress)
    if not ok:
        raise HTTPException(409, "this job is not running on this machine")
    if job is not None and (job.get("spec") or {}).get("handoff"):
        from axor_backend import handoffs

        await handoffs.on_job_done(request, job, state, body.get("result"),
                                   str(body.get("error") or ""))
    return {"job_id": job_id, "state": state}


# ── the UI's side ───────────────────────────────────────────────────────────

def _with_online(repo: dict[str, Any], relay: Any) -> dict[str, Any]:  # noqa: ANN401
    """Which of its neighbours are connected now; None: one asked directly."""
    from axor_backend.tenancy import current_org_id

    if not repo.get("neighbours"):
        return repo
    return {**repo, "neighbours": [
        {**{k: v for k, v in n.items() if k != "box"},
         "online": relay.online(current_org_id(), n["box"]) if n["box"] else None}
        for n in repo["neighbours"]]}


@router.get("/v1/machines")
async def list_machines(request: Request) -> dict:
    owner = await _owner(request)
    cutoff = _iso(_now() - timedelta(seconds=ONLINE_SECONDS))
    machines = await request.app.state.store.list_machines()
    runners = await may_use_runners(request)

    def usable(m: dict[str, Any]) -> bool:
        return runners if is_team(m["owner"]) else m["owner"] == owner

    from axor_backend.routers import provider_accounts_api as prov
    from axor_backend.routers.runners_api import SEAL_KEYS

    store = request.app.state.store
    seal_keys = await prov._dict(store, SEAL_KEYS)  # noqa: SLF001
    tables = await prov._dict(store, prov.PRESETS)  # noqa: SLF001
    # a machine's repository paths, its accounts and its folders are for whoever
    # may queue work on it: its owner's, a team runner's for those who may use it;
    # its provider accounts (never a key) and the providers it can add, too
    from axor_backend.routers.coding_api import OWN_SIGN_IN, providers_off, refusal_words

    off = await providers_off(store)

    def marked(a: dict[str, Any]) -> dict[str, Any]:
        # an account on a provider the team turned off: the console offers it
        # nowhere a session starts, and says why
        if a.get("agent") not in OWN_SIGN_IN:
            return a
        p = a.get("provider") if isinstance(a.get("provider"), dict) else None
        why = refusal_words(off, p["id"], p.get("region") or "", p.get("name") or "") if p \
            else refusal_words(off, *OWN_SIGN_IN[a["agent"]])
        return {**a, "refused": why} if why else a

    from axor_backend.routers.neighbours_api import people as people_of
    from axor_backend.routers.relay_api import relay_of

    people = await people_of(request)
    relay = relay_of(request)
    out = []
    for m in machines:
        ok = usable(m)
        out.append({
            **{k: v for k, v in m.items() if k not in ("owner", "key_id")},
            # whose computer a colleague may be asked for (routers/neighbours_api)
            "who": "" if ok or is_team(m["owner"]) else
            people.get(m["owner"], ""),
            "repos": [_with_online(r, relay) for r in m["repos"] or []] if ok else [],
            "accounts": [marked(a) for a in [*(m["accounts"] or []),
                                             *await prov.as_accounts(store, m["machine_id"])]]
            if ok else [],
            "account_settings": m["account_settings"] if ok else {},
            # the person's own tools there: theirs, as its repositories are
            "tools": m["tools"] if ok else None,
            "providers": tables.get(m["machine_id"]) or [] if ok else [],
            "seal_key": seal_keys.get(m["machine_id"]) if ok else None,
            "online": m["last_seen"] >= cutoff, "yours": m["owner"] == owner,
            "team": is_team(m["owner"]), "usable": ok})
    return {"machines": out}


@router.put("/v1/machine-accounts/{machine_id}")
async def set_account_settings(machine_id: str, body: dict, request: Request) -> dict:
    """The owner's names, colours, default and folders for a machine's accounts
    — a team runner's are its admins' (which Claude account its jobs use)."""
    from axor_backend import permissions

    store = request.app.state.store
    machine = await store.get_machine(_plain_id(machine_id, "machine_id"))
    if machine is not None and is_team(machine["owner"]):
        permissions.require_admin(getattr(request.state, "principal", None))
    elif machine is None or machine["owner"] != await _owner(request):
        raise HTTPException(404, "no such machine of yours")
    from axor_backend.routers.provider_accounts_api import as_accounts

    # a provider account (DeepSeek, Kimi, …) is one of its Claude Code accounts too
    known = {**machine, "accounts": [*(machine.get("accounts") or []),
                                     *await as_accounts(store, machine_id)]}
    value = account_settings(body, known)
    await store.set_machine_account_settings(machine_id, value)
    return value


@router.post("/v1/machine-jobs", status_code=201)
async def queue_job(body: dict, request: Request) -> dict:
    store = request.app.state.store
    owner = await _owner(request)
    machine_id = _plain_id(body.get("machine_id"), "machine_id")
    machine = await store.get_machine(machine_id)
    if machine is None:
        raise HTTPException(404, "no such machine")
    if is_team(machine["owner"]):
        if not await may_use_runners(request):
            raise HTTPException(403, "you may not queue work on the team's runners — an admin "
                                     "lets you in Settings → workspace → who may")
        owner = machine["owner"]
    elif machine["owner"] != owner:
        raise HTTPException(403, "a job runs only on your own machine: it starts a coding "
                                 "agent and a shell command there")
    kind = body.get("kind", "skill_eval")
    if kind not in KINDS:
        raise HTTPException(400, f"kind must be one of {', '.join(KINDS)}")
    if kind in TOOL_CHANGES and is_team(machine["owner"]):
        # it changes the person's own tools and their settings there
        raise HTTPException(403, "only a computer's owner adds or removes its tools: a team "
                                 "runner's are set on the runner")
    if kind != "skill_eval" and kind not in (machine.get("jobs") or []):
        raise HTTPException(409, f"that machine can't run {KIND_WORDS[kind]}")
    raw = body.get("spec")
    if kind == "skill_eval":
        spec = _skill_eval_spec(raw, machine)
    elif kind == "tree_run":
        recipe = raw.get("recipe") if isinstance(raw, dict) else None
        if isinstance(raw, dict):
            raw = {k: v for k, v in raw.items() if k != "recipe"}
        spec = _tree_run_spec(raw, machine)
        from axor_backend.routers.provider_accounts_api import as_accounts

        held = [*(machine.get("accounts") or []), *await as_accounts(store, machine_id)]
        known = {a["id"] for a in held if a.get("state", "ready") == "ready"}
        from axor_backend.routers.provider_accounts_api import account_refusal

        if any(n.get("account") for n in spec["nodes"].values()) \
                and "step_accounts" not in (machine.get("capabilities") or []):
            raise HTTPException(409, "that machine runs every step on its default account — "
                                     "update axor-wrap there to pick one per step")
        serves = {a["id"]: {a.get("agent"), *(a.get("agents") or [])} for a in held}
        for name, n in spec["nodes"].items():
            if n.get("account") and n["agent"] not in serves.get(n["account"], {n["agent"]}):
                raise HTTPException(400, f"node {name!r}: its account is not a {n['agent']} "
                                         "account")
            if n.get("account") and n["account"] not in known:
                raise HTTPException(400, f"node {name!r}: its account is not one of this "
                                         "machine's")
            if n.get("account") and (why := await account_refusal(
                    store, machine_id, n["account"], n["agent"])):
                raise HTTPException(403, f"node {name!r}: {why}")
            if n.get("fallback_account") and n["fallback_account"] not in known:
                raise HTTPException(400, f"node {name!r}: its fallback account is not one of "
                                         "this machine's")
            # a provider the team's policy turned off: the tree does not start
            if n.get("fallback_account") and (why := await account_refusal(
                    store, machine_id, n["fallback_account"], "claude-code")):
                raise HTTPException(403, f"node {name!r}'s fallback: {why}")
        if recipe is not None:
            from axor_backend.routers.recipes_api import recipe_label

            spec["recipe"] = await recipe_label(request, recipe, spec["nodes"], spec["task"])
    elif kind == "setup_health":
        spec = _setup_health_spec(raw, machine)
    elif kind == "recipe_draft":
        spec = _recipe_draft_spec(raw)
    elif kind == "route_plan":
        spec = _route_plan_spec(raw, machine)
    elif kind == "tool_check":
        spec = _tool_check_spec(raw, machine)
    elif kind == "tool_connect":
        spec = _tool_connect_spec(raw, machine)
    elif kind == "tool_disconnect":
        spec = _tool_disconnect_spec(raw, machine)
    else:
        spec = _skill_job_spec(kind, raw, machine)
    p = getattr(request.state, "principal", None)
    job_id = f"job-{uuid.uuid4().hex[:12]}"
    await store.create_machine_job(
        job_id, machine_id=machine_id, owner=owner,
        created_by=getattr(p, "email", None) or "", kind=kind, spec=spec,
        ts=_iso(_now()))
    if is_team(owner):
        from axor_backend import audit

        await audit.record(store, request, "runner_job", machine["host"] or machine_id,
                           job=job_id, kind=kind)
    return _view(await store.get_machine_job(job_id))


async def _visible(request: Request) -> dict[str, list[str]] | None:
    """Whose jobs this caller sees, as list_machine_jobs narrows them: None —
    all (the operator, an open plane). A person: their own machines' jobs, and
    the team runners' where they may use the runners (owners and admins may).
    A key: only the jobs of the machine that reports with it."""
    p = getattr(request.state, "principal", None)
    if p is None or p.kind == "master":
        return None
    if p.kind == "user":
        owners = [p.user_id] if p.user_id else []
        if await may_use_runners(request) or p.role in ("owner", "admin"):
            owners.append(team_owner())
        return {"owner_in": owners, "machine_in": []}
    mine = [m["machine_id"] for m in await request.app.state.store.list_machines()
            if m["key_id"] and m["key_id"] == p.key_id]
    return {"owner_in": [], "machine_in": mine}


@router.get("/v1/machine-jobs")
async def list_jobs(request: Request, limit: int = 50) -> dict:
    store = request.app.state.store
    await store.expire_machine_jobs(_iso(_now()))
    jobs = await store.list_machine_jobs(limit=max(1, min(limit, 200)),
                                         **(await _visible(request) or {}))
    return {"jobs": [_listed(j) for j in jobs]}


def _listed(job: dict[str, Any]) -> dict[str, Any]:
    """A job as the list shows it: a tree's diff (up to 200 KB) is left to
    GET /v1/machine-jobs/{id}, so the list polled while a job runs stays small."""
    view = _view(job)
    result = view.get("progress", {}).get("result")
    if job.get("kind") == "tree_run" and isinstance(result, dict) and "diff" in result:
        view["progress"] = {**view["progress"],
                            "result": {k: v for k, v in result.items() if k != "diff"}}
    return view


@router.get("/v1/machine-jobs/{job_id}")
async def get_job(job_id: str, request: Request) -> dict:
    store = request.app.state.store
    await store.expire_machine_jobs(_iso(_now()))
    job = await store.get_machine_job(job_id)
    seen = await _visible(request)
    if job is None or (seen is not None and job["owner"] not in seen["owner_in"]
                       and job["machine_id"] not in seen["machine_in"]):
        raise HTTPException(404, "no such job")
    said = await store.get_setting(_said_key(job_id))
    return {**_view(job), "said": said if isinstance(said, list) else []}


@router.post("/v1/machine-jobs/{job_id}/message")
async def message_job(job_id: str, request: Request, body: dict | None = None) -> dict:
    """The owner writes to a tree run as it works, as in a chat: the laptop
    takes it on its next progress report. The step at work goes again with it;
    every step after it is told it too. A tree waiting on its person is
    answered with continue instead."""
    store = request.app.state.store
    job = await store.get_machine_job(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    if not await _may_steer(request, job):
        raise HTTPException(403, "only the job's owner writes to it")
    if job["kind"] != "tree_run":
        raise HTTPException(400, "only a tree run takes messages")
    if job["state"] not in ("queued", "running"):
        raise HTTPException(409, "this run has ended: start a new one")
    text = ((body or {}).get("text") or "")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_ANSWER:
        raise HTTPException(400, f"text is what you say to the run: 1 to {MAX_ANSWER} characters")
    said = await store.get_setting(_said_key(job_id))
    said = said if isinstance(said, list) else []
    if len(said) >= MAX_SAID:
        raise HTTPException(409, f"at most {MAX_SAID} messages to one run")
    m = {"id": uuid.uuid4().hex[:12], "text": text.strip(), "ts": _iso(_now())}
    await store.set_setting(_said_key(job_id), [*said, m])
    return m


@router.post("/v1/machine-jobs/{job_id}/continue")
async def continue_job(job_id: str, request: Request, body: dict | None = None) -> dict:
    """The owner's go for a tree waiting after its plan ("ask me after the
    plan") — with what to change in it, if anything — or on a step's
    question, with their answer (`text`): the laptop hears it on its next
    progress report. Stop is cancel."""
    store = request.app.state.store
    job = await store.get_machine_job(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    if not await _may_steer(request, job):
        raise HTTPException(403, "only the job's owner continues it")
    if job["state"] != "running" or not job["progress"].get("waiting"):
        raise HTTPException(409, "this job is not waiting for you")
    text = (body or {}).get("text") or ""
    if not isinstance(text, str) or len(text) > MAX_ANSWER:
        raise HTTPException(400, f"text is what you say to the tree: at most {MAX_ANSWER} "
                                 "characters")
    if job["progress"].get("question") and not text.strip():
        raise HTTPException(400, "the step asked you a question: answer it to continue")
    await store.set_setting(_go_key(job_id), {"wait": job["progress"].get("wait", ""),
                                              "text": text.strip()})
    return {"job_id": job_id, "continues": "now"}


@router.post("/v1/machine-jobs/{job_id}/cancel")
async def cancel(job_id: str, request: Request) -> dict:
    store = request.app.state.store
    job = await store.get_machine_job(job_id)
    if job is None:
        raise HTTPException(404, "no such job")
    if not await _may_steer(request, job):
        raise HTTPException(403, "only the job's owner cancels it")
    state = await store.cancel_machine_job(job_id, _iso(_now()))
    return {"job_id": job_id, "state": state, "stops": "now" if state == "cancelled"
            else "after the run in progress"}
