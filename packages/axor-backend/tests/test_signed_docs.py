"""A plane that verifies (AXOR_ALLOW_UNSIGNED off) keeps only what an org's
keys signed: an unsigned version with a high seq keeps no real one out, and a
host's name is the key's that reports as it."""
from __future__ import annotations

import json
import pathlib
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from axor_backend import swarms as sw
from axor_backend.app import create_app
from axor_core.federation import org as fo
from axor_core.kernel import org as ko

TOKEN = "master-secret-xyz"
DAY, YEAR = 86_400, 365 * 86_400
HIGH = 2**60
TOP = 2**53 - 1          # the highest seq a program may have


class Org:
    """An org's keys, as `axor-wrap keys init` makes them."""

    def __init__(self, org: str = "acme", operator: str = "ada") -> None:
        self.org, self.operator, self.now = org, operator, int(time.time())
        self.k = {n: fo.new_key() for n in ("root", "recovery", "admin", "operator", "owner")}
        self.genesis = fo.sign(fo.genesis_body(
            org, [self.k["root"][1]], [self.k["recovery"][1]], created=self.now), self.k["root"][0])
        self.admin = self._cert("admin-1", operator, "admin", "org_admin", ("root", "root"), "root",
                                root_version=1)
        self.op = self._cert("op-1", operator, "operator", "operator", (operator, "admin-1"),
                             "admin")

    def _cert(self, serial: str, subject: str, name: str, role: str, issuer: tuple[str, str],
              by: str, **more: Any) -> dict:  # noqa: ANN401
        return fo.sign(fo.cert_body(
            self.org, serial, subject, self.k[name][1], role, issuer_id=issuer[0],
            issuer_serial=issuer[1], not_before=self.now - 60, not_after=self.now + YEAR, **more),
            self.k[by][0])

    def word(self, **more: Any) -> dict:  # noqa: ANN401
        return {"root": [self.genesis], "crl": None, "crl_chain": [], "freshness": [],
                "certs": [], **more}

    def _body(self, kind: str, doc_id: str, seq: int, ns: str, **more: Any) -> dict:  # noqa: ANN401
        return {"kind": kind, "org": self.org, "doc_id": doc_id, "seq": seq, "issued_at": self.now,
                "not_after": self.now + YEAR, "namespace": ns, **more}

    def spec(self, seq: int, swarm: str = "bot", replicas: int = 2) -> dict:
        body = self._body("spec", f"spec/{swarm}", seq, f"operator/{self.operator}/swarm/{swarm}",
                          swarm=swarm, lanes={"answers": {"replicas": replicas}},
                          template={"id": "worker", "version": "7"}, pools=["laptops"])
        return {"doc": fo.sign(body, self.k["operator"][0]), "chain": [self.admin, self.op],
                "org": self.word()}

    def command(self, spec_seq: int, action: str, swarm: str = "bot") -> dict:
        body = self._body("command", f"command/{action}", 1,
                          f"operator/{self.operator}/swarm/{swarm}", swarm=swarm,
                          spec_seq=spec_seq, action=action, selector={})
        return {"doc": fo.sign(body, self.k["operator"][0]), "chain": [self.admin, self.op]}

    def ceiling(self, seq: int, lane: int) -> dict:
        body = self._body("org_ceiling", "org_ceiling", seq, "org",
                          ceiling={"max_replicas_per_lane": lane})
        return {"doc": fo.sign(body, self.k["admin"][0]), "chain": [self.admin]}

    def program(self, seq: int, program: str = "auth") -> dict:
        cert = self._cert("owner-1", self.operator, "owner", "program_owner",
                          (self.operator, "admin-1"), "admin", constraints={"program": program})
        body = self._body("program", f"program/{program}", seq, f"program/{program}",
                          scope={"program": program},
                          program={"id": program, "feature": "SSO", "repo": "acme/app"},
                          route={"route_id": program, "version": 1, "gates": [
                              {"id": "api", "world": [
                                  {"kind": "tests_pass", "args": {"path": "server"}}]},
                              {"id": "ship", "after": ["api"], "world": [
                                  {"kind": "approved_by", "args": {"who": "ada"}}]}]},
                          ceiling={}, workstreams={"api": {
                              "paths": ["server/**"], "gates": ["api"], "members": ["ada", "bob"],
                              "fallback_member": "bob"}},
                          members={m: {"operator": m, "workstreams": ["api"]}
                                   for m in ("ada", "bob")})
        return {"doc": fo.sign(body, self.k["owner"][0]), "chain": [self.admin, cert]}


