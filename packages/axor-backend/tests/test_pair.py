"""Pair sessions: teammates on any plan; someone from outside the team only
when the pair was opened for them and the inviting workspace pays; notes reach
the agent through its sidecar, and the pair sees them land."""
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

TOKEN = "master-secret-pair"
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
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/p.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     identity_jwks=_jwks(priv))
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:  # noqa: ANN001
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c:
        yield c


def _paid(app, org: str) -> None:  # noqa: ANN001
    """Stand in a verified team-tier license for one org."""
    import axor_backend.routers.pair_api as pair_api

    paid = set(getattr(app.state, "_test_paid", set())) | {org}
    app.state._test_paid = paid
    pair_api._paid = lambda request, o: o in request.app.state._test_paid  # type: ignore[assignment]


@pytest.fixture(autouse=True)
def _restore_paid():  # noqa: ANN202
    import axor_backend.routers.pair_api as pair_api

    original = pair_api._paid
    yield
    pair_api._paid = original


async def _session(c: httpx.AsyncClient, h: dict, node: str = "claude-code-ada-1") -> None:
    r = await c.post(f"/v1/plane/{node}/profile",
                     json={"kind": "coding", "agent": "claude-code", "developer": "dev-ada"},
                     headers=h)
    assert r.status_code < 300, r.text
    r = await c.post(f"/v1/plane/{node}/telemetry", headers=h, json={
        "run_id": f"{node}-r1", "events": [
        {"schema_version": "1.0", "seq": 0, "node_id": node, "kind": "tool_call",
         "ts": "2026-11-20T10:00:00+00:00", "causal_root": None, "gate": None, "verdict": "pass",
         "payload": {"tool": "Bash", "args": {"command": "pytest -q"}}},
        {"schema_version": "1.0", "seq": 1, "node_id": node, "kind": "tool_result",
         "ts": "2026-11-20T10:00:02+00:00", "causal_root": None, "gate": None, "verdict": None,
         "payload": {"tool": "Bash", "status": "error", "preview": "1 failed",
                     "check": {"kind": "tests", "passed": False, "summary": "1 failed"}}},
        ]})
    assert r.status_code < 300, r.text


