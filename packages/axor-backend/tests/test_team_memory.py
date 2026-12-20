"""The team's memory: learned from recorded check runs only; a command
something outside wrote, or one that sends, deletes or holds a secret, is
kept out; on by itself once two developers' agents confirmed it; stopped
working after two failures; given to agents as one text."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from axor_backend import memory
from axor_backend.app import create_app

REPO = "r-acme-api"



@pytest.fixture(autouse=True)
def _team_plan(monkeypatch: pytest.MonkeyPatch) -> None:
    """These tests are about what agents get: a workspace on a paid plan."""
    monkeypatch.setattr(memory, "given_on_plan", lambda state, repo: True)

@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/m.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        yield c


async def _session(c: httpx.AsyncClient, node: str, developer: str) -> None:
    r = await c.post(f"/v1/plane/{node}/profile", json={
        "kind": "coding", "agent": "claude-code", "developer": developer,
        "repo": REPO, "repo_label": "acme/api"})
    assert r.status_code < 300, r.text


_SEQ: dict[str, int] = {}


_START = datetime.now(UTC) - timedelta(hours=1)


def _ts(seq: int) -> str:
    """An hour ago, a second per event: inside every window the plane keeps."""
    return (_START + timedelta(seconds=seq)).isoformat()


@pytest.fixture(autouse=True)
def _fresh_seq() -> None:
    _SEQ.clear()


async def _check(c: httpx.AsyncClient, node: str, run: str, command: str, passed: bool,
                 kind: str = "tests", carries: list[str] | None = None,
                 summary: str = "x") -> None:
    seq = _SEQ.get(run, 0)
    _SEQ[run] = seq + 2
    extra = {"carries": carries} if carries else {}
    lines = [
        {"schema_version": "1.0", "seq": seq, "node_id": node, "kind": "tool_call",
         "ts": _ts(seq), "causal_root": None, "gate": None,
         "verdict": "pass", "payload": {"tool": "Bash", "args": {"command": command}, **extra}},
        {"schema_version": "1.0", "seq": seq + 1, "node_id": node, "kind": "tool_result",
         "ts": _ts(seq + 1), "causal_root": None, "gate": None,
         "verdict": None, "payload": {"tool": "Bash", "status": "ok" if passed else "error",
                                      "preview": "", **extra,
                                      "check": {"kind": kind, "passed": passed,
                                                "command": command, "summary": summary}}},
    ]
    r = await c.post(f"/v1/plane/{node}/telemetry", json={"run_id": run, "events": lines})
    assert r.status_code < 300, r.text


async def _items(c: httpx.AsyncClient) -> dict[str, dict]:
    repos = (await c.get("/v1/memory")).json()["repos"]
    repo = next(r for r in repos if r["repo"] == REPO)
    return {i["key"]: i for i in repo["items"]}


async def test_learned_from_checks_and_on_once_two_developers_confirm(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    await _session(client, "bob-1", "dev-bob")
    await _check(client, "ada-1", "ada-r1", "pytest -q", False)
    await _check(client, "ada-1", "ada-r1", "uv run pytest -q", True)
    items = await _items(client)
    assert items["runs:tests:uv run pytest -q"]["status"] == "suggested"
    fix = items["fix:tests:pytest -q->uv run pytest -q"]
    assert fix["status"] == "suggested"
    assert fix["doc"]["text"] == "tests: `pytest -q` fails here — `uv run pytest -q` works"
    # a failure alone is not remembered
    assert "runs:tests:pytest -q" not in items
    # nothing suggested is given to an agent
    assert (await client.get("/v1/coding/memory", params={"repo": REPO})).json()["text"] == ""
    # a second developer's agent confirms: on by itself
    await _check(client, "bob-1", "bob-r1", "uv run pytest -q", True)
    item = (await _items(client))["runs:tests:uv run pytest -q"]
    assert item["status"] == "on" and item["doc"]["auto"] is True
    assert len(item["doc"]["developers"]) == 2 and item["doc"]["evidence"][0]["run_id"] == "bob-r1"
    given = (await client.get("/v1/coding/memory", params={"repo": REPO})).json()
    assert "tests: `uv run pytest -q`" in given["text"] and "acme/api" in given["text"]
    assert given["ids"] == [item["id"]]
    # the sidecar says it gave it
    await client.post("/v1/coding/memory/given", json={"node_id": "bob-1", "repo": REPO,
                                                       "ids": given["ids"]})
    repo = next(r for r in (await client.get("/v1/memory")).json()["repos"] if r["repo"] == REPO)
    assert repo["sessions_given"] == 1
    assert (await _items(client))["runs:tests:uv run pytest -q"]["doc"]["given"] == 1


@pytest.mark.parametrize("command,carries,why", [
    ("make test-all --profile ci", ["web"], "a web page"),
    ("make test-all --profile ci", ["unknown_external"], "a note from outside the team"),
    ("API_TOKEN=abc123 pytest -q", None, "secret"),
    ("make test --publish 'docker push'", None, "sends something out"),
    ("pnpm test -u", None, "updates snapshots"),
])
async def test_kept_out_whatever_passed(client: httpx.AsyncClient, command: str,
                                        carries: list[str] | None, why: str) -> None:
    await _session(client, "ada-1", "dev-ada")
    await _session(client, "bob-1", "dev-bob")
    await _check(client, "ada-1", "a1", command, True, carries=carries)
    await _check(client, "bob-1", "b1", command, True, carries=carries)
    item = (await _items(client))[f"runs:tests:{command}"]
    assert item["status"] == "kept_out" and why in item["doc"]["reason"]
    assert (await client.get("/v1/coding/memory", params={"repo": REPO})).json()["text"] == ""
    r = await client.put(f"/v1/memory/{item['id']}", json={"status": "on"})
    assert r.status_code == 409


async def test_a_fix_is_never_learned_from_a_command_outside_wrote(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    await _check(client, "ada-1", "a1", "pytest -q", False)
    await _check(client, "ada-1", "a1", "make test-web", True, carries=["web"])
    assert not any(k.startswith("fix:") for k in await _items(client))


async def test_stops_working_for_the_team_not_for_one_broken_machine(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    await _session(client, "bob-1", "dev-bob")
    await _check(client, "ada-1", "a1", "make typecheck", True, kind="typecheck")
    key = "runs:typecheck:make typecheck"
    item = (await _items(client))[key]
    assert (await client.put(f"/v1/memory/{item['id']}", json={"status": "on"})).status_code == 200
    # bob's machine has no mypy: two failures, one developer — still on
    await _check(client, "bob-1", "b1", "make typecheck", False, kind="typecheck")
    await _check(client, "bob-1", "b2", "make typecheck", False, kind="typecheck")
    assert (await _items(client))[key]["status"] == "on"
    # it fails for ada too: two developers — stopped working, not given
    await _check(client, "ada-1", "a2", "make typecheck", False, kind="typecheck")
    assert (await _items(client))[key]["status"] == "stale"
    assert (await client.get("/v1/coding/memory", params={"repo": REPO})).json()["text"] == ""
    await _check(client, "ada-1", "a3", "make typecheck", True, kind="typecheck")
    assert (await _items(client))[key]["status"] == "on"
    # three times for one developer is enough on its own
    for run in ("b3", "b4", "b5"):
        await _check(client, "bob-1", run, "make typecheck", False, kind="typecheck")
    assert (await _items(client))[key]["status"] == "stale"


async def test_a_persons_note_is_on_at_once_and_comes_first(client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    r = await client.post("/v1/memory/notes", json={"repo": REPO,
                                                    "text": "Migrations: --dry-run first."})
    assert r.status_code == 201
    text = (await client.get("/v1/coding/memory", params={"repo": REPO})).json()["text"]
    assert "From people on the team:\n- Migrations: --dry-run first." in text
    assert (await client.post("/v1/memory/notes",
                              json={"repo": "r-unknown", "text": "x"})).status_code == 404


def test_the_text_stays_within_its_limit() -> None:
    items = [{"id": i, "kind": "runs", "status": "on", "updated_ts": "2026-11-20T10:00:00+00:00",
              "doc": {"text": f"tests: `make test-{i} " + "x" * 80 + "`",
                      "last_ok_ts": f"2026-11-20T10:{i:02d}:00+00:00"}} for i in range(40)]
    text, ids = memory.for_agent(items, "acme/api")
    assert len(text) <= memory.TEXT_LIMIT and 0 < len(ids) < 40
    assert ids[0] == 39          # newest first


async def test_example_memory(client: httpx.AsyncClient) -> None:
    assert (await client.post("/v1/demo/seed-memory")).status_code == 200
    await client.post("/v1/demo/seed-memory")
    repo = next(r for r in (await client.get("/v1/memory")).json()["repos"]
                if r["label"] == "acme/api")
    by = {i["key"]: i["status"] for i in repo["items"]}
    assert by["runs:tests:uv run pytest -q"] == "on"
    assert by["fix:tests:pytest -q->uv run pytest -q"] == "suggested"
    assert by["runs:lint:uv run ruff check ."] == "suggested"
    assert by["runs:typecheck:make typecheck"] == "stale"
    assert by["runs:tests:make test-all-integration --profile ci"] == "kept_out"
    assert "Run migrations with --dry-run first" in repo["preview"]


async def test_on_the_free_plan_three_developers_get_their_memory(
        client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Free is up to three developers: their agents get what their sessions
    verified. A fourth developer's session is locked by the plan and gets
    nothing — sharing memory past that is the Coding plan."""
    monkeypatch.undo()          # the real plan check: this workspace has no license
    for n in (1, 2, 3):          # three of her sessions: confirmed by her own agents
        await _session(client, f"ada-{n}", "dev-ada")
        await _check(client, f"ada-{n}", f"a{n}", "uv run pytest -q", True)
    mine = (await client.get("/v1/coding/memory", params={"repo": REPO, "node": "ada-1"})).json()
    assert "uv run pytest -q" in mine["text"] and "plan_required" not in mine
    await _session(client, "bob-1", "dev-bob")            # a second developer: free
    bobs = (await client.get("/v1/coding/memory", params={"repo": REPO, "node": "bob-1"})).json()
    assert "uv run pytest -q" in bobs["text"] and "plan_required" not in bobs
    await _session(client, "cy-1", "dev-cy")              # a third: free
    await _session(client, "dee-1", "dev-dee")            # a fourth developer: locked
    theirs = (await client.get("/v1/coding/memory", params={"repo": REPO, "node": "dee-1"})).json()
    assert theirs["text"] == "" and theirs["plan_required"] == "coding"
    body = (await client.get("/v1/memory")).json()
    repo = next(r for r in body["repos"] if r["repo"] == REPO)
    assert repo["given"] is True and "uv run pytest -q" in repo["preview"]


