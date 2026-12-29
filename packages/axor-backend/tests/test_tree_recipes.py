"""Tree recipes: New tree run's short list, "auto", a workspace's own recipes,
and the tree job they make — a fallback agent, a new folder, waiting for its
owner after the plan."""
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


async def _laptop(client: httpx.AsyncClient, key: dict, *,  # noqa: F811
                  repos: list | None = None) -> None:
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "laptop", "agents": ["claude-code", "codex"],
        "jobs": NEW, "repos": REPOS if repos is None else repos, "platform": "windows",
        "capabilities": ["remote_sessions"]})
    assert r.status_code == 200, r.text


async def _queue(client: httpx.AsyncClient, me: dict, spec: dict) -> httpx.Response:  # noqa: F811
    return await client.post("/v1/machine-jobs", headers=me,
                              json={"machine_id": "m-laptop", "kind": "tree_run", "spec": spec})


def _recipe(rid: str) -> dict:
    return next(r for r in BUILTIN if r["id"] == rid)


def test_best_of_3_writes_each_attempt_and_its_keeper_names_one() -> None:
    """Each attempt changes files in a worktree of its own; the keeper changes
    none and names the attempt to merge on its last line (axor-wrap's keep_choice)."""
    nodes = _recipe("best-of-3")["nodes"]
    assert nodes["attempt"]["access"] == "write" and nodes["attempt"]["count"] == 3
    assert "worktree" in nodes["attempt"]["prompt"]
    keep = nodes["keep"]["prompt"]
    assert keep.endswith("Without that line nothing is kept.")
    assert "`KEEP: <number>`" in keep and "FAILED its check is never kept" in keep


# ── the list, and saving one ─────────────────────────────────────────────────

