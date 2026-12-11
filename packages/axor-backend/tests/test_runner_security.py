"""A team runner's walls: who answers its jobs' asks (a responder or the
operator, never an API key); its jobs' agents report with a key of their own
that reaches nothing of the runner's; its sealing key is pinned and a new one
waits for an admin; who sees which machine jobs; what goes when it is removed."""
from __future__ import annotations

import base64
import hashlib
import pathlib
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import jwt
import pytest
from axor_backend.app import create_app
from axor_backend.ee.license import License
from axor_backend.tenancy import set_current_org
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

KID = "k1"
ORG = "org_team"
NODE = "codex-runner-1"
CMD = "cat ~/.aws/credentials"
HASH = hashlib.sha256(CMD.encode()).hexdigest()
TREE = {"task": "fix the failing test", "nodes": {"fix": {"agent": "codex"}}}


class _Push:
    def __init__(self, store: object) -> None:
        self.store = store
        self.sent: list[tuple[str, dict]] = []

    async def to_person(self, email: str, message: dict) -> int:
        self.sent.append((email, message))
        return 1

    async def to_workspace(self, message: object, *, debounce: str | None = None) -> int:
        self.sent.append(("*", message if isinstance(message, dict) else await message()))
        return 1

    def changed(self) -> None:
        pass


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
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/s.db",
                     operator_keys={}, allow_unsigned=True, api_token="master-x",
                     identity_jwks=jwks)
    async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://cp.test") as client:
        app.state.licenses[ORG] = License(ORG, "business", 1, "2999-01-01")
        app.state.push = _Push(app.state.store)
        app.state.notifier.push = app.state.push
        client.app = app  # type: ignore[attr-defined]
        client.priv = priv  # type: ignore[attr-defined]
        yield client


@pytest.fixture
def who(priv: Ed25519PrivateKey):  # noqa: ANN201
    def as_(email: str, role: str = "member") -> dict:
        now = int(time.time())
        token = jwt.encode({"iss": "axor-identity", "sub": f"usr_{email}", "eml": email,
                            "org": ORG, "role": role, "tier": "community",
                            "iat": now, "exp": now + 900}, priv, algorithm="EdDSA",
                           headers={"kid": KID})
        return {"Authorization": f"Bearer {token}"}
    return as_


def _pub(key: ec.EllipticCurvePrivateKey) -> str:
    raw = key.public_key().public_bytes(serialization.Encoding.X962,
                                        serialization.PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _bearer(secret: str) -> dict:
    return {"Authorization": f"Bearer {secret}"}


async def _runner(c: httpx.AsyncClient, who, machine_id: str = "m-runner",  # noqa: ANN001
                  seal: str | None = None) -> dict:
    added = (await c.post("/v1/runners", headers=who("lead@acme.io", "admin"))).json()
    key = _bearer(added["secret"])
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": machine_id, "host": "ci-box", "repo": "acme/api",
        "agents": ["codex"], "jobs": ["tree_run"], **({"seal_key": seal} if seal else {})})
    assert r.status_code == 200, r.text
    return {**key, "key_id": added["key_id"]}


async def _queue(c: httpx.AsyncClient, who, machine_id: str = "m-runner") -> str:  # noqa: ANN001
    r = await c.post("/v1/machine-jobs", headers=who("dev@acme.io"),
                     json={"machine_id": machine_id, "kind": "tree_run", "spec": TREE})
    assert r.status_code == 201, r.text
    return r.json()["job_id"]


async def _claim(c: httpx.AsyncClient, runner: dict, job: str,
                 machine_id: str = "m-runner") -> httpx.Response:
    return await c.post(f"/v1/machines/{machine_id}/jobs/{job}/claim",
                        headers={"Authorization": runner["Authorization"]})


async def _running(c: httpx.AsyncClient, who) -> tuple[dict, str, dict]:  # noqa: ANN001
    """A runner running a job dev@ queued: its key, the job, the job's key."""
    runner = await _runner(c, who)
    job = await _queue(c, who)
    r = await _claim(c, runner, job)
    assert r.status_code == 200, r.text
    return runner, job, _bearer(r.json()["job_key"])


async def _ask(c: httpx.AsyncClient, key: dict, job: str, node: str = NODE) -> httpx.Response:
    r = await c.post(f"/v1/plane/{node}/profile", headers=key, json={
        "kind": "coding", "agent": "codex", "developer": "runner-box", "job": job})
    assert r.status_code < 300, r.text
    return await c.post(f"/v1/coding/notes/{node}/ask", headers=key, json={
        "tool": "read", "args_hash": HASH, "detail": CMD, "rule": "secrets",
        "rule_what": "reads a secret", "sources": [], "job": job})