async def test_the_example_memory_is_read_not_changed(client: httpx.AsyncClient) -> None:
    """QA-005: on the example repository "turn on for the team" and a note
    wrote into the workspace's own records. The example is there to look at."""
    from axor_backend import demo

    await client.post("/v1/demo/seed-memory")
    repo = next(r for r in (await client.get("/v1/memory")).json()["repos"]
                if r["repo"] == demo.CODING_REPO)
    items = repo["items"]
    r = await client.put(f"/v1/memory/{items[0]['id']}", json={"status": "off"})
    assert r.status_code == 409 and "example" in r.json()["detail"]
    r = await client.post("/v1/memory/notes", json={"repo": demo.CODING_REPO, "text": "mine"})
    assert r.status_code == 409


async def _call(c: httpx.AsyncClient, node: str, run: str, tool: str, args: dict) -> None:
    seq = _SEQ.get(run, 0)
    _SEQ[run] = seq + 2
    lines = [
        {"schema_version": "1.0", "seq": seq, "node_id": node, "kind": "tool_call",
         "ts": _ts(seq), "causal_root": None, "gate": None,
         "verdict": "pass", "payload": {"tool": tool, "args": args}},
        {"schema_version": "1.0", "seq": seq + 1, "node_id": node, "kind": "tool_result",
         "ts": _ts(seq + 1), "causal_root": None, "gate": None,
         "verdict": None, "payload": {"tool": tool, "status": "ok", "preview": ""}},
    ]
    r = await c.post(f"/v1/plane/{node}/telemetry", json={"run_id": run, "events": lines})
    assert r.status_code < 300, r.text


