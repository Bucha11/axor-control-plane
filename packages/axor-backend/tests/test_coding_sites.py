"""The sites the factory's and the swarms' agents may reach (Policy): reached,
not trusted; the package registries until the team names its own."""
from __future__ import annotations

import httpx
import pytest
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401


async def _sent(client: httpx.AsyncClient, who: dict) -> dict:  # noqa: F811
    return (await client.get("/v1/coding/policy", headers=who)).json()["rules"]


async def test_the_registries_stand_until_a_team_names_its_own(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    screen = (await client.get("/v1/coding/rules", headers=owner)).json()
    assert screen["reach"] is None and "pypi.org" in screen["reach_default"]
    # a policy without the list reads, and is signed, as it was before there was one
    await client.put("/v1/coding/rules", headers=owner, json={"allow": []})
    assert "reach" not in await _sent(client, owner)

    r = await client.put("/v1/coding/exceptions", headers=owner,
                         json={"reach": ["pypi.org", "NPM.acme.dev ", "10.0.0.5",
                                         "*.cdn.acme.dev"]})
    assert r.status_code == 200, r.text
    named = ["*.cdn.acme.dev", "10.0.0.5", "npm.acme.dev", "pypi.org"]
    assert r.json()["reach"] == named
    assert (await _sent(client, owner))["reach"] == named
    # reached is not trusted
    assert (await _sent(client, owner))["trusted_sources"] == []
    # what an operator signs carries it
    doc = (await client.get("/v1/coding/policy/document", headers=owner)).json()["payload"]
    assert doc["rules"]["reach"] == named

    # a save that leaves it out keeps it, by either way
    await client.put("/v1/coding/rules", headers=owner, json={"allow": [], "mode": "observe"})
    await client.put("/v1/coding/exceptions", headers=owner,
                     json={"trusted_sources": ["docs.acme.dev"]})
    assert (await _sent(client, owner))["reach"] == named

    # none at all is the team's word too; null is back to the registries
    await client.put("/v1/coding/rules", headers=owner, json={"allow": [], "reach": []})
    assert (await _sent(client, owner))["reach"] == []
    await client.put("/v1/coding/exceptions", headers=owner, json={"reach": None})
    assert "reach" not in await _sent(client, owner)


@pytest.mark.parametrize("reach", [
    "pypi.org", {"a": 1}, [1], ["localhost"], ["api.localhost"], ["127.0.0.1"], ["127.1"],
    ["169.254.169.254"], ["0.0.0.0"], ["999.1.1.1"], ["*"], ["*.com"], ["https://pypi.org"],
    ["pypi.org/simple"],
    ["pypi.org:8080"], ["*.github.io"], ["*.co.uk"],
    ["*.s3.amazonaws.com"], ["a,b.com"],
    [f"h{i}.acme.dev" for i in range(101)]])
async def test_what_is_no_site_is_refused(client: httpx.AsyncClient, priv, reach) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    for path, body in (("exceptions", {}), ("rules", {"allow": []})):
        r = await client.put(f"/v1/coding/{path}", headers=owner, json={**body, "reach": reach})
        assert r.status_code == 400, r.text
    assert (await client.get("/v1/coding/rules", headers=owner)).json()["set"] is False


async def test_a_member_opens_none_and_a_stale_screen_is_told(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    member = _bearer(_mint(priv, role="member", sub="usr_dev2", eml="dev2@acme.io"))
    r = await client.put("/v1/coding/exceptions", headers=member, json={"reach": ["npm.acme.dev"]})
    assert r.status_code == 403
    await client.put("/v1/coding/exceptions", headers=owner,
                     json={"reach": ["npm.acme.dev"], "version": 0})
    r = await client.put("/v1/coding/exceptions", headers=owner, json={"reach": [], "version": 0})
    assert r.status_code == 409 and r.json()["detail"]["changed"] == ["reach"]
    assert "the sites agents may reach" in r.json()["detail"]["detail"]


async def test_opening_and_closing_a_site_is_on_the_audit_trail(
        client: httpx.AsyncClient, priv) -> None:  # noqa: ANN001, F811
    owner = _bearer(_mint(priv, role="owner"))
    default = (await client.get("/v1/coding/rules", headers=owner)).json()["reach_default"]
    kept = [h for h in default if h != "rubygems.org"]
    await client.put("/v1/coding/exceptions", headers=owner,
                     json={"reach": [*kept, "npm.acme.dev"]})
    rows = (await client.get("/v1/audit", headers=owner)).json()
    rows = rows if isinstance(rows, list) else next(v for v in rows.values() if isinstance(v, list))
    # only what changed against the registries that stood
    assert sorted((r["action"], r["target"]) for r in rows if r["action"].startswith("site_")) == \
        [("site_closed", "rubygems.org"), ("site_opened", "npm.acme.dev")]
