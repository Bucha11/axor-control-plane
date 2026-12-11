"""The model catalog and the team's providers (M2, M3).

Prices come from a curated table (model_prices.json: per model, the vendor's
page it was read on and when) — a session's cost is its transcript's usage ×
that price, the same for Anthropic and every other provider, "price unknown"
for a model the table has no price for. OpenRouter's public list is the one
source the plane refreshes from. An admin may turn providers or a region off:
the console offers no account there, the plane refuses the spawn and the job,
and a session found on one is an incident."""
from __future__ import annotations

import json
import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend import catalog
from axor_backend.app import create_app
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_machine_jobs import _developer
from test_provider_accounts import AID, KEY, TABLE
from test_runner_secrets import _pub, seal

pytest.importorskip("jwt")

CN_TABLE = [{**p, "region": "cn"} if p["id"] == "deepseek" else p for p in TABLE]


# ── usage, in any API's words, as four counts ───────────────────────────────
def test_usage_is_normalised_in_one_place() -> None:
    anthropic = {"input_tokens": 10, "output_tokens": 5, "cache_read_input_tokens": 100,
                 "cache_creation_input_tokens": 20}
    assert catalog.normalise(anthropic) == {"input": 10, "output": 5, "cache_read": 100,
                                            "cache_write": 20}
    # Claude Code's transcript: the cache write only in its parts
    parts = {"input_tokens": 1, "output_tokens": 2,
             "cache_creation.ephemeral_5m_input_tokens": 3,
             "cache_creation": {"ephemeral_1h_input_tokens": 4}}
    assert catalog.normalise(parts)["cache_write"] == 7
    deepseek = {"prompt_tokens": 130, "prompt_cache_hit_tokens": 100,
                "prompt_cache_miss_tokens": 30, "completion_tokens": 8}
    assert catalog.normalise(deepseek) == {"input": 30, "output": 8, "cache_read": 100,
                                           "cache_write": 0}
    openai = {"prompt_tokens": 130, "completion_tokens": 8,
              "prompt_tokens_details": {"cached_tokens": 100}}
    assert catalog.normalise(openai) == {"input": 30, "output": 8, "cache_read": 100,
                                         "cache_write": 0}
    responses = {"input_tokens": 130, "output_tokens": 8,
                 "input_tokens_details.cached_tokens": 100}
    assert catalog.normalise(responses) == catalog.normalise(openai)


def test_a_price_is_the_tables_and_unknown_stays_unknown() -> None:
    prices = catalog.Catalog()
    usage = {"input_tokens": 1_000_000, "output_tokens": 1_000_000,
             "cache_read_input_tokens": 1_000_000}
    # Claude Code's [1m] suffix and a dated snapshot are the same model
    assert prices.cost("deepseek", "deepseek-flash[1m]", usage) == pytest.approx(0.30 + 1.2 + 0.006)
    assert prices.cost("anthropic", "claude-sonnet-5-5-20261101", usage) == \
        pytest.approx(2 + 10 + 0.10)
    assert prices.cost("deepseek", "deepseek-nonesuch", usage) is None
    assert prices.cost("kimi-cn", "kimi-k3", usage) is None          # CNY: not in the table
    # a count whose price the vendor's page does not give: the cost is unknown
    assert prices.cost("qwen", "qwen3.7-max", usage) is None
    assert prices.cost("qwen", "qwen3.7-max", {"input_tokens": 1_000_000}) == pytest.approx(2.5)
    spent = prices.spent("deepseek", {"deepseek-flash": usage, "mystery": usage})
    assert spent["usd"] is None and spent["unknown"] == ["mystery"]


def test_every_price_says_where_and_when_it_was_read() -> None:
    doc = catalog.table()
    assert doc["unit"] == "USD per 1M tokens"
    for m in doc["models"]:
        assert m["source"].startswith("https://") and m["checked"] == "2026-12-06", m
        for f in catalog.FIELDS:
            assert m[f] is None or (isinstance(m[f], int | float) and m[f] >= 0), m
        assert m["input"] is not None and m["output"] is not None, m