def unsigned(env: dict, **body: Any) -> dict:  # noqa: ANN401
    """The document with another body and no signature that holds for it."""
    return {**env, "doc": {"body": {**env["doc"]["body"], **body}, "sigs": env["doc"]["sigs"]}}


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/t.db",
                     operator_keys={}, allow_unsigned=False, api_token=TOKEN)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test",
                                 headers={"Authorization": f"Bearer {TOKEN}"}) as c, \
            app.router.lifespan_context(app):
        c.app = app  # type: ignore[attr-defined]
        yield c


async def _post(c: httpx.AsyncClient, url: str, body: Any = None,  # noqa: ANN401
                **kw: Any) -> tuple[int, str]:  # noqa: ANN401
    r = await c.post(url, json=body, **kw)
    return r.status_code, r.text


async def _seq(c: httpx.AsyncClient, swarm: str = "bot") -> int | None:
    return (await c.get(f"/v1/swarms/{swarm}")).json()["spec_seq"]


async def test_an_unsigned_high_seq_is_refused_and_blocks_nothing(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    # refused before there is anything, it makes no swarm either
    for bad in ({"doc": {"body": org.spec(1)["doc"]["body"], "sigs": []}, "chain": []},
                unsigned(org.spec(1), seq=HIGH), {**org.spec(1), "chain": []},
                {**org.spec(1), "org": None}):
        status, why = await _post(c, "/v1/swarms/bot/spec", bad)
        assert status == 409 and "not taken" in why
    assert (await c.get("/v1/swarms")).json()["swarms"] == []

    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 204
    status, why = await _post(c, "/v1/swarms/bot/spec", unsigned(org.spec(1), seq=HIGH))
    assert status == 409 and "not signed" in why
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(2)))[0] == 204
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(2)))[0] == 409      # not newer
    assert await _seq(c) == 2


async def test_another_org_s_or_another_operator_s_keys_do_not_take_a_swarm(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 204
    status, why = await _post(c, "/v1/swarms/bot/spec", Org().spec(HIGH))   # the same org name
    assert status == 409 and "another org's root" in why
    # its word left out, or the real org's put in its place: still not signed by it
    fake = Org().spec(HIGH)
    assert (await _post(c, "/v1/swarms/bot/spec", {**fake, "org": None}))[0] == 409
    assert (await _post(c, "/v1/swarms/bot/spec", {**fake, "org": org.word()}))[0] == 409
    # a colleague of the same org: their own swarms, not ada's
    org.op, org.operator = org._cert("op-2", "bob", "operator", "operator", ("ada", "admin-1"),
                                     "admin"), "bob"
    status, why = await _post(c, "/v1/swarms/bot/spec", org.spec(HIGH))
    assert status == 409 and "ada's" in why
    assert await _seq(c) == 1


async def test_a_command_is_taken_only_signed_and_only_for_its_swarm(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    await _post(c, "/v1/swarms/bot/spec", org.spec(1))
    for bad in (unsigned(org.command(1, "pause"), action="stop"), Org().command(1, "stop"),
                {"doc": {"body": org.command(1, "stop")["doc"]["body"], "sigs": []}, "chain": []}):
        assert (await _post(c, "/v1/swarms/bot/commands", bad))[0] == 409
    other = org.command(1, "stop", swarm="other")
    assert (await _post(c, "/v1/swarms/bot/commands", other))[0] == 409
    lane = (await c.get("/v1/swarms/bot")).json()["lanes"]["answers"]
    assert not lane["stopped"]
    assert (await _post(c, "/v1/swarms/bot/commands", org.command(1, "stop")))[0] == 204
    assert (await c.get("/v1/swarms/bot")).json()["lanes"]["answers"]["stopped"]


async def test_a_ceiling_that_came_first_waits_for_the_org_s_root(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    # axor-wrap posts it before a new swarm's spec, which brings the root
    assert (await _post(c, "/v1/swarms/bot/ceiling", org.ceiling(1, 1)))[0] == 204
    assert (await _post(c, "/v1/swarms/bot/ceiling",
                        unsigned(org.ceiling(1, 1), seq=HIGH)))[0] == 204
    held = (await c.get("/v1/swarms/bot/documents")).json()
    assert held["ceiling"] is None                      # nobody's word yet
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 204
    held = (await c.get("/v1/swarms/bot/documents")).json()
    assert held["ceiling"]["doc"]["body"]["seq"] == 1
    status, why = await _post(c, "/v1/swarms/bot/ceiling", unsigned(org.ceiling(2, 1), seq=HIGH))
    assert status == 409 and "not signed" in why
    assert (await _post(c, "/v1/swarms/bot/ceiling", org.ceiling(2, 1)))[0] == 204
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4})
    assert len((await c.get("/v1/swarms/bot/orders")).json()["orders"]) == 1


async def _stored(c: httpx.AsyncClient, name: str, doc: dict) -> None:
    await c.app.state.store.put_swarm(name, doc, "2026-01-01")  # type: ignore[attr-defined]


async def test_a_record_spoiled_before_the_plane_verified_gives_way_to_a_signed_one(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    doc = sw.new_doc()
    for env, take in ((unsigned(org.spec(1), seq=HIGH), "spec"),
                      (unsigned(org.ceiling(1, 1), seq=HIGH), "ceiling")):
        doc[take] = {"doc": env["doc"], "chain": env["chain"]}
    doc["org"] = org.word()
    await _stored(c, "bot", doc)
    assert await _seq(c) == HIGH
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(3)))[0] == 204
    assert await _seq(c) == 3
    assert (await _post(c, "/v1/swarms/bot/ceiling", org.ceiling(1, 1)))[0] == 204
    held = (await c.get("/v1/swarms/bot/documents")).json()
    assert held["ceiling"]["doc"]["body"]["seq"] == 1