async def test_the_built_in_recipes_are_listed_and_a_saved_one_beside_them(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, _ = await _developer(client, priv, "ada")
    listed = (await client.get("/v1/tree-recipes", headers=me)).json()
    assert [r["name"] for r in listed["recipes"]] == [
        "quick: one agent", "plan → build → review", "one family builds, another reviews",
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
        organization="acme", workspace_tier="team", governed_node_ceiling=1,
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
    spec = (await _queue(client, me, {"task": task, "nodes": changed, "new_folder": "auth-app",
                                      "recipe": "plan-build-review"})).json()["spec"]
    assert spec["recipe"] == {"id": "plan-build-review",
                              "name": "plan → build → review, customized"}


async def test_best_of_3_as_the_builder_queues_it_is_not_customized(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """The builder leaves a node's access out when it is write, the default."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = {k: {kk: vv for kk, vv in n.items() if (kk, vv) != ("access", "write")}
             for k, n in _recipe("best-of-3")["nodes"].items()}
    spec = (await _queue(client, me, {"task": "t", "nodes": nodes, "new_folder": "x",
                                      "check": "pnpm test", "recipe": "best-of-3"})).json()["spec"]
    assert spec["recipe"] == {"id": "best-of-3", "name": "3 attempts, keep the best"}
    assert spec["check"] == "pnpm test"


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


async def test_a_step_that_asks_waits_in_the_inbox_and_continue_carries_the_answer(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A step's question: the tree waits for its owner, in their Inbox; continue
    needs an answer and carries it to the laptop — for that wait alone. At the
    plan, what to change rides along with continue the same way."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = _recipe("plan-build-review")["nodes"]
    job = (await _queue(client, me, {"task": "add login", "nodes": nodes, "pause_after": "plan",
                                     "repo": REPOS[0]["path"]})).json()
    base = f"/v1/machines/m-laptop/jobs/{job['job_id']}"
    go = f"/v1/machine-jobs/{job['job_id']}/continue"
    assert (await client.post(f"{base}/claim", headers=key)).status_code == 200

    # after the plan: in the inbox with the plan; continue with what to change
    asked = {"done": 1, "total": 3, "tree_run": "tree-ask12345", "waiting": "plan",
             "wait": "w1", "plan": "1. a form"}
    await client.post(f"{base}/progress", headers=key, json={"progress": asked})
    inbox = (await client.get("/v1/inbox", headers=me)).json()
    [tree] = inbox["trees"]
    assert tree["waits"] == "plan" and tree["plan"] == "1. a form" and tree["task"] == "add login"
    assert inbox["nodes"]["tree-ask12345"] == 1
    assert (await client.post(go, headers=me, json={"text": "use sessions"})).status_code == 200
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": asked})).json()
    assert answer == {"cancel_requested": False, "continue_requested": True,
                      "answer": "use sessions"}

    # a step asks: its question, not a plan; the old go is not heard for it
    asked = {**asked, "done": 2, "waiting": "build", "wait": "w2", "question": "Redis or memory?"}
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": asked})).json()
    assert answer == {"cancel_requested": False, "continue_requested": False}
    [tree] = (await client.get("/v1/inbox", headers=me)).json()["trees"]
    assert tree["waits"] == "question" and tree["question"] == "Redis or memory?"
    assert "plan" not in tree and tree["wait"] == "w2"
    # continue without an answer is refused; with one, heard
    assert (await client.post(go, headers=me, json={})).status_code == 400
    assert (await client.post(go, headers=me, json={"text": "x" * 4001})).status_code == 400
    assert (await client.post(go, headers=me, json={"text": " Redis "})).status_code == 200
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": asked})).json()
    assert answer["continue_requested"] is True and answer["answer"] == "Redis"
    # running on: nothing waits in the inbox
    await client.post(f"{base}/progress", headers=key, json={"progress": {"done": 2, "total": 3}})
    assert (await client.get("/v1/inbox", headers=me)).json()["trees"] == []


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
    where = {} if {"new_folder", "repo"} & set(extra) else {"repo": REPOS[0]["path"]}
    r = await _queue(client, me, {"task": "t", "nodes": nodes, **where, **extra})
    assert r.status_code == 400 and why in r.json()["detail"], r.text


async def test_a_tree_that_names_no_folder_on_a_laptop_with_no_default_one_is_refused_in_words(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """The laptop set up from a home folder has no default: a tree naming
    neither a folder nor a new one would only fail there ("names no
    repository") — it is refused at the queue, in words."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = _recipe("plan-build-review")["nodes"]
    for where in ({}, {"repo": ""}, {"repo": "."}, {"new_folder": ""}):
        r = await _queue(client, me, {"task": "t", "nodes": nodes, **where})
        assert r.status_code == 400, r.text
        assert r.json()["detail"] == ("pick where the tree runs: one of the laptop's folders, "
                                      "or a new folder — this laptop has no default one")
    for where in ({"repo": REPOS[0]["path"]}, {"new_folder": "app"}):
        assert (await _queue(client, me, {"task": "t", "nodes": nodes, **where})).status_code == 201


# ── a recipe described in words ──────────────────────────────────────────────

async def test_a_recipe_described_in_words_is_a_job_for_the_laptops_agent(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """The words go to the owner's own laptop, whose agent drafts the nodes:
    no folder, and nothing but the words and which agent drafts it."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)

    async def draft(spec: object) -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-laptop", "kind": "recipe_draft", "spec": spec})

    r = await draft({"text": "claude plans, codex builds"})
    assert r.status_code == 409 and "recipes from words" in r.text   # an older axor-wrap

    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "laptop", "agents": ["claude-code", "codex"],
        "jobs": [*NEW, "recipe_draft"], "repos": REPOS})
    assert r.status_code == 200, r.text
    r = await draft({"text": "claude plans, codex builds"})
    assert r.status_code == 201, r.text
    assert r.json()["spec"] == {"text": "claude plans, codex builds", "agent": "claude-code"}
    assert (await draft({"text": "x", "agent": "codex"})).json()["spec"]["agent"] == "codex"

    for spec, said in [({"text": ""}, "text"), ({"text": "x" * 4001}, "at most"),
                       ({"text": "x", "agent": "bash"}, "agent"),
                       ({"text": "x", "repo": "/etc"}, "not repo")]:
        r = await draft(spec)
        assert r.status_code == 400 and said in r.text, (spec, r.text)


async def test_the_owner_writes_to_a_running_tree_and_the_laptop_hears_each_message(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A recipe run reads like a chat: its owner writes to it as it works. The
    laptop hears every message on its progress, by id, and says which it took;
    the run's own view keeps them for its chat. Only the owner writes, only to
    a tree run that has not ended."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    nodes = _recipe("plan-build-review")["nodes"]
    job = (await _queue(client, me, {"task": "add login", "nodes": nodes,
                                     "repo": REPOS[0]["path"]})).json()
    base = f"/v1/machines/m-laptop/jobs/{job['job_id']}"
    say = f"/v1/machine-jobs/{job['job_id']}/message"
    assert (await client.post(f"{base}/claim", headers=key)).status_code == 200
    assert (await client.post(say, headers=me, json={"text": "  "})).status_code == 400
    bob, _ = await _developer(client, priv, "bob")
    assert (await client.post(say, headers=bob, json={"text": "hi"})).status_code == 403
    m = (await client.post(say, headers=me, json={"text": "use sessions, not tokens"})).json()
    answer = (await client.post(f"{base}/progress", headers=key, json={"progress": {
        "done": 0, "total": 3, "tree_run": "tree-say12345"}})).json()
    assert answer["messages"] == [{"id": m["id"], "text": "use sessions, not tokens"}]
    await client.post(f"{base}/progress", headers=key, json={"progress": {
        "done": 1, "total": 3, "heard": [m["id"], "not an id!"]}})
    seen = (await client.get(f"/v1/machine-jobs/{job['job_id']}", headers=me)).json()
    assert [x["text"] for x in seen["said"]] == ["use sessions, not tokens"]
    assert seen["progress"]["heard"] == [m["id"]]
    await client.post(f"{base}/complete", headers=key, json={"state": "done", "result": {}})
    assert (await client.post(say, headers=me, json={"text": "late"})).status_code == 409


async def test_checkpoints_are_suggested_by_a_job_on_a_computer_that_has_the_repository(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A swarm's task goes to the owner's computer that serves the repository:
    its planner writes the checkpoints, another agent reads the task again."""
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    path = REPOS[0]["path"]

    async def suggest(spec: object) -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-laptop", "kind": "route_plan", "spec": spec})

    r = await suggest({"repo": path, "text": "a discount from 100"})
    assert r.status_code == 409 and "checkpoints suggested" in r.text   # an older axor-wrap
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "laptop", "agents": ["claude-code", "codex"],
        "jobs": [*NEW, "route_plan"], "repos": REPOS})
    assert r.status_code == 200, r.text
    r = await suggest({"repo": path, "text": "a discount from 100", "reader": "codex"})
    assert r.status_code == 201, r.text
    assert r.json()["spec"] == {"repo": path, "text": "a discount from 100",
                                "agent": "claude-code", "reader": "codex"}
    for spec, said in [({"repo": path, "text": ""}, "text"),
                       ({"repo": path, "text": "x" * 14_001}, "at most"),
                       ({"repo": "/etc", "text": "x"}, "repositories"),
                       ({"repo": path, "text": "x", "reader": "bash"}, "agent"),
                       ({"repo": path, "text": "x", "check": "rm"}, "route_plan takes")]:
        r = await suggest(spec)
        assert r.status_code == 400 and said in r.text, (spec, r.text)