async def test_openrouters_public_prices_are_refreshed_once_a_day() -> None:
    class Store:
        value: dict | None = None

        async def get_setting(self, key: str) -> dict | None:
            return self.value

        async def set_setting(self, key: str, value: dict) -> None:
            self.value = value

    asked = []

    async def fetch() -> dict:
        asked.append(1)
        return {"data": [{"id": "openai/gpt-6-codex",
                          "pricing": {"prompt": "0.000002", "completion": "0.000016",
                                      "input_cache_read": "0.0000002"}},
                         {"id": "anthropic/claude-opus-5.5", "context_length": 1000000,
                          "pricing": {"prompt": "0.000004", "completion": "0.00002",
                                      "input_cache_read": "0.0000002",
                                      "input_cache_write": "0.000005"}},
                         {"id": "broken", "pricing": {"prompt": "x"}}]}

    store = Store()
    assert await catalog.refresh_openrouter(store, fetch) is True
    assert await catalog.refresh_openrouter(store, fetch) is False       # not due again
    assert asked == [1]
    prices = await catalog.catalog(store)
    assert prices.price("openrouter", "anthropic/claude-opus-5.5")["input"] == 4.0
    assert prices.cost("openrouter", "anthropic/claude-opus-5.5",
                       {"input_tokens": 1_000_000, "output_tokens": 1_000_000}) == \
        pytest.approx(24.0)
    assert prices.price("openrouter", "broken") is None
    # Codex on an OpenAI key: priced at OpenRouter's row for openai/<model>
    own = prices.price("openai", "gpt-6-codex")
    assert (own["input"], own["output"], own["provider"]) == (2.0, 16.0, "openai")
    assert prices.models("openai") == ["gpt-6-codex"]


