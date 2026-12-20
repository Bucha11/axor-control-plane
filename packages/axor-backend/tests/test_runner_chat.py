"""Chatting with a team runner: whoever the workspace lets use its runners
(the `runners` permission), and nobody else. Nothing is paired: the plane tells
the runner whose devices may, and carries sealed frames between them."""
from __future__ import annotations

import httpx
from test_team_runners import _beat, _runner, c, priv, who  # noqa: F401 - fixtures

PUB = "A" * 87
ADA, BOB = "d-00000000000000aa", "d-00000000000000bb"
SEALED = {"type": "sealed", "n": 5, "nonce": "AAAAAAAAAAAAAAAA", "ct": "B" * 40}


def _key(added: dict) -> dict:
    return {"Authorization": f"Bearer {added['secret']}"}


async def _join(c: httpx.AsyncClient, person: dict, device: str) -> httpx.Response:  # noqa: F811
    return await c.put("/v1/runners/device", headers=person,
                       json={"id": device, "pub": PUB, "label": "Phone"})


async def _named(c: httpx.AsyncClient, added: dict) -> dict[str, str]:  # noqa: F811
    """Whom the runner is told of, at its heartbeat."""
    r = await _beat(c, added["secret"], "m-runner", "ci-box")
    return {d["id"]: d["person"] for d in r.json()["chat_devices"]}


async def _says(c: httpx.AsyncClient, added: dict, *frames: dict,  # noqa: F811
                machine: str = "m-runner") -> httpx.Response:
    return await c.post(f"/v1/remote/hosts/{machine}/up", headers=_key(added), json={"frames": [
        {"type": "devices", "sealed": True, "devices": [
            {"id": d, "label": "Phone", "rights": "control", "allow_spawn": True}
            for d in (ADA, BOB)]}, *frames]})


async def _hosts(c: httpx.AsyncClient, person: dict) -> list[dict]:  # noqa: F811
    return (await c.get("/v1/remote/hosts", headers=person)).json()["hosts"]


async def _send(c: httpx.AsyncClient, person: dict, device: str) -> httpx.Response:  # noqa: F811
    return await c.post("/v1/remote/hosts/m-runner/send", headers=person,
                        json={**SEALED, "from": device})


async def test_a_member_who_may_use_the_runners_chats_with_one(c, who) -> None:  # noqa: ANN001, F811
    admin, bob = who("lead@acme.io", "admin"), who("bob@acme.io", "member")
    added = await _runner(c, admin)
    assert (await _join(c, admin, ADA)).status_code == 200
    # bob came after: the runner is online to him at once, and told of him
    assert (await _says(c, added)).status_code == 200
    (host,) = await _hosts(c, bob)
    assert host["machine_id"] == "m-runner" and host["online"] and host["runner"]
    before = (await c.get("/v1/remote/hosts/m-runner/inbox?after=0&wait=0",
                          headers=_key(added))).json()["next"]
    assert (await _join(c, bob, BOB)).status_code == 200
    inbox = (await c.get(f"/v1/remote/hosts/m-runner/inbox?after={before}&wait=0",
                         headers=_key(added))).json()
    assert [x["type"] for x in inbox["commands"]] == ["people"]
    assert await _named(c, added) == {ADA: "lead@acme.io", BOB: "bob@acme.io"}

    await _says(c, added)
    cursor = (await c.get("/v1/remote/feed?after=0&wait=0", headers=bob)).json()["next"]
    await _says(c, added, {**SEALED, "to": BOB}, {**SEALED, "to": ADA})
    got = (await c.get(f"/v1/remote/feed?after={cursor}&wait=0&device={BOB}", headers=bob)).json()
    frames = [i["frame"] for i in got["items"]]
    assert [f["to"] for f in frames if f["type"] == "sealed"] == [BOB]
    assert (await _send(c, bob, BOB)).status_code == 202
    inbox = (await c.get(f"/v1/remote/hosts/m-runner/inbox?after={inbox['next']}&wait=0",
                         headers=_key(added))).json()
    assert [x["from"] for x in inbox["commands"]] == [BOB]


async def test_no_permission_no_chat_and_taking_it_away_ends_it(c, who) -> None:  # noqa: ANN001, F811
    admin, bob = who("lead@acme.io", "admin"), who("bob@acme.io", "member")
    added = await _runner(c, admin)
    for d, person in ((ADA, admin), (BOB, bob)):
        assert (await _join(c, person, d)).status_code == 200
    await _says(c, added)
    assert len(await _hosts(c, bob)) == 1

    r = await c.put("/v1/permissions", headers=admin,
                    json={"runners": {"members": False, "people": []}})
    assert r.status_code == 200, r.text
    assert await _named(c, added) == {ADA: "lead@acme.io"}
    assert (await _send(c, bob, BOB)).status_code == 404
    assert await _hosts(c, bob) == []
    assert (await _join(c, bob, BOB)).status_code == 403
    # named by the admin: back, with the device he already has
    await c.put("/v1/permissions", headers=admin,
                json={"runners": {"members": False, "people": ["bob@acme.io"]}})
    assert BOB in await _named(c, added)
    assert len(await _hosts(c, bob)) == 1

    # a viewer never, nor a key; and one who left is gone from the list
    assert (await _join(c, who("eve@acme.io", "viewer"), "d-00000000000000ee")).status_code == 403
    assert (await _join(c, _key(added), "d-00000000000000ee")).status_code == 403
    r = await c.delete("/v1/keys/of/usr_bob@acme.io", headers=admin)
    assert r.status_code == 200
    assert await _named(c, added) == {ADA: "lead@acme.io"}


async def test_a_device_id_is_its_owners_and_a_laptop_is_told_of_nobody(c, who) -> None:  # noqa: ANN001, F811
    admin, bob = who("lead@acme.io", "admin"), who("bob@acme.io", "member")
    await _runner(c, admin)
    assert (await _join(c, admin, ADA)).status_code == 200
    assert (await _join(c, bob, ADA)).status_code == 409
    for bad in ({"id": "x", "pub": PUB}, {"id": BOB, "pub": "short"}):
        assert (await c.put("/v1/runners/device", headers=bob, json=bad)).status_code == 400
    key = (await c.post("/v1/keys/mine", headers=bob, json={})).json()
    assert "chat_devices" not in (await _beat(c, key["secret"], "m-bob", "laptop")).json()


async def test_one_runner_never_speaks_for_another(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    await _runner(c, admin)
    second = await _runner(c, admin, "m-second")
    assert (await _says(c, second)).status_code == 404
    assert (await c.get("/v1/remote/hosts/m-runner/inbox?after=0&wait=0",
                        headers=_key(second))).status_code == 404


async def test_a_removed_runner_leaves_everyones_list(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    added = await _runner(c, admin)
    await _join(c, admin, ADA)
    await _says(c, added)
    assert (await c.delete(f"/v1/runners/{added['key_id']}", headers=admin)).status_code == 200
    assert await _hosts(c, admin) == []
    assert (await _send(c, admin, ADA)).status_code == 404
