"""Tree recipes: a tree of coding agents by name, picked in New tree run.

A recipe is a tree's nodes (what parse_tree takes, as the builder makes them)
under a name. The built-in ones are here; a workspace saves its own (team
recipes) from the builder's "customize", and they are listed with these.

"auto" picks one for the task, here and deterministically — no model call:
the same task always gets the same recipe, the pick costs nothing, and the
one-line reason says which words decided it. A team recipe is picked when the
task names it (a word of its name); otherwise a short list of rules on the
task's words, and "plan → build → review" when none applies. A recipe that
mixes Claude Code and Codex is picked only where the workspace's plan runs one.

    GET    /v1/tree-recipes             (read)    built-in and team recipes
    POST   /v1/tree-recipes/pick        (read)    {task} -> the recipe auto picks, and why
    POST   /v1/tree-recipes             (operate) {name, nodes} -> saved for the workspace
    DELETE /v1/tree-recipes/{id}        (operate)
"""
from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

router = APIRouter(prefix="/v1/tree-recipes", tags=["trees"])

SETTING = "tree_recipes"
MAX_TEAM = 30
MAX_NAME = 60
DEFAULT = "plan-build-review"
AUTO = "auto"

_REVIEW = ("Review the change just made for the task: bugs, missing pieces, risks. Change "
           "nothing; answer with what to fix, most important first.")
_ATTEMPT = ("Make the change in this worktree; the other attempts cannot see it. Another "
            "agent compares the attempts and keeps one.")
_KEEP = ("Compare the attempts above: each ran in a git worktree of its own, with its branch, "
         "the files it changed, its diff (pull a long one with the axor_context tool) and, "
         "when the recipe has a check, whether it passed. An attempt that FAILED its check is "
         "never kept. Change no file. Say which attempt is best and why, then end your answer "
         "with one last line exactly `KEEP: <number>` (the attempt's number, from 1) — nothing "
         "after it. Without that line nothing is kept.")

BUILTIN: list[dict[str, Any]] = [
    {"id": "quick", "name": "quick: one agent",
     "about": "one Claude Code session does it — for a small, clear change",
     "nodes": {"build": {"agent": "claude-code", "fallback": "codex"}}},
    {"id": "plan-build-review", "name": "plan → build → review",
     "about": "Claude Code plans, builds, then reviews the change",
     "nodes": {"plan": {"agent": "claude-code", "access": "read", "out": "plan",
                        "fallback": "codex"},
               "build": {"agent": "claude-code", "fallback": "codex"},
               "review": {"agent": "claude-code", "access": "read", "prompt": _REVIEW,
                          "fallback": "codex"}}},
    {"id": "claude-builds-codex-reviews", "name": "one family builds, another reviews",
     "about": ("one agent family plans and builds; another reviews it with fresh eyes "
               "(Claude Code and Codex, or as you pick)"),
     "nodes": {"plan": {"agent": "claude-code", "access": "read", "out": "plan",
                        "fallback": "codex"},
               "build": {"agent": "claude-code", "fallback": "codex"},
               "review": {"agent": "codex", "access": "read", "prompt": _REVIEW,
                          "fallback": "claude-code"}}},
    {"id": "best-of-3", "name": "3 attempts, keep the best",
     "about": ("three Claude Code attempts side by side, each in a worktree of its own; "
               "the best one is kept"),
     "nodes": {"attempt": {"agent": "claude-code", "count": 3, "access": "write",
                           "prompt": _ATTEMPT, "fallback": "codex"},
               "keep": {"agent": "claude-code", "prompt": _KEEP, "fallback": "codex"}}},
]

# auto: the first rule whose words the task has, in this order
_SMALL = ("typo", "typos", "rename", "bump", "comment", "comments", "readme", "lint", "format",
          "wording", "spelling", "version")