# ── a session's cost, from what its sidecar read ────────────────────────────
async def _session(c: httpx.AsyncClient, key: dict, node: str, provider: str, region: str,
                   usage: dict) -> None:
    r = await c.post(f"/v1/plane/{node}/profile", headers=key, json={
        "kind": "coding", "agent": "claude-code", "developer": "d1",
        "provider": provider, "region": region})
    assert r.status_code == 200, r.text
    r = await c.post(f"/v1/plane/{node}/telemetry", headers=key, json={
        "run_id": f"{node}-t1", "events": [{
            "schema_version": "1.0", "seq": 0, "node_id": node, "kind": "heartbeat",
            "ts": "2026-12-06T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"applied_version": 0, "level": "NORMAL"}}]})
    assert r.status_code < 300, r.text
    r = await c.post(f"/v1/plane/{node}/usage", headers=key, json={
        "session": node.removeprefix("claude-code-"), "provider": provider, "region": region,
        "usage": usage})
    assert r.status_code == 200, r.text


async def test_a_session_on_deepseek_shows_its_real_cost(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _session(client, key, "claude-code-s1", "deepseek", "cn", {
        "deepseek-flash": {"input_tokens": 200_000, "output_tokens": 50_000,
                           "cache_read_input_tokens": 1_000_000}})
    await _session(client, key, "claude-code-s2", "anthropic", "global", {
        "claude-sonnet-5-5": {"input_tokens": 1000, "output_tokens": 1000,
                              "cache_creation_input_tokens": 1000}})
    await _session(client, key, "claude-code-s3", "custom", "", {
        "my-model": {"input_tokens": 5}})
    nodes = {n["node_id"]: n for n in (await client.get("/v1/plane/nodes", headers=me)).json()}
    s1 = nodes["claude-code-s1"]["profile"]
    assert (s1["provider"], s1["region"]) == ("deepseek", "cn")
    assert "usage" not in s1
    assert s1["cost"]["usd"] == pytest.approx(0.2 * 0.30 + 0.05 * 1.2 + 1.0 * 0.006)
    assert nodes["claude-code-s2"]["profile"]["cost"]["usd"] == pytest.approx(
        (1000 * 2 + 1000 * 10 + 1000 * 2.5) / 1e6)
    assert nodes["claude-code-s3"]["profile"]["cost"] == {"usd": None, "unknown": ["my-model"],
                                                         "tokens": 5}
    costs = (await client.get("/v1/models/costs", headers=me)).json()
    by = {p["provider"]: p for p in costs["providers"]}
    assert by["deepseek"]["usd"] == pytest.approx(s1["cost"]["usd"])
    assert by["deepseek"]["name"] == "deepseek"      # no machine reported its name here
    assert by["custom"] == {"provider": "custom", "name": "Custom (Anthropic-compatible)",
                            "region": "", "sessions": 1, "tokens": 5, "usd": 0.0, "unpriced": 1}
    s = {x["session"]: x for x in costs["sessions"]}
    assert s["s1"]["usd"] == pytest.approx(s1["cost"]["usd"]) and s["s1"]["region"] == "cn"
    # nonsense is refused, a session that said nothing yet is not one
    bad = await client.post("/v1/plane/claude-code-s1/usage", headers=key,
                            json={"usage": {"bad model!": {}}})
    assert bad.status_code == 400
    gone = await client.post("/v1/plane/claude-code-nope/usage", headers=key,
                             json={"usage": {"m": {"input_tokens": 1}}})
    assert gone.status_code == 404


async def test_the_catalog_lists_each_providers_models_with_their_prices(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    app = client._transport.app  # noqa: SLF001
    app.state.fetch_prices = False
    me, key = await _developer(client, priv, "ada")
    host = ec.generate_private_key(ec.SECP256R1())
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "KOMPUTER", "agents": ["claude-code"],
        "seal_key": _pub(host), "providers": CN_TABLE})
    assert r.status_code == 200
    got = (await client.get("/v1/models/catalog", headers=me)).json()
    by = {p["id"]: p for p in got["providers"]}
    assert {"anthropic", "deepseek", "custom"} <= set(by)
    assert by["deepseek"]["region"] == "cn"
    models = {m["id"]: m["price"] for m in by["deepseek"]["models"]}
    assert models["deepseek-flash[1m]"]["input"] == 0.30          # the preset's default, priced
    assert models["deepseek-flash"]["source"] == "https://api-docs.deepseek.com/quick_start/pricing"
    assert by["openai"]["name"] == "OpenAI"        # Codex's own API, priced when OpenRouter says
    sonnet = next(m for m in by["anthropic"]["models"] if m["id"] == "claude-sonnet-5-5")
    assert sonnet["price"]["context"] == 1000000


# ── a skill eval on DeepSeek, priced from the catalog ───────────────────────
async def test_a_skill_eval_on_another_provider_is_priced_from_the_catalog(
        client: httpx.AsyncClient) -> None:  # noqa: F811
    from test_identity_auth import TOKEN
    from test_skill_evals import REPORT

    auth = {"Authorization": f"Bearer {TOKEN}"}
    arm = {"arm": "none", "trials": 2, "solved": 1, "mean_cost_usd": None,
           "cost_per_solved_usd": None}
    report = {**REPORT, "price": "unknown",
              "pricing": {"provider": "deepseek", "model": "deepseek-flash[1m]"},
              "overall": {"task": "all tasks", "arms": [arm, {**arm, "arm": "all"}],
                          "vs_none": [{"arm": "all", "base": "none", "cost_delta_usd": None}]},
              "per_task": [{"task": "t1", "arms": [arm], "vs_none": []}],
              "trials": [
                  {"task": "t1", "arm": "none", "solved": True, "input_tokens": 1_000_000,
                   "cache_read_tokens": 0, "output_tokens": 0, "cost_usd": None},
                  {"task": "t1", "arm": "none", "solved": False, "input_tokens": 0,
                   "cache_read_tokens": 0, "output_tokens": 1_000_000, "cost_usd": None},
                  {"task": "t1", "arm": "all", "solved": True, "input_tokens": 0,
                   "cache_read_tokens": 1_000_000, "output_tokens": 0, "cost_usd": None}]}
    r = await client.post("/v1/skill-evals", headers=auth, json=report)
    assert r.status_code == 201, r.text
    got = (await client.get(f"/v1/skill-evals/{r.json()['eval_id']}", headers=auth)).json()
    assert got["price"] == "catalog"
    assert got["pricing"]["source"] == "https://api-docs.deepseek.com/quick_start/pricing"
    none, all_ = got["overall"]["arms"]
    assert none["mean_cost_usd"] == pytest.approx((0.30 + 1.2) / 2, abs=1e-4)
    assert none["cost_per_solved_usd"] == pytest.approx(0.30 + 1.2, abs=1e-4)
    assert all_["mean_cost_usd"] == pytest.approx(0.006, abs=1e-4)
    assert got["overall"]["vs_none"][0]["cost_delta_usd"] == pytest.approx(0.006 - 0.75, abs=1e-4)
    # a model the catalog has no price for: still unknown, never guessed
    r = await client.post("/v1/skill-evals", headers=auth, json={
        **report, "pricing": {"provider": "deepseek", "model": "deepseek-nonesuch"}})
    got = (await client.get(f"/v1/skill-evals/{r.json()['eval_id']}", headers=auth)).json()
    assert got["price"] == "unknown" and got["overall"]["arms"][0]["mean_cost_usd"] is None


# ── the team's providers ────────────────────────────────────────────────────
async def _laptop_with_deepseek(c: httpx.AsyncClient, me: dict, key: dict) -> None:
    host = ec.generate_private_key(ec.SECP256R1())
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-laptop", "host": "KOMPUTER", "repo": "acme/api",
        "agents": ["claude-code"], "jobs": ["tree_run"],
        "accounts": [{"id": "claude-code:.claude", "agent": "claude-code", "name": "personal",
                      "standard": True}], "seal_key": _pub(host), "providers": CN_TABLE})
    assert r.status_code == 200, r.text
    r = await c.post("/v1/machine-accounts/m-laptop/providers", headers=me, json={
        "id": AID, "provider": "deepseek", "sealed": seal(_pub(host), "m-laptop", AID, KEY),
        "sealed_to": _pub(host)})
    assert r.status_code == 201, r.text
    r = await c.put(f"/v1/machine-accounts/m-laptop/providers/{AID}", headers=me,
                    json={"models": {"model": "deepseek-flash"}})
    assert r.status_code == 200, r.text


async def test_an_admin_turns_cn_providers_off_and_nothing_starts_there(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    me, key = await _developer(client, priv, "ada")
    await _laptop_with_deepseek(client, me, key)
    # everything is allowed until an admin turns something off
    screen = (await client.get("/v1/coding/providers", headers=me)).json()
    assert screen["off"] == [] and screen["regions_off"] == []
    assert {"anthropic", "deepseek", "custom"} <= {p["id"] for p in screen["providers"]}
    assert "providers" not in (await client.get("/v1/coding/policy", headers=key)).json()

    async def tree() -> httpx.Response:
        return await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-laptop", "kind": "tree_run",
            "spec": {"task": "fix it", "nodes": {"fix": {"agent": "claude-code",
                                                         "fallback_account": AID}}}})

    async def spawn(account: str | None) -> httpx.Response:
        return await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json={
            "type": "spawn", "agent": "claude-code", "cwd": "/home/ada/api", "account": account})

    await client.post("/v1/remote/hosts/m-laptop/up", headers=key,
                      json={"frames": [{"type": "sessions", "sessions": []}]})
    assert (await tree()).status_code == 201
    assert (await spawn(AID)).status_code == 202

    # a member does not decide it
    assert (await client.put("/v1/coding/providers", headers=me,
                             json={"off": [], "regions_off": ["cn"]})).status_code == 403
    r = await client.put("/v1/coding/providers", headers=owner,
                         json={"off": [], "regions_off": ["cn"], "version": 0})
    assert r.status_code == 200, r.text
    assert r.json()["regions_off"] == ["cn"] and r.json()["version"] == 1
    stale = await client.put("/v1/coding/providers", headers=owner,
                             json={"off": [], "regions_off": [], "version": 0})
    assert stale.status_code == 409
    assert (await client.put("/v1/coding/providers", headers=owner,
                             json={"off": ["../x"], "regions_off": []})).status_code == 400
    # every sidecar and laptop reads it, and an operator signs it with the rest
    policy = (await client.get("/v1/coding/policy", headers=key)).json()
    assert policy["providers"] == {"off": [], "regions_off": ["cn"]}
    doc = (await client.get("/v1/coding/policy/document", headers=owner)).json()
    assert doc["payload"]["providers"] == {"off": [], "regions_off": ["cn"]}

    # the console no longer offers the account, and says why
    m = next(x for x in (await client.get("/v1/machines", headers=me)).json()["machines"]
             if x["machine_id"] == "m-laptop")
    accounts = {a["id"]: a for a in m["accounts"]}
    words = "DeepSeek is a China (CN) provider, and those are turned off by your team's policy"
    assert accounts[AID]["refused"] == words
    assert "refused" not in accounts["claude-code:.claude"]
    # the plane refuses the spawn and the job, in words
    r = await spawn(AID)
    assert r.status_code == 403 and words in r.json()["detail"]
    assert (await spawn(None)).status_code == 202                       # Anthropic's own: allowed
    r = await tree()
    assert r.status_code == 403 and words in r.json()["detail"]

    # and Anthropic itself may be turned off too
    await client.put("/v1/coding/providers", headers=owner, json={"off": ["anthropic"],
                                                                  "regions_off": []})
    r = await spawn(None)
    assert r.status_code == 403 and "Anthropic is turned off" in r.json()["detail"]
    assert (await spawn(AID)).status_code == 202


@pytest.fixture
async def open_client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/i.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        yield c


async def test_a_hand_started_session_on_a_provider_turned_off_is_an_incident(
        open_client: httpx.AsyncClient) -> None:
    node = "claude-code-lap-s9"
    reason = "DeepSeek is a China (CN) provider, and those are turned off by your team's policy"
    line = {"schema_version": "1.0", "seq": 0, "node_id": node, "kind": "intent",
            "ts": "2026-12-06T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"role": "provider", "provider": "deepseek",
                                         "region": "cn", "reason": reason}}
    r = await open_client.post(f"/v1/plane/{node}/telemetry",
                               json={"run_id": f"{node}-t1", "events": [line]})
    assert r.status_code < 300, r.text
    feed = (await open_client.get("/v1/incidents")).json()
    [item] = [i for i in feed["items"] if i["kind"] == "provider"]
    assert item["detail"] == reason and item["provider"] == "deepseek" and item["region"] == "cn"
    assert item["status"] == "new" and feed["new"]["provider"] == 1
    assert json.dumps(feed).count(reason) == 1
