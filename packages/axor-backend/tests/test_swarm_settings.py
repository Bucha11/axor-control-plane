"""What a person's next swarm starts with (routers/swarm_settings_api)."""
from __future__ import annotations

from typing import Any

import httpx
import pytest
from test_neighbours_api import client  # noqa: F401 - a fixture
from test_swarms import LED

URL = "/v1/swarm-settings"
SPEC = {k: v for k, v in LED.items() if k not in ("kind", "swarm", "seq")}


@pytest.fixture
def at(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    who = {"now": "ada"}

    async def owner(_request: Any) -> str:  # noqa: ANN401
        return who["now"]

    monkeypatch.setattr("axor_backend.routers.swarm_settings_api._owner", owner)
    return who


async def test_kept_for_every_repository_and_for_one_each_person_s_own(
        client: httpx.AsyncClient, at: dict[str, str]) -> None:  # noqa: F811
    assert (await client.get(URL)).json() == {"settings": {}}
    assert (await client.put(URL, json={"repo": "", "spec": SPEC})).status_code == 204
    own = {**SPEC, "agents": 12}
    assert (await client.put(URL, json={"repo": "Acme/App", "spec": own,
                                        "check": "pytest -q"})).status_code == 204
    got = (await client.get(URL)).json()["settings"]
    assert got[""]["spec"] == SPEC and got[""]["check"] == ""
    assert (got["acme/app"]["spec"], got["acme/app"]["check"]) == (own, "pytest -q")
    at["now"] = "bob"
    assert (await client.get(URL)).json() == {"settings": {}}
    at["now"] = "ada"
    assert (await client.put(URL, json={"repo": "acme/app", "spec": None})).status_code == 204
    assert set((await client.get(URL)).json()["settings"]) == {""}


@pytest.mark.parametrize(("body", "why"), [
    ({"repo": "app", "spec": SPEC}, "owner/name"),
    ({"repo": "", "spec": SPEC, "check": "make"}, "of one repository"),
    ({"repo": "", "spec": "lanes"}, "carries the spec"),
    ({"repo": "", "spec": {**SPEC, "lanes": {"codex": {
        "template": "codex@1", "share": 10, "tokens": 15}}}}, "review"),
    ({"repo": "", "spec": {"pools": ["laptop"], "lanes": {"work": {"replicas": 1}}}}, ""),
])
async def test_what_would_not_start_is_not_kept(
        client: httpx.AsyncClient, body: dict, why: str) -> None:  # noqa: F811
    r = await client.put(URL, json=body)
    assert r.status_code == 400 and why in r.text, r.text
    assert (await client.get(URL)).json() == {"settings": {}}
