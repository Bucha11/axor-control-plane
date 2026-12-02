"""Operators' browser keys: the plane keeps the public half, checks commands
against it, records the signature for the node, takes an endorsement only when
a trusted key signed it, and serves revocations."""
from __future__ import annotations

import base64
import pathlib
import time
from collections.abc import AsyncIterator
from urllib.parse import quote

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from axor_backend.signing import signed_payload
from axor_core.kernel.jcs import canonicalize
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

KID = "k1"


def _jwks(priv: Ed25519PrivateKey) -> dict:
    raw = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    return {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": x, "use": "sig",
                      "alg": "EdDSA", "kid": KID}]}


def _user(priv: Ed25519PrivateKey, email: str, role: str = "owner") -> dict:
    now = int(time.time())
    token = jwt.encode({"iss": "axor-identity", "sub": f"usr_{email}", "eml": email,
                        "org": "org_acme", "role": role, "tier": "community",
                        "iat": now, "exp": now + 900}, priv, algorithm="EdDSA",
                       headers={"kid": KID})
    return {"Authorization": f"Bearer {token}"}


def _pub(k: Ed25519PrivateKey) -> str:
    return k.public_key().public_bytes(serialization.Encoding.Raw,
                                       serialization.PublicFormat.Raw).hex()


@pytest.fixture
def idp() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def client(tmp_path: pathlib.Path,
                 idp: Ed25519PrivateKey) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/o.db",
                     operator_keys={}, allow_unsigned=True, api_token="m",
                     identity_jwks=_jwks(idp))
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://cp.test") as c:
            yield c


async def _report(c: httpx.AsyncClient, h: dict, node: str) -> None:
    """The agent heartbeats: a command goes only to one that reported."""
    r = await c.post(f"/v1/plane/{node}/telemetry", headers=h, json={
        "run_id": f"{node}-hb", "events": [{"seq": 0, "kind": "heartbeat", "payload": {
            "applied_version": 0, "level": "NORMAL"}}]})
    assert r.status_code < 300, r.text


async def _register(c: httpx.AsyncClient, h: dict, k: Ed25519PrivateKey) -> dict:
    r = await c.post("/v1/operators", headers=h, json={"pubkey": _pub(k), "label": "laptop"})
    assert r.status_code == 201, r.text
    return r.json()


async def test_a_browser_key_signs_commands_and_the_signature_reaches_the_node(
        client: httpx.AsyncClient, idp: Ed25519PrivateKey) -> None:
    ada = _user(idp, "ada@acme.io")
    k = Ed25519PrivateKey.generate()
    op = (await _register(client, ada, k))["operator_id"]
    assert op == f"ada@acme.io#{_pub(k)[:8]}"
    node = "agent-1"
    await _report(client, ada, node)
    # once a browser key exists, the plane asks commands for a signature
    r = await client.post(f"/v1/plane/{node}/command", headers=ada,
                          json={"version": 1, "state": {"paused": True}})
    assert r.status_code == 403
    ts = "2026-11-24T00:00:00Z"
    sig = k.sign(signed_payload(node, 1, {"paused": True}, ts)).hex()
    r = await client.post(f"/v1/plane/{node}/command", headers=ada, json={
        "version": 1, "state": {"paused": True}, "operator": op, "timestamp": ts, "sig": sig})
    assert r.status_code < 300, r.text
    # the connect command gets the key
    keys = (await client.get("/v1/coding/operator-keys", headers=ada)).json()["keys"]
    assert keys == {op: _pub(k)}


async def test_an_endorsement_must_verify_with_a_trusted_key_and_revocation_is_served(
        client: httpx.AsyncClient, idp: Ed25519PrivateKey) -> None:
    ada, sam = _user(idp, "ada@acme.io"), _user(idp, "sam@acme.io", role="admin")
    ka, ks = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
    a = (await _register(client, ada, ka))["operator_id"]
    reg = await _register(client, sam, ks)
    s, doc = reg["operator_id"], reg["endorse"]
    assert doc == {"kind": "operator_key", "org": "org_acme", "operator": s,
                   "pubkey": _pub(ks)}
    # a key does not vouch for itself, and a stranger's signature is refused
    self_sig = {"payload": doc, "operator": s, "sig": ks.sign(canonicalize(doc)).hex()}
    assert (await client.put(f"/v1/operators/{quote(s, safe='')}/endorsement", headers=ada,
                             json=self_sig)).status_code == 400
    bad = {"payload": doc, "operator": a,
           "sig": Ed25519PrivateKey.generate().sign(canonicalize(doc)).hex()}
    assert (await client.put(f"/v1/operators/{quote(s, safe='')}/endorsement", headers=ada,
                             json=bad)).status_code == 403
    good = {"payload": doc, "operator": a, "sig": ka.sign(canonicalize(doc)).hex()}
    assert (await client.put(f"/v1/operators/{quote(s, safe='')}/endorsement", headers=ada,
                             json=good)).status_code == 200
    policy = (await client.get("/v1/coding/policy", headers=ada)).json()
    assert policy["operators"]["endorsed"] == [{"operator": s, "pubkey": _pub(ks),
                                                "endorsement": good}]
    # a member cannot revoke someone else's key; the owner can
    member = _user(idp, "bob@acme.io", role="member")
    url = f"/v1/operators/{quote(s, safe='')}"
    assert (await client.delete(url, headers=member)).status_code == 403
    assert (await client.delete(url, headers=ada)).status_code == 200
    policy = (await client.get("/v1/coding/policy", headers=ada)).json()
    assert policy["operators"] == {"endorsed": [], "revoked": [s]}
    assert s not in (await client.get("/v1/coding/operator-keys", headers=ada)).json()["keys"]


