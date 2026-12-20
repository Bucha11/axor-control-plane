"""A team runner's job, seen only by whom it concerns: its refusals (the job's
commands and its task) reach the runner's on-call — not every member and
viewer in Inbox, Incidents and the needs-you counts; its sessions read as the
runner's, for whoever queued the job, never as a laptop developer's; and
removing the runner ends its running job and closes its open asks at once."""
from __future__ import annotations

import base64
import hashlib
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
NODE = "claude-code-build-box-1a2b3c4d"
CMD = "printenv GH_TOKEN"
HASH = hashlib.sha256(CMD.encode()).hexdigest()
TREE = {"task": "Run exactly `printenv GH_TOKEN`", "nodes": {"fix": {"agent": "claude-code"}}}
SHARED_DEV = "dev-buildbox"   # the opaque id the runner's host shares with mia's laptop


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
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/v.db",
                     operator_keys={}, allow_unsigned=True, api_token="master-x",
                     identity_jwks=jwks)
    async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://cp.test") as client:
        app.state.licenses[ORG] = License(ORG, "business", 1, "2999-01-01")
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


async def _runner_job(c: httpx.AsyncClient, who) -> tuple[dict, dict, str]:  # noqa: ANN001
    """A runner `build-box`, ann on call; mia's laptop shares its developer id;
    bob queued a job the runner runs. The runner's key, the job's key, the job."""
    admin = who("lead@acme.io", "admin")
    added = (await c.post("/v1/runners", headers=admin)).json()
    key = {"Authorization": f"Bearer {added['secret']}", "X-Key-Id": added["key_id"]}
    r = await c.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-runner", "host": "build-box", "repo": "acme/api",
        "agents": ["claude-code"], "jobs": ["tree_run"]})
    assert r.status_code == 200, r.text
    r = await c.put("/v1/runners/machines/m-runner/responders", headers=admin,
                    json={"people": ["ann@acme.io"]})
    assert r.status_code == 200, r.text
    # mia's own laptop reports under the developer id the build box derives too
    mia = (await c.post("/v1/keys/mine", headers=who("mia@acme.io"))).json()["secret"]
    r = await c.post("/v1/plane/claude-code-mia-1/profile",
                     headers={"Authorization": f"Bearer {mia}"},
                     json={"kind": "coding", "agent": "claude-code", "developer": SHARED_DEV})
    assert r.status_code < 300, r.text
    job = (await c.post("/v1/machine-jobs", headers=who("bob@acme.io"), json={
        "machine_id": "m-runner", "kind": "tree_run", "spec": TREE})).json()["job_id"]
    claimed = await c.post(f"/v1/machines/m-runner/jobs/{job}/claim", headers=key)
    assert claimed.status_code == 200, claimed.text
    job_key = {"Authorization": f"Bearer {claimed.json()['job_key']}"}
    r = await c.post(f"/v1/plane/{NODE}/profile", headers=job_key, json={
        "kind": "coding", "agent": "claude-code", "developer": SHARED_DEV, "job": job})
    assert r.status_code < 300, r.text
    await c.post(f"/v1/plane/{NODE}/title", headers=job_key,
                 json={"title": "Task: Run exactly `printenv GH_TOKEN`"})
    return key, job_key, job


async def _refused(c: httpx.AsyncClient, key: dict, node: str = NODE) -> None:
    """A call the secrets rule refused, as the sidecar reports it."""
    r = await c.post(f"/v1/plane/{node}/telemetry", headers=key, json={
        "run_id": f"{node}-r", "scenario": "live", "events": [{
            "schema_version": "1.0", "seq": 1, "node_id": node, "kind": "tool_call",
            "ts": "2026-12-06T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": "deny", "payload": {
                "tool": "Bash", "args": {"command": CMD},
                "reason": "axor: rule 'secrets' refuses printing a secret"}}]})
    assert r.status_code == 202, r.text