async def test_a_teammate_watches_and_the_note_reaches_the_agent(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io")
    sam = _user(priv, "org_acme", "sam@acme.io", role="viewer")
    await _session(client, ada)
    r = await client.post("/v1/pair", json={"node_id": "claude-code-ada-1"}, headers=ada)
    assert r.status_code == 201, r.text
    token = r.json()["token"]
    # a developer's own session: shared work, not the product's example
    listed = (await client.get("/v1/pair", headers=ada)).json()["pairs"]
    assert [(p["token"], p["example"]) for p in listed] == [(token, False)]
    feed = (await client.get(f"/v1/pair/{token}/feed", headers=sam)).json()
    assert feed["pair"]["you"] == "teammate" and feed["pair"]["agent"] == "claude-code"
    assert [s["kind"] for s in feed["steps"]] == ["tool_call", "tool_result"]
    assert feed["steps"][1]["check"]["passed"] is False
    # only what is new after the cursor
    again = (await client.get(f"/v1/pair/{token}/feed", headers=sam,
                              params={"after": feed["cursor"]})).json()
    assert again["steps"] == []
    r = await client.post(f"/v1/pair/{token}/notes", headers=sam,
                          json={"text": "use the fake limiter from conftest"})
    assert r.status_code == 201
    # the sidecar fetches it on the developer's key, gives it, says so
    pending = (await client.get("/v1/coding/notes/claude-code-ada-1",
                                headers=ada)).json()["notes"]
    assert [n["text"] for n in pending] == ["use the fake limiter from conftest"]
    assert pending[0]["by"] == "sam@acme.io" and pending[0]["outside"] is False
    await client.post("/v1/coding/notes/claude-code-ada-1/delivered", headers=ada,
                      json={"ids": [pending[0]["id"]], "at": "Bash"})
    left = await client.get("/v1/coding/notes/claude-code-ada-1", headers=ada)
    assert left.json()["notes"] == []
    note = (await client.get(f"/v1/pair/{token}/feed", headers=sam)).json()["notes"][0]
    assert note["delivered_at"] == "Bash" and note["delivered_ts"]


async def test_outside_the_team_needs_a_pair_opened_for_it_and_a_paid_plan(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    zoe = _user(priv, "org_zoe_free", "zoe@free.dev")      # her own free workspace
    await _session(client, ada)
    # a free workspace cannot invite outside the team
    r = await client.post("/v1/pair", json={"node_id": "claude-code-ada-1", "outside": True},
                          headers=ada)
    assert r.status_code == 402 and r.json()["detail"]["code"] == "plan_required"
    # a team-only pair: zoe is not let in, and sees why
    team_only = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-1"},
                                   headers=ada)).json()["token"]
    r = await client.get(f"/v1/pair/{team_only}/feed", headers=zoe)
    assert r.status_code == 403 and r.json()["detail"]["code"] == "team_only"
    # paid: an outside pair lets zoe in, as a guest, and she can write a note
    _paid(app, "org_acme")
    token = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-1", "outside": True},
                               headers=ada)).json()["token"]
    feed = (await client.get(f"/v1/pair/{token}/feed", headers=zoe)).json()
    assert feed["pair"]["you"] == "guest" and feed["pair"]["guests"] == ["zoe@free.dev"]
    assert len(feed["steps"]) == 2
    assert (await client.post(f"/v1/pair/{token}/notes", headers=zoe,
                              json={"text": "check the lockout window"})).status_code == 201
    # her note reaches the agent marked as from outside the team
    pending = (await client.get("/v1/coding/notes/claude-code-ada-1",
                                headers=ada)).json()["notes"]
    assert [(n["by"], n["outside"]) for n in pending] == [("zoe@free.dev", True)]
    # zoe still sees nothing else of acme's
    r = await client.get("/v1/runs/claude-code-ada-1-r1/events", headers=zoe)
    assert r.status_code in (403, 404) or r.json() == []
    assert "claude-code-ada-1" not in (await client.get("/v1/plane/nodes", headers=zoe)).text
    # the plan lapses: the door closes mid-session
    app.state._test_paid = set()
    r = await client.get(f"/v1/pair/{token}/feed", headers=zoe)
    assert r.status_code == 402
    # closed by the developer: gone for everyone
    _paid(app, "org_acme")
    assert (await client.delete(f"/v1/pair/{token}", headers=ada)).status_code == 200
    assert (await client.get(f"/v1/pair/{token}/feed", headers=zoe)).status_code == 404


