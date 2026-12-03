"""Tree recipes: New tree run's short list, "auto", a workspace's own recipes,
and the tree job they make — a fallback agent, a new folder, waiting for its
owner after the plan, an older laptop told to update, errors in words."""
from __future__ import annotations

import httpx
import pytest
from axor_backend.ee.license import License
from axor_backend.routers.recipes_api import BUILTIN, pick
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_machine_jobs import _developer

pytest.importorskip("jwt")

NEW = ["skill_eval", "tree_run"]
REPOS = [{"path": "/home/ada/src/api", "label": "acme/api", "skills": []}]


async def _laptop(client: httpx.AsyncClient, key: dict, *, recipes: bool = True,  # noqa: F811
                  repos: list | None = None) -> None:
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "laptop", "agents": ["claude-code", "codex"],
        "jobs": NEW, "repos": REPOS if repos is None else repos, "platform": "windows",
        "capabilities": ["remote_sessions", *(["tree_recipes"] if recipes else [])]})
    assert r.status_code == 200, r.text


async def _queue(client: httpx.AsyncClient, me: dict, spec: dict) -> httpx.Response:  # noqa: F811
    return await client.post("/v1/machine-jobs", headers=me,
                              json={"machine_id": "m-laptop", "kind": "tree_run", "spec": spec})


def _recipe(rid: str) -> dict:
    return next(r for r in BUILTIN if r["id"] == rid)


# ── the list, and saving one ─────────────────────────────────────────────────

