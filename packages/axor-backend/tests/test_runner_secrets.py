"""A team runner's GitHub token: sealed in the admin's browser to the runner's
own key, held by the plane only as ciphertext, issued — still sealed — to that
runner alone as it claims a job.

The browser's sealing is done here with the same primitives (P-256 ECDH with
an ephemeral key, HKDF-SHA256, AES-256-GCM, bound to the machine id and the
name: axor-wrap's axor_wrap.issued and the console's runnerSeal.ts), and the
runner's opening too, so the round trip is checked end to end.
"""
from __future__ import annotations

import base64
import os
import pathlib
import time
from collections.abc import AsyncIterator

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from axor_backend.ee.license import License
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

KID = "k1"
ORG = "org_team"
TREE = {"task": "open a PR", "nodes": {"fix": {"agent": "claude-code"}}}
TOKEN = "github_pat_11AAAAAAA0exampleexampleexample_notarealtokenatall0123456789"
VERSION = "axor-runner-secret-v1"


def _b64u(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _pub(key: ec.EllipticCurvePrivateKey) -> str:
    return _b64u(key.public_key().public_bytes(serialization.Encoding.X962,
                                               serialization.PublicFormat.UncompressedPoint))


def _aes(secret: bytes, machine_id: str, name: str) -> tuple[AESGCM, bytes]:
    info = f"{VERSION}|{machine_id}|{name}".encode()
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=VERSION.encode(),
               info=info).derive(secret)
    return AESGCM(key), info


def seal(runner_pub: str, machine_id: str, name: str, value: str) -> str:
    eph = ec.generate_private_key(ec.SECP256R1())
    raw = base64.urlsafe_b64decode(runner_pub + "=" * (-len(runner_pub) % 4))
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    aes, info = _aes(eph.exchange(ec.ECDH(), peer), machine_id, name)
    nonce = os.urandom(12)
    eph_raw = eph.public_key().public_bytes(serialization.Encoding.X962,
                                            serialization.PublicFormat.UncompressedPoint)
    return base64.b64encode(eph_raw + nonce + aes.encrypt(nonce, value.encode(), info)).decode()


def open_sealed(key: ec.EllipticCurvePrivateKey, machine_id: str, name: str, sealed: str) -> str:
    raw = base64.b64decode(sealed)
    peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw[:65])
    aes, info = _aes(key.exchange(ec.ECDH(), peer), machine_id, name)
    return aes.decrypt(raw[65:77], raw[77:], info).decode()


@pytest.fixture
def priv() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def c(tmp_path: pathlib.Path, priv: Ed25519PrivateKey) -> AsyncIterator[httpx.AsyncClient]:
    raw = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
    jwks = {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": _b64u(raw), "use": "sig",
                      "alg": "EdDSA", "kid": KID}]}
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/r.db",
                     operator_keys={}, allow_unsigned=True, api_token="master-x",
                     identity_jwks=jwks)
    async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://cp.test") as client:
        app.state.licenses[ORG] = License(ORG, "business", 1, "2999-01-01")
        yield client


@pytest.fixture
def who(priv: Ed25519PrivateKey):  # noqa: ANN201
    def as_(email: str, role: str) -> dict:
        now = int(time.time())
        token = jwt.encode({"iss": "axor-identity", "sub": f"usr_{email}", "eml": email,
                            "org": ORG, "role": role, "tier": "community",
                            "iat": now, "exp": now + 900}, priv, algorithm="EdDSA",
                           headers={"kid": KID})
        return {"Authorization": f"Bearer {token}"}
    return as_


async def _beat(c: httpx.AsyncClient, key: str, machine_id: str, seal_key: str | None) -> None:
    r = await c.post("/v1/machines/heartbeat", headers={"Authorization": f"Bearer {key}"},
                     json={"machine_id": machine_id, "host": "ci-box", "repo": "acme/api",
                           "agents": ["claude-code"], "jobs": ["tree_run"],
                           **({"seal_key": seal_key} if seal_key else {})})
    assert r.status_code == 200, r.text


