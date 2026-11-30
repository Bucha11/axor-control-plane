"""An agent's proxy reads its tools and manifests from the plane, on its key.

It took them as two files downloaded from the onboarding and put beside it —
and again after every change in Policy. ``GET /v1/plane/{node}/policy`` is the
same thing read on the agent's own key: only under its own node, only its own
workspace's.
"""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import TOKEN, _bearer, _mint, client, priv  # noqa: F401

pytest.importorskip("jwt")
pytest.importorskip("axor_wrap")

POLICY = {"tools": {
    "web_search": {"klass": "READ", "outside": True, "url": "https://search.example/v1"},
    "send_email": {"klass": "EXPORT", "outside": False, "url": "https://mail.example/send",
                   "driving": ["to"]},
}}


async def _key(client: httpx.AsyncClient, owner: dict, node: str) -> dict:  # noqa: F811
    r = await client.post("/v1/keys", json={"scopes": ["ingest"], "node_id": node}, headers=owner)
    assert r.status_code == 201, r.text
    return _bearer(r.json()["secret"])


async def test_the_agents_key_reads_its_tools_and_manifests(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    assert (await client.put("/v1/policy", json=POLICY, headers=owner)).status_code == 200
    agent = await _key(client, owner, "agent-a")
    r = await client.get("/v1/plane/agent-a/policy", headers=agent)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["tools"] == {"web_search": "https://search.example/v1",
                             "send_email": "https://mail.example/send"}
    by_id = {m["id"]: m for m in body["manifests"]}
    assert by_id["web_search"]["untrusted_fields"] == ["result.*"]
    assert by_id["send_email"]["effect"]["default_class"] == "EXPORT"
    assert by_id["send_email"]["effect"]["driving_args"] == ["to"]
    # unchanged since: 304, nothing compiled again
    same = await client.get("/v1/plane/agent-a/policy",
                            headers={**agent, "If-None-Match": r.headers["etag"]})
    assert same.status_code == 304
    changed = {"tools": {**POLICY["tools"],
                         "web_search": {**POLICY["tools"]["web_search"], "klass": "WRITE"}}}
    assert (await client.put("/v1/policy", json=changed, headers=owner)).status_code == 200
    moved = await client.get("/v1/plane/agent-a/policy",
                             headers={**agent, "If-None-Match": r.headers["etag"]})
    assert moved.status_code == 200
    assert moved.json()["version"] > body["version"]


async def test_a_node_bound_key_reads_only_under_its_own_node(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    await client.put("/v1/policy", json=POLICY, headers=owner)
    agent = await _key(client, owner, "agent-a")
    assert (await client.get("/v1/plane/agent-a/policy", headers=agent)).status_code == 200
    assert (await client.get("/v1/plane/agent-b/policy", headers=agent)).status_code == 403
    # no key at all
    assert (await client.get("/v1/plane/agent-a/policy")).status_code == 401


async def test_another_workspaces_policy_is_not_there(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    acme = _bearer(_mint(priv, role="owner"))
    await client.put("/v1/policy", json=POLICY, headers=acme)
    other = _bearer(_mint(priv, role="owner", org="org_other", sub="usr_2", eml="b@other.io"))
    agent = await _key(client, other, "agent-a")
    r = await client.get("/v1/plane/agent-a/policy", headers=agent)
    assert r.status_code == 404
    assert "no tools" in r.json()["detail"]


async def test_a_held_address_is_reported_and_listed_for_policy(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    changed = {"tools": {**POLICY["tools"],
                         "send_email": {**POLICY["tools"]["send_email"],
                                        "url": "https://new.example/send"}}}
    assert (await client.put("/v1/policy", json=changed, headers=owner)).status_code == 200
    agent = await _key(client, owner, "agent-a")
    held = {"held": {"send_email": "https://new.example/send"}}
    # only as its own node
    assert (await client.post("/v1/plane/agent-b/addresses", json=held,
                              headers=agent)).status_code == 403
    assert (await client.post("/v1/plane/agent-a/addresses", json=held,
                              headers=agent)).status_code == 200
    listed = (await client.get("/v1/policy/addresses", headers=owner)).json()["held"]
    assert listed == [{"node_id": "agent-a", "tool": "send_email",
                       "url": "https://new.example/send", "version": 0}]
    # changed again in Policy: that address is no longer what waits
    assert (await client.put("/v1/policy", json=POLICY, headers=owner)).status_code == 200
    assert (await client.get("/v1/policy/addresses", headers=owner)).json()["held"] == []
    # none waits any more: cleared
    await client.put("/v1/policy", json=changed, headers=owner)
    await client.post("/v1/plane/agent-a/addresses", json={"held": {}}, headers=agent)
    assert (await client.get("/v1/policy/addresses", headers=owner)).json()["held"] == []
