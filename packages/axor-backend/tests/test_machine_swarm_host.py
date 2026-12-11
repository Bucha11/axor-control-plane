"""A swarm host on a machine: its heartbeat says its swarm key, and a
`swarm_host` job makes its `axor-wrap worker` serve as a host of a swarm the
plane holds (axor-wrap's swarm.machine.run_swarm_host)."""
from __future__ import annotations

import httpx
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import client, priv  # noqa: F401
from test_machine_jobs import _developer

KEY = "ab" * 32
OP = "cd" * 32
FED = "ef" * 32


async def _beat(client: httpx.AsyncClient, key: dict, **extra: object) -> None:  # noqa: F811
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-box", "host": "box", "agents": ["claude-code"],
        "jobs": ["swarm_host"], **extra})
    assert r.status_code == 200, r.text


async def _swarm(client: httpx.AsyncClient, me: dict, version: int,  # noqa: F811
                 host_keys: dict | None = None) -> None:
    doc = {"swarm": "bot", "version": version,
           "pools": [{"name": "build", "hosts": ["m-box"], "slots_per_host": 4}]}
    if host_keys is not None:
        doc["host_keys"] = host_keys
    r = await client.post("/v1/swarms/bot/spec", headers=me,
                          json={"doc": doc, "pubkey": OP, "sig": "00"})
    assert r.status_code == 201, r.text


async def _queue(client: httpx.AsyncClient, me: dict, spec: dict) -> httpx.Response:  # noqa: F811
    return await client.post("/v1/machine-jobs", headers=me,
                             json={"machine_id": "m-box", "kind": "swarm_host", "spec": spec})


async def test_a_machine_hosts_a_swarm_under_the_key_its_heartbeat_says(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _beat(client, key, swarm_key=KEY.upper())
    (m,) = (await client.get("/v1/machines", headers=me)).json()["machines"]
    assert m["swarm_key"] == KEY and m["jobs"] == ["swarm_host"]
    await _beat(client, key, swarm_key="not a key")          # kept as it was
    (m,) = (await client.get("/v1/machines", headers=me)).json()["machines"]
    assert m["swarm_key"] == KEY

    spec = {"swarm": "bot", "federation": FED, "operators": [OP]}
    r = await _queue(client, me, spec)
    assert r.status_code == 404 and "no swarm" in r.json()["detail"]
    await _swarm(client, me, 1, host_keys={"m-box": KEY})
    r = await _queue(client, me, {**spec, "origin": "https://git.example/acme/api.git",
                                  "idle": 600})
    assert r.status_code == 201, r.text
    assert r.json()["spec"] == {**spec, "origin": "https://git.example/acme/api.git",
                                "idle": 600}

    (offered,) = (await client.get("/v1/machines/m-box/jobs", headers=key)).json()["jobs"]
    assert offered["kind"] == "swarm_host"


async def test_a_swarm_host_job_is_refused_before_it_waits(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _beat(client, key, swarm_key=KEY)
    await _swarm(client, me, 1, host_keys={"m-box": "99" * 32})
    spec = {"swarm": "bot", "federation": FED, "operators": [OP]}
    r = await _queue(client, me, spec)
    assert r.status_code == 409 and "pins another key" in r.json()["detail"]
    await _swarm(client, me, 2)
    for bad, words in [({**spec, "operators": []}, "operators"),
                       ({**spec, "federation": "xyz"}, "federation"),
                       ({**spec, "origin": "--upload-pack=touch /tmp/x"}, "origin"),
                       ({**spec, "idle": 5}, "idle"),
                       ({**spec, "repo": "/etc"}, "repo must be one of"),
                       ({**spec, "command": "rm"}, "a swarm host takes")]:
        r = await _queue(client, me, bad)
        assert r.status_code == 400 and words in r.json()["detail"], (bad, r.text)
    assert (await _queue(client, me, spec)).status_code == 201

    # not in a pool: the host would refuse the spec
    r = await client.post("/v1/swarms/bot/spec", headers=me, json={
        "doc": {"swarm": "bot", "version": 3,
                "pools": [{"name": "build", "hosts": ["elsewhere"], "slots_per_host": 4}]},
        "pubkey": OP, "sig": "00"})
    assert r.status_code == 201
    r = await _queue(client, me, spec)
    assert r.status_code == 409 and "none of swarm bot's pools" in r.json()["detail"]


async def test_a_machine_that_never_said_it_hosts_swarms_gets_no_such_job(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    r = await client.post("/v1/machines/heartbeat", headers=key, json={
        "machine_id": "m-box", "host": "box", "agents": ["claude-code"],
        "jobs": ["tree_run"]})
    assert r.status_code == 200
    await _swarm(client, me, 1)
    r = await _queue(client, me, {"swarm": "bot", "federation": FED, "operators": [OP]})
    assert r.status_code == 409 and "swarm hosts" in r.json()["detail"]


async def test_a_swarms_page_finds_its_hosts_however_many_jobs_ran_since(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _beat(client, key, swarm_key=KEY)
    await _swarm(client, me, 1)
    r = await _queue(client, me, {"swarm": "bot", "federation": FED, "operators": [OP]})
    host = r.json()["job_id"]
    other = await client.post("/v1/swarms/bot_2/spec", headers=me, json={
        "doc": {"swarm": "bot_2", "version": 1,
                "pools": [{"name": "p", "hosts": ["m-box"], "slots_per_host": 1}]},
        "pubkey": OP, "sig": "00"})
    assert other.status_code == 201
    await _queue(client, me, {"swarm": "bot_2", "federation": FED, "operators": [OP]})
    for _ in range(12):      # later jobs push it out of a plain "last 10"
        await client.post("/v1/machine-jobs", headers=me, json={
            "machine_id": "m-box", "kind": "skill_eval", "spec": {
                "skills": ["./.claude/skills/x"], "trials": 1, "agent": "claude-code",
                "tasks": [{"prompt": "p", "check": "true"}]}})
    plain = (await client.get("/v1/machine-jobs?limit=10", headers=me)).json()["jobs"]
    assert host not in {j["job_id"] for j in plain}
    mine = (await client.get("/v1/machine-jobs?swarm=bot", headers=me)).json()["jobs"]
    assert [j["job_id"] for j in mine] == [host]     # not bot_2's (a LIKE's "_")
    kinds = (await client.get("/v1/machine-jobs?kind=swarm_host", headers=me)).json()["jobs"]
    assert len(kinds) == 2
    assert (await client.get("/v1/machine-jobs?kind=nope", headers=me)).status_code == 400
