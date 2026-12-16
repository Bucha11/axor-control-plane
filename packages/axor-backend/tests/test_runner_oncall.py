"""On call for a team runner: a call a rule refused in a runner's job goes to
every one of the runner's responders; the first answer wins, the others see who
answered; the audit says who decided and for whom the job ran."""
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
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

KID = "k1"
ORG = "org_team"
NODE = "codex-runner-1"
CMD = "cat ~/.aws/credentials"
HASH = hashlib.sha256(CMD.encode()).hexdigest()
TREE = {"task": "fix the failing test", "nodes": {"fix": {"agent": "codex"}}}


class _Push:
    """Push as the plane uses it: who got what."""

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
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/o.db",
                     operator_keys={}, allow_unsigned=True, api_token="master-x",
                     identity_jwks=jwks)
    async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://cp.test") as client:
        app.state.licenses[ORG] = License(ORG, "business", 1, "2999-01-01")
        app.state.push = _Push(app.state.store)
        app.state.notifier.push = app.state.push
        client.app = app  # type: ignore[attr-defined]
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


async def _running_job(c: httpx.AsyncClient, who) -> tuple[dict, str]:  # noqa: ANN001
    """A runner, and a job dev@ queued on it that the runner is running."""
    added = (await c.post("/v1/runners", headers=who("lead@acme.io", "admin"))).json()
    key = {"Authorization": f"Bearer {added['secret']}"}
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-runner", "host": "ci-box", "repo": "acme/api",
        "agents": ["codex"], "jobs": ["tree_run"]})
    assert r.status_code == 200, r.text
    job = (await c.post("/v1/machine-jobs", headers=who("dev@acme.io"), json={
        "machine_id": "m-runner", "kind": "tree_run", "spec": TREE})).json()
    claimed = await c.post(f"/v1/machines/m-runner/jobs/{job['job_id']}/claim", headers=key)
    assert claimed.status_code == 200, claimed.text
    return key, job["job_id"]


async def _ask(c: httpx.AsyncClient, key: dict, job: str | None) -> int:
    r = await c.post(f"/v1/plane/{NODE}/profile", headers=key, json={
        "kind": "coding", "agent": "codex", "developer": "runner-box",
        **({"job": job} if job else {})})
    assert r.status_code < 300, r.text
    r = await c.post(f"/v1/coding/notes/{NODE}/ask", headers=key, json={
        "tool": "read", "args_hash": HASH, "detail": CMD, "rule": "secrets",
        "rule_what": "reads a secret", "sources": [], **({"job": job} if job else {})})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _allow(ask_id: int) -> dict:
    return {"answer": "allow", "allow": {"payload": {
        "kind": "allow_once", "node_id": NODE, "ask_id": ask_id, "tool": "read",
        "args_hash": HASH, "rule": "secrets",
        "expires_ts": (datetime.now(UTC) + timedelta(minutes=15)).isoformat(),
        "ts": datetime.now(UTC).isoformat()}}}


async def test_every_responder_is_asked_and_the_first_answer_wins(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    admin = who("lead@acme.io", "admin")
    ann, bob, dev = who("ann@acme.io"), who("bob@acme.io"), who("dev@acme.io")
    key, job = await _running_job(c, who)
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["Ann@acme.io", "bob@acme.io"]})
    assert r.status_code == 200 and r.json()["responders"] == ["ann@acme.io", "bob@acme.io"]
    (runner,) = (await c.get("/v1/runners", headers=admin)).json()["runners"]
    assert runner["machines"][0]["responders"] == ["ann@acme.io", "bob@acme.io"]

    ask_id = await _ask(c, key, job)
    push = c.app.state.push  # type: ignore[attr-defined]
    asked = [(e, m["kind"]) for e, m in push.sent]
    assert asked == [("ann@acme.io", "allow_ask"), ("bob@acme.io", "allow_ask")]

    # both see it in their inbox; the one who queued it is not on call
    for h in (ann, bob):
        assert [a["id"] for a in (await c.get("/v1/inbox", headers=h)).json()["asks"]] == [ask_id]
    assert (await c.get("/v1/inbox", headers=dev)).json()["asks"] == []
    r = await c.get(f"/v1/coding/asks/{ask_id}", headers=dev)
    assert r.status_code == 403 and r.json()["detail"]["code"] == "not_on_call"
    card = (await c.get(f"/v1/coding/asks/{ask_id}", headers=ann)).json()
    assert (card["runner"], card["asked_for"]) == ("ci-box", "dev@acme.io")

    # ann allows it once; bob's answer is too late and says who answered
    r = await c.post(f"/v1/coding/asks/{ask_id}/answer", headers=ann, json=_allow(ask_id))
    assert r.status_code == 200, r.text
    r = await c.post(f"/v1/coding/asks/{ask_id}/answer", headers=bob,
                     json={"answer": "refuse", "text": "no"})
    assert r.status_code == 409
    assert r.json()["detail"] == {"code": "answered", "by": "ann@acme.io",
                                  "detail": "already answered by ann@acme.io: allowed"}
    seen = (await c.get(f"/v1/coding/asks/{ask_id}", headers=bob)).json()
    assert (seen["status"], seen["answered_by"]) == ("allowed", "ann@acme.io")

    # the runner's agent gets the allow, and the job goes on
    notes = (await c.get(f"/v1/coding/notes/{NODE}", headers=key)).json()["notes"]
    assert any(n.get("allow") for n in notes), notes

    trail = (await c.get("/v1/audit", headers=admin)).json()["items"]
    allowed = next(i for i in trail if i["action"] == "allow_once")
    assert allowed["who"] == "ann@acme.io"
    assert allowed["detail"]["decided_by"] == "ann@acme.io"
    assert allowed["detail"]["asked_for"] == "dev@acme.io"
    assert allowed["target"] == NODE and allowed["detail"]["job"] == job