def _allow(ask_id: int) -> dict:
    return {"answer": "allow", "allow": {"payload": {
        "kind": "allow_once", "node_id": NODE, "ask_id": ask_id, "tool": "read",
        "args_hash": HASH, "rule": "secrets",
        "expires_ts": (datetime.now(UTC) + timedelta(minutes=15)).isoformat(),
        "ts": datetime.now(UTC).isoformat()}}}


# ── 1. on call: a responder or the operator, never a key ─────────────────────

async def test_an_api_key_neither_sees_nor_answers_a_runners_ask(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    _, job, job_key = await _running(c, who)
    await c.put("/v1/runners/machines/m-runner/responders", headers=who("lead@acme.io", "admin"),
                json={"people": ["ann@acme.io"]})
    r = await _ask(c, job_key, job)
    assert r.status_code == 201, r.text
    ask_id = r.json()["id"]
    # every member's own laptop key carries read, ingest and operate
    laptop = _bearer((await c.post("/v1/keys/mine", headers=who("eve@acme.io"))).json()["secret"])
    r = await c.post(f"/v1/coding/asks/{ask_id}/answer", headers=laptop, json=_allow(ask_id))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "not_on_call"
    assert (await c.get(f"/v1/coding/asks/{ask_id}", headers=laptop)).status_code == 403
    assert (await c.get("/v1/inbox", headers=laptop)).json()["asks"] == []
    # nor the job's own key, nor the runner's
    assert (await c.get(f"/v1/coding/asks/{ask_id}", headers=job_key)).status_code == 403
    # the responder sees and answers it
    assert [a["id"] for a in (await c.get("/v1/inbox", headers=who("ann@acme.io"))).json()[
        "asks"]] == [ask_id]
    r = await c.post(f"/v1/coding/asks/{ask_id}/answer", headers=who("ann@acme.io"),
                     json=_allow(ask_id))
    assert r.status_code == 200, r.text


# ── 2. a job's own key ───────────────────────────────────────────────────────

async def test_a_jobs_key_reports_for_its_job_and_reaches_nothing_of_the_runners(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, job, job_key = await _running(c, who)
    assert job_key["Authorization"] != runner["Authorization"]
    # what its agents need: their profile, telemetry-side notes, an ask for the job
    r = await _ask(c, job_key, job)
    assert r.status_code == 201, r.text
    assert (await c.get(f"/v1/coding/notes/{NODE}", headers=job_key)).status_code == 200
    # the ask went to the runner's on-call: the link is the job's
    trail = (await c.get("/v1/audit", headers=who("lead@acme.io", "admin"))).json()["items"]
    asked = next(i for i in trail if i["action"] == "ask_allow")
    assert asked["detail"]["job"] == job

    other = await _queue(c, who)
    refused = [
        await c.post("/v1/machines/heartbeat", headers=job_key,
                     json={"machine_id": "m-runner", "host": "x",
                           "seal_key": _pub(ec.generate_private_key(ec.SECP256R1()))}),
        await c.post("/v1/machines/heartbeat", headers=job_key, json={"machine_id": "m-new"}),
        await c.get("/v1/machines/m-runner/jobs", headers=job_key),
        await _claim(c, job_key, other),
        await c.post(f"/v1/machines/m-runner/jobs/{job}/progress", headers=job_key,
                     json={"progress": {"done": 1}}),
        await c.post(f"/v1/machines/m-runner/jobs/{job}/complete", headers=job_key,
                     json={"state": "done"}),
        await c.get("/v1/machine-jobs", headers=job_key),
        await c.get(f"/v1/machine-jobs/{job}", headers=job_key),
        await c.post("/v1/vault/creds/dispense", headers=job_key, json={}),
        await c.post("/v1/keys/mine", headers=job_key),
    ]
    assert [r.status_code for r in refused] == [403] * len(refused), [r.text for r in refused]
    # no machine was registered by it
    assert [m["machine_id"] for m in (await c.get("/v1/machines", headers=who(
        "lead@acme.io", "admin"))).json()["machines"]] == ["m-runner"]


async def test_a_jobs_key_reaches_what_its_sessions_and_tree_need(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, job, job_key = await _running(c, who)
    r = await _ask(c, job_key, job)
    assert r.status_code == 201 and r.json()["ask_id"] == r.json()["id"]
    # the tree's own node: its profile makes it the job's, then it heartbeats
    r = await c.post("/v1/plane/tree-node-1/profile", headers=job_key,
                     json={"kind": "tree", "agent": "tree"})
    assert r.status_code < 300, r.text
    ok = [
        await c.get(f"/v1/coding/notes/{NODE}", headers=job_key),
        await c.post(f"/v1/coding/notes/{NODE}/delivered", headers=job_key, json={"ids": []}),
        await c.get("/v1/coding/policy", headers=job_key),
        await c.get("/v1/coding/memory?repo=acme-api", headers=job_key),
        await c.post("/v1/trees/tree-abc", headers=job_key, json={"status": "running"}),
    ]
    assert all(r.status_code < 300 for r in ok), [(r.status_code, r.text) for r in ok]
    store = c.app.state.store  # type: ignore[attr-defined]
    set_current_org(ORG)
    assert (await store.get_setting("runner-nodes"))["tree-node-1"]["job"] == job
    # its desired-state subscription (a stream: the gate is asked, not the route)
    from axor_backend.auth import Principal, required_scope
    from axor_backend.routers.runners_api import job_key_refusal

    key = Principal(kind="key", key_id="k", scopes=frozenset({"ingest"}), job_id=job)
    assert key.may(required_scope("GET", "/v1/plane/tree-node-1/desired"))
    request = type("R", (), {"app": c.app})()  # type: ignore[attr-defined]
    assert await job_key_refusal(request, key, "/v1/plane/tree-node-1/desired") is None
    assert await job_key_refusal(request, key, "/v1/plane/someone-else/desired") is None
    assert await job_key_refusal(request, key, f"/v1/plane/{NODE}/telemetry") is None
    # once the runner said which tree run the job is, only that one
    r = await c.post(f"/v1/machines/m-runner/jobs/{job}/progress",
                     headers={"Authorization": runner["Authorization"]},
                     json={"progress": {"tree_run": "tree-abc"}})
    assert r.status_code == 200, r.text
    assert (await c.post("/v1/trees/tree-abc", headers=job_key,
                         json={"status": "running"})).status_code < 300
    assert (await c.post("/v1/trees/tree-other", headers=job_key,
                         json={"status": "running"})).status_code == 403


async def test_a_jobs_key_speaks_for_no_other_session(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    _, job, job_key = await _running(c, who)
    # a developer's own session
    laptop = _bearer((await c.post("/v1/keys/mine", headers=who("eve@acme.io"))).json()["secret"])
    r = await c.post("/v1/plane/eve-session/profile", headers=laptop, json={
        "kind": "coding", "agent": "codex", "developer": "eve-mac"})
    assert r.status_code < 300
    r = await c.post("/v1/plane/eve-session/profile", headers=job_key, json={
        "kind": "coding", "agent": "codex", "developer": "mallory-box", "job": job})
    assert r.status_code == 403
    assert (await c.get("/v1/coding/notes/eve-session", headers=job_key)).status_code == 403
    r = await c.post("/v1/coding/notes/eve-session/ask", headers=job_key, json={
        "tool": "read", "args_hash": HASH, "detail": CMD, "rule": "secrets"})
    assert r.status_code == 403
    r = await c.post("/v1/coding/memory/given", headers=job_key,
                     json={"node_id": "eve-session", "repo": "acme-api", "ids": []})
    assert r.status_code == 403


async def test_a_jobs_key_is_revoked_as_the_job_ends(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, job, job_key = await _running(c, who)
    assert (await _ask(c, job_key, job)).status_code == 201
    r = await c.post(f"/v1/machines/m-runner/jobs/{job}/complete",
                     headers={"Authorization": runner["Authorization"]}, json={"state": "done"})
    assert r.status_code == 200, r.text
    assert (await c.get(f"/v1/coding/notes/{NODE}", headers=job_key)).status_code == 401

    # cancelled: its agents stop being able to report at once
    job2 = await _queue(c, who)
    key2 = _bearer((await _claim(c, runner, job2)).json()["job_key"])
    assert (await c.get(f"/v1/coding/notes/{NODE}-2", headers=key2)).status_code == 200
    assert (await c.post(f"/v1/machine-jobs/{job2}/cancel",
                         headers=who("dev@acme.io"))).status_code == 200
    assert (await c.get(f"/v1/coding/notes/{NODE}-2", headers=key2)).status_code == 401
    await c.post(f"/v1/machines/m-runner/jobs/{job2}/complete",
                 headers={"Authorization": runner["Authorization"]}, json={"state": "cancelled"})

    # lost: the runner went quiet past its lease
    job3 = await _queue(c, who)
    key3 = _bearer((await _claim(c, runner, job3)).json()["job_key"])
    set_current_org(ORG)
    assert await c.app.state.store.expire_machine_jobs("9999-01-01") == 1  # type: ignore[attr-defined]
    assert (await c.get(f"/v1/coding/notes/{NODE}-3", headers=key3)).status_code == 401


async def test_removing_the_runner_revokes_its_jobs_keys_and_says_to_revoke_at_github(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, job, job_key = await _running(c, who)
    admin = who("lead@acme.io", "admin")
    await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                json={"people": ["ann@acme.io"]})
    assert (await _ask(c, job_key, job)).status_code == 201
    r = await c.delete(f"/v1/runners/{runner['key_id']}", headers=admin)
    assert r.status_code == 200
    assert "revoke the token itself at GitHub" in r.json()["github_token"]
    assert (await c.get(f"/v1/coding/notes/{NODE}", headers=job_key)).status_code == 401
    assert (await c.get("/v1/machines/m-runner/jobs",
                        headers={"Authorization": runner["Authorization"]})).status_code == 401
    # its node links and its on-call went with it
    store = c.app.state.store  # type: ignore[attr-defined]
    set_current_org(ORG)
    assert NODE not in (await store.get_setting("runner-nodes") or {})
    assert "m-runner" not in (await store.get_setting("runner-responders") or {})


async def test_a_runner_runs_one_job_at_a_time(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, job, _ = await _running(c, who)
    second = await _queue(c, who)
    r = await _claim(c, runner, second)
    assert r.status_code == 409 and "still running" in r.text
    await c.post(f"/v1/machines/m-runner/jobs/{job}/complete",
                 headers={"Authorization": runner["Authorization"]}, json={"state": "done"})
    assert (await _claim(c, runner, second)).status_code == 200


async def test_a_swarm_host_runs_beside_a_runners_jobs(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner = await _runner(c, who)
    r = await c.post("/v1/machines/heartbeat", headers={"Authorization": runner["Authorization"]},
                     json={"machine_id": "m-runner", "host": "ci-box", "repo": "acme/api",
                           "agents": ["codex"], "jobs": ["tree_run", "swarm_host"],
                           "swarm_key": "ab" * 32})
    assert r.status_code == 200, r.text
    dev = who("dev@acme.io")
    r = await c.post("/v1/swarms/bot/spec", headers=dev, json={
        "doc": {"swarm": "bot", "version": 1,
                "pools": [{"name": "p", "hosts": ["m-runner"], "slots_per_host": 2}]},
        "pubkey": "cd" * 32, "sig": "00"})
    assert r.status_code == 201, r.text
    r = await c.post("/v1/machine-jobs", headers=dev, json={
        "machine_id": "m-runner", "kind": "swarm_host",
        "spec": {"swarm": "bot", "federation": "ef" * 32, "operators": ["cd" * 32]}})
    assert r.status_code == 201, r.text
    host = r.json()["job_id"]
    job = await _queue(c, who)
    assert (await _claim(c, runner, job)).status_code == 200
    assert (await _claim(c, runner, host)).status_code == 200    # beside the running tree
    await c.post(f"/v1/machines/m-runner/jobs/{job}/complete",
                 headers={"Authorization": runner["Authorization"]}, json={"state": "done"})
    second = await _queue(c, who)
    assert (await _claim(c, runner, second)).status_code == 200  # the host is not "a job"


async def test_revoking_the_teams_keys_takes_the_runner_off(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, _, job_key = await _running(c, who)
    r = await c.delete(f"/v1/keys/of/team:{ORG}", headers=who("boss@acme.io", "owner"))
    assert r.status_code == 200 and r.json()["revoked"] == [runner["key_id"]]
    admin = who("lead@acme.io", "admin")
    assert (await c.get("/v1/machines", headers=admin)).json()["machines"] == []
    assert (await c.get(f"/v1/coding/notes/{NODE}", headers=job_key)).status_code == 401
    jobs = (await c.get("/v1/machine-jobs", headers=admin)).json()["jobs"]
    assert [j["cancel_requested"] for j in jobs] == [True]


# ── 3. the sealing key: pinned, a new one waits for an admin ─────────────────

async def test_a_runners_new_key_waits_for_an_admin(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    first = _pub(ec.generate_private_key(ec.SECP256R1()))
    runner = await _runner(c, who, seal=first)
    second = _pub(ec.generate_private_key(ec.SECP256R1()))
    r = await c.post("/v1/machines/heartbeat", headers={"Authorization": runner["Authorization"]},
                     json={"machine_id": "m-runner", "host": "ci-box", "seal_key": second})
    assert r.status_code == 200
    (m,) = (await c.get("/v1/runners", headers=admin)).json()["runners"][0]["machines"]
    assert m["seal_key"] == first
    fp = m["seal_key_fingerprint"]
    assert len(fp.split()) == 5 and all(len(g) == 4 for g in fp.split())
    raw = base64.urlsafe_b64decode(first + "=" * (-len(first) % 4))
    assert fp.replace(" ", "") == hashlib.sha256(raw).hexdigest()[:20]
    assert m["pending_seal_key"]["key"] == second and m["pending_seal_key"]["fingerprint"] != fp

    path = "/v1/runners/machines/m-runner/seal-key"
    assert (await c.post(f"{path}/accept", headers=who("dev@acme.io"),
                         json={"key": second})).status_code == 403
    assert (await c.post(f"{path}/accept", headers=admin, json={"key": first})).status_code == 409
    # rejected: the runner keeps its key
    r = await c.post(f"{path}/reject", headers=admin, json={"key": second})
    assert r.status_code == 200 and r.json()["seal_key"] == first
    (m,) = (await c.get("/v1/runners", headers=admin)).json()["runners"][0]["machines"]
    assert m["pending_seal_key"] is None and m["seal_key"] == first
    # reported again, and accepted this time
    await c.post("/v1/machines/heartbeat", headers={"Authorization": runner["Authorization"]},
                 json={"machine_id": "m-runner", "host": "ci-box", "seal_key": second})
    r = await c.post(f"{path}/accept", headers=admin, json={"key": second})
    assert r.status_code == 200 and r.json()["seal_key"] == second
    acts = [i["action"] for i in (await c.get("/v1/audit", headers=admin)).json()["items"]]
    for act in ("runner_seal_key_pinned", "runner_seal_key_reported",
                "runner_seal_key_rejected", "runner_seal_key_accepted"):
        assert act in acts, acts


# ── 5. who sees which machine jobs ───────────────────────────────────────────

async def test_machine_jobs_are_seen_by_whom_they_concern(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    runner, team_job, _ = await _running(c, who)
    ada = who("ada@acme.io")
    ada_key = _bearer((await c.post("/v1/keys/mine", headers=ada)).json()["secret"])
    r = await c.post("/v1/machines/heartbeat", headers=ada_key, json={
        "machine_id": "m-ada", "host": "ada-mac", "agents": ["codex"], "jobs": ["tree_run"],
        "repo": "acme/api"})
    assert r.status_code == 200
    ada_job = (await c.post("/v1/machine-jobs", headers=ada, json={
        "machine_id": "m-ada", "kind": "tree_run", "spec": TREE})).json()["job_id"]

    def ids(r: httpx.Response) -> set[str]:
        return {j["job_id"] for j in r.json()["jobs"]}

    store = c.app.state.store  # type: ignore[attr-defined]
    set_current_org(ORG)
    assert {j["job_id"] for j in await store.list_machine_jobs()} == {team_job, ada_job}
    assert ids(await c.get("/v1/machine-jobs", headers=ada)) == {team_job, ada_job}
    # dev may use the runners: theirs, not ada's laptop
    assert ids(await c.get("/v1/machine-jobs", headers=who("dev@acme.io"))) == {team_job}
    assert (await c.get(f"/v1/machine-jobs/{ada_job}",
                        headers=who("dev@acme.io"))).status_code == 404
    # a viewer may not use the runners
    assert ids(await c.get("/v1/machine-jobs", headers=who("v@acme.io", "viewer"))) == set()
    # a key: only its own machine's
    assert ids(await c.get("/v1/machine-jobs", headers=ada_key)) == {ada_job}
    runner_key = {"Authorization": runner["Authorization"]}
    assert ids(await c.get("/v1/machine-jobs", headers=runner_key)) == {team_job}
    assert (await c.get(f"/v1/machine-jobs/{team_job}", headers=ada_key)).status_code == 404


# ── 6. people: admins and responders follow identity ─────────────────────────

async def _identity(c: httpx.AsyncClient, action: str, email: str, **detail: str) -> None:
    """What the login service tells the plane, on its own token for the workspace."""
    now = int(time.time())
    token = jwt.encode({"iss": "axor-identity", "sub": "svc_identity", "eml": "",
                        "org": ORG, "role": "admin", "tier": "community",
                        "iat": now, "exp": now + 120}, c.priv,  # type: ignore[attr-defined]
                       algorithm="EdDSA", headers={"kid": KID})
    r = await c.post("/v1/audit/identity", headers={"Authorization": f"Bearer {token}"}, json={
        "action": action, "target": email, "who": "boss@acme.io", "detail": detail})
    assert r.status_code == 204, r.text


async def test_a_demoted_or_removed_person_is_taken_off_call(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    await _runner(c, who)
    await c.get("/v1/runners", headers=admin)
    await c.get("/v1/inbox", headers=who("old@acme.io", "admin"))
    assert (await c.get("/v1/runners", headers=admin)).json()["admins"] == [
        "lead@acme.io", "old@acme.io"]
    await _identity(c, "member_role", "old@acme.io", **{"from": "admin", "to": "member"})
    assert (await c.get("/v1/runners", headers=admin)).json()["admins"] == ["lead@acme.io"]

    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io", "bob@acme.io"]})
    assert r.status_code == 200
    await _identity(c, "member_removed", "bob@acme.io")
    (m,) = (await c.get("/v1/runners", headers=admin)).json()["runners"][0]["machines"]
    assert m["responders"] == ["ann@acme.io"]
    # and not put back on call
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io", "bob@acme.io"]})
    assert r.status_code == 400 and "bob@acme.io" in r.text
    await _identity(c, "member_role", "ann@acme.io", **{"from": "member", "to": "viewer"})
    (m,) = (await c.get("/v1/runners", headers=admin)).json()["runners"][0]["machines"]
    assert m["responders"] == []


async def test_responders_are_members_who_can_answer(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    await _runner(c, who)

    async def members(request: object) -> dict[str, str]:
        return {"lead@acme.io": "admin", "ann@acme.io": "member", "v@acme.io": "viewer"}
    c.app.state.runner_members = members  # type: ignore[attr-defined]
    for bad in (["v@acme.io"], ["stranger@else.io"], ["ann@acme.io", "v@acme.io"]):
        r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                        json={"people": bad})
        assert r.status_code == 400, bad
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["Ann@acme.io", "lead@acme.io"]})
    assert r.status_code == 200 and r.json()["responders"] == ["ann@acme.io", "lead@acme.io"]


# ── on Community the admins are on call, whatever was named before ──────────

async def test_on_community_the_admins_are_on_call_and_the_named_list_waits(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin, ann = who("lead@acme.io", "admin"), who("ann@acme.io")
    _, job, job_key = await _running(c, who)
    await c.get("/v1/runners", headers=admin)   # the plane learns its admin
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io"]})
    assert r.status_code == 200
    licenses = c.app.state.licenses  # type: ignore[attr-defined]
    paid = licenses.pop(ORG)            # the workspace drops to Community
    push = c.app.state.push  # type: ignore[attr-defined]
    r = await _ask(c, job_key, job)
    assert r.status_code == 201, r.text
    ask_id = r.json()["id"]
    assert [e for e, _ in push.sent] == ["lead@acme.io"]
    assert (await c.get(f"/v1/coding/asks/{ask_id}", headers=ann)).status_code == 403
    assert [a["id"] for a in (await c.get("/v1/inbox", headers=admin)).json()["asks"]] == [ask_id]
    await c.app.state.notifier.emit("refused", NODE, {"tool": "read"})  # type: ignore[attr-defined]
    assert [e for e, _ in push.sent] == ["lead@acme.io", "lead@acme.io"]
    # the named list is kept: back on a paid plan, ann is on call again
    set_current_org(ORG)
    assert (await c.app.state.store.get_setting("runner-responders"))[  # type: ignore[attr-defined]
        "m-runner"] == ["ann@acme.io"]
    licenses[ORG] = paid
    assert (await c.get(f"/v1/coding/asks/{ask_id}", headers=ann)).status_code == 200
    assert (await c.get(f"/v1/coding/asks/{ask_id}", headers=admin)).status_code == 403