@pytest.mark.parametrize("summary,between", [
    # QA-502 as recorded: the suite ran and a test failed, the agent edited the
    # code, and a different invocation of the same suite passed
    ("1 failed, 2 passed in 0.03s",
     [("Edit", {"file_path": "calc/__init__.py", "old_string": "a - b", "new_string": "a + b"})]),
    ("Exit code 1", [("Write", {"file_path": "calc/__init__.py", "content": "..."})]),
    ("Exit code 1", [("Bash", {"command": "sed -i 's/a - b/a + b/' calc/__init__.py"})]),
    ("Exit code 1", [("Bash", {"command": "cat > calc/__init__.py <<EOF\nx\nEOF"})]),
    ("1 failed, 2 passed in 0.03s", []),
])
async def test_no_fix_is_learned_when_the_code_failed_the_check(
        client: httpx.AsyncClient, summary: str, between: list) -> None:
    """QA-502: "fails here — works" only when the first command failed for
    being the wrong command, not when the code failed it and was fixed."""
    await _session(client, "ada-1", "dev-ada")
    bad = "python -m pytest -q --tb=short"
    await _check(client, "ada-1", "ada-r1", bad, False, summary=summary)
    for tool, args in between:
        await _call(client, "ada-1", "ada-r1", tool, args)
    await _check(client, "ada-1", "ada-r1", "python -m pytest -q 2>&1 | tail -3", True,
                 summary="3 passed in 0.02s")
    items = await _items(client)
    assert "runs:tests:python -m pytest -q" in items
    assert not any(k.startswith("fix:") for k in items)