async def test_a_guest_the_developer_trusts_by_name_speaks_as_a_teammate(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada = _user(priv, "org_acme", "ada@acme.io")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    zoe = _user(priv, "org_zoe_free", "zoe@free.dev")
    eve = _user(priv, "org_eve_free", "eve@free.dev")
    await _session(client, ada)
    _paid(app, "org_acme")
    token = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-1", "outside": True},
                               headers=ada)).json()["token"]
    for who in (zoe, eve):
        assert (await client.get(f"/v1/pair/{token}/feed", headers=who)).status_code == 200
    # only the developer trusts, and only a guest who joined
    trust = {"who": "zoe@free.dev", "trusted": True}
    assert (await client.post(f"/v1/pair/{token}/trust", headers=zoe,
                              json=trust)).status_code == 404     # not her workspace's
    assert (await client.post(f"/v1/pair/{token}/trust", headers=sam,
                              json=trust)).status_code == 403
    assert (await client.post(f"/v1/pair/{token}/trust", headers=ada,
                              json={"who": "nobody@x.dev", "trusted": True})).status_code == 404
    assert (await client.post(f"/v1/pair/{token}/trust", headers=ada,
                              json=trust)).status_code == 200
    for who, text in ((zoe, "trusted one"), (eve, "the other")):
        assert (await client.post(f"/v1/pair/{token}/notes", headers=who,
                                  json={"text": text})).status_code == 201
    pending = (await client.get("/v1/coding/notes/claude-code-ada-1",
                                headers=ada)).json()["notes"]
    assert [(n["by"], n["outside"]) for n in pending] == [
        ("zoe@free.dev", False), ("eve@free.dev", True)]
    pairs = (await client.get("/v1/pair", headers=ada)).json()["pairs"]
    assert {g["who"]: bool(g.get("trusted")) for g in pairs[0]["guests"]} == {
        "zoe@free.dev": True, "eve@free.dev": False}
    # taken back: outside text again
    await client.post(f"/v1/pair/{token}/trust", headers=ada,
                      json={"who": "zoe@free.dev", "trusted": False})
    await client.post(f"/v1/pair/{token}/notes", headers=zoe, json={"text": "after"})
    pending = (await client.get("/v1/coding/notes/claude-code-ada-1",
                                headers=ada)).json()["notes"]
    assert pending[-1]["outside"] is True


async def test_at_most_three_outside_guests(app, client: httpx.AsyncClient,  # noqa: ANN001
                                            priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io")
    await _session(client, ada)
    _paid(app, "org_acme")
    token = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-1", "outside": True},
                               headers=ada)).json()["token"]
    for i in range(3):
        g = _user(priv, f"org_g{i}", f"g{i}@x.dev")
        assert (await client.get(f"/v1/pair/{token}/feed", headers=g)).status_code == 200
    r = await client.get(f"/v1/pair/{token}/feed", headers=_user(priv, "org_g9", "g9@x.dev"))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "pair_full"
    # one already in comes back fine
    assert (await client.get(f"/v1/pair/{token}/feed",
                             headers=_user(priv, "org_g0", "g0@x.dev"))).status_code == 200


