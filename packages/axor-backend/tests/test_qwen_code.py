"""Qwen Code, the third coding agent beside Claude Code and Codex.

A laptop reports it on PATH and its accounts (its own ~/.qwen and other Qwen
Code homes); the phone starts it, a tree node runs it, and a provider account
whose endpoint also speaks OpenAI's API (Qwen on Model Studio) starts it with
the same key. axor-eval does not run it: skill evals and health checks refuse
it in words. Mixing it with another family is the paid plan, as any mix is.
"""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_free_plan import _session, app_client  # noqa: F401
from test_identity_auth import client, priv  # noqa: F401
from test_machine_jobs import SPEC, _developer
from test_provider_accounts import TABLE
from test_runner_secrets import _pub, seal

pytest.importorskip("jwt")

KEY = "sk-fake-provider-key-for-tests-0000000000"
QWEN = {"id": "qwen", "name": "Qwen", "region": "global", "auth": "ANTHROPIC_AUTH_TOKEN",
        "endpoints": [
            {"id": "default", "label": "Pay-as-you-go",
             "base_url": "https://dashscope-intl.aliyuncs.com/apps/anthropic",
             "openai_base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"},
            {"id": "evil", "label": "x", "base_url": "https://x.test/anthropic",
             "openai_base_url": "http://evil.test/v1"}],
        "models": {"model": "qwen3.7-max"}, "known": ["qwen3.7-max"], "docs": "",
        "key": True, "unverified": False, "lists_models": False}


async def _laptop(c: httpx.AsyncClient, key: dict, host: ec.EllipticCurvePrivateKey) -> None:
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "laptop", "repo": "acme/api",
        "agents": ["claude-code", "qwen-code"],
        "jobs": ["skill_eval", "tree_run", "setup_health", "skill_try"],
        "accounts": [{"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
                      "standard": True},
                     {"id": "qwen-code:.qwen", "agent": "qwen-code", "name": "personal",
                      "standard": True}],
        "seal_key": _pub(host), "providers": [*TABLE, QWEN]})
    assert r.status_code == 200, r.text


async def _mine(c: httpx.AsyncClient, me: dict) -> dict:
    return (await c.get("/v1/machines", headers=me)).json()["machines"][0]


async def _add(c: httpx.AsyncClient, me: dict, host: ec.EllipticCurvePrivateKey, aid: str,
               provider: str, endpoint: str = "") -> dict:
    r = await c.post("/v1/machine-accounts/m-laptop/providers", headers=me, json={
        "id": aid, "provider": provider, **({"endpoint": endpoint} if endpoint else {}),
        "sealed": seal(_pub(host), "m-laptop", aid, KEY), "sealed_to": _pub(host)})
    assert r.status_code == 201, r.text
    return r.json()


async def test_a_laptop_reports_qwen_code_and_its_accounts(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key, ec.generate_private_key(ec.SECP256R1()))
    m = await _mine(client, me)
    assert m["agents"] == ["claude-code", "qwen-code"]
    assert "qwen-code:.qwen" in [a["id"] for a in m["accounts"]]
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me,
                         json={"defaults": {"qwen-code": "qwen-code:.qwen"}})
    assert r.status_code == 200, r.text
    # a Claude Code account is no Qwen Code default
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me,
                         json={"defaults": {"qwen-code": "claude-code:.claude"}})
    assert r.status_code == 400


async def test_a_qwen_provider_account_starts_qwen_code_too(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    await _laptop(client, key, host)
    m = await _mine(client, me)
    qwen = next(p for p in m["providers"] if p["id"] == "qwen")
    # an OpenAI-compatible address is kept as plainly as the base URL is
    assert [e.get("openai_base_url") for e in qwen["endpoints"]] == \
        ["https://dashscope-intl.aliyuncs.com/compatible-mode/v1", None]
    q = await _add(client, me, host, "claude-code:provider-qwen-a1b2c3", "qwen")
    d = await _add(client, me, host, "claude-code:provider-deepseek-a1b2c3", "deepseek")
    e = await _add(client, me, host, "claude-code:provider-qwen-0f0f0f", "qwen", "evil")
    assert q["agent"] == "claude-code" and q["agents"] == ["claude-code", "qwen-code"]
    assert d["agents"] == ["claude-code"] and e["agents"] == ["claude-code"]
    listed = {a["id"]: a for a in (await _mine(client, me))["accounts"]}
    assert listed[q["id"]]["agents"] == ["claude-code", "qwen-code"]
    # it may be Qwen Code's default; DeepSeek's (Anthropic API only) may not
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me,
                         json={"defaults": {"qwen-code": q["id"], "claude-code": q["id"]}})
    assert r.status_code == 200, r.text
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me,
                         json={"defaults": {"qwen-code": d["id"]}})
    assert r.status_code == 400


async def test_qwen_code_runs_trees_and_dry_runs_but_not_axor_eval(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key, ec.generate_private_key(ec.SECP256R1()))

    async def queue(kind: str, spec: dict) -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me,
                                 json={"machine_id": "m-laptop", "kind": kind, "spec": spec})

    tree = {"task": "Add a test", "nodes": {
        "plan": {"agent": "qwen-code", "model": "qwen3-coder-plus", "out": "plan",
                 "fallback": "claude-code"},
        "impl": {"agent": "claude-code", "fallback": "qwen-code"}}}
    r = await queue("tree_run", tree)
    assert r.status_code == 201, r.text
    assert r.json()["spec"]["nodes"]["plan"]["agent"] == "qwen-code"
    r = await queue("skill_eval", {**SPEC, "agent": "qwen-code"})
    assert r.status_code == 400 and "claude-code, codex" in r.json()["detail"]
    r = await queue("setup_health", {"agent": "qwen-code"})
    assert r.status_code == 400 and "claude-code, codex" in r.json()["detail"]


async def test_the_phone_starts_qwen_code_and_sees_its_session(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key, ec.generate_private_key(ec.SECP256R1()))
    session = {"id": "qwen-code:s1", "agent": "qwen-code", "session_id": "s1",
               "cwd": "/home/ada/api", "title": "api", "status": "permission",
               "last_tool": "run_shell_command", "terminal": "wezterm", "controllable": True,
               "account": "qwen-code:.qwen", "updated": "2026-12-06T10:00:00Z"}
    r = await client.post("/v1/remote/hosts/m-laptop/up", headers=key,
                          json={"frames": [{"type": "sessions", "sessions": [session]}]})
    assert r.status_code == 200, r.text
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    (seen,) = host["sessions"]
    assert seen["agent"] == "qwen-code" and seen["account"] == "qwen-code:.qwen"
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json={
        "type": "spawn", "agent": "qwen-code", "cwd": "/home/ada/api", "prompt": "add a test",
        "account": "qwen-code:.qwen"})
    assert r.status_code == 202, r.text


async def test_qwen_code_is_an_agent_family_of_its_own(app_client) -> None:  # noqa: ANN001, F811
    _, c = app_client
    await _session(c, "claude-code-first", "claude-code", "dev-ada")
    await _session(c, "qwen-code-later", "qwen-code", "dev-ada")
    ent = (await c.get("/v1/license/entitlements")).json()
    assert ent["locked"] == {"qwen-code-later": ["agent_family"]}
    r = await c.put("/v1/license/agent-family", json={"agent": "qwen-code"})
    assert r.status_code == 200, r.text
    ent = (await c.get("/v1/license/entitlements")).json()
    assert ent["locked"] == {"claude-code-first": ["agent_family"]}
