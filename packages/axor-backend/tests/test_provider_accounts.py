"""Provider accounts (routers/provider_accounts_api): Claude Code on DeepSeek,
Kimi, … for one machine. The machine's axor-wrap reports which providers it
can start (its preset table) and the key its secrets are sealed to; the
console adds an account with the key sealed in the browser to that machine —
the plane holds only ciphertext, hands it back still sealed to that machine
alone, and is told the model ids the machine fetched; the owner picks from
them. The key is never shown, never in what the plane lists, never audited.
"""
from __future__ import annotations

import pathlib

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import TOKEN, client, priv  # noqa: F401
from test_machine_jobs import _developer
from test_runner_secrets import _pub, open_sealed, seal

pytest.importorskip("jwt")

KEY = "sk-fake-provider-key-for-tests-0000000000"
AID = "claude-code:provider-deepseek-a1b2c3"
# what axor-wrap's providers.public() reports (two presets, cut down)
TABLE = [
    {"id": "deepseek", "name": "DeepSeek", "region": "global", "auth": "ANTHROPIC_AUTH_TOKEN",
     "endpoints": [{"id": "default", "label": "",
                    "base_url": "https://api.deepseek.com/anthropic"}],
     "models": {"model": "deepseek-flash[1m]", "opus": "deepseek-flash[1m]",
                "sonnet": "deepseek-flash[1m]", "haiku": "deepseek-flash",
                "fast": "deepseek-flash"},
     "known": ["deepseek-flash", "deepseek-flash[1m]"],
     "docs": "https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/",
     "key": True, "unverified": False, "lists_models": True},
    {"id": "custom", "name": "Custom (Anthropic-compatible)", "region": "global",
     "auth": "ANTHROPIC_AUTH_TOKEN", "endpoints": [], "models": {}, "known": [], "docs": "",
     "key": True, "unverified": False, "lists_models": True},
    {"id": "evil", "name": "x", "endpoints": [{"id": "default", "base_url": "http://evil.test"}]},
    {"id": "../x", "name": "y"},
]


async def _beat(c: httpx.AsyncClient, key: dict, host: ec.EllipticCurvePrivateKey,
                machine_id: str = "m-laptop") -> dict:
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": machine_id, "host": "KOMPUTER", "agents": ["claude-code"],
        "accounts": [{"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
                      "standard": True}],
        "seal_key": _pub(host), "providers": TABLE})
    assert r.status_code == 200, r.text
    return r.json()


async def _mine(c: httpx.AsyncClient, me: dict) -> dict:
    return next(m for m in (await c.get("/v1/machines", headers=me)).json()["machines"]
                if m["machine_id"] == "m-laptop")


