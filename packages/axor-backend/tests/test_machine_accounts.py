"""A laptop's agent accounts: its heartbeat says them, its owner names them,
picks the default and gives folders to the others; a session says its own."""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import client, priv  # noqa: F401
from test_machine_jobs import _developer

pytest.importorskip("jwt")

ACCOUNTS = [
    {"id": "claude-code:.claude", "agent": "claude-code", "name": "personal", "standard": True,
     "skills": ["test-first", "review"]},
    {"id": "claude-code:.claude-work", "agent": "claude-code", "name": "work",
     "standard": False, "dir": "C:\\Users\\ada\\.claude-work", "email": "ada@rogii.com",
     "skills": ["jira-triage", "../etc", "a b", 7]},
    {"id": "codex:.codex", "agent": "codex", "name": "personal", "standard": True},
    {"id": "bash:.bashrc", "agent": "bash", "name": "x"},
    {"id": "codex:a b", "agent": "codex"},
]


async def _beat(client: httpx.AsyncClient, key: dict) -> None:  # noqa: F811
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "KOMPUTER", "agents": ["claude-code", "codex"],
        "accounts": ACCOUNTS})
    assert r.status_code == 200, r.text


async def _mine(client: httpx.AsyncClient, me: dict) -> dict:  # noqa: F811
    return next(m for m in (await client.get("/v1/machines", headers=me)).json()["machines"]
                if m["machine_id"] == "m-laptop")


async def test_the_heartbeat_says_the_accounts_and_the_owner_sets_them(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _beat(client, key)
    m = await _mine(client, me)
    # plain ones only, and nothing beyond id, agent, name and its own skills
    # (plain names): no folder, no email
    assert m["accounts"] == [
        {"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
         "standard": True, "skills": ["review", "test-first"]},
        {"id": "claude-code:.claude-work", "agent": "claude-code", "name": "work",
         "standard": False, "skills": ["jira-triage"]},
        {"id": "codex:.codex", "agent": "codex", "name": "personal", "standard": True,
         "skills": []}]
    assert m["account_settings"] == {}

    settings = {"accounts": {"claude-code:.claude-work": {"name": "ROGII", "color": "#f59e0b"}},
                "defaults": {"claude-code": "claude-code:.claude"},
                "folders": [{"path": "C:\\work", "account": "claude-code:.claude-work"}]}
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me, json=settings)
    assert r.status_code == 200, r.text
    await _beat(client, key)                    # a heartbeat leaves them as they are
    assert (await _mine(client, me))["account_settings"] == settings

    async def put(body: dict) -> int:
        return (await client.put("/v1/machine-accounts/m-laptop", headers=me,
                                 json=body)).status_code

    assert await put({"accounts": {"claude-code:.claude-x": {"name": "x"}}}) == 400
    assert await put({"accounts": {"claude-code:.claude": {"color": "red"}}}) == 400
    assert await put({"defaults": {"codex": "claude-code:.claude"}}) == 400
    assert await put({"folders": [{"path": "work", "account": "claude-code:.claude-work"}]}) \
        == 400
    assert await put({"folders": [{"path": "/w/../etc", "account": "codex:.codex"}]}) == 400
    assert await put({"folders": [{"path": "/w", "account": "codex:.codex"},
                                  {"path": "/w", "account": "codex:.codex"}]}) == 400

    # someone else's machine is not theirs to name
    other, _ = await _developer(client, priv, "bob")
    assert (await client.put("/v1/machine-accounts/m-laptop", headers=other,
                             json=settings)).status_code == 404
    theirs = next(m for m in (await client.get("/v1/machines", headers=other)).json()[
        "machines"] if m["machine_id"] == "m-laptop")
    assert (theirs["accounts"], theirs["account_settings"]) == ([], {})


async def test_a_session_and_a_new_one_name_their_account(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    from test_remote_sessions import SESSION, _up

    me, key = await _developer(client, priv, "ada")
    await _beat(client, key)
    r = await _up(client, key, [{"type": "sessions", "sessions": [
        {**SESSION, "account": "claude-code:.claude-work"},
        {**SESSION, "id": "claude-code:s3", "account": "<b>x</b>"}]}])
    assert r.status_code == 200, r.text
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert [s["account"] for s in host["sessions"]] == ["claude-code:.claude-work", None]
    sent = await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json={
        "type": "spawn", "agent": "claude-code", "cwd": "C:\\work\\api",
        "account": "claude-code:.claude-work"})
    assert sent.status_code == 202, sent.text
    got = (await client.get("/v1/remote/hosts/m-laptop/inbox?after=0", headers=key)).json()
    assert got["commands"][-1]["account"] == "claude-code:.claude-work"
    bad = await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json={
        "type": "spawn", "agent": "claude-code", "cwd": "/w", "account": "$(rm -rf ~)"})
    assert bad.status_code == 400


async def test_a_job_carries_the_account_settings_that_pick_its_account(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """The laptop runs a job's agents under the account its folder has: it
    gets the defaults and folders as they are when it takes the job."""
    me, key = await _developer(client, priv, "ada")
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "KOMPUTER", "agents": ["claude-code"],
        "accounts": ACCOUNTS, "jobs": ["setup_health"],
        "repos": [{"path": "C:\\work\\wdc-lite", "label": "wdc-lite", "skills": []}]})
    assert r.status_code == 200, r.text
    queued = await client.post("/v1/machine-jobs", headers=me, json={
        "machine_id": "m-laptop", "kind": "setup_health",
        "spec": {"agent": "claude-code", "trials": 3, "repo": "C:\\work\\wdc-lite"}})
    assert queued.status_code == 201, queued.text

    async def offered() -> dict:
        (job,) = (await client.get("/v1/machines/m-laptop/jobs", headers=key)).json()["jobs"]
        return job

    assert (await offered())["account_rules"] == {"defaults": {}, "folders": []}
    settings = {"defaults": {"claude-code": "claude-code:.claude"},
                "folders": [{"path": "C:\\work", "account": "claude-code:.claude-work"}]}
    assert (await client.put("/v1/machine-accounts/m-laptop", headers=me,
                             json=settings)).status_code == 200
    job = await offered()
    assert job["account_rules"] == settings
    assert job["spec"]["repo"] == "C:\\work\\wdc-lite"
