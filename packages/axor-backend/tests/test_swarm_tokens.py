"""Token limits over all of a swarm's computers: each counts its own agents,
the plane adds them up, places nothing new at a limit and tells the signer and
the hosts, who hold it themselves."""
from __future__ import annotations

import httpx
import pytest
from axor_backend import swarms
from axor_backend.programs import _leg
from axor_core.kernel import swarm as sw
from test_swarms import SPEC, _sign_all, client, env  # noqa: F401 (client: the fixture)

in_tokens = pytest.mark.skipif(not hasattr(sw, "not_enforced"),
                               reason="needs an axor-core whose budgets are in tokens")


async def _report(c: httpx.AsyncClient, host: str, spent: object, **slots: dict) -> None:
    r = await c.post(f"/v1/swarms/bot/hosts/{host}/report",
                     json={"pool": "laptops", "free": 4, "spent": spent, "slots": slots})
    assert r.status_code == 204, r.text


async def test_the_tokens_of_all_computers_are_added_up(
        client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    c, now = client, [1_000_000.0]
    monkeypatch.setattr("time.time", lambda: now[0])
    await c.post("/v1/swarms/bot/spec", json=env(SPEC))
    await _report(c, "h1", 100)
    await _report(c, "h1", 150)
    await _report(c, "h2", 30)
    for bad in (None, -5, True, "many"):
        await _report(c, "h2", bad)
    signer = (await c.get("/v1/swarms/bot/orders")).json()
    host = (await c.get("/v1/swarms/bot/hosts/h1/orders")).json()
    assert signer["spent"] == host["spent"] == {"hour": 180, "total": 180}
    now[0] += 3 * 3600
    await _report(c, "h1", 20)                  # that host lost its count and began anew
    assert (await c.get("/v1/swarms/bot")).json()["tokens"]["total"] == 200
    assert (await c.get("/v1/swarms/bot")).json()["tokens"]["hour"] == 20
    await c.post("/v1/swarms/bot/reset", json={})
    assert not (await c.get("/v1/swarms/bot")).json()["tokens"]["total"]


@in_tokens
async def test_at_a_token_limit_nothing_new_is_placed(
        client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    c, now = client, [1_000_000.0]
    monkeypatch.setattr("time.time", lambda: now[0])
    spec = {**SPEC, "budgets": {"tokens_per_hour": 1000, "tokens_total": 1500}}
    assert (await c.post("/v1/swarms/bot/spec", json=env(spec))).status_code == 204
    await _report(c, "h1", 1000)
    assert not (await c.get("/v1/swarms/bot/orders")).json()["orders"]
    seen = (await c.get("/v1/swarms/bot")).json()
    assert seen["tokens"] == {"hour": 1000, "total": 1000, "reached": "hour",
                              "limits": {"hour": 1000, "total": 1500}}
    assert not seen["lanes"]["answers"]["draining"]         # nobody asked it to drain
    now[0] += 4000                                          # the hour goes by
    await _report(c, "h1", 1000)
    assert len(await _sign_all(c)) == 2
    # in all, there is no hour to wait for; and who runs is not stopped
    slots = {s["slot"]: {"attempt": 1} for s in (await c.get("/v1/swarms/bot")).json()["slots"]}
    await _report(c, "h1", 1500, **slots)
    now[0] += 60
    await _report(c, "h1", 1500, **slots)
    seen = (await c.get("/v1/swarms/bot")).json()
    assert seen["tokens"]["reached"] == "total"
    got = (await c.get("/v1/swarms/bot/hosts/h1/orders")).json()["orders"]
    assert [o["kind"] for o in got if o["kind"] == "fence"] == []


@in_tokens
async def test_a_limit_nothing_enforces_is_refused(client: httpx.AsyncClient) -> None:  # noqa: F811
    c = client
    usd = {**SPEC, "budgets": {"usd_total": 5}}
    r = await c.post("/v1/swarms/bot/requests",
                     json={"kind": "spec", "spec": usd})
    assert r.status_code == 400 and "tokens_total" in r.text
    # one signed before that is still a spec: its other limits hold
    assert (await c.post("/v1/swarms/bot/spec", json=env(usd))).status_code == 204
    r = await c.post("/v1/swarms/bot/requests", json={
        "kind": "command", "action": "throttle", "selector": {}, "params": {"usd_per_hour": 5}})
    assert r.status_code == 400 and "tokens_per_hour" in r.text


def test_the_page_is_told_why_finished_work_does_not_merge() -> None:
    assert _leg({"workstream": "api", "held": "the swarm's merges are halted"})["held"] \
        == "the swarm's merges are halted"
    assert _leg({"workstream": "api"})["held"] is None


def test_an_hour_forgets_what_is_older() -> None:
    doc: dict = {}
    for n in range(100):
        swarms._take_spent(doc, "h", n * 10, 1_000_000.0 + n * 300)
    assert len(doc["spent"]["slices"]) <= 14 and doc["spent"]["total"] == 990
