"""Billing in one answer, for both journeys: the plan, this month so far, the
closed months — and on the free plan, what this month would cost on Team,
from the workspace's own usage."""
from __future__ import annotations

import pathlib

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.ee.license import sign_license


async def _coding_dev(c: httpx.AsyncClient, node: str, dev: str) -> None:
    r = await c.post(f"/v1/plane/{node}/profile", json={
        "kind": "coding", "agent": "claude-code", "developer": dev})
    assert r.status_code < 300
    r = await c.post(f"/v1/plane/{node}/telemetry", json={"run_id": f"{node}-r", "events": []})
    assert r.status_code < 300, r.text


@pytest.fixture
async def open_client(tmp_path: pathlib.Path):  # noqa: ANN201
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/b.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        yield c


async def test_free_plan_shows_what_this_month_would_cost(open_client: httpx.AsyncClient) -> None:
    for i in range(3):
        await _coding_dev(open_client, f"cc-{i}", f"dev-{i}")
    body = (await open_client.get("/v1/license/billing")).json()
    assert body["plan"]["tier"] == "community" and body["plan"]["licensed"] is False
    # month by month on Free too: this month's usage, at $0 on the plan in force
    assert body["current"]["active_developers"] == 3 and body["current"]["total"] == "$0.00"
    assert body["history"] == []          # nothing ran here before this month
    (team,) = body["if_paid"]
    assert team["tier"] == "team"
    assert team["active_developers"] == 3 and team["total"] == "$90.00"


async def test_licensed_shows_this_month_and_the_closed_ones(
        tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from nacl.signing import SigningKey

    key = SigningKey.generate()
    monkeypatch.setenv("AXOR_VENDOR_PUBKEY", key.verify_key.encode().hex())
    lic = sign_license({"organization": "Acme", "workspace_tier": "team",
                        "governed_node_ceiling": 1, "self_hosted_runner": False,
                        "expires_at": "2999-01-01", "features": []}, bytes(key).hex())
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/l.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        assert (await c.post("/v1/license/verify", json={"license_json": lic})).status_code == 200
        await _coding_dev(c, "cc-a", "dev-a")
        await _coding_dev(c, "cc-b", "dev-b")
        body = (await c.get("/v1/license/billing")).json()
        assert body["plan"]["tier"] == "team" and body["plan"]["seat"] == "$30.00"
        cur = body["current"]
        assert cur["provisional"] is True and cur["active_developers"] == 2
        assert cur["total"] == "$60.00" and len(cur["developers"]) == 2
        # nothing ran here before this month: no closed months to list (QA-137 —
        # a workspace made yesterday listed half a year of $0.00 statements)
        assert body["history"] == []
        assert body["if_paid"] == []


async def test_the_example_sessions_are_never_billed(open_client: httpx.AsyncClient) -> None:
    await open_client.post("/v1/demo/seed-coding")
    await _coding_dev(open_client, "cc-real", "dev-real")
    body = (await open_client.get("/v1/license/billing")).json()
    (team,) = body["if_paid"]
    assert team["active_developers"] == 1
    assert [d["developer"] for d in team["developers"]] == ["dev-real"]


def test_a_production_agent_costs_what_a_developer_does() -> None:
    """One price, from the first of either: no base, nothing included."""
    from axor_backend.ee.pricing import statement

    st = statement(month="2026-10", organization="Acme", workspace_tier="team",
                   included_nodes=0, peak_nodes=3, peak_day="2026-10-05",
                   included_developers=0, active_developers=2)
    assert st.base_cents == 0
    assert (st.billable_nodes, st.overage_cents) == (3, 90_00)
    assert (st.seat_cents, st.total_cents) == (60_00, 150_00)


def test_the_rate_card_gives_the_pricing_calculators_numbers() -> None:
    """frontend/src/quote.ts prices Team for the Pricing page:
    e2e/pricing.spec.ts checks these cases there."""
    from axor_backend.ee.license import TIER_DEVELOPER_SEATS, TIER_NODE_CEILING
    from axor_backend.ee.pricing import statement

    def total(devs: int, nodes: int) -> int:
        return statement(month="2026-10", organization="x", workspace_tier="team",
                         included_nodes=TIER_NODE_CEILING["team"], peak_nodes=nodes,
                         peak_day=None, included_developers=TIER_DEVELOPER_SEATS["team"],
                         active_developers=devs).total_cents // 100

    assert (total(5, 0), total(10, 3), total(10, 10), total(0, 50)) == (150, 390, 600, 1500)


async def test_qa360_demo_nodes_are_not_governed_nodes(open_client: httpx.AsyncClient) -> None:
    """QA-360: Free says one governed node, and demo nodes and the demo tree
    spawned past it into "agents at peak". The product showing itself is no
    one's fleet: only the workspace's own nodes count."""
    for node in ("governed-a1b2c3", "governed-d4e5f6", "gov-tree-ab12-orch",
                 "gov-tree-ab12-research", "tree-orch", "my-agent"):
        r = await open_client.post(f"/v1/plane/{node}/telemetry",
                                   json={"run_id": f"{node}-r", "events": []})
        assert r.status_code < 300, r.text
    body = (await open_client.get("/v1/license/billing")).json()
    assert body["current"]["peak_nodes"] == 1
