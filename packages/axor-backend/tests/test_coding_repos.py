"""The repositories a team's coding agents may work in: an admin names them
with the rules (repos), as sessions report them; none named reads as any, and
the policy the sidecars fetch (and an operator signs) is then as before."""
from __future__ import annotations

import httpx
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401


async def test_named_repos_reach_the_sidecars_and_a_rules_save_keeps_them(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    member = _bearer(_mint(priv, role="member", sub="usr_dev2", eml="dev2@acme.io"))
    r = await client.put("/v1/coding/rules", headers=owner, json={"allow": []})
    assert r.status_code == 200 and r.json()["repos"] == []
    assert "repos" not in (await client.get("/v1/coding/policy", headers=member)).json()["rules"]
    r = await client.put("/v1/coding/rules", headers=owner,
                         json={"allow": [], "repos": ["web-app", "api", "web-app"]})
    assert r.status_code == 200, r.text
    assert r.json()["repos"] == ["api", "web-app"]
    # saving the rules alone keeps them
    await client.put("/v1/coding/rules", headers=owner, json={"allow": [], "mode": "observe"})
    rules = (await client.get("/v1/coding/policy", headers=member)).json()["rules"]
    assert rules["repos"] == ["api", "web-app"]
    # a member cannot name them
    assert (await client.put("/v1/coding/rules", headers=member,
                             json={"allow": [], "repos": []})).status_code == 403


async def test_a_repo_is_an_id_as_sessions_report_it(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    for bad in ("not a list", ["owner/name"], ["a" * 65], [""], [3], ["x"] * 101):
        r = await client.put("/v1/coding/rules", headers=owner, json={"allow": [], "repos": bad})
        assert r.status_code == 400, bad


async def test_a_session_in_a_repository_the_team_does_not_allow_is_an_incident(
        tmp_path) -> None:  # noqa: ANN001
    import json

    from test_catalog_policy import create_app

    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/r.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, app.router.lifespan_context(app):
        node = "claude-code-lap-s4"
        reason = "acme/api is not among the repositories your team lets its coding agents work in"
        line = {"schema_version": "1.0", "seq": 0, "node_id": node, "kind": "intent",
                "ts": "2026-12-16T10:00:00+00:00", "causal_root": None, "gate": None,
                "verdict": None, "payload": {"role": "repo", "repo": "r-0123456789abcdef",
                                             "label": "acme/api", "reason": reason}}
        r = await c.post(f"/v1/plane/{node}/telemetry",
                         json={"run_id": f"{node}-t1", "events": [line]})
        assert r.status_code < 300, r.text
        feed = (await c.get("/v1/incidents")).json()
        [item] = [i for i in feed["items"] if i["kind"] == "repo"]
        assert item["detail"] == reason and item["repo"] == "acme/api"
        assert item["status"] == "new" and feed["new"]["repo"] == 1
        assert json.dumps(feed).count(reason) == 1