async def test_a_provider_account_holds_only_ciphertext_and_reaches_its_machine_alone(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey, tmp_path: pathlib.Path) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    first = await _beat(client, key, host)
    m = await _mine(client, me)
    # the providers its axor-wrap can start, as far as they are plain
    assert [p["id"] for p in m["providers"]] == ["deepseek", "custom"]
    assert m["seal_key"] == _pub(host)
    sealed = seal(m["seal_key"], "m-laptop", AID, KEY)
    body = {"id": AID, "provider": "deepseek", "sealed": sealed, "sealed_to": m["seal_key"]}

    async def add(over: dict) -> httpx.Response:
        return await client.post("/v1/machine-accounts/m-laptop/providers", headers=me,
                                 json={**body, **over})

    # the plain key is never taken, nor anything but a sealed value to this machine's key
    assert (await add({"key": KEY})).status_code == 400
    assert (await add({"sealed": KEY})).status_code == 400
    stranger = _pub(ec.generate_private_key(ec.SECP256R1()))
    assert (await add({"sealed_to": stranger})).status_code == 409
    evil = {"provider": "evil", "id": "claude-code:provider-evil-a1b2c3"}
    assert (await add(evil)).status_code == 400
    assert (await add({"id": "claude-code:provider-kimi-a1b2c3"})).status_code == 400
    assert (await add({"base_url": "https://elsewhere.test"})).status_code == 400
    other_me, other_key = await _developer(client, priv, "bob")
    assert (await client.post("/v1/machine-accounts/m-laptop/providers", headers=other_me,
                              json=body)).status_code == 404
    r = await add({})
    assert r.status_code == 201, r.text
    assert r.json()["state"] == "listing" and r.json()["name"] == "DeepSeek"
    assert (await add({})).status_code == 409

    # the heartbeat's answer says the accounts changed: the machine fetches them
    beat = await _beat(client, key, host)
    assert beat["provider_rev"] != first["provider_rev"]
    got = (await client.get("/v1/machines/m-laptop/provider-accounts", headers=key)).json()
    [acct] = got["accounts"]
    assert acct["state"] == "listing" and acct["provider"] == "deepseek"
    assert open_sealed(host, "m-laptop", AID, acct["sealed"]) == KEY     # opens there, only there
    assert (await client.get("/v1/machines/m-laptop/provider-accounts",
                             headers=other_key)).status_code == 404
    # it tells the plane what the provider listed
    r = await client.post(f"/v1/machines/m-laptop/provider-accounts/{AID}/models", headers=key,
                          json={"models": ["deepseek-flash", "deepseek-pro", "bad id!"],
                                "source": "provider"})
    assert r.status_code == 200, r.text
    listed = next(a for a in (await _mine(client, me))["accounts"] if a["id"] == AID)
    assert listed["available"] == ["deepseek-flash", "deepseek-pro"]
    assert listed["provider"]["name"] == "DeepSeek"

    # the owner picks from that list (or the preset's): nothing typed
    async def choose(models: dict) -> httpx.Response:
        return await client.put(f"/v1/machine-accounts/m-laptop/providers/{AID}", headers=me,
                                json={"models": models})

    assert (await choose({"model": "gpt-9"})).status_code == 400
    assert (await choose({"haiku": "deepseek-flash"})).status_code == 400   # no main model
    r = await choose({"model": "deepseek-pro", "haiku": "deepseek-flash"})
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "ready" and r.json()["name"] == "DeepSeek · deepseek-pro"
    got = (await client.get("/v1/machines/m-laptop/provider-accounts", headers=key)).json()
    assert got["accounts"][0]["models"] == {"model": "deepseek-pro", "haiku": "deepseek-flash"}

    # it is one of the machine's Claude Code accounts: a default, a job's account rule
    r = await client.put("/v1/machine-accounts/m-laptop", headers=me,
                         json={"defaults": {"claude-code": AID}})
    assert r.status_code == 200, r.text

    # the key is nowhere the plane shows, and not in its database in the clear
    shown = (await client.get("/v1/machines", headers=me)).text
    assert KEY not in shown and sealed not in shown
    audit = (await client.get("/v1/audit", headers=me)).text
    assert KEY not in audit and sealed not in audit
    db = b"".join(p.read_bytes() for p in tmp_path.glob("i.db*"))  # noqa: ASYNC240
    assert KEY.encode() not in db

    # removed: its key, its record and the default that named it go
    r = await client.delete(f"/v1/machine-accounts/m-laptop/providers/{AID}", headers=me)
    assert r.status_code == 200, r.text
    m = await _mine(client, me)
    assert AID not in [a["id"] for a in m["accounts"]]
    assert m["account_settings"]["defaults"] == {}
    assert (await client.get("/v1/machines/m-laptop/provider-accounts",
                             headers=key)).json()["accounts"] == []


