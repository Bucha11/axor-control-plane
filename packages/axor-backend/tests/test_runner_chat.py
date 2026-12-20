"""Chatting with a team runner: whoever added it sees its sessions and writes
to it, as with a laptop of their own; nobody else does. The plane carries the
sealed keys of their devices and the runner's answer, and reads neither."""
from __future__ import annotations

import json

from test_team_runners import _beat, _runner, c, priv, who  # noqa: F401 - fixtures

BOX = "b" * 120
DEVICE = "d-0123456789abcdef"
WELCOME = {"host_pub": "A" * 87, "proof": "0" * 64}
SEALED = {"type": "sealed", "n": 5, "nonce": "AAAAAAAAAAAAAAAA", "ct": "B" * 40}


def _key(added: dict) -> dict:
    return {"Authorization": f"Bearer {added['secret']}"}


async def _add(c, admin, machine="m-runner", box=BOX):  # noqa: ANN001, ANN002, ANN202, F811
    added = (await c.post("/v1/runners", headers=admin, json={"box": box})).json()
    assert (await _beat(c, added["secret"], machine, "ci-box")).status_code == 200
    return added


async def _says(c, added, *frames, machine="m-runner"):  # noqa: ANN001, ANN002, ANN202, F811
    return await c.post(f"/v1/remote/hosts/{machine}/up", headers=_key(added), json={"frames": [
        {"type": "devices", "sealed": True, "devices": [
            {"id": DEVICE, "label": "Phone", "rights": "control", "allow_spawn": True,
             "welcome": WELCOME}]}, *frames]})


async def test_only_the_runner_reads_its_box(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    added = await _add(c, admin)
    r = await c.get("/v1/runners/invite", headers=_key(added))
    assert (r.status_code, r.json()) == (200, {"box": BOX})
    plain = await _runner(c, admin, "m-other")
    assert (await c.get("/v1/runners/invite", headers=_key(plain))).status_code == 404
    assert (await c.get("/v1/runners/invite", headers=admin)).status_code == 404
    assert BOX not in (await c.get("/v1/runners", headers=admin)).text
    for bad in ("short", "b" * 20_000, "not base64!" * 10, 5):
        assert (await c.post("/v1/runners", headers=admin, json={"box": bad})).status_code == 400


async def test_its_adder_chats_with_it_and_nobody_else(c, who) -> None:  # noqa: ANN001, F811
    admin, other = who("lead@acme.io", "admin"), who("ops@acme.io", "admin")
    added = await _add(c, admin)
    assert (await c.get("/v1/remote/hosts", headers=admin)).json()["hosts"][0]["machine_id"] \
        == "m-runner"
    await _says(c, added)
    cursor = (await c.get("/v1/remote/feed?after=0&wait=0", headers=admin)).json()["next"]
    assert (await _says(c, added, {**SEALED, "to": DEVICE})).status_code == 200

    (host,) = (await c.get("/v1/remote/hosts", headers=admin)).json()["hosts"]
    assert host["online"] and host["sealed"] and host["devices"][0]["welcome"] == WELCOME
    got = (await c.get(f"/v1/remote/feed?after={cursor}&wait=0&device={DEVICE}",
                       headers=admin)).json()["items"]
    assert [i["frame"]["type"] for i in got] == ["devices", "sealed"]
    (m,) = (await c.get("/v1/machines", headers=admin)).json()["machines"]
    assert m["chat"] and m["team"] and not m["yours"]

    # what they write reaches the runner, once
    sent = await c.post("/v1/remote/hosts/m-runner/send", headers=admin,
                        json={**SEALED, "from": DEVICE})
    assert sent.status_code == 202, sent.text
    inbox = (await c.get("/v1/remote/hosts/m-runner/inbox?after=0&wait=0",
                         headers=_key(added))).json()
    assert [x["from"] for x in inbox["commands"]] == [DEVICE]

    # another admin uses the runner, but has no chat with it
    assert (await c.get("/v1/remote/hosts", headers=other)).json()["hosts"] == []
    assert (await c.post("/v1/remote/hosts/m-runner/send", headers=other,
                         json={**SEALED, "from": DEVICE})).status_code == 404
    (m,) = (await c.get("/v1/machines", headers=other)).json()["machines"]
    assert m["chat"] is False and m["usable"]


async def test_one_runner_never_speaks_for_another(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    await _add(c, admin)
    second = await _add(c, admin, "m-second")
    assert (await _says(c, second)).status_code == 404
    assert (await c.get("/v1/remote/hosts/m-runner/inbox?after=0&wait=0",
                        headers=_key(second))).status_code == 404


async def test_a_removed_runner_leaves_its_adders_list(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    added = await _add(c, admin)
    await _says(c, added)
    assert (await c.delete(f"/v1/runners/{added['key_id']}", headers=admin)).status_code == 200
    assert (await c.get("/v1/remote/hosts", headers=admin)).json()["hosts"] == []
    assert (await c.post("/v1/remote/hosts/m-runner/send", headers=admin,
                         json={**SEALED, "from": DEVICE})).status_code == 404


async def test_a_welcome_that_is_not_one_is_dropped(c, who) -> None:  # noqa: ANN001, F811
    admin = who("lead@acme.io", "admin")
    added = await _add(c, admin)
    r = await c.post("/v1/remote/hosts/m-runner/up", headers=_key(added), json={"frames": [
        {"type": "devices", "sealed": True, "devices": [
            {"id": DEVICE, "label": "Phone", "rights": "control",
             "welcome": {"host_pub": "<script>", "proof": "x", "more": 1}}]}]})
    assert r.status_code == 200
    (host,) = (await c.get("/v1/remote/hosts", headers=admin)).json()["hosts"]
    assert "welcome" not in json.dumps(host)