_RISKY = ("auth", "authentication", "login", "password", "passwords", "security", "secure",
          "payment", "payments", "billing", "migration", "migrate", "permission",
          "permissions", "encrypt", "encryption", "token", "tokens", "secret", "secrets")
_OPEN = ("try", "explore", "experiment", "prototype", "options", "alternatives", "optimize",
         "optimise", "faster", "performance", "speed", "flaky")
_NEW = ("create", "new", "scaffold", "build", "start", "bootstrap", "setup")
_STOP = {"the", "and", "for", "with", "from", "into", "that", "this", "recipe", "team",
         "review", "build", "plan", "quick", "agent", "agents", "claude", "codex"}


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def families(recipe: dict[str, Any]) -> set[str]:
    return {n["agent"] for n in recipe["nodes"].values()}


def pick(task: str, team: list[dict[str, Any]], *, mixed_ok: bool) -> tuple[dict[str, Any], str]:
    """The recipe "auto" runs for ``task``, and why in one line."""
    words = _words(task)
    have = set(words)
    allowed = [r for r in [*team, *BUILTIN] if mixed_ok or len(families(r)) <= 1]
    by_id = {r["id"]: r for r in allowed}
    for recipe in team:
        if recipe not in allowed:
            continue
        named = [w for w in _words(recipe["name"]) if len(w) >= 4 and w not in _STOP]
        hit = next((w for w in named if w in have), None)
        if hit:
            return recipe, f"the task mentions “{hit}”, like your team recipe"

    def hit(vocab: tuple[str, ...]) -> str | None:
        return next((w for w in words if w in vocab), None)

    small = hit(_SMALL)
    if small and len(words) <= 12:
        return by_id["quick"], f"a small, clear change (“{small}”): one agent is enough"
    risky = hit(_RISKY)
    if risky:
        if "claude-builds-codex-reviews" in by_id:
            return by_id["claude-builds-codex-reviews"], (
                f"it touches {risky}: a second agent family reviews it")
        return by_id[DEFAULT], f"it touches {risky}: planned first and reviewed after"
    open_ = hit(_OPEN)
    if open_ or "best way" in " ".join(words):
        return by_id["best-of-3"], ("more than one way to do it: three attempts, "
                                    "the best one kept")
    new = hit(_NEW)
    if new:
        return by_id[DEFAULT], "something new: planned first, then built and reviewed"
    return by_id[DEFAULT], "nothing in the task points elsewhere: the usual plan → build → review"


async def team_recipes(store: Any) -> list[dict[str, Any]]:  # noqa: ANN401
    held = await store.get_setting(SETTING)
    recipes = held.get("recipes") if isinstance(held, dict) else None
    return [r for r in recipes or [] if isinstance(r, dict) and isinstance(r.get("nodes"), dict)]


def mixed_ok(request: Request) -> bool:
    """Whether the workspace's plan runs a tree of Claude Code and Codex."""
    from axor_backend.ee.entitlements import workspace_tier
    from axor_backend.licensing import active_license
    from axor_backend.tenancy import current_org_id

    return workspace_tier(active_license(request.app.state, current_org_id())) != "community"


async def recipe_label(request: Request, recipe_id: Any, nodes: dict, task: str  # noqa: ANN401
                       ) -> dict[str, str]:
    """What a queued tree says of its recipe: the one named (auto: the one
    picked for the task, and why), "customized" when its nodes were changed."""
    if not isinstance(recipe_id, str) or not recipe_id:
        raise HTTPException(400, "recipe is a recipe's id, or auto")
    team = await team_recipes(request.app.state.store)
    why = ""
    if recipe_id == AUTO:
        recipe, why = pick(task, team, mixed_ok=mixed_ok(request))
    else:
        recipe = next((r for r in [*BUILTIN, *team] if r["id"] == recipe_id), None)
        if recipe is None:
            raise HTTPException(400, "recipe must be one of the workspace's recipes, or auto")
    label = {"id": recipe["id"], "name": recipe["name"]}
    if _same(recipe["nodes"], nodes):
        if why:
            label["why"] = why
    else:
        label["name"] += ", customized"
    return label