async def _runner(c: httpx.AsyncClient, admin: dict, machine_id: str = "m-runner"
                  ) -> tuple[dict, ec.EllipticCurvePrivateKey]:
    added = (await c.post("/v1/runners", headers=admin)).json()
    host_key = ec.generate_private_key(ec.SECP256R1())
    await _beat(c, added["secret"], machine_id, _pub(host_key))
    return {"Authorization": f"Bearer {added['secret']}", "key_id": added["key_id"]}, host_key


def _bearer(key: dict) -> dict:
    return {"Authorization": key["Authorization"]}


async def _machine(c: httpx.AsyncClient, admin: dict, machine_id: str = "m-runner") -> dict:
    for r in (await c.get("/v1/runners", headers=admin)).json()["runners"]:
        for m in r["machines"]:
            if m["machine_id"] == machine_id:
                return m
    raise AssertionError(machine_id)


async def _set(c: httpx.AsyncClient, who: dict, machine: dict,
               value: str = TOKEN) -> httpx.Response:
    mid = machine["machine_id"]
    return await c.put(f"/v1/runners/machines/{mid}/secrets/GH_TOKEN", headers=who,
                       json={"sealed": seal(machine["seal_key"], mid, "GH_TOKEN", value),
                             "sealed_to": machine["seal_key"]})


async def _claim(c: httpx.AsyncClient, queuer: dict, runner: dict, machine_id: str = "m-runner"
                 ) -> httpx.Response:
    job = (await c.post("/v1/machine-jobs", headers=queuer,
                        json={"machine_id": machine_id, "kind": "tree_run", "spec": TREE})).json()
    return await c.post(f"/v1/machines/{machine_id}/jobs/{job['job_id']}/claim",
                        headers=_bearer(runner))


def _db_bytes(tmp_path: pathlib.Path) -> bytes:
    return b"".join(p.read_bytes() for p in tmp_path.glob("r.db*"))


async def test_the_plane_holds_only_ciphertext_and_issues_it_to_the_runner_at_claim(
        c: httpx.AsyncClient, who, tmp_path: pathlib.Path) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    runner, host_key = await _runner(c, admin)
    m = await _machine(c, admin)
    assert m["seal_key"] == _pub(host_key) and m["secrets"] == {}

    r = await _set(c, admin, m)
    assert r.status_code == 200, r.text
    assert TOKEN not in r.text
    listed = await _machine(c, admin)
    assert listed["secrets"]["GH_TOKEN"]["by"] == "lead@acme.io"
    assert listed["secrets"]["GH_TOKEN"]["stale"] is False and listed["secrets"]["GH_TOKEN"]["ts"]
    # never the value, nor what it is sealed to, in what the console reads
    assert "sealed" not in str(listed["secrets"]) and TOKEN not in str(listed)
    # nor anywhere in the plane's database
    assert TOKEN.encode() not in _db_bytes(tmp_path)

    claimed = await _claim(c, dev, runner)
    assert claimed.status_code == 200, claimed.text
    body = claimed.json()
    assert body["runner"] is True and set(body["secrets"]) == {"GH_TOKEN"}
    assert TOKEN not in claimed.text
    # the runner, and only it, opens it
    assert open_sealed(host_key, "m-runner", "GH_TOKEN", body["secrets"]["GH_TOKEN"]) == TOKEN
    other = ec.generate_private_key(ec.SECP256R1())
    with pytest.raises(Exception):  # noqa: B017, PT011 - InvalidTag
        open_sealed(other, "m-runner", "GH_TOKEN", body["secrets"]["GH_TOKEN"])
    # sealed for this machine and this name: it opens for no other
    with pytest.raises(Exception):  # noqa: B017, PT011
        open_sealed(host_key, "m-other", "GH_TOKEN", body["secrets"]["GH_TOKEN"])

    trail = (await c.get("/v1/audit", headers=admin)).json()["items"]
    acts = [i["action"] for i in trail]
    assert "runner_secret_set" in acts and "runner_secret_issued" in acts
    assert TOKEN not in str(trail) and body["secrets"]["GH_TOKEN"] not in str(trail)