async def test_a_runner_naming_nobody_asks_its_admins(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    key, job = await _running_job(c, who)
    # the plane learns its admins as they use it
    await c.get("/v1/runners", headers=who("lead@acme.io", "admin"))
    await c.get("/v1/inbox", headers=who("boss@acme.io", "owner"))
    await c.get("/v1/inbox", headers=who("dev@acme.io"))
    await _ask(c, key, job)
    push = c.app.state.push  # type: ignore[attr-defined]
    assert sorted(e for e, _ in push.sent) == ["boss@acme.io", "lead@acme.io"]


async def test_a_runner_jobs_incident_pushes_its_responders(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    key, job = await _running_job(c, who)
    await c.put("/v1/runners/machines/m-runner/responders", headers=who("lead@acme.io", "admin"),
                json={"people": ["ann@acme.io"]})
    r = await c.post(f"/v1/plane/{NODE}/profile", headers=key, json={
        "kind": "coding", "agent": "codex", "developer": "runner-box", "job": job})
    assert r.status_code < 300, r.text
    await c.app.state.notifier.emit("refused", NODE, {"tool": "read"})  # type: ignore[attr-defined]
    push = c.app.state.push  # type: ignore[attr-defined]
    assert [e for e, _ in push.sent] == ["ann@acme.io"]
    # another agent's refusal rings no phone (the Inbox has it); a dangerous
    # call let through goes to the workspace, as before
    await c.app.state.notifier.emit("refused", "someone-else", {"tool": "read"})  # type: ignore[attr-defined]
    assert [e for e, _ in push.sent] == ["ann@acme.io"]
    await c.app.state.notifier.emit(  # type: ignore[attr-defined]
        "dangerous_let_through", "someone-else", {"call": "rm -rf build"})
    assert [e for e, _ in push.sent] == ["ann@acme.io", "*"]


async def test_only_the_runner_itself_names_its_job(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """A personal key that says a runner's job is not routed to its on-call:
    its developer is asked, as before."""
    _, job = await _running_job(c, who)
    mine = (await c.post("/v1/keys/mine", headers=who("eve@acme.io"))).json()["secret"]
    await _ask(c, {"Authorization": f"Bearer {mine}"}, job)
    push = c.app.state.push  # type: ignore[attr-defined]
    assert [e for e, _ in push.sent] == ["eve@acme.io"]


async def test_only_an_admin_picks_the_responders(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    await _running_job(c, who)
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=who("dev@acme.io"),
                    json={"people": ["dev@acme.io"]})
    assert r.status_code == 403
    r = await c.put("/v1/runners/machines/m-nope/responders",
                    headers=who("lead@acme.io", "admin"), json={"people": []})
    assert r.status_code == 404
    r = await c.put("/v1/runners/machines/m-runner/responders",
                    headers=who("lead@acme.io", "admin"), json={"people": ["not-an-email"]})
    assert r.status_code == 400


async def test_on_the_free_plan_one_runner_on_call_to_its_admins(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """Community: one runner, and its admins answer its asks. A second runner,
    or picking who is on call, is the Coding plan — refused with 402; clearing
    the list back to the admins is not. A paid rung has no runner limit."""
    app = c.app  # type: ignore[attr-defined]
    del app.state.licenses[ORG]
    admin = who("lead@acme.io", "admin")
    key, _ = await _running_job(c, who)
    r = await c.post("/v1/runners", headers=admin)
    assert r.status_code == 402
    assert r.json()["detail"]["error"] == "plan_required"
    assert "Coding plan" in r.json()["detail"]["detail"]
    assert len((await c.get("/v1/runners", headers=admin)).json()["runners"]) == 1

    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io"]})
    assert r.status_code == 402 and "Coding plan" in r.json()["detail"]["detail"]
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": []})
    assert r.status_code == 200 and r.json()["responders"] == []

    app.state.licenses[ORG] = License(ORG, "coding", 1, "2999-01-01")
    for _ in range(2):
        assert (await c.post("/v1/runners", headers=admin)).status_code == 201
    assert len((await c.get("/v1/runners", headers=admin)).json()["runners"]) == 3
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io"]})
    assert r.status_code == 200 and r.json()["responders"] == ["ann@acme.io"]