def _same(a: dict, b: dict) -> bool:
    from axor_backend.routers.machines_api import _tree_run_spec

    def norm(nodes: dict) -> dict:
        # write is a node's access unless it says read: the builder leaves it out
        return {name: {k: v for k, v in n.items() if (k, v) != ("access", "write")}
                for name, n in _tree_run_spec({"task": "t", "nodes": nodes})["nodes"].items()}

    try:
        return list(norm(a).items()) == list(norm(b).items())
    except HTTPException:
        return False


def _view(recipe: dict[str, Any], *, builtin: bool) -> dict[str, Any]:
    return {"id": recipe["id"], "name": recipe["name"], "about": recipe.get("about", ""),
            "nodes": recipe["nodes"], "builtin": builtin, "mixed": len(families(recipe)) > 1,
            **({"by": recipe.get("by", "")} if not builtin else {})}


@router.get("")
async def list_recipes(request: Request) -> dict:
    team = await team_recipes(request.app.state.store)
    return {"recipes": [*(_view(r, builtin=True) for r in BUILTIN),
                        *(_view(r, builtin=False) for r in team)],
            "default": DEFAULT, "mixed_ok": mixed_ok(request)}


@router.post("/pick")
async def pick_recipe(body: dict, request: Request) -> dict:
    task = body.get("task")
    if not isinstance(task, str):
        raise HTTPException(400, "task is text")
    team = await team_recipes(request.app.state.store)
    recipe, why = pick(task[:4000], team, mixed_ok=mixed_ok(request))
    return {**_view(recipe, builtin=recipe in BUILTIN), "why": why}


def _slug(name: str) -> str:
    return "team-" + (re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:40] or "recipe")


@router.post("", status_code=201)
async def save_recipe(body: dict, request: Request) -> dict:
    """Saved under its name for the whole workspace; the same name again
    replaces it. Its nodes are checked as a queued tree's are."""
    from axor_backend.routers.machines_api import _tree_run_spec

    name = body.get("name")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > MAX_NAME \
            or any(ord(c) < 32 for c in name):
        raise HTTPException(400, f"a recipe's name is 1 to {MAX_NAME} characters")
    name = " ".join(name.split())
    if name.lower() in {r["name"].lower() for r in BUILTIN} or name.lower() == AUTO:
        raise HTTPException(409, f"“{name}” is a built-in recipe — pick another name")
    nodes = _tree_run_spec({"task": "t", "nodes": body.get("nodes")})["nodes"]
    p = getattr(request.state, "principal", None)
    recipe = {"id": _slug(name), "name": name, "nodes": nodes,
              "by": getattr(p, "email", None) or "", "ts": datetime.now(UTC).isoformat()}

    def put(held: Any) -> dict:  # noqa: ANN401 - the stored JSON
        recipes = [r for r in (held or {}).get("recipes", [])
                   if isinstance(r, dict) and r.get("id") != recipe["id"]]
        if len(recipes) >= MAX_TEAM:
            raise HTTPException(409, f"a workspace keeps at most {MAX_TEAM} recipes — "
                                     "delete one first")
        return {"recipes": [*recipes, recipe]}

    await request.app.state.store.mutate_setting(SETTING, put)
    return _view(recipe, builtin=False)


@router.delete("/{recipe_id}", status_code=204)
async def delete_recipe(recipe_id: str, request: Request) -> Response:
    if any(r["id"] == recipe_id for r in BUILTIN):
        raise HTTPException(409, "a built-in recipe stays")

    def drop(held: Any) -> dict:  # noqa: ANN401 - the stored JSON
        return {"recipes": [r for r in (held or {}).get("recipes", [])
                            if isinstance(r, dict) and r.get("id") != recipe_id]}

    await request.app.state.store.mutate_setting(SETTING, drop)
    return Response(status_code=204)
