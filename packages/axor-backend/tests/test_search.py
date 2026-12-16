"""The header's search (routers/search_api): what the caller already reads, and
never a teammate's coding session — nor its steps — unless it is a pair the
caller was let into; nothing of another workspace."""
from __future__ import annotations

import base64
import pathlib
import time
from collections.abc import AsyncIterator

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

TOKEN = "master-secret-search"
KID = "k1"


def _jwks(priv: Ed25519PrivateKey) -> dict:
    raw = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    return {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": x, "use": "sig",
                      "alg": "EdDSA", "kid": KID}]}


def _user(priv: Ed25519PrivateKey, org: str, email: str) -> dict:
    now = int(time.time())
    token = jwt.encode({"iss": "axor-identity", "sub": f"usr_{email}", "eml": email,
                        "org": org, "role": "owner", "tier": "community",
                        "iat": now, "exp": now + 900}, priv, algorithm="EdDSA",
                       headers={"kid": KID})
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def priv() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def app(tmp_path: pathlib.Path, priv: Ed25519PrivateKey):  # noqa: ANN201
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/s.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     identity_jwks=_jwks(priv))
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:  # noqa: ANN001
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c:
        yield c



async def _session(c: httpx.AsyncClient, h: dict, node: str, developer: str, cmd: str) -> None:
    """A coding session reported under a machine's id, bound to ``developer``."""
    dev_id = "dev-" + developer.split("@")[0]
    r = await c.post(f"/v1/plane/{node}/profile", headers=h,
                     json={"kind": "coding", "agent": "claude-code", "developer": dev_id})
    assert r.status_code < 300, r.text
    r = await c.put(f"/v1/identities/{dev_id}", headers=h, json={"email": developer})
    assert r.status_code < 300, r.text
    r = await c.post(f"/v1/plane/{node}/telemetry", headers=h, json={
        "run_id": f"{node}-r1", "events": [
            {"schema_version": "1.0", "seq": 0, "node_id": node, "kind": "tool_call",
             "ts": "2026-11-20T10:00:00+00:00", "causal_root": None, "gate": None,
             "verdict": "pass", "payload": {"tool": "Bash", "args": {"command": cmd}}}]})
    assert r.status_code < 300, r.text


async def _find(c: httpx.AsyncClient, h: dict, q: str) -> dict:
    r = await c.get("/v1/search", headers=h, params={"q": q})
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_teammate_s_session_is_found_only_once_a_pair_lets_you_in(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io")
    bob = _user(priv, "org_acme", "bob@acme.io")
    await _session(client, ada, "claude-code-ada-1", "ada@acme.io", "pytest -q zebra-ada")
    await _session(client, bob, "claude-code-bob-1", "bob@acme.io", "pytest -q zebra-bob")
    mine = await _find(client, ada, "zebra")
    assert {s["node_id"] for s in mine["steps"]} == {"claude-code-ada-1"}
    found = await _sessions(client, ada, "claude-code")
    assert [s["node_id"] for s in found] == ["claude-code-ada-1"]
    r = await client.post("/v1/pair", headers=bob,
                          json={"node_id": "claude-code-bob-1", "invite": ["ada@acme.io"]})
    assert r.status_code == 201, r.text
    now = await _find(client, ada, "zebra")
    assert {s["node_id"] for s in now["steps"]} == {"claude-code-ada-1", "claude-code-bob-1"}
    pair = [s for s in await _sessions(client, ada, "bob") if s["node_id"] == "claude-code-bob-1"]
    assert pair and pair[0]["pair"] == r.json()["token"]


async def _sessions(c: httpx.AsyncClient, h: dict, q: str) -> list[dict]:
    return (await _find(c, h, q))["sessions"]


async def test_another_workspace_finds_nothing_and_a_short_query_is_refused(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io")
    eve = _user(priv, "org_other", "eve@other.io")
    await _session(client, ada, "claude-code-ada-1", "ada@acme.io", "pytest -q zebra-ada")
    theirs = await _find(client, eve, "zebra")
    assert theirs["steps"] == [] and theirs["sessions"] == []
    assert (await client.get("/v1/search", headers=ada, params={"q": "z"})).status_code == 422


async def test_an_operator_key_reads_what_it_reads_on_the_screens(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io")
    await _session(client, ada, "claude-code-ada-1", "ada@acme.io", "pytest -q zebra-ada")
    key = {"Authorization": f"Bearer {TOKEN}"}
    # the operator key is the open plane's one operator: its own (public) workspace
    found = await _find(client, key, "zebra")
    assert isinstance(found["steps"], list) and isinstance(found["skills"], list)
