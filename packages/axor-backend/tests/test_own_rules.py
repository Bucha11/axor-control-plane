"""The team's own rules: chosen on the policy screen (what to check, how, what
a match does), checked server-side, edited by whoever sets the built-in rules,
audited act by act, and signed with the rest of the policy."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.incidents import cause_of
from axor_core.kernel.jcs import canonicalize
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401

ASK = {"on": "command", "op": "contains", "pattern": "prisma migrate reset", "action": "ask"}
ENV = {"on": "path", "op": "matches", "pattern": "**/.env*", "action": "refuse",
       "label": "Env files"}


async def _put(c: httpx.AsyncClient, headers: dict, own: list, **more: object) -> httpx.Response:
    return await c.put("/v1/coding/rules", headers=headers,
                       json={"allow": [], "mode": "enforce", "own": own, **more})


async def test_saved_given_an_id_and_sent_to_every_sidecar(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    member = _bearer(_mint(priv, role="member", sub="usr_dev2", eml="dev2@acme.io"))
    r = await _put(client, owner, [ASK, {**ENV, "pattern": "  **/.env*  "}])
    assert r.status_code == 200, r.text
    own = r.json()["own"]
    assert [(x["on"], x["pattern"], x["action"], x["label"], x["off"]) for x in own] == [
        ("command", "prisma migrate reset", "ask", "", False),
        ("path", "**/.env*", "refuse", "Env files", False)]
    assert all(x["id"] and x["by"] and x["ts"] for x in own)
    sent = (await client.get("/v1/coding/policy", headers=member)).json()["rules"]["own"]
    assert sent == own
    # saving the built-in rules alone keeps them; and so does an exception
    await client.put("/v1/coding/rules", headers=owner, json={"allow": ["secrets"]})
    await client.put("/v1/coding/exceptions", headers=owner,
                     json={"exceptions": [{"rule": "secrets", "path": "tests/fixtures/*"}]})
    assert (await client.get("/v1/coding/rules", headers=owner)).json()["own"] == own
    # a rule saved again keeps its id, who added it and when
    again = await _put(client, owner, [{**own[0], "off": True, "by": "someone else"}, own[1]])
    assert again.json()["own"][0]["id"] == own[0]["id"]
    assert again.json()["own"][0]["by"] == own[0]["by"] and again.json()["own"][0]["off"] is True


async def test_only_who_sets_the_rules_edits_them(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    member = _bearer(_mint(priv, role="member", sub="usr_dev2", eml="dev2@acme.io"))
    assert (await _put(client, member, [ASK])).status_code == 403
    # the exceptions' own endpoint does not take them
    owner = _bearer(_mint(priv, role="owner"))
    await client.put("/v1/coding/exceptions", headers=owner, json={"own": [ASK]})
    assert (await client.get("/v1/coding/rules", headers=owner)).json()["own"] == []


@pytest.mark.parametrize(("rule", "said"), [
    ({**ASK, "pattern": "   "}, "needs a pattern"),
    ({**ASK, "pattern": "x" * 201}, "at most 200 characters (this one has 201)"),
    ({**ASK, "pattern": "a\nb"}, "one line"),
    ({**ASK, "on": "url"}, "what a rule checks"),
    ({**ASK, "op": "regex"}, "how a rule checks"),
    ({**ASK, "action": "allow"}, "add an exception to that rule"),
    ({**ASK, "action": "block"}, "what a rule does"),
    ({**ENV, "pattern": "**"}, "matches everything"),
    ({**ENV, "pattern": "*/*"}, "matches everything"),
    ({**ENV, "pattern": "src/[ab"}, "not closed"),
    ({**ENV, "pattern": "src/[[a]]"}, "not closed or opened twice"),
    ({"on": "host", "op": "matches", "pattern": "https://api.example.com", "action": "refuse"},
     "no https://"),
    ({"on": "host", "op": "contains", "pattern": "a b", "action": "refuse"}, "letters, digits"),
    ({**ASK, "label": "x" * 81}, "at most 80"),
    ("junk", "a rule is"),
])
async def test_what_is_not_a_rule_is_refused_and_says_why(
        client: httpx.AsyncClient, priv, rule: object, said: str) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    r = await _put(client, owner, [rule])
    assert r.status_code == 400 and said in r.json()["detail"], r.text


async def test_at_most_a_hundred_and_no_twins(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    many = [{**ASK, "pattern": f"step {n}"} for n in range(100)]
    assert (await _put(client, owner, many)).status_code == 200
    r = await _put(client, owner, [*many, {**ASK, "pattern": "one more"}])
    assert r.status_code == 400 and "at most 100" in r.json()["detail"]
    twin = {**ASK, "pattern": "Prisma Migrate Reset", "action": "refuse"}
    r = await _put(client, owner, [ASK, twin])
    assert r.status_code == 400 and "there already" in r.json()["detail"]


async def test_a_stale_screen_does_not_put_back_what_was_deleted(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    first = (await _put(client, owner, [ASK])).json()
    await _put(client, owner, [], version=first["version"])
    r = await _put(client, owner, [ASK, ENV], version=first["version"])
    assert r.status_code == 409 and r.json()["detail"]["changed"] == ["own"]


async def test_each_change_is_on_the_audit_trail(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    own = (await _put(client, owner, [ASK, ENV])).json()["own"]
    await _put(client, owner, [{**own[0], "off": True}, own[1]])
    await _put(client, owner, [{**own[0], "off": True, "action": "refuse"}, own[1]])
    await _put(client, owner, [{**own[0], "off": False, "action": "refuse"}])
    items = (await client.get("/v1/audit", headers=owner)).json()["items"][::-1]
    acts = [(r["action"], r["target"]) for r in items if r["action"].startswith("own_rule")]
    assert acts == [
        ("own_rule_added", 'command contains `prisma migrate reset` → ask me'),
        ("own_rule_added", "Env files"),
        ("own_rule_off", 'command contains `prisma migrate reset` → ask me'),
        ("own_rule_changed", 'command contains `prisma migrate reset` → refused'),
        ("own_rule_on", 'command contains `prisma migrate reset` → refused'),
        ("own_rule_removed", "Env files")]


def test_a_refusal_by_one_is_its_own_cause() -> None:
    reason = ("axor: this call matches your team's rule \"command contains `prisma migrate "
              "reset` → refused\" (rule 'own_rule') — your team refuses it.")
    assert cause_of(reason) == (
        "own_rule:command contains `prisma migrate reset` → refused",
        "your rule command contains `prisma migrate reset` → refused")


# ── signed with the rest of the policy ───────────────────────────────────────

H = {"Authorization": "Bearer master-signed"}


@pytest.fixture
def key() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def signing(tmp_path: pathlib.Path,
                  key: Ed25519PrivateKey) -> AsyncIterator[httpx.AsyncClient]:
    pub = key.public_key().public_bytes(serialization.Encoding.Raw,
                                        serialization.PublicFormat.Raw).hex()
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/s.db",
                     operator_keys={"op_ui": pub}, allow_unsigned=False, api_token="master-signed")
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                     base_url="http://cp.test") as c:
            yield c


def _sign(key: Ed25519PrivateKey, payload: dict) -> dict:
    return {"payload": payload, "operator": "op_ui", "sig": key.sign(canonicalize(payload)).hex()}


async def test_they_are_in_what_an_operator_signs_and_a_change_unsigns_it(
        signing: httpx.AsyncClient, key: Ed25519PrivateKey) -> None:
    own = (await _put(signing, H, [ASK])).json()["own"]
    doc = (await signing.get("/v1/coding/policy/document", headers=H)).json()["payload"]
    assert doc["rules"]["own"] == own
    assert (await signing.put("/v1/coding/policy/signature", headers=H,
                              json=_sign(key, doc))).json()["current"] is True
    policy = (await signing.get("/v1/coding/policy", headers=H)).json()
    assert policy["signed"]["payload"]["rules"]["own"] == own
    # turned off, deleted or added: what stands is no longer what was signed
    # — the sidecars with operator keys keep the signed rules until it is
    await _put(signing, H, [{**own[0], "off": True}])
    assert (await signing.get("/v1/coding/rules", headers=H)).json()["signed"]["current"] is False
    assert (await signing.get("/v1/coding/policy", headers=H)).json()["signed"]["payload"] == doc
    fresh = (await signing.get("/v1/coding/policy/document", headers=H)).json()["payload"]
    assert fresh["rules"]["own"][0]["off"] is True
    # a document fetched before a change cannot be signed
    await _put(signing, H, [])
    assert (await signing.put("/v1/coding/policy/signature", headers=H,
                              json=_sign(key, fresh))).status_code == 409