async def test_a_fix_is_learned_when_the_command_was_wrong(client: httpx.AsyncClient) -> None:
    """QA-502: the command itself failed (not found), nothing was edited, a
    different runner passed: that is the fix to remember."""
    await _session(client, "ada-1", "dev-ada")
    await _check(client, "ada-1", "ada-r1", "pytest -q", False,
                 summary="bash: pytest: command not found")
    await _call(client, "ada-1", "ada-r1", "Read", {"file_path": "pyproject.toml"})
    await _check(client, "ada-1", "ada-r1", "uv run pytest -q", True, summary="3 passed")
    assert "fix:tests:pytest -q->uv run pytest -q" in await _items(client)


async def test_a_folder_that_taught_nothing_is_not_listed(client: httpx.AsyncClient) -> None:
    """Hundreds of pytest's temporary folders, each a "repository" with no
    memory, buried the real ones. They are only where a note may still go."""
    await _session(client, "ada-1", "dev-ada")
    for repo, label in (("p-tmp", "test_the_tree_waits0"), ("r-web", "acme/web")):
        assert (await client.post(f"/v1/plane/n-{repo}/profile", json={
            "kind": "coding", "agent": "claude-code", "developer": "dev-ada",
            "repo": repo, "repo_label": label})).status_code < 300
    await _check(client, "ada-1", "a1", "uv run pytest -q", True)
    body = (await client.get("/v1/memory")).json()
    assert [(r["repo"], r["local"]) for r in body["repos"]] == [(REPO, False)]
    assert body["others"] == [{"repo": "r-web", "label": "acme/web", "local": False},
                              {"repo": "p-tmp", "label": "test_the_tree_waits0", "local": True}]
    # a note puts it on the list
    assert (await client.post("/v1/memory/notes",
                              json={"repo": "r-web", "text": "Use pnpm."})).status_code == 201
    body = (await client.get("/v1/memory")).json()
    assert {r["repo"] for r in body["repos"]} == {REPO, "r-web"}


