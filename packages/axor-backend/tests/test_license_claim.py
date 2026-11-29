"""A self-hosted install buys a plan by card and fetches its own license (SH-3).

The checkout carries the sha256 of a secret the install keeps; after the
payment the install sends the secret to the vendor's billing service and
installs the license that comes back. Before, the first license was only
mailed, and with no mail on the vendor's side the buyer paid and got nothing.
"""
from __future__ import annotations

import hashlib
import json
import pathlib
from collections.abc import AsyncIterator
from functools import partial

import httpx
import pytest
from axor_backend.app import create_app
from axor_backend.ee.license import sign_license
from axor_backend.lifecycle import license_sweep_once
from axor_backend.tenancy import PUBLIC_ORG
from nacl.signing import SigningKey

TOKEN = "master-secret-xyz"
ORG = "acme-install"
RENEWAL = "https://billing.test/v1/renewal"


class Billing:
    """The vendor's billing service: /v1/claim answers the secret whose hash
    the checkout carried, once the payment is in."""

    def __init__(self, key: SigningKey) -> None:
        self.key = key
        self.claim_hash = ""
        self.paid = False
        self.tier = "coding"
        self.asked: list[dict] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/claim"
        body = json.loads(request.content)
        self.asked.append(body)
        if not self.paid:
            return httpx.Response(204)
        if hashlib.sha256(body["claim"].encode()).hexdigest() != self.claim_hash:
            return httpx.Response(403, json={"detail": "not this install's"})
        lic = sign_license({"organization": body["org"], "workspace_tier": self.tier,
                            "governed_node_ceiling": 1, "self_hosted_runner": True,
                            "expires_at": "2999-01-01", "features": []}, bytes(self.key).hex())
        return httpx.Response(200, json={"license_json": lic})


@pytest.fixture
async def setup(tmp_path: pathlib.Path, monkeypatch: pytest.MonkeyPatch,
                ) -> AsyncIterator[tuple]:
    key = SigningKey.generate()
    billing = Billing(key)
    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient",
                        partial(real, transport=httpx.MockTransport(billing)))
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/c.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     vendor_pubkey=key.verify_key.encode().hex(), org=ORG,
                     license_renewal_url=RENEWAL, usage_reporting=True)
    async with real(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                    headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        yield app, c, billing


async def test_the_checkout_carries_a_claim_and_the_paid_license_is_fetched(setup) -> None:  # noqa: ANN001
    app, c, billing = setup
    status = (await c.get("/v1/license/status")).json()
    assert status["card_checkout_blocker"] is None and status["claim_open"] is False

    co = (await c.post("/v1/license/checkout")).json()
    assert co["org"] == ORG and co["hosted"] is False and len(co["claim"]) == 64
    # the same install, the same claim: a second checkout does not orphan the first
    assert (await c.post("/v1/license/checkout")).json()["claim"] == co["claim"]
    billing.claim_hash = co["claim"]
    assert (await c.get("/v1/license/status")).json()["claim_open"] is True

    # before the payment is in: nothing, and nothing changes
    assert (await c.post("/v1/license/claim")).json() == {"installed": False, "active": False}
    billing.paid = True
    assert (await c.post("/v1/license/claim")).json() == {"installed": True, "active": True}
    status = (await c.get("/v1/license/status")).json()
    assert status["active"] and status["workspace_tier"] == "coding"
    # what went out: the install's name and its secret, never the hash
    assert billing.asked[-1]["org"] == ORG
    assert hashlib.sha256(billing.asked[-1]["claim"].encode()).hexdigest() == co["claim"]
    assert app.state.licenses[PUBLIC_ORG].workspace_tier == "coding"


async def test_a_page_closed_after_paying_is_caught_up_by_the_sweep(setup) -> None:  # noqa: ANN001
    app, c, billing = setup
    billing.claim_hash = (await c.post("/v1/license/checkout")).json()["claim"]
    billing.paid = True
    await license_sweep_once(app.state)
    assert (await c.get("/v1/license/status")).json()["active"] is True


async def test_another_secret_installs_nothing(setup) -> None:  # noqa: ANN001
    _, c, billing = setup
    await c.post("/v1/license/checkout")
    billing.claim_hash = "0" * 64
    billing.paid = True
    assert (await c.post("/v1/license/claim")).json()["installed"] is False
    assert (await c.get("/v1/license/status")).json()["active"] is False


async def test_an_install_not_set_up_to_pay_by_card_says_what_it_lacks(
        tmp_path: pathlib.Path) -> None:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/n.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     vendor_pubkey="ab" * 32, license_renewal_url=RENEWAL, usage_reporting=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        blocker = (await c.get("/v1/license/status")).json()["card_checkout_blocker"]
        assert "AXOR_USAGE_REPORTING" in blocker
        r = await c.post("/v1/license/checkout")
        assert r.status_code == 409 and "AXOR_USAGE_REPORTING" in r.json()["detail"]


async def test_another_plan_paid_with_the_page_closed_arrives_on_the_sweep(setup) -> None:  # noqa: ANN001
    """SH-15: Team bought (or switched to) over a Coding license, the page
    closed. The fetch ran only while no license was held, so the install stayed
    on Coding until the renewal window, a month away."""
    app, c, billing = setup
    billing.claim_hash = (await c.post("/v1/license/checkout")).json()["claim"]
    billing.paid = True
    assert (await c.post("/v1/license/claim")).json()["installed"] is True
    status = (await c.get("/v1/license/status")).json()
    assert status["card_plan"] is True and status["claim_open"] is False
    asked = len(billing.asked)
    await license_sweep_once(app.state)           # the same license: nothing reinstalled
    assert len(billing.asked) == asked + 1
    assert (await c.get("/v1/license/status")).json()["workspace_tier"] == "coding"
    billing.tier = "team"
    await license_sweep_once(app.state)
    assert (await c.get("/v1/license/status")).json()["workspace_tier"] == "team"