async def test_a_real_record_from_before_keeps_its_org(client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    env = org.spec(5)
    await _stored(c, "bot", {**sw.new_doc(), "spec": {"doc": env["doc"], "chain": env["chain"]},
                             "org": env["org"]})
    assert (await _post(c, "/v1/swarms/bot/commands", org.command(5, "pause")))[0] == 204
    status, why = await _post(c, "/v1/swarms/bot/spec", Org().spec(6))
    assert status == 409 and "another org's root" in why
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(5)))[0] == 409
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(6)))[0] == 204


async def test_a_rotated_root_and_a_revoked_operator_are_followed(
        client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 204
    crl = fo.sign({"kind": "crl", "org": "acme", "seq": 1, "issued_at": org.now,
                   "entries": [{"serial": "op-1", "reason": "compromised", "since": 0}]},
                  org.k["root"][0])
    stolen, org.op = org.op, org._cert("op-2", "ada", "operator", "operator", ("ada", "admin-1"),
                                       "admin")
    assert (await _post(c, "/v1/swarms/bot/spec", {**org.spec(2), "org": org.word(crl=crl)}))[0] \
        == 204
    org.op = stolen                       # the old key, without its org's latest word
    status, why = await _post(c, "/v1/swarms/bot/spec", org.spec(3))
    assert status == 409 and "compromised" in why

    new = fo.new_key()
    v2 = fo.sign({**org.genesis["body"], "version": 2, "parent": ko.digest(org.genesis["body"]),
                  "keys": [new[1]]}, org.k["root"][0])
    org.k["root"] = new
    org.admin = org._cert("admin-2", "ada", "admin", "org_admin", ("root", "root"), "root",
                          root_version=2)
    org.op = org._cert("op-3", "ada", "operator", "operator", ("ada", "admin-2"), "admin")
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(3)))[0] == 409      # not known yet
    assert (await _post(c, "/v1/swarms/bot/spec",
                        {**org.spec(3), "org": org.word(root=[org.genesis, v2])}))[0] == 204
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(4)))[0] == 204      # remembered


async def _key(c: httpx.AsyncClient, *scopes: str) -> tuple[str, dict]:
    r = await c.post("/v1/keys", json={"scopes": list(scopes), "label": "x"})
    assert r.status_code < 300, r.text
    return r.json()["key_id"], {"Authorization": f"Bearer {r.json()['secret']}"}


async def test_a_reset_is_an_admin_s_and_starts_the_name_anew(client: httpx.AsyncClient) -> None:
    c, squatter, org = client, Org(), Org()
    await _post(c, "/v1/swarms/bot/spec", squatter.spec(HIGH))
    assert (await _post(c, "/v1/programs/auth",
                        {**squatter.program(TOP), "org": squatter.word()})) == (204, "")
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 1})
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 409
    _, member = await _key(c, "read", "operate", "ingest")
    for url in ("/v1/swarms/bot/reset", "/v1/programs/auth/reset"):
        assert (await _post(c, url, headers=member))[0] == 403
        assert (await _post(c, url))[0] == 204
        assert (await _post(c, url.replace("bot", "none").replace("auth", "none")))[0] == 404
    v = (await c.get("/v1/swarms/bot")).json()
    assert v["spec_seq"] is None and v["hosts"] == []
    assert {s["state"] for s in v["slots"]} == {"fenced"}
    assert (await c.get("/v1/programs/auth")).json()["program"] is None
    assert (await _post(c, "/v1/swarms/bot/spec", org.spec(1)))[0] == 204
    assert (await _post(c, "/v1/programs/auth", {**org.program(1), "org": org.word()}))[0] == 204
    acts = [a["action"] for a in (await c.get("/v1/audit")).json()["items"]]
    assert {"swarm_reset", "program_reset"} <= set(acts)


