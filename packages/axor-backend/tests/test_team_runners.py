"""A team runner: a machine that belongs to the team, not to a person.

An admin adds one in Settings → runners and gets a key for it; the machine
that reports with that key is the team's. Who may queue work on it is the
workspace's `runners` permission (members by default). Personal laptops stay
their owner's alone, and removing a runner takes its machine off the plane.
"""
from __future__ import annotations

import base64
import pathlib
import time
from collections.abc import AsyncIterator

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from axor_backend.ee.license import License
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

KID = "k1"
ORG = "org_team"
TREE = {"task": "fix the failing test", "nodes": {"fix": {"agent": "claude-code"}}}


@pytest.fixture
def priv() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def c(tmp_path: pathlib.Path, priv: Ed25519PrivateKey) -> AsyncIterator[httpx.AsyncClient]:
    raw = priv.public_key().public_bytes(serialization.Encoding.Raw,
                                         serialization.PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    jwks = {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": x, "use": "sig",
                      "alg": "EdDSA", "kid": KID}]}
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/r.db",
                     operator_keys={}, allow_unsigned=True, api_token="master-x",
                     identity_jwks=jwks)
    async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://cp.test") as client:
        # changing who may is the Business plan's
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


async def _beat(c: httpx.AsyncClient, key: str, machine_id: str, host: str) -> httpx.Response:
    return await c.post("/v1/machines/heartbeat", headers={"Authorization": f"Bearer {key}"},
                        json={"machine_id": machine_id, "host": host, "repo": "acme/api",
                              "agents": ["claude-code"], "jobs": ["tree_run"]})


async def _runner(c: httpx.AsyncClient, admin: dict, machine_id: str = "m-runner") -> dict:
    r = await c.post("/v1/runners", headers=admin)
    assert r.status_code == 201, r.text
    added = r.json()
    assert (await _beat(c, added["secret"], machine_id, "ci-box")).status_code == 200
    return added


async def _queue(c: httpx.AsyncClient, who: dict, machine_id: str) -> httpx.Response:
    return await c.post("/v1/machine-jobs", headers=who,
                        json={"machine_id": machine_id, "kind": "tree_run", "spec": TREE})