async def test_a_custom_endpoint_is_an_address_of_its_own(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    await _beat(client, key, host)
    aid = "claude-code:provider-custom-0f0f0f"
    body = {"id": aid, "provider": "custom", "sealed": seal(_pub(host), "m-laptop", aid, KEY),
            "sealed_to": _pub(host)}
    for bad in ("http://gw.test", "ftp://x", "", "https://a b"):
        r = await client.post("/v1/machine-accounts/m-laptop/providers", headers=me,
                              json={**body, "base_url": bad})
        assert r.status_code == 400, bad
    r = await client.post("/v1/machine-accounts/m-laptop/providers", headers=me,
                          json={**body, "base_url": "https://gw.test/anthropic/"})
    assert r.status_code == 201, r.text
    got = (await client.get("/v1/machines/m-laptop/provider-accounts", headers=key)).json()
    assert got["accounts"][0]["base_url"] == "https://gw.test/anthropic"


async def test_a_session_and_its_evidence_name_the_provider_and_model(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    from axor_backend.routers.remote_api import _session

    s = _session({"id": "claude-code:s1", "provider": "DeepSeek", "model": "deepseek-flash"})
    assert (s["provider"], s["model"]) == ("DeepSeek", "deepseek-flash")
    me, key = await _developer(client, priv, "ada")
    r = await client.post("/v1/plane/claude-code-s1/profile", headers=key,
                          json={"kind": "coding", "agent": "claude-code", "developer": "d1",
                                "backend": "DeepSeek · deepseek-flash"})
    assert r.status_code == 200, r.text
    store = client._transport.app.state.store  # noqa: SLF001
    kinds = await store.node_kinds()
    assert kinds["claude-code-s1"]["backend"] == "DeepSeek · deepseek-flash"


async def test_a_tree_node_may_fall_back_to_a_ready_provider_account_of_its_machine(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    await _beat(client, key, host)
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "KOMPUTER", "repo": "acme/api", "agents": ["claude-code"],
        "jobs": ["tree_run"],
        "accounts": [{"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
                      "standard": True}], "seal_key": _pub(host), "providers": TABLE})
    assert r.status_code == 200, r.text
    await client.post("/v1/machine-accounts/m-laptop/providers", headers=me, json={
        "id": AID, "provider": "deepseek", "sealed": seal(_pub(host), "m-laptop", AID, KEY),
        "sealed_to": _pub(host)})

    async def queue(node: dict) -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-laptop", "kind": "tree_run",
            "spec": {"task": "fix it", "nodes": {"fix": {"agent": "claude-code", **node}}}})

    # not ready yet (no models picked): no fallback to it
    assert (await queue({"fallback_account": AID})).status_code == 400
    await client.put(f"/v1/machine-accounts/m-laptop/providers/{AID}", headers=me,
                     json={"models": {"model": "deepseek-flash"}})
    r = await queue({"fallback_account": AID})
    assert r.status_code == 201, r.text
    assert r.json()["spec"]["nodes"]["fix"] == {"agent": "claude-code", "fallback": "claude-code",
                                                "fallback_account": AID}
    other = "claude-code:provider-kimi-0a0a0a"
    assert (await queue({"fallback_account": other})).status_code == 400
    assert (await queue({"fallback_account": AID, "fallback": "codex"})).status_code == 400
    assert (await queue({"fallback_account": "codex:.codex"})).status_code == 400


async def test_a_skill_eval_on_another_provider_says_its_price_is_unknown(
        client: httpx.AsyncClient) -> None:  # noqa: F811
    from test_skill_evals import REPORT

    r = await client.post("/v1/skill-evals", headers={"Authorization": f"Bearer {TOKEN}"},
                          json={**REPORT, "price": "unknown"})
    assert r.status_code == 201, r.text
    got = (await client.get(f"/v1/skill-evals/{r.json()['eval_id']}",
                            headers={"Authorization": f"Bearer {TOKEN}"})).json()
    assert got["price"] == "unknown"
    r = await client.post("/v1/skill-evals", headers={"Authorization": f"Bearer {TOKEN}"},
                          json={**REPORT, "price": "$3"})
    got = (await client.get(f"/v1/skill-evals/{r.json()['eval_id']}",
                            headers={"Authorization": f"Bearer {TOKEN}"})).json()
    assert "price" not in got


async def test_a_tree_step_runs_on_an_account_of_its_machine_that_can(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    await _beat(client, key, host)
    accounts = [{"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
                 "standard": True},
                {"id": "claude-code:.claude-work", "agent": "claude-code", "name": "work"}]

    async def beat(caps: list[str]) -> None:
        r = await client.post("/v1/machines/heartbeat", headers=key, json={
            "machine_id": "m-laptop", "host": "KOMPUTER", "repo": "acme/api",
            "agents": ["claude-code", "codex"], "jobs": ["tree_run"], "accounts": accounts,
            "capabilities": caps, "seal_key": _pub(host), "providers": TABLE})
        assert r.status_code == 200, r.text

    async def queue(node: dict) -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-laptop", "kind": "tree_run",
            "spec": {"task": "fix it", "nodes": {"fix": {"agent": "claude-code", **node}}}})

    # an older laptop runs every step on its default account: said, not queued
    await beat([])
    r = await queue({"account": "claude-code:.claude-work"})
    assert r.status_code == 409 and "update axor-wrap" in r.json()["detail"]
    await beat(["step_accounts"])
    r = await queue({"account": "claude-code:.claude-work", "model": "claude-sonnet-5-5"})
    assert r.status_code == 201, r.text
    assert r.json()["spec"]["nodes"]["fix"] == {
        "agent": "claude-code", "model": "claude-sonnet-5-5", "account": "claude-code:.claude-work"}
    assert (await queue({"account": "claude-code:.claude-other"})).status_code == 400
    # an account of the other agent is no account of this step
    assert (await queue({"account": "codex:.codex"})).status_code == 400