async def test_a_node_bound_key_reads_only_its_own_notes(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    master = {"Authorization": f"Bearer {TOKEN}"}
    r = await client.post("/v1/keys", headers=master,
                          json={"scopes": ["ingest"], "node_id": "claude-code-ada-1"})
    assert r.status_code < 300, r.text
    bound = {"Authorization": f"Bearer {r.json()['secret']}"}
    mine = await client.get("/v1/coding/notes/claude-code-ada-1", headers=bound)
    assert mine.status_code == 200
    assert (await client.get("/v1/coding/notes/someone-else", headers=bound)).status_code == 403


async def test_only_the_developer_opens_a_pair_and_only_who_is_invited_sees_it(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io", role="member")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    boss = _user(priv, "org_acme", "boss@acme.io", role="owner")
    kim = _user(priv, "org_acme", "kim@acme.io", role="member")
    await _session(client, ada)
    for who in (sam, boss):
        r = await client.post("/v1/pair", json={"node_id": "claude-code-ada-1"}, headers=who)
        assert r.status_code == 403 and r.json()["detail"]["code"] == "not_your_session"
    r = await client.post("/v1/pair", headers=ada,
                          json={"node_id": "claude-code-ada-1", "invite": ["kim@acme.io"]})
    token = r.json()["token"]
    # nobody else sees the link; the invited teammate does
    assert (await client.get("/v1/pair", headers=sam)).json()["pairs"] == []
    assert (await client.get("/v1/pair", headers=boss)).json()["pairs"] == []
    seen = (await client.get("/v1/pair", headers=kim)).json()["pairs"]
    assert [p["token"] for p in seen] == [token]
    assert (await client.delete(f"/v1/pair/{token}", headers=kim)).status_code == 403


async def test_asking_to_pair_tells_the_developer_and_they_let_you_in(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io", role="member")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    await _session(client, ada)
    r = await client.post("/v1/pair/requests", json={"node_id": "claude-code-ada-1"}, headers=sam)
    assert r.status_code == 201
    rid = r.json()["id"]
    # asking twice is the same request
    again = await client.post("/v1/pair/requests", headers=sam,
                              json={"node_id": "claude-code-ada-1"})
    assert again.json()["id"] == rid
    # the developer's sidecar is told, once
    news = (await client.get("/v1/coding/notes/claude-code-ada-1", headers=ada)).json()["news"]
    assert len(news) == 1 and "sam@acme.io asks to pair" in news[0]
    second = await client.get("/v1/coding/notes/claude-code-ada-1", headers=ada)
    assert second.json()["news"] == []
    to_me = (await client.get("/v1/pair/requests", headers=ada)).json()["to_me"]
    assert [x["by"] for x in to_me] == ["sam@acme.io"]
    # only the developer decides
    assert (await client.post(f"/v1/pair/requests/{rid}", json={"accept": True},
                              headers=sam)).status_code == 403
    token = (await client.post(f"/v1/pair/requests/{rid}", json={"accept": True},
                               headers=ada)).json()["token"]
    mine = (await client.get("/v1/pair/requests", headers=sam)).json()["mine"]
    assert mine[0]["status"] == "accepted" and mine[0]["token"] == token
    feed = (await client.get(f"/v1/pair/{token}/feed", headers=sam)).json()
    assert feed["pair"]["yours"] is False and feed["pair"]["joined"] == ["sam@acme.io"]
    news = (await client.get("/v1/coding/notes/claude-code-ada-1", headers=ada)).json()["news"]
    assert len(news) == 1 and "sam@acme.io joined a pair session" in news[0]


async def test_a_teammate_does_not_pause_someone_elses_session(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io", role="member")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    admin = _user(priv, "org_acme", "lee@acme.io", role="admin")
    await _session(client, ada)
    node = "claude-code-ada-1"
    # its heartbeat: a command goes only to a session that reported
    await client.post(f"/v1/plane/{node}/telemetry", headers=ada, json={
        "run_id": f"{node}-hb", "events": [{"seq": 0, "kind": "heartbeat", "payload": {
            "applied_version": 0, "level": "NORMAL"}}]})
    r = await client.post(f"/v1/plane/{node}/command", headers=sam,
                          json={"version": 1, "state": {"paused": True}})
    assert r.status_code == 403 and r.json()["detail"]["code"] == "not_your_session"
    assert (await client.post(f"/v1/plane/{node}/cascade-stop", headers=sam,
                              json={"version": 1})).status_code == 403
    for who, v in ((ada, 1), (admin, 2)):
        r = await client.post(f"/v1/plane/{node}/command", headers=who,
                              json={"version": v, "state": {"paused": v == 1}})
        assert r.status_code == 202, r.text


async def test_a_pair_someone_else_opened_on_your_session_is_void(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    from axor_backend.tenancy import set_current_org

    ada = _user(priv, "org_acme", "ada@acme.io", role="member")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    await _session(client, ada)
    # opened by a teammate before pairs were by invitation
    set_current_org("org_acme")
    await app.state.store.create_pair("legacy-token-0000000", "claude-code-ada-1", "sam@acme.io",
                                      "2026-11-20T10:00:00+00:00", "2099-01-01T00:00:00+00:00",
                                      False)
    assert (await client.get("/v1/pair", headers=sam)).json()["pairs"] == []
    assert (await client.get("/v1/pair/legacy-token-0000000/feed", headers=sam)).status_code == 404


async def test_the_developer_says_something_to_their_own_agent(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:
    ada = _user(priv, "org_acme", "ada@acme.io", role="member")
    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    await _session(client, ada)
    node = "claude-code-ada-1"
    r = await client.post(f"/v1/coding/say/{node}", headers=sam, json={"text": "stop it"})
    assert r.status_code == 403
    r = await client.post(f"/v1/coding/say/{node}", headers=ada,
                          json={"text": "use the existing token table"})
    assert r.status_code == 201
    pending = (await client.get(f"/v1/coding/notes/{node}", headers=ada)).json()["notes"]
    assert pending[0]["own"] is True and pending[0]["text"] == "use the existing token table"
    await client.post(f"/v1/coding/notes/{node}/delivered", headers=ada,
                      json={"ids": [pending[0]["id"]], "at": "Bash"})
    said = (await client.get(f"/v1/coding/say/{node}", headers=ada)).json()["notes"]
    assert said[0]["delivered_at"] == "Bash" and said[0]["pair"] is False


async def test_a_session_reported_by_a_machine_key_names_nobody(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    """Its developer is an opaque id, not a person: the team's session, as before."""
    from axor_backend.tenancy import set_current_org

    sam = _user(priv, "org_acme", "sam@acme.io", role="member")
    node = "claude-code-machine-1"
    set_current_org("org_acme")
    await app.state.store.put_node_profile(node, "coding", "claude-code", "dev-ci-1",
                                           "2026-11-23T10:00:00+00:00")
    r = await client.post("/v1/pair", json={"node_id": node}, headers=sam)
    assert r.status_code == 201, r.text
    assert (await client.get(f"/v1/pair/{r.json()['token']}/feed", headers=sam)).status_code == 200


async def test_what_was_said_is_not_lost_among_heartbeats_and_earlier_steps_can_be_read(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey, monkeypatch) -> None:  # noqa: ANN001
    import axor_backend.routers.pair_api as pair_api

    monkeypatch.setattr(pair_api, "FEED_LIMIT", 3)
    ada, node = _user(priv, "org_acme", "ada@acme.io"), "claude-code-ada-1"
    await _session(client, ada)

    def line(seq: int, kind: str, payload: dict) -> dict:
        return {"schema_version": "1.0", "seq": seq, "node_id": node, "kind": kind,
                "ts": f"2026-11-20T11:00:{seq:02d}+00:00", "causal_root": None, "gate": None,
                "verdict": None, "payload": payload}

    said = [line(n, "intent", {"role": "assistant", "text": f"said {n}"}) for n in range(5)]
    beats = [line(n, "heartbeat", {"applied_version": 0, "level": "NORMAL",
                                   "budget_remaining": None}) for n in range(5, 25)]
    r = await client.post(f"/v1/plane/{node}/telemetry", headers=ada,
                          json={"run_id": f"{node}-r2", "events": said + beats})
    assert r.status_code < 300, r.text
    token = (await client.post("/v1/pair", json={"node_id": node}, headers=ada)).json()["token"]
    feed = (await client.get(f"/v1/pair/{token}/feed", headers=ada)).json()
    assert [s["text"] for s in feed["steps"]] == ["said 2", "said 3", "said 4"]
    assert feed["more"] is True
    past = (await client.get(f"/v1/pair/{token}/feed?before={feed['first']}", headers=ada)).json()
    assert [s.get("text") for s in past["steps"]] == [None, "said 0", "said 1"]
    first = (await client.get(f"/v1/pair/{token}/feed?before={past['first']}", headers=ada)).json()
    assert [s["kind"] for s in first["steps"]] == ["tool_call"] and first["more"] is False


async def test_a_long_answer_is_shown_whole(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada, node = _user(priv, "org_acme", "ada@acme.io"), "claude-code-ada-1"
    await _session(client, ada)
    said, answer = "s" * 6_000, "a" * 9_000
    base = {"schema_version": "1.0", "node_id": node, "ts": "2026-11-20T11:00:00+00:00",
            "causal_root": None, "gate": None, "verdict": None}
    r = await client.post(f"/v1/plane/{node}/telemetry", headers=ada, json={
        "run_id": f"{node}-r3", "events": [
            {**base, "seq": 0, "kind": "intent", "payload": {"role": "assistant", "text": said}},
            {**base, "seq": 1, "kind": "claim", "payload": {"text": answer, "structured": False}}]})
    assert r.status_code < 300, r.text
    token = (await client.post("/v1/pair", json={"node_id": node}, headers=ada)).json()["token"]
    feed = (await client.get(f"/v1/pair/{token}/feed", headers=ada)).json()
    assert [s["text"] for s in feed["steps"][-2:]] == [said, answer]


async def test_a_notes_pictures_reach_the_pair_and_the_agent_and_nobody_else(
        app, client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: ANN001
    ada, node = _user(priv, "org_acme", "ada@acme.io"), "claude-code-ada-1"
    zoe = _user(priv, "org_zoe_free", "zoe@free.dev")
    await _session(client, ada)
    await _session(client, ada, "claude-code-ada-2")
    _paid(app, "org_acme")
    token = (await client.post("/v1/pair", json={"node_id": node, "outside": True},
                               headers=ada)).json()["token"]
    other = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-2", "outside": True},
                               headers=ada)).json()["token"]
    jpeg = b"\xff\xd8\xff\xe0" + b"x" * 100
    url = f"/v1/pair/{token}/images"
    assert (await client.post(url, headers=zoe, content=b"<svg/>")).status_code == 415
    assert (await client.post(url, headers=zoe, content=jpeg + b"x" * 900_000)).status_code == 413
    picture = (await client.post(url, headers=zoe, content=jpeg)).json()["id"]
    # not sent yet: nobody reads it, and only who added it sends it
    assert (await client.get(f"{url}/{picture}", headers=ada)).status_code == 404
    notes = f"/v1/pair/{token}/notes"
    assert (await client.post(notes, headers=ada, json={"images": [picture]})).status_code == 400
    assert (await client.post(notes, headers=zoe, json={"images": "x"})).status_code == 400
    assert (await client.post(notes, headers=zoe, json={})).status_code == 400
    assert (await client.post(notes, headers=zoe, json={"images": [picture]})).status_code == 201
    # once
    assert (await client.post(notes, headers=zoe, json={"images": [picture]})).status_code == 400

    [note] = (await client.get(f"/v1/pair/{token}/feed", headers=ada)).json()["notes"]
    assert note["images"] == [picture]
    for who in (ada, zoe):
        got = await client.get(f"{url}/{picture}", headers=who)
        assert got.content == jpeg and got.headers["content-type"] == "image/jpeg"
    [pending] = (await client.get(f"/v1/coding/notes/{node}", headers=ada)).json()["notes"]
    assert pending["images"] == [picture] and pending["outside"] is True
    assert (await client.get(f"/v1/coding/notes/{node}/images/{picture}",
                             headers=ada)).content == jpeg
    # not through another pair, nor to another session
    assert (await client.get(f"/v1/pair/{other}/images/{picture}", headers=zoe)).status_code == 404
    assert (await client.get(f"/v1/coding/notes/claude-code-ada-2/images/{picture}",
                             headers=ada)).status_code == 404


async def test_a_pair_holds_so_many_pictures(client: httpx.AsyncClient, priv: Ed25519PrivateKey,
                                             monkeypatch) -> None:  # noqa: ANN001
    import axor_backend.routers.pair_api as pair_api

    monkeypatch.setattr(pair_api, "IMAGES_A_PAIR", 1)
    ada = _user(priv, "org_acme", "ada@acme.io")
    await _session(client, ada)
    token = (await client.post("/v1/pair", json={"node_id": "claude-code-ada-1"},
                               headers=ada)).json()["token"]
    codes = [(await client.post(f"/v1/pair/{token}/images", headers=ada,
                                content=b"\xff\xd8\xff")).status_code for _ in range(2)]
    assert codes == [201, 409]