async def test_a_machine_on_a_runner_key_is_the_teams(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    added = await _runner(c, admin)
    assert added["key_id"].startswith("ak_")
    (runner,) = (await c.get("/v1/runners", headers=admin)).json()["runners"]
    assert runner["key_id"] == added["key_id"]
    assert [(m["machine_id"], m["host"], m["online"]) for m in runner["machines"]] \
        == [("m-runner", "ci-box", True)]
    # nobody's own: not the admin's who added it either
    (m,) = (await c.get("/v1/machines", headers=admin)).json()["machines"]
    assert (m["team"], m["yours"], m["usable"]) == (True, False, True)
    # the key only reports and reads: it queues nothing, not even on itself
    key = {"Authorization": f"Bearer {added['secret']}"}
    assert (await _queue(c, key, "m-runner")).status_code == 403
    status = (await c.get("/v1/auth/status", headers=key)).json()
    assert status["runner"] is True and status["scopes"] == ["ingest", "read"]


async def test_only_an_admin_adds_lists_and_removes_runners(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    member = who("dev@acme.io", "member")
    assert (await c.post("/v1/runners", headers=member)).status_code == 403
    assert (await c.get("/v1/runners", headers=member)).status_code == 403
    added = await _runner(c, who("lead@acme.io", "admin"))
    assert (await c.delete(f"/v1/runners/{added['key_id']}", headers=member)).status_code == 403


async def test_a_permitted_member_queues_a_tree_on_the_runner(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    added = await _runner(c, admin)
    r = await _queue(c, dev, "m-runner")
    assert r.status_code == 201, r.text
    job = r.json()
    assert job["created_by"] == "dev@acme.io" and job["state"] == "queued"
    # the runner gets it, and a teammate who may use the runners can stop it
    key = {"Authorization": f"Bearer {added['secret']}"}
    (offered,) = (await c.get("/v1/machines/m-runner/jobs", headers=key)).json()["jobs"]
    assert offered["job_id"] == job["job_id"]
    other = who("ops@acme.io", "member")
    assert (await c.post(f"/v1/machine-jobs/{job['job_id']}/cancel",
                         headers=other)).status_code == 200
    # on the audit trail: who queued what on which runner
    trail = (await c.get("/v1/audit", headers=admin)).json()["items"]
    assert any(i["action"] == "runner_job" and i["who"] == "dev@acme.io"
               and i["target"] == "ci-box" for i in trail), trail


async def test_without_the_permission_a_member_is_refused(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    await _runner(c, admin)
    r = await c.put("/v1/permissions", headers=admin, json={"runners": {"members": False}})
    assert r.status_code == 200, r.text
    r = await _queue(c, dev, "m-runner")
    assert r.status_code == 403 and "team's runners" in r.json()["detail"]
    (m,) = (await c.get("/v1/machines", headers=dev)).json()["machines"]
    assert (m["team"], m["usable"], m["repos"]) == (True, False, [])
    # a viewer never; a person named in the permission may
    assert (await _queue(c, who("v@acme.io", "viewer"), "m-runner")).status_code == 403
    await c.put("/v1/permissions", headers=admin, json={"runners": {"people": ["dev@acme.io"]}})
    assert (await _queue(c, dev, "m-runner")).status_code == 201


async def test_a_personal_laptop_stays_its_owners(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    ada, bob = who("ada@acme.io", "member"), who("bob@acme.io", "member")
    await _runner(c, who("lead@acme.io", "admin"))
    key = (await c.post("/v1/keys/mine", headers=ada)).json()["secret"]
    assert (await _beat(c, key, "m-ada", "ada-laptop")).status_code == 200
    # bob may use the team's runners, not ada's laptop
    assert (await _queue(c, bob, "m-ada")).status_code == 403
    assert (await _queue(c, bob, "m-runner")).status_code == 201
    assert (await _queue(c, ada, "m-ada")).status_code == 201
    # nor does a runner key take a laptop's machine id over
    runner_key = (await c.post("/v1/runners", headers=who("lead@acme.io", "admin"))).json()
    assert (await _beat(c, runner_key["secret"], "m-ada", "evil")).status_code == 409


async def test_a_phone_cannot_pair_with_a_runner(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """Who chats with a runner is the workspace's permission (test_runner_chat),
    never a pairing that would outlive it."""
    admin = who("lead@acme.io", "admin")
    await _runner(c, admin)
    r = await c.post("/v1/remote/hosts/m-runner/pair", headers=admin,
                     json={"device_id": "d1", "label": "phone", "pubkey": "x" * 43})
    assert r.status_code == 404, r.text


async def test_removing_a_runner_revokes_its_key_and_drops_its_machine(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, dev = who("lead@acme.io", "admin"), who("dev@acme.io", "member")
    added = await _runner(c, admin)
    job = (await _queue(c, dev, "m-runner")).json()
    r = await c.delete(f"/v1/runners/{added['key_id']}", headers=admin)
    assert r.status_code == 200 and r.json()["machines"] == ["m-runner"]
    assert (await c.get("/v1/runners", headers=admin)).json()["runners"] == []
    assert (await c.get("/v1/machines", headers=dev)).json()["machines"] == []
    assert (await c.get(f"/v1/machine-jobs/{job['job_id']}", headers=dev)).json()["state"] \
        == "cancelled"
    # its key no longer reports, and no job goes to it
    assert (await _beat(c, added["secret"], "m-runner", "ci-box")).status_code == 401
    assert (await _queue(c, dev, "m-runner")).status_code == 404
    # a personal key is not a runner's to remove
    mine = (await c.post("/v1/keys/mine", headers=dev)).json()
    assert (await c.delete(f"/v1/runners/{mine['key_id']}", headers=admin)).status_code == 404


async def test_revoking_a_runner_key_anywhere_drops_its_machine(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """The owner's key list revokes it the same way Settings → runners does."""
    owner, dev = who("boss@acme.io", "owner"), who("dev@acme.io", "member")
    added = await _runner(c, who("lead@acme.io", "admin"))
    job = (await _queue(c, dev, "m-runner")).json()
    assert (await c.delete(f"/v1/keys/{added['key_id']}", headers=owner)).status_code == 200
    assert (await c.get("/v1/machines", headers=dev)).json()["machines"] == []
    assert (await c.get(f"/v1/machine-jobs/{job['job_id']}", headers=dev)).json()["state"] \
        == "cancelled"
    trail = (await c.get("/v1/audit", headers=owner)).json()["items"]
    assert any(i["action"] == "runner_removed" and i["target"] == added["key_id"] for i in trail)