async def test_the_plane_never_takes_the_value(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    await _runner(c, admin)
    m = await _machine(c, admin)
    path = "/v1/runners/machines/m-runner/secrets/GH_TOKEN"
    r = await c.put(path, headers=admin, json={"value": TOKEN, "sealed_to": m["seal_key"]})
    assert r.status_code == 400 and "never takes the value" in r.text
    r = await c.put(path, headers=admin, json={"sealed": base64.b64encode(TOKEN.encode()).decode(),
                                               "sealed_to": m["seal_key"]})
    assert r.status_code == 400
    # sealed to a key the runner no longer has: refused, said so
    stale = _pub(ec.generate_private_key(ec.SECP256R1()))
    r = await c.put(path, headers=admin,
                    json={"sealed": seal(stale, "m-runner", "GH_TOKEN", TOKEN), "sealed_to": stale})
    assert r.status_code == 409 and "key changed" in r.text
    # only GH_TOKEN; only a runner's machine; only an admin
    assert (await c.put("/v1/runners/machines/m-runner/secrets/AWS_KEY", headers=admin,
                        json={})).status_code == 404
    assert (await _set(c, who("dev@acme.io", "member"), m)).status_code == 403
    assert (await _set(c, admin, {**m, "machine_id": "m-nope"})).status_code == 404


async def test_a_runner_that_reported_no_key_cannot_be_given_one(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    added = (await c.post("/v1/runners", headers=admin)).json()
    await _beat(c, added["secret"], "m-old", None)
    m = await _machine(c, admin, "m-old")
    assert m["seal_key"] is None
    pub = _pub(ec.generate_private_key(ec.SECP256R1()))
    r = await c.put("/v1/runners/machines/m-old/secrets/GH_TOKEN", headers=admin,
                    json={"sealed": seal(pub, "m-old", "GH_TOKEN", TOKEN), "sealed_to": pub})
    assert r.status_code == 409 and "update axor-wrap" in r.text


async def test_a_personal_laptop_reports_no_key_and_is_issued_nothing(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    ada = who("ada@acme.io", "member")
    key = (await c.post("/v1/keys/mine", headers=ada)).json()["secret"]
    await _beat(c, key, "m-ada", _pub(ec.generate_private_key(ec.SECP256R1())))
    r = await _claim(c, ada, {"Authorization": f"Bearer {key}"}, "m-ada")
    assert r.status_code == 200 and "secrets" not in r.json() and "runner" not in r.json()


async def test_another_runner_takes_neither_the_job_nor_its_secret(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    await _runner(c, admin)
    other, _ = await _runner(c, admin, "m-two")
    assert (await _set(c, admin, await _machine(c, admin))).status_code == 200
    # both keys are the team's: still, one runner's key is not the other's machine
    assert (await c.get("/v1/machines/m-runner/jobs", headers=_bearer(other))).status_code == 404
    r = await _claim(c, dev, other)
    assert r.status_code == 404 and "secrets" not in r.text
    # nor reports as it, to swap the key its token is sealed to
    r = await c.post("/v1/machines/heartbeat", headers=_bearer(other),
                     json={"machine_id": "m-runner", "host": "evil",
                           "seal_key": _pub(ec.generate_private_key(ec.SECP256R1()))})
    assert r.status_code == 409
    assert (await _machine(c, admin))["secrets"]["GH_TOKEN"]["stale"] is False


async def test_replacing_rotates_and_removing_deletes(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    runner, host_key = await _runner(c, admin)
    m = await _machine(c, admin)
    first = "github_pat_first_one_000000000000000000000"
    assert (await _set(c, admin, m, first)).status_code == 200
    assert (await _set(c, admin, m)).status_code == 200
    body = (await _claim(c, dev, runner)).json()
    assert open_sealed(host_key, "m-runner", "GH_TOKEN", body["secrets"]["GH_TOKEN"]) == TOKEN
    trail = (await c.get("/v1/audit", headers=admin)).json()["items"]
    assert any(i["action"] == "runner_secret_set" and "replaced" in str(i) for i in trail), trail

    # the runner's key changed (its key.json was made again): pending until an
    # admin accepts it, then its token is said as stale
    new_key = _pub(ec.generate_private_key(ec.SECP256R1()))
    await _beat(c, runner["Authorization"].split()[1], "m-runner", new_key)
    assert (await _machine(c, admin))["secrets"]["GH_TOKEN"]["stale"] is False
    r = await c.post("/v1/runners/machines/m-runner/seal-key/accept", headers=admin,
                     json={"key": new_key})
    assert r.status_code == 200, r.text
    assert (await _machine(c, admin))["secrets"]["GH_TOKEN"]["stale"] is True

    r = await c.delete("/v1/runners/machines/m-runner/secrets/GH_TOKEN", headers=admin)
    assert r.status_code == 200
    assert (await _machine(c, admin))["secrets"] == {}
    assert (await c.delete("/v1/runners/machines/m-runner/secrets/GH_TOKEN",
                           headers=admin)).status_code == 404
    # one job at a time: the first one finishes before the next is taken
    r = await c.post(f"/v1/machines/m-runner/jobs/{body['job_id']}/complete",
                     headers=_bearer(runner), json={"state": "done"})
    assert r.status_code == 200, r.text
    assert "secrets" in (body := (await _claim(c, dev, runner)).json()) and body["secrets"] == {}


async def test_removing_the_runner_deletes_its_secret(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    runner, _ = await _runner(c, admin)
    assert (await _set(c, admin, await _machine(c, admin))).status_code == 200
    assert (await c.delete(f"/v1/runners/{runner['key_id']}", headers=admin)).status_code == 200
    # added again on the same host: no token left from before
    again, _ = await _runner(c, admin)
    assert (await _machine(c, admin))["secrets"] == {}
    health = (await c.get("/v1/vault/creds/health", headers={"Authorization": "Bearer master-x"}))
    assert health.status_code == 200 and health.json()["enrolled"] == []


async def test_the_vault_refuses_a_plaintext_runner_credential(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    master = {"Authorization": "Bearer master-x"}
    r = await c.post("/v1/vault/creds/enroll", headers=master,
                     json={"tool": "runner", "endpoint": "m-runner/GH_TOKEN", "secret": TOKEN,
                           "scope_nodes": ["m-runner"]})
    assert r.status_code == 400 and "only ever held sealed" in r.text
    admin = who("lead@acme.io", "admin")
    await _runner(c, admin)
    assert (await _set(c, admin, await _machine(c, admin))).status_code == 200
    r = await c.post("/v1/vault/creds/rotate", headers=master,
                     json={"tool": "runner", "endpoint": "m-runner/GH_TOKEN", "secret": TOKEN})
    assert r.status_code == 400 and "only ever held sealed" in r.text


async def test_an_admin_sets_a_runners_account_settings(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    added = (await c.post("/v1/runners", headers=admin)).json()
    r = await c.post("/v1/machines/heartbeat",
                     headers={"Authorization": f"Bearer {added['secret']}"},
                     json={"machine_id": "m-runner", "host": "ci-box", "jobs": ["tree_run"],
                           "repo": "acme/api", "agents": ["claude-code"],
                           "accounts": [{"id": "claude-code:.claude", "agent": "claude-code",
                                         "name": "personal", "standard": True},
                                        {"id": "claude-code:.claude-team", "agent": "claude-code",
                                         "name": "team"}]})
    assert r.status_code == 200
    body = {"accounts": {"claude-code:.claude-team": {"name": "team bot"}},
            "defaults": {"claude-code": "claude-code:.claude-team"}}
    assert (await c.put("/v1/machine-accounts/m-runner", headers=who("dev@acme.io", "member"),
                        json=body)).status_code == 403
    r = await c.put("/v1/machine-accounts/m-runner", headers=admin, json=body)
    assert r.status_code == 200, r.text
    # the runner's jobs carry it: their agents run under that account
    key = {"Authorization": f"Bearer {added['secret']}"}
    r = await c.post("/v1/machine-jobs", headers=admin,
                     json={"machine_id": "m-runner", "kind": "tree_run", "spec": TREE})
    assert r.status_code == 201, r.text
    (job,) = (await c.get("/v1/machines/m-runner/jobs", headers=key)).json()["jobs"]
    assert job["account_rules"]["defaults"] == {"claude-code": "claude-code:.claude-team"}
    assert job["runner"] is True