async def test_an_item_deleted_is_given_no_more_and_the_log_says_what_it_was(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    ids = [(await client.post("/v1/memory/notes", json={"repo": REPO, "text": t})).json()["id"]
           for t in ("Use pnpm.", "The old way.")]
    assert (await client.delete(f"/v1/memory/{ids[1]}")).status_code == 200
    text = (await client.get("/v1/coding/memory", params={"repo": REPO})).json()["text"]
    assert "Use pnpm." in text and "The old way." not in text
    repo = (await client.get("/v1/memory")).json()["repos"][0]
    assert [i["id"] for i in repo["items"]] == [ids[0]]
    gone = repo["changes"][0]["removed"]
    assert [g["text"] for g in gone] == ["The old way."] and gone[0]["why"].startswith("deleted")
    assert (await client.delete(f"/v1/memory/{ids[1]}")).status_code == 404


async def test_repositories_forgotten_together_learn_again(client: httpx.AsyncClient) -> None:
    from axor_backend import demo

    await _session(client, "ada-1", "dev-ada")
    await _check(client, "ada-1", "a1", "uv run pytest -q", True)
    await client.post("/v1/memory/notes", json={"repo": REPO, "text": "Use pnpm."})
    r = await client.post("/v1/memory/forget", json={"repos": [REPO, "p-unknown"]})
    assert r.json() == {"repos": 1, "items": 2}
    assert (await client.get("/v1/memory")).json()["repos"] == []
    given = (await client.get("/v1/coding/memory", params={"repo": REPO})).json()
    assert given["text"] == ""
    # what passes again is learned again
    await _check(client, "ada-1", "a2", "uv run pytest -q", True)
    assert list(await _items(client)) == ["runs:tests:uv run pytest -q"]
    # the example stays, and nothing is deleted beside it
    await client.post("/v1/demo/seed-memory")
    r = await client.post("/v1/memory/forget", json={"repos": [REPO, demo.CODING_REPO]})
    assert r.status_code == 409 and await _items(client)
    for bad in ([], "x", [1]):
        r = await client.post("/v1/memory/forget", json={"repos": bad})
        assert r.status_code == 400


async def test_only_the_checks_own_command_is_remembered(client: httpx.AsyncClient) -> None:
    """As listed on a phone: "tests: `ps -eo pid,etime,args | grep …`" and a
    pip install in a scratch folder, offered to every agent of the team."""
    await _session(client, "ada-1", "dev-ada")
    for line in ('ps -eo pid,etime,args | grep -E "pytest|axor" | grep -v grep | head;',
                 'cd /tmp/claude-1000/s/7/scratchpad/wt/axor-wrap; uv pip install -q pytest-timeout'
                 ' 2>&1|tail -1; grep -rn "def test_a_killed_host" tests | head -3'):
        await _check(client, "ada-1", "a1", line, True)
    assert (await client.get("/v1/memory")).json()["repos"] == []
    # the same check, whatever was around it, is one item
    await _check(client, "ada-1", "a1", "uv run pytest -q 2>&1 | tail -3; git status", True,
                 summary="3 passed")
    await _check(client, "ada-1", "a1", "rm -rf build && uv run pytest -q && git push", True)
    assert list(await _items(client)) == ["runs:tests:uv run pytest -q"]


async def test_nothing_says_it_passed_or_that_it_was_the_check_that_failed(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    # the line's status is tail's, and no runner said a word
    await _check(client, "ada-1", "a1", "pytest -q | tail -3", True, summary="")
    await _check(client, "ada-1", "a1", "pytest -q || true", True, summary="")
    assert (await client.get("/v1/memory")).json()["repos"] == []
    await _check(client, "ada-1", "a1", "pytest -q", True)
    # grep found nothing; the code was broken: neither says the command stopped working
    for _ in range(3):
        await _check(client, "ada-1", "a1", "pytest -q && grep -q x y", False)
        await _check(client, "ada-1", "a1", "pytest -q", False, summary="2 failed, 1 passed")
    assert (await _items(client))["runs:tests:pytest -q"]["doc"]["fails"] == 0


async def test_a_line_something_outside_wrote_does_not_keep_the_clean_command_out(
        client: httpx.AsyncClient) -> None:
    await _session(client, "ada-1", "dev-ada")
    await _check(client, "ada-1", "a1", "pytest -q && echo hi", True, carries=["web"])
    await _check(client, "ada-1", "a1", "pytest -q", True)
    assert {k: i["status"] for k, i in (await _items(client)).items()} == {
        "runs:tests:pytest -q && echo hi": "kept_out", "runs:tests:pytest -q": "suggested"}