async def _ask(c: httpx.AsyncClient, key: dict, job: str) -> int:
    r = await c.post(f"/v1/coding/notes/{NODE}/ask", headers=key, json={
        "tool": "Bash", "args_hash": HASH, "detail": CMD, "rule": "secrets",
        "rule_what": "prints a secret", "sources": [], "job": job})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_a_runners_refusals_reach_only_its_on_call(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    _, job_key, job = await _runner_job(c, who)
    await _refused(c, job_key)
    ask_id = await _ask(c, job_key, job)
    ann, bob = who("ann@acme.io"), who("bob@acme.io")
    vic, mia = who("vic@acme.io", "viewer"), who("mia@acme.io")

    # ann is on call: the ask, the incident, the counts — the card says where
    box = (await c.get("/v1/inbox", headers=ann)).json()
    [ask] = box["asks"]
    assert (ask["id"], ask["rule"], ask["runner"], ask["asked_for"]) == (
        ask_id, "secrets", "build-box", "bob@acme.io")
    assert [i["node_id"] for i in box["incidents"]["items"]] == [NODE]
    # the ask waits, the incident is only to look at; a node counts what waits
    assert (box["total"], box["waiting"], box["to_look"]) == (2, 1, 1)
    assert box["nodes"] == {NODE: 1}
    listed = (await c.get("/v1/incidents", headers=ann)).json()
    assert [i["node_id"] for i in listed["items"]] == [NODE]
    assert listed["needs_a_look"] == 1

    # bob queued it, mia shares its developer id, vic only reads: none on call
    for h in (bob, vic, mia):
        box = (await c.get("/v1/inbox", headers=h)).json()
        assert box["asks"] == [] and box["incidents"] == {
            "new": 0, "items": [], "caught": {"new": 0, "items": []}}
        assert box["total"] == 0 and box["nodes"] == {}
        listed = (await c.get("/v1/incidents", headers=h)).json()
        assert listed["items"] == [] and listed["needs_a_look"] == 0
        assert sum(listed["counts"].values()) == 0
    item = (await c.get("/v1/incidents", headers=ann)).json()["items"][0]["id"]
    r = await c.put("/v1/incidents/status", headers=bob, json={"id": item, "status": "looked_at"})
    assert r.status_code == 403 and r.json()["detail"]["code"] == "not_on_call"

    # another session's incident is everyone's, as before
    mine = (await c.post("/v1/keys/mine", headers=bob)).json()["secret"]
    await _refused(c, {"Authorization": f"Bearer {mine}"}, node="claude-code-bob-1")
    for h in (bob, vic):
        assert [i["node_id"] for i in (await c.get("/v1/incidents", headers=h)).json()["items"]] \
            == ["claude-code-bob-1"]


async def test_a_runners_session_is_the_runners_for_the_job(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """The build box derives the developer id mia's laptop is bound to: its
    job's session read as mia's ("mia@acme.io" on its incident). It is the
    runner's, for the job bob queued — and not mia's to steer or pair on."""
    _, job_key, job = await _runner_job(c, who)
    r = await c.post(f"/v1/plane/{NODE}/telemetry", headers=job_key, json={
        "run_id": f"{NODE}-hb", "scenario": "live", "events": [{
            "seq": 0, "kind": "heartbeat", "payload": {
                "applied_version": 0, "level": "NORMAL", "budget_remaining": None}}]})
    assert r.status_code == 202, r.text
    nodes = {n["node_id"]: n for n in (await c.get(
        "/v1/plane/nodes", headers=who("lead@acme.io", "admin"))).json()}
    profile = nodes[NODE]["profile"]
    assert profile["developer"] == "runner:m-runner"
    assert profile["runner"] == {"host": "build-box", "job": job, "asked_for": "bob@acme.io"}
    # mia's own laptop session is still hers
    from axor_backend.tenancy import set_current_org

    set_current_org(ORG)
    kinds = await c.app.state.store.node_kinds()  # type: ignore[attr-defined]
    assert kinds["claude-code-mia-1"]["developer"] == "mia@acme.io"
    assert kinds[NODE]["developer"] == "runner:m-runner"
    # nobody binds a runner's sessions to a person
    r = await c.put("/v1/identities/runner:m-runner", headers=who("boss@acme.io", "owner"),
                    json={"email": "mia@acme.io"})
    assert r.status_code in (400, 404)
    # and a runner takes no developer seat: runners are not billed
    from datetime import UTC, datetime

    day = datetime.now(UTC).date().isoformat()
    usage = await c.app.state.store.developer_usage(day, day)  # type: ignore[attr-defined]
    assert not any(d["developer"].startswith("runner:") for d in usage["developers"])
    ent = (await c.get("/v1/license/entitlements", headers=who("lead@acme.io", "admin"))).json()
    assert "runner:m-runner" not in str(ent.get("locked", {}))


async def test_removing_a_runner_ends_its_job_and_closes_its_asks(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    key, job_key, job = await _runner_job(c, who)
    await _refused(c, job_key)
    ask_id = await _ask(c, job_key, job)
    admin, ann = who("lead@acme.io", "admin"), who("ann@acme.io")
    await c.get("/v1/inbox", headers=admin)   # the plane learns its admins
    r = await c.delete(f"/v1/runners/{key['X-Key-Id']}", headers=admin)
    assert r.status_code == 200, r.text

    # not "running" until its lease lapses: ended now, said why
    [ended] = (await c.get("/v1/machine-jobs", headers=admin)).json()["jobs"]
    assert ended["job_id"] == job and ended["state"] == "cancelled"
    assert "runner was removed" in ended["error"]
    # its ask waits for nobody: closed, and nobody can allow it now
    card = (await c.get(f"/v1/coding/asks/{ask_id}", headers=admin)).json()
    assert "status" in card, card
    assert card["status"] == "refused" and card["answered_by"] == "the runner's removal"
    assert (await c.get("/v1/inbox", headers=ann)).json()["asks"] == []
    r = await c.post(f"/v1/coding/asks/{ask_id}/answer", headers=admin,
                     json={"answer": "refuse", "text": "no"})
    assert r.status_code == 409

    # its incident stays with whom is on call for it now (the admins), not everyone
    assert [i["node_id"] for i in (await c.get("/v1/incidents", headers=admin)).json()["items"]] \
        == [NODE]
    for h in (ann, who("bob@acme.io"), who("vic@acme.io", "viewer")):
        assert (await c.get("/v1/incidents", headers=h)).json()["items"] == []
        assert (await c.get("/v1/inbox", headers=h)).json()["total"] == 0


async def test_revoking_the_teams_keys_ends_the_running_job(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    _, _, job = await _runner_job(c, who)
    r = await c.delete(f"/v1/keys/of/team:{ORG}", headers=who("boss@acme.io", "owner"))
    assert r.status_code == 200, r.text
    [ended] = (await c.get("/v1/machine-jobs", headers=who("lead@acme.io", "admin"))).json()["jobs"]
    assert (ended["job_id"], ended["state"]) == (job, "cancelled")


async def test_a_runners_job_is_read_only_by_whom_it_concerns(c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """Agents, a run's steps and replay, step search and the lists: a runner's
    job's session is read by whoever may use the runners, who queued it, its
    on-call and the operator — not a viewer, a member the runners were taken
    from, or any key but the runner's own."""
    key, job_key, _ = await _runner_job(c, who)
    await _refused(c, job_key)
    run = f"{NODE}-r"
    # the job's sidecar heartbeats: its session is on the Agents list
    r = await c.post(f"/v1/plane/{NODE}/telemetry", headers=job_key, json={
        "run_id": NODE, "events": [{
            "schema_version": "1.0", "seq": 0, "node_id": NODE, "kind": "heartbeat",
            "ts": "2026-12-06T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"applied_version": 0, "level": "NORMAL"}}]})
    assert r.status_code == 202, r.text
    admin = who("lead@acme.io", "admin")
    r = await c.put("/v1/permissions", headers=admin, json={"runners": {"members": False}})
    assert r.status_code == 200, r.text
    mia_key = {"Authorization": "Bearer " + (await c.post(
        "/v1/keys/mine", headers=who("mia@acme.io"))).json()["secret"]}

    reads = (f"/v1/plane/{NODE}/runs", f"/v1/plane/{NODE}/journal",
             f"/v1/runs/{run}/events", f"/v1/runs/{run}/subgraph")

    async def sees(h: dict) -> bool:
        codes = {p: (await c.get(p, headers=h)).status_code for p in reads}
        nodes = [n["node_id"] for n in (await c.get("/v1/plane/nodes", headers=h)).json()]
        runs = [x["run_id"] for x in (await c.get("/v1/runs", headers=h)).json()]
        steps = (await c.get("/v1/runs/search", headers=h, params={"text": "printenv"})).json()
        listed = NODE in nodes, run in runs, bool(steps["steps"])
        if all(v == 403 for v in codes.values()):
            assert listed == (False, False, False), listed
            return False
        assert 403 not in codes.values(), codes
        assert listed == (True, True, True), listed
        return True

    # vic only reads; mia's runners were taken from her; mia's laptop key
    for h in (who("vic@acme.io", "viewer"), who("mia@acme.io"), mia_key):
        assert not await sees(h)
    r = await c.get(f"/v1/replay/{run}", headers=who("vic@acme.io", "viewer"))
    assert r.json()["detail"]["code"] == "runner_job"
    # bob queued it, ann is on call, the admin may use the runners
    for h in (who("bob@acme.io"), who("ann@acme.io"), admin):
        assert await sees(h)
    # replay too (before it says whether there is one to replay)
    assert (await c.get(f"/v1/replay/{run}", headers=who("mia@acme.io"))).status_code == 403
    # the runner's own key reads its job's session
    assert (await c.get(f"/v1/plane/{NODE}/runs", headers=key)).status_code == 200


async def test_the_header_search_hides_a_runners_job_as_the_lists_do(
        c: httpx.AsyncClient, who) -> None:  # noqa: ANN001
    """routers/search_api: the job's session (its title says printenv) and its
    steps are found by who may use the runners, not by a viewer."""
    _, job_key, _ = await _runner_job(c, who)
    await _refused(c, job_key)

    async def found(h: dict) -> tuple[bool, bool]:
        r = await c.get("/v1/search", headers=h, params={"q": "printenv"})
        assert r.status_code == 200, r.text
        return (any(s["node_id"] == NODE for s in r.json()["sessions"]),
                any(s["node_id"] == NODE for s in r.json()["steps"]))

    assert await found(who("vic@acme.io", "viewer")) == (False, False)
    assert await found(who("lead@acme.io", "admin")) == (True, True)