async def test_a_program_is_taken_signed_by_its_owner_only(client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    status, why = await _post(c, "/v1/programs/auth", org.program(1))
    assert status == 409 and "update axor-wrap" in why   # no root known here, and none brought
    assert (await c.get("/v1/programs")).json()["programs"] == []
    # the swarm a Start signs first brings it, with an axor-wrap that does not send it
    await _post(c, "/v1/swarms/auth/spec", org.spec(1, swarm="auth"))
    assert (await _post(c, "/v1/programs/auth", unsigned(org.program(1), seq=TOP)))[0] == 409
    assert (await _post(c, "/v1/programs/auth", {**Org().program(TOP), "org": Org().word()}))[0] \
        == 409
    assert (await _post(c, "/v1/programs/auth", org.program(1)))[0] == 204
    assert (await _post(c, "/v1/programs/auth", org.program(1)))[0] == 409
    status, why = await _post(c, "/v1/programs/auth", {**(o := Org()).program(9), "org": o.word()})
    assert status == 409 and "another org's root" in why
    assert (await _post(c, "/v1/programs/auth", org.program(2)))[0] == 204
    # one of another name in the workspace is checked by the roots known there
    assert (await _post(c, "/v1/programs/pay", org.program(1, "pay")))[0] == 204
    assert (await _post(c, "/v1/programs/tax", o.program(1, "tax")))[0] == 409


async def test_a_program_spoiled_before_gives_way(client: httpx.AsyncClient) -> None:
    c, org = client, Org()
    bad = unsigned(org.program(1), seq=TOP)
    from axor_backend import programs as pr

    await c.app.state.store.put_program(  # type: ignore[attr-defined]
        "auth", {**pr.new_doc(), "program": {"doc": bad["doc"], "chain": bad["chain"]}}, "t")
    assert (await _post(c, "/v1/programs/auth", {**org.program(2), "org": org.word()}))[0] == 204
    assert (await c.get("/v1/programs/auth")).json()["program"]["seq"] == 2


async def _running(c: httpx.AsyncClient, headers: dict) -> None:
    await c.post("/v1/swarms/bot/hosts/h1/report", json={"pool": "laptops", "free": 4},
                 headers=headers)
    for o in (await c.get("/v1/swarms/bot/orders")).json()["orders"]:
        env = {"doc": {"body": {**o["order"], "not_after": 9_999_999_999}, "sigs": []}, "chain": []}
        await c.post(f"/v1/swarms/bot/orders/{o['n']}/answer", json={"signed": env})


async def _states(c: httpx.AsyncClient) -> set[str]:
    return {s["state"] for s in (await c.get("/v1/swarms/bot")).json()["slots"]}


async def test_another_key_neither_reports_as_a_host_nor_drops_its_slots(
        client: httpx.AsyncClient) -> None:
    c = client
    await _post(c, "/v1/swarms/bot/spec", Org().spec(1))
    mine_id, mine = await _key(c, "ingest")
    _, other = await _key(c, "ingest")
    await _running(c, mine)
    assert await _states(c) == {"signed"}

    fresh = {"pool": "laptops", "free": 4, "fresh": True, "slots": {}}
    status, why = await _post(c, "/v1/swarms/bot/hosts/h1/report", fresh, headers=other)
    assert status == 409 and "another computer" in why
    assert await _states(c) == {"signed"}
    # nor does it keep them alive, or say it has no room
    hosts = (await c.get("/v1/swarms/bot")).json()["hosts"]
    assert (await _post(c, "/v1/swarms/bot/hosts/h1/report",
                        {"pool": "x", "free": 0}, headers=other))[0] == 409
    again = (await c.get("/v1/swarms/bot")).json()["hosts"]
    assert again == hosts and "key" not in json.dumps(hosts)
    # the host itself does: it started again
    assert (await _post(c, "/v1/swarms/bot/hosts/h1/report", fresh, headers=mine))[0] == 204
    assert "signed" not in await _states(c)
    # its computer connected again: the old key revoked, the new one is it at once
    assert (await c.delete(f"/v1/keys/{mine_id}")).status_code < 300
    assert (await _post(c, "/v1/swarms/bot/hosts/h1/report", fresh, headers=other))[0] == 204


def test_a_silent_host_s_name_is_free_again() -> None:
    doc = sw.new_doc()
    sw.report(doc, "h1", {"pool": "p", "free": 1}, 1000.0, "k1")
    with pytest.raises(sw.Taken):
        sw.report(doc, "h1", {"pool": "p", "free": 1}, 1000.0 + sw.STALE_S, "k2")
    sw.report(doc, "h1", {"pool": "p", "free": 1}, 1001.0 + sw.STALE_S, "k2")
    assert doc["hosts"]["h1"]["key"] == "k2"
    # one from before keys were kept is the first's to report
    del doc["hosts"]["h1"]["key"]
    sw.report(doc, "h1", {"pool": "p", "free": 1}, 1002.0 + sw.STALE_S, "k3")
    assert doc["hosts"]["h1"]["key"] == "k3"
