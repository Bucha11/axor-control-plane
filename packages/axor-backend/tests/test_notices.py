"""The bell: what the plane told a person is kept for them (push.Push._keep)
and read back by them alone — their own and the whole workspace's, never a
teammate's or another workspace's, never a sealed remote-session push."""
from __future__ import annotations

import base64
import pathlib
import time
from collections.abc import AsyncIterator

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from axor_backend.tenancy import PUBLIC_ORG, set_current_org
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

TOKEN = "master-secret-notices"
KID = "k1"


def _jwks(priv: Ed25519PrivateKey) -> dict:
    raw = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    return {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": x, "use": "sig",
                      "alg": "EdDSA", "kid": KID}]}


def _user(priv: Ed25519PrivateKey, org: str, email: str, role: str = "owner") -> dict:
    now = int(time.time())
    token = jwt.encode({"iss": "axor-identity", "sub": f"usr_{email}", "eml": email,
                        "org": org, "role": role, "tier": "community",
                        "iat": now, "exp": now + 900}, priv, algorithm="EdDSA",
                       headers={"kid": KID})
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def priv() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def app(tmp_path: pathlib.Path, priv: Ed25519PrivateKey):  # noqa: ANN201
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/n.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     identity_jwks=_jwks(priv))
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:  # noqa: ANN001
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c:
        yield c


def _msg(kind: str, title: str, tag: str = "") -> dict:
    return {"kind": kind, "title": title, "body": f"{title} body", "url": "/#/inbox", "tag": tag}


async def _told(app, org: str, how: str, *args: object) -> None:  # noqa: ANN001
    set_current_org(org)
    try:
        await getattr(app.state.push, how)(*args)
    finally:
        set_current_org(PUBLIC_ORG)


async def _bell(client: httpx.AsyncClient, h: dict) -> dict:
    r = await client.get("/v1/notices", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_person_reads_their_own_and_the_workspace_s_not_a_teammate_s(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    sam = _user(priv, "org_acme", "sam@acme.io")
    eve = _user(priv, "org_other", "eve@other.io")
    await _told(app, "org_acme", "to_person", "Ada@Acme.io",
                _msg("pair_request", "for ada"))
    # a machine's owner is a user id (machines_api._owner), not an email
    await _told(app, "org_acme", "to_owner", "usr_sam@acme.io",
                _msg("machine_quiet", "for sam"))
    await _told(app, "org_acme", "to_workspace", _msg("alert", "for everyone"))
    titles = [n["title"] for n in (await _bell(client, ada))["notices"]]
    assert titles == ["for everyone", "for ada"]
    titles = [n["title"] for n in (await _bell(client, sam))["notices"]]
    assert titles == ["for everyone", "for sam"]
    assert (await _bell(client, eve))["notices"] == []
    everyone = (await _bell(client, ada))["notices"][0]
    assert everyone["everyone"] is True and everyone["url"] == "/#/inbox"


async def test_a_sealed_remote_push_is_never_kept(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    await _told(app, "org_acme", "to_remote_device", "ada@acme.io", "dev1",
                _msg("sealed", "secret"))
    assert (await _bell(client, ada))["notices"] == []


async def test_seen_clears_unread_and_never_moves_back(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    await _told(app, "org_acme", "to_person", "ada@acme.io", _msg("ask", "one"))
    await _told(app, "org_acme", "to_person", "ada@acme.io", _msg("ask", "two"))
    assert (await _bell(client, ada))["unread"] == 2
    r = await client.post("/v1/notices/seen", headers=ada, json={})
    assert r.status_code == 200, r.text
    assert (await _bell(client, ada))["unread"] == 0
    back = await client.post("/v1/notices/seen", headers=ada, json={"ts": "2020-01-01T00:00:00Z"})
    assert back.json()["seen"] > "2020-01-01"
    # never past now: a later notice is still new
    ahead = await client.post("/v1/notices/seen", headers=ada, json={"ts": "2099-01-01T00:00:00"})
    assert ahead.json()["seen"] < "2099"
    await _told(app, "org_acme", "to_person", "ada@acme.io", _msg("ask", "three"))
    assert (await _bell(client, ada))["unread"] == 1
    bad = await client.post("/v1/notices/seen", headers=ada, json={"ts": "yesterday"})
    assert bad.status_code == 422


async def test_a_debounced_alert_is_kept_once_per_its_window(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    for _ in range(3):
        set_current_org("org_acme")
        try:
            await app.state.push.to_workspace(_msg("alert", "drift", tag="drift:n1"),
                                              debounce="drift:n1")
        finally:
            set_current_org(PUBLIC_ORG)
    assert len((await _bell(client, ada))["notices"]) == 1


async def test_only_a_signed_in_person_has_a_bell(client: httpx.AsyncClient) -> None:
    key = {"Authorization": f"Bearer {TOKEN}"}
    assert await _bell(client, key) == {"notices": [], "unread": 0, "seen": ""}
    assert (await client.post("/v1/notices/seen", headers=key, json={})).status_code == 403


async def test_a_viewer_marks_their_bell_seen_and_a_long_email_has_one(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    email = "a-very-long-name-for-a-person-at-a-company@subsidiary.acme.io"
    who = _user(priv, "org_acme", email, role="viewer")
    await _told(app, "org_acme", "to_person", email, _msg("ask", "one"))
    assert (await client.post("/v1/notices/seen", headers=who, json={})).status_code == 200
    assert (await _bell(client, who))["unread"] == 0