async def test_the_built_in_recipes_are_listed_and_a_saved_one_beside_them(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, _ = await _developer(client, priv, "ada")
    listed = (await client.get("/v1/tree-recipes", headers=me)).json()
    assert [r["name"] for r in listed["recipes"]] == [
        "quick: one agent", "plan → build → review", "Claude builds, Codex reviews",
        "3 attempts, keep the best"]
    assert listed["default"] == "plan-build-review"
    # every recipe names the other agent as each node's fallback
    for r in listed["recipes"]:
        assert all(n["fallback"] != n["agent"] for n in r["nodes"].values())

    nodes = {"build": {"agent": "claude-code", "model": "claude-opus-5-5", "fallback": "codex"},
             "review": {"agent": "claude-code", "access": "read"}}
    r = await client.post("/v1/tree-recipes", headers=me, json={"name": " Frontend  review ",
                                                                  "nodes": nodes})
    assert r.status_code == 201, r.text
    assert r.json()["id"] == "team-frontend-review" and r.json()["name"] == "Frontend review"
    listed = (await client.get("/v1/tree-recipes", headers=me)).json()["recipes"]
    team = [x for x in listed if not x["builtin"]]
    assert [(x["name"], x["nodes"], x["by"]) for x in team] == [
        ("Frontend review", nodes, "ada@acme.io")]

    # the same name again replaces it
    nodes2 = {"build": {"agent": "codex"}}
    await client.post("/v1/tree-recipes", headers=me, json={"name": "frontend review",
                                                             "nodes": nodes2})
    team = [x for x in (await client.get("/v1/tree-recipes", headers=me)).json()["recipes"]
            if not x["builtin"]]
    assert [x["nodes"] for x in team] == [nodes2]
    gone = await client.delete("/v1/tree-recipes/team-frontend-review", headers=me)
    assert gone.status_code == 204
    listed = (await client.get("/v1/tree-recipes", headers=me)).json()["recipes"]
    assert all(x["builtin"] for x in listed)


async def test_a_saved_recipe_is_the_workspaces_own(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    acme = _bearer(_mint(priv, role="member", sub="usr_ada", eml="ada@acme.io"))
    other = _bearer(_mint(priv, role="owner", sub="usr_eve", eml="eve@other.io", org="org_other"))
    r = await client.post("/v1/tree-recipes", headers=acme, json={
        "name": "Ours", "nodes": {"build": {"agent": "claude-code"}}})
    assert r.status_code == 201, r.text
    theirs = (await client.get("/v1/tree-recipes", headers=other)).json()["recipes"]
    assert "Ours" not in [x["name"] for x in theirs]
    assert "Ours" in [x["name"] for x in (await client.get("/v1/tree-recipes",
                                                            headers=acme)).json()["recipes"]]


@pytest.mark.parametrize("body,status,why", [
    ({"name": "", "nodes": {"b": {"agent": "codex"}}}, 400, "name"),
    ({"name": "x" * 61, "nodes": {"b": {"agent": "codex"}}}, 400, "name"),
    ({"name": "plan → build → review", "nodes": {"b": {"agent": "codex"}}}, 409, "built-in"),
    ({"name": "auto", "nodes": {"b": {"agent": "codex"}}}, 409, "built-in"),
    ({"name": "x", "nodes": {"b": {"agent": "codex", "command": ["sh"]}}}, 400, "command"),
    ({"name": "x", "nodes": {"b": {"agent": "codex", "fallback": "codex"}}}, 400, "fallback"),
    ({"name": "x", "nodes": {"b": {"agent": "codex", "fallback": "bash"}}}, 400, "fallback"),
])
async def test_a_recipe_the_tree_could_not_run_is_not_saved(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey,  # noqa: F811
        body: dict, status: int, why: str) -> None:
    me, _ = await _developer(client, priv, "ada")
    r = await client.post("/v1/tree-recipes", headers=me, json=body)
    assert r.status_code == status and why in r.text, r.text


async def test_a_viewer_lists_recipes_but_does_not_save_one(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    viewer = _bearer(_mint(priv, role="viewer", sub="usr_v", eml="v@acme.io"))
    assert (await client.get("/v1/tree-recipes", headers=viewer)).status_code == 200
    assert (await client.post("/v1/tree-recipes/pick", headers=viewer,
                              json={"task": "fix a typo"})).status_code == 200
    r = await client.post("/v1/tree-recipes", headers=viewer, json={
        "name": "x", "nodes": {"b": {"agent": "codex"}}})
    assert r.status_code == 403


# ── auto ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("task,mixed,want,why", [
    ("Fix a typo in the README", True, "quick", "small"),
    ("Rename get_user to fetch_user", False, "quick", "small"),
    ("Create an auth app in a folder", True, "claude-builds-codex-reviews", "auth"),
    ("Create an auth app in a folder", False, "plan-build-review", "auth"),
    ("Make the search endpoint faster", True, "best-of-3", "more than one way"),
    ("Create a todo app with React", True, "plan-build-review", "something new"),
    ("Tidy the logging module", True, "plan-build-review", "nothing in the task"),
    # a long task that mentions a typo is not a small change
    ("Rework the whole importer so that typos in column names are matched by a fuzzy "
     "lookup against the schema and reported", True, "plan-build-review", ""),
])
def test_auto_picks_by_the_tasks_words_and_says_why(task: str, mixed: bool, want: str,
                                                    why: str) -> None:
    recipe, said = pick(task, [], mixed_ok=mixed)
    assert recipe["id"] == want and why in said
    assert pick(task, [], mixed_ok=mixed) == (recipe, said)      # the same every time


def test_auto_picks_a_team_recipe_the_task_names() -> None:
    team = [{"id": "team-frontend-review", "name": "Frontend review",
             "nodes": {"build": {"agent": "claude-code"}}}]
    recipe, said = pick("Fix the frontend login form", team, mixed_ok=False)
    assert recipe["id"] == "team-frontend-review" and "frontend" in said
    # "review" is too common a word to decide it
    assert pick("Review the auth code", team, mixed_ok=False)[0]["id"] != "team-frontend-review"


async def test_the_pick_follows_the_workspaces_plan(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A free workspace runs one agent family per tree: auto never picks a mix."""
    me, _ = await _developer(client, priv, "ada")
    task = {"task": "Create an auth app in a folder"}
    free = (await client.post("/v1/tree-recipes/pick", headers=me, json=task)).json()
    assert free["id"] == "plan-build-review" and "auth" in free["why"]
    assert free["nodes"] == _recipe("plan-build-review")["nodes"]
    client._transport.app.state.licenses["org_acme"] = License(  # type: ignore[attr-defined]
        organization="acme", workspace_tier="coding", governed_node_ceiling=1,
        expires_at="2999-01-01")
    paid = (await client.post("/v1/tree-recipes/pick", headers=me, json=task)).json()
    assert paid["id"] == "claude-builds-codex-reviews" and paid["mixed"]


# ── the job a recipe makes ───────────────────────────────────────────────────

async def test_a_recipe_goes_to_the_laptop_with_its_name_fallbacks_and_wait(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    task = "Create an auth app in a folder"
    nodes = _recipe("plan-build-review")["nodes"]
    r = await _queue(client, me, {"task": task, "nodes": nodes, "recipe": "auto",
                                  "pause_after": "plan", "new_folder": "auth-app"})
    assert r.status_code == 201, r.text
    spec = r.json()["spec"]
    assert spec["recipe"] == {"id": "plan-build-review", "name": "plan → build → review",
                              "why": "it touches auth: planned first and reviewed after"}
    assert spec["nodes"]["review"]["fallback"] == "codex"
    assert spec["pause_after"] == "plan" and spec["new_folder"] == "auth-app"
    assert "repo" not in spec

    # a changed tree says it was customized, and has no "why"
    changed = {**nodes, "build": {**nodes["build"], "model": "claude-opus-5-5"}}
    spec = (await _queue(client, me, {"task": task, "nodes": changed,
                                      "recipe": "plan-build-review"})).json()["spec"]
    assert spec["recipe"] == {"id": "plan-build-review",
                              "name": "plan → build → review, customized"}


async def test_the_laptop_hears_continue_after_the_plan_and_stop_is_cancel(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = _recipe("plan-build-review")["nodes"]
    job = (await _queue(client, me, {"task": "t", "nodes": nodes, "pause_after": "plan",
                                     "repo": REPOS[0]["path"]})).json()
    base = f"/v1/machines/m-laptop/jobs/{job['job_id']}"
    assert (await client.post(f"{base}/claim", headers=key)).status_code == 200
    # not waiting yet: nothing to continue
    go = f"/v1/machine-jobs/{job['job_id']}/continue"
    assert (await client.post(go, headers=me)).status_code == 409
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": {
        "done": 1, "total": 3, "tree_run": "tree-abc12345", "waiting": "plan",
        "plan": "1. make the folder\n2. add login", "notes": ["x" * 400]}})).json()
    assert answer == {"cancel_requested": False, "continue_requested": False}
    seen = (await client.get(f"/v1/machine-jobs/{job['job_id']}", headers=me)).json()["progress"]
    assert seen["waiting"] == "plan" and seen["plan"] == "1. make the folder\n2. add login"
    assert seen["notes"] == ["x" * 300]
    # someone else's go is refused
    bob, _ = await _developer(client, priv, "bob")
    assert (await client.post(go, headers=bob)).status_code == 403
    assert (await client.post(go, headers=me)).status_code == 200
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": {
        "done": 1, "total": 3, "waiting": "plan", "plan": "…"}})).json()
    assert answer["continue_requested"] is True
    # running on: the go is not heard again
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": {
        "done": 2, "total": 3}})).json()
    assert answer == {"cancel_requested": False}


async def test_an_older_laptop_gets_a_tree_it_understands_or_is_told_to_update(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """axor-wrap 0.5.0 refuses a node's unknown key: no fallback for it. A new
    folder or a wait it cannot do: refused, with the one command that updates it."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key, recipes=False)
    nodes = _recipe("claude-builds-codex-reviews")["nodes"]
    r = await _queue(client, me, {"task": "t", "nodes": nodes, "recipe": "auto",
                                  "repo": REPOS[0]["path"]})
    assert r.status_code == 201, r.text
    assert all("fallback" not in n for n in r.json()["spec"]["nodes"].values())
    for extra, words in (({"new_folder": "app"}, "new folders"),
                         ({"pause_after": "plan"}, "waiting after the plan")):
        r = await _queue(client, me, {"task": "t", "nodes": nodes, **extra})
        assert r.status_code == 409, r.text
        assert words in r.json()["detail"] and "uv tool install --upgrade" in r.json()["detail"]


@pytest.mark.parametrize("extra,why", [
    ({"new_folder": "../etc"}, "new_folder is a folder's name"),
    ({"new_folder": "a/b"}, "new_folder is a folder's name"),
    ({"new_folder": "CON"}, "new_folder is a folder's name"),
    ({"new_folder": "x.", }, "new_folder is a folder's name"),
    ({"new_folder": "app", "repo": "/home/ada/src/api"}, "not both"),
    ({"pause_after": "build"}, "pause_after names a node"),
    ({"pause_after": "ghost"}, "pause_after names a node"),
    ({"recipe": "ghost"}, "recipe must be one of the workspace's recipes"),
    ({"recipe": 7}, "recipe is a recipe's id"),
])
async def test_a_recipe_job_the_laptop_could_not_run_is_refused(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey,  # noqa: F811
        extra: dict, why: str) -> None:
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = _recipe("plan-build-review")["nodes"]
    r = await _queue(client, me, {"task": "t", "nodes": nodes, **extra})
    assert r.status_code == 400 and why in r.json()["detail"], r.text


async def test_a_failure_from_an_older_laptop_reaches_the_console_in_words(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """The job that failed for real: "ValueError: the job names no repository,
    and this machine has no default one (`axor-wrap connect` was not run in one)"."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key, recipes=False, repos=[])
    nodes = {"build": {"agent": "claude-code"}}
    errors = {}
    for raw in ("ValueError: the job names no repository, and this machine has no default "
                "one (`axor-wrap connect` was not run in one)",
                "KeyError: 'nodes'",
                "Codex is not installed on this laptop — install it, then run the check again"):
        job = (await _queue(client, me, {"task": "t", "nodes": nodes})).json()
        base = f"/v1/machines/m-laptop/jobs/{job['job_id']}"
        await client.post(f"{base}/claim", headers=key)
        await client.post(f"{base}/complete", headers=key, json={"state": "failed", "error": raw})
        errors[raw[:8]] = (await client.get(f"/v1/machine-jobs/{job['job_id']}",
                                            headers=me)).json()["error"]
    assert errors["ValueErr"] == ("The job named no folder, and this laptop has no default one "
                                  "— pick a folder under Where (or New folder) and run it again")
    assert errors["KeyError"].startswith("The job stopped on the laptop: 'nodes' — run it again")
    assert errors["Codex is"].startswith("Codex is not installed")


def test_what_a_recipe_queues_the_laptop_parses() -> None:
    """Every built-in recipe, as the plane queues it, is a tree axor-wrap runs."""
    import dataclasses

    tree = pytest.importorskip("axor_wrap.agents.tree")
    from axor_backend.routers.machines_api import _tree_run_spec

    if "fallback" not in {f.name for f in dataclasses.fields(tree.NodeSpec)}:
        pytest.skip("the axor-wrap installed here is older than fallbacks (0.5.1)")
    for recipe in BUILTIN:
        spec = _tree_run_spec({"task": "t", "nodes": recipe["nodes"]})
        parsed = tree.parse_tree(spec)
        assert all(n.fallback for n in parsed.nodes)
