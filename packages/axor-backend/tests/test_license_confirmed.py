"""A card payment is made in the signed-in person's name: opening a checkout
or changing the plan needs a confirmed address — where identity can mail the
link that confirms one (the token's `evc`). The operator is not asked."""
from __future__ import annotations

import pathlib

import httpx
import pytest
from axor_backend.app import create_app
from test_identity_auth import TOKEN, _bearer, _jwks, _mint

pytest.importorskip("jwt")
from cryptography.hazmat.primitives.asymmetric.ed25519 import (  # noqa: E402
    Ed25519PrivateKey,
)


@pytest.fixture
def priv() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


@pytest.fixture
async def c(tmp_path: pathlib.Path, priv: Ed25519PrivateKey,  # noqa: ANN201
            monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AXOR_HOSTED", "1")
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/c.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN,
                     identity_jwks=_jwks(priv))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as client, \
            app.router.lifespan_context(app):
        yield client


def _refused(r: httpx.Response) -> bool:
    return r.status_code == 403 and "confirm your e-mail" in r.json()["detail"]


async def test_an_unconfirmed_owner_is_asked_to_confirm_first(c, priv) -> None:  # noqa: ANN001
    token = _mint(priv, evf=False, evc=True)
    for path, body in (("/v1/license/checkout", None), ("/v1/license/plan", {"tier": "team"})):
        assert _refused(await c.post(path, json=body, headers=_bearer(token))), path


async def test_a_confirmed_owner_and_the_operator_are_not_asked(c, priv) -> None:  # noqa: ANN001
    unconfirmed = _bearer(_mint(priv, evf=False, evc=True))
    assert _refused(await c.post("/v1/license/checkout", headers=unconfirmed))
    for auth in (_bearer(_mint(priv, evf=True, evc=True)), _bearer(TOKEN)):
        r = await c.post("/v1/license/checkout", headers=auth)
        assert r.status_code == 200 and r.json()["hosted"] is True, r.text
        # past the gate: this plane is not paid for by card
        r = await c.post("/v1/license/plan", json={"tier": "team"}, headers=auth)
        assert r.status_code == 409, r.text


async def test_where_identity_mails_no_links_nobody_is_asked(c, priv) -> None:  # noqa: ANN001
    assert _refused(await c.post("/v1/license/checkout",
                                 headers=_bearer(_mint(priv, evf=False, evc=True))))
    # no `evc`: nobody could confirm there (an older token reads the same)
    for token in (_mint(priv, evf=False, evc=False), _mint(priv)):
        r = await c.post("/v1/license/checkout", headers=_bearer(token))
        assert r.status_code == 200, r.text