async def test_only_an_owner_or_admin_registers_and_only_a_real_key(
        client: httpx.AsyncClient, idp: Ed25519PrivateKey) -> None:
    member = _user(idp, "bob@acme.io", role="member")
    assert (await client.post("/v1/operators", headers=member,
                              json={"pubkey": "00" * 32})).status_code == 403
    ada = _user(idp, "ada@acme.io")
    assert (await client.post("/v1/operators", headers=ada,
                              json={"pubkey": "zz"})).status_code == 400


async def test_qa173_a_revoked_key_is_said_revoked_and_its_vouch_is_withdrawn(
        client: httpx.AsyncClient, idp: Ed25519PrivateKey) -> None:
    """QA-173: a command signed with a revoked key was refused as from an
    "unknown operator", and a key the revoked one had vouched for was still
    served to machines as vouched for."""
    ada, sam = _user(idp, "ada@acme.io"), _user(idp, "sam@acme.io", role="admin")
    ka, ks = Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()
    a = (await _register(client, ada, ka))["operator_id"]
    reg = await _register(client, sam, ks)
    s, doc = reg["operator_id"], reg["endorse"]
    assert (await client.put(f"/v1/operators/{quote(s, safe='')}/endorsement", headers=ada, json={
        "payload": doc, "operator": a, "sig": ka.sign(canonicalize(doc)).hex()})).status_code == 200
    revoke = await client.delete(f"/v1/operators/{quote(a, safe='')}", headers=sam)
    assert revoke.status_code == 200
    ts = "2026-11-27T19:00:00Z"
    sig = ka.sign(signed_payload("agent-9", 1, {"paused": False}, ts)).hex()
    await _report(client, ada, "agent-9")
    r = await client.post("/v1/plane/agent-9/command", headers=ada, json={
        "version": 1, "state": {"paused": False}, "operator": a, "timestamp": ts, "sig": sig})
    assert r.status_code == 403
    assert "was revoked" in r.json()["detail"] and "unknown" not in r.json()["detail"]
    machines = (await client.get("/v1/coding/policy", headers=ada)).json()["operators"]
    assert machines == {"endorsed": [], "revoked": [a]}


async def test_connect_is_told_whether_unsigned_commands_are_taken(
        tmp_path: pathlib.Path, client: httpx.AsyncClient, idp: Ed25519PrivateKey) -> None:
    """QA-501: Connect said "this plane signs nothing yet" on a plane that
    refuses every unsigned pause and stop. It now reads what holds here."""
    ada = _user(idp, "ada@acme.io")
    got = (await client.get("/v1/coding/operator-keys", headers=ada)).json()
    assert got["unsigned_commands"] is True
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/s.db",
                     operator_keys={}, allow_unsigned=False, api_token="m",
                     identity_jwks=_jwks(idp))
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://cp.test") as c:
            got = (await c.get("/v1/coding/operator-keys", headers=ada)).json()
            assert got["keys"] == {} and got["unsigned_commands"] is False
            await _report(c, ada, "agent-1")
            r = await c.post("/v1/plane/agent-1/command", headers=ada,
                             json={"version": 1, "state": {"paused": True}})
            assert r.status_code == 403


async def test_a_coding_agents_ingest_key_reads_the_keys_connect_pins(
        client: httpx.AsyncClient) -> None:
    """`axor-wrap connect <url> --key …` pins the operators' keys it reads
    here on the key it was given — the Settings preset's is ingest only."""
    r = await client.post("/v1/keys", headers={"Authorization": "Bearer m"},
                          json={"scopes": ["ingest"], "label": "coding agents"})
    ingest = {"Authorization": f"Bearer {r.json()['secret']}"}
    got = await client.get("/v1/coding/operator-keys", headers=ingest)
    assert got.status_code == 200 and "keys" in got.json()
