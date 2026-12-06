"""Qwen Code under the team's providers (M2/M3).

Qwen Code's own sign-in is Qwen's (axor-wrap's preset "qwen", global), and a
provider account starts it on that provider: an admin turning Qwen, or the
account's provider or region, off stops it in the console and on the plane
as it stops Claude Code. What a Qwen Code session spent comes in OpenAI's
field names and is priced from the catalog like any other."""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_machine_jobs import _developer
from test_qwen_code import _add, _laptop, _mine

pytest.importorskip("jwt")

QID = "claude-code:provider-qwen-a1b2c3"


async def test_turning_qwen_off_stops_qwen_codes_own_sign_in_and_its_provider_account(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    await _laptop(client, key, host)
    await _add(client, me, host, QID, "qwen")
    r = await client.put(f"/v1/machine-accounts/m-laptop/providers/{QID}", headers=me,
                         json={"models": {"model": "qwen3.7-max"}})
    assert r.status_code == 200, r.text
    await client.post("/v1/remote/hosts/m-laptop/up", headers=key,
                      json={"frames": [{"type": "sessions", "sessions": []}]})

    async def spawn(agent: str, account: str | None) -> httpx.Response:
        return await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json={
            "type": "spawn", "agent": agent, "cwd": "/home/ada/api", "account": account})

    # Anthropic turned off: Qwen Code's own sign-in is not Anthropic's
    await client.put("/v1/coding/providers", headers=owner,
                     json={"off": ["anthropic"], "regions_off": []})
    assert (await spawn("qwen-code", "qwen-code:.qwen")).status_code == 202
    accounts = {a["id"]: a for a in (await _mine(client, me))["accounts"]}
    assert "refused" not in accounts["qwen-code:.qwen"]
    assert "refused" in accounts["claude-code:.claude"]

    await client.put("/v1/coding/providers", headers=owner,
                     json={"off": ["qwen"], "regions_off": []})
    words = "Qwen is turned off by your team's policy"
    accounts = {a["id"]: a for a in (await _mine(client, me))["accounts"]}
    assert accounts["qwen-code:.qwen"]["refused"] == words
    assert accounts[QID]["refused"] == words
    for account in ("qwen-code:.qwen", QID, None):
        r = await spawn("qwen-code", account)
        assert r.status_code == 403 and words in r.json()["detail"], account
    assert (await spawn("claude-code", "claude-code:.claude")).status_code == 202


async def test_a_qwen_code_sessions_usage_is_priced_from_the_catalog(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    node = "qwen-code-s1"
    r = await client.post(f"/v1/plane/{node}/profile", headers=key, json={
        "kind": "coding", "agent": "qwen-code", "developer": "d1",
        "provider": "qwen", "region": "global"})
    assert r.status_code == 200, r.text
    r = await client.post(f"/v1/plane/{node}/telemetry", headers=key, json={
        "run_id": f"{node}-t1", "events": [{
            "schema_version": "1.0", "seq": 0, "node_id": node, "kind": "heartbeat",
            "ts": "2026-12-06T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"applied_version": 0, "level": "NORMAL"}}]})
    assert r.status_code < 300, r.text
    # axor-wrap posts Qwen Code's usageMetadata in OpenAI's names
    r = await client.post(f"/v1/plane/{node}/usage", headers=key, json={
        "session": "s1", "provider": "qwen", "region": "global", "usage": {"qwen3.7-max": {
            "prompt_tokens": 1_000_000, "completion_tokens": 100_000,
            "prompt_tokens_details.cached_tokens": 0}}})
    assert r.status_code == 200, r.text
    nodes = {n["node_id"]: n for n in (await client.get("/v1/plane/nodes", headers=me)).json()}
    profile = nodes[node]["profile"]
    assert (profile["agent"], profile["provider"], profile["region"]) == \
        ("qwen-code", "qwen", "global")
    assert profile["cost"]["usd"] == pytest.approx(2.5 + 0.1 * 7.5)
