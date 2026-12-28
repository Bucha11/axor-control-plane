"""Adding and removing the person's own tools from the console
(docs/outside-tools-v0.1.md §6, §8.3, §10, §11.3): `tool_connect` and
`tool_disconnect` machine jobs, given only to a computer that runs them and
queued only by its owner; their specs and what they end with, strictly; the
steps as they go; Orca's ask to trust its plugin, and the answer."""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_outside_tools import ORCA, _beat, _developer

pytest.importorskip("jwt")

KINDS = ["skill_eval", "tool_check", "tool_connect", "tool_disconnect"]
BB = {**ORCA, "name": "bb", "connected": []}
GNOMISH = {**ORCA, "name": "gnomish", "level": "contained", "connected": []}
LEGION = {**ORCA, "name": "legion", "level": "result", "connected": []}
ALL = [{**ORCA, "connected": []}, BB, GNOMISH, LEGION]
FP = "SHA256:q2Xh0x+Hc/9aZ1k="


async def _queue(c: httpx.AsyncClient, who: dict, kind: str, spec: object,
                 machine: str = "m-ada") -> httpx.Response:
    return await c.post("/v1/machine-jobs", headers=who,
                        json={"machine_id": machine, "kind": kind, "spec": spec})


async def _run(c: httpx.AsyncClient, key: dict, job_id: str) -> str:
    url = f"/v1/machines/m-ada/jobs/{job_id}"
    assert (await c.post(f"{url}/claim", headers=key)).status_code == 200
    return url


async def test_add_and_remove_go_only_to_a_computer_that_runs_them(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=ALL, jobs=["skill_eval", "tool_check"])
    for kind in ("tool_connect", "tool_disconnect"):
        r = await _queue(c, me, kind, {"tool": "bb"})
        assert r.status_code == 409, r.text
    assert "adding your tools" in (await _queue(c, me, "tool_connect", {"tool": "bb"})
                                   ).json()["detail"]
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    assert m["connects"] is False and m["agents"] == ["claude-code"]
    await _beat(c, key, tools=ALL, jobs=KINDS, agents=["claude-code", "codex", "qwen-code"])
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    assert m["connects"] is True and m["agents"] == ["claude-code", "codex"]
    assert all(t["last_change"] is None for t in m["tools"])
    add = (await _queue(c, me, "tool_connect", {"tool": "bb"})).json()
    off = (await _queue(c, me, "tool_disconnect", {"tool": "gnomish"})).json()
    offered = (await c.get("/v1/machines/m-ada/jobs", headers=key)).json()["jobs"]
    assert [j["job_id"] for j in offered] == [add["job_id"], off["job_id"]]
    # one that stops listing them is offered neither
    await _beat(c, key, tools=ALL, jobs=["skill_eval", "tool_check"])
    assert (await c.get("/v1/machines/m-ada/jobs", headers=key)).json()["jobs"] == []


async def test_only_the_computer_s_owner_adds_or_removes_its_tools(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    bob, _ = await _developer(c, priv, "bob")
    await _beat(c, key, tools=ALL, jobs=KINDS)
    for kind in ("tool_connect", "tool_disconnect"):
        r = await _queue(c, bob, kind, {"tool": "bb"})
        assert r.status_code == 403, r.text
    assert (await _queue(c, me, "tool_disconnect", {"tool": "bb"})).status_code == 201
    # bob sees none of it
    assert (await c.get("/v1/tools", headers=bob)).json()["machines"] == []
    # a team runner's tools are set on the runner, even by an admin
    admin = _bearer(_mint(priv, role="admin", sub="usr_lead", eml="lead@acme.io"))
    added = (await c.post("/v1/runners", headers=admin)).json()
    runner = _bearer(added["secret"])
    r = await c.post("/v1/machines/heartbeat", headers=runner, json={
        "machine_id": "m-runner", "host": "box", "agents": ["claude-code"], "jobs": KINDS,
        "tools": ALL})
    assert r.status_code == 200, r.text
    for kind in ("tool_connect", "tool_disconnect"):
        r = await _queue(c, admin, kind, {"tool": "bb"}, machine="m-runner")
        assert r.status_code == 403 and "owner" in r.json()["detail"], r.text
    # its check again is still the runners' users'
    assert (await _queue(c, admin, "tool_check", {"tool": "bb"}, machine="m-runner")
            ).status_code == 201
    [m] = [x for x in (await c.get("/v1/tools", headers=admin)).json()["machines"]
           if x["machine_id"] == "m-runner"]
    assert m["team"] and m["connects"] is False


async def test_an_add_s_spec_is_read_strictly(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=[ORCA, BB, GNOMISH, LEGION, {**ORCA, "name": "my-cmd"}],
                jobs=KINDS, agents=["claude-code", "codex"])
    bad = [
        # a command engine is named in the factory settings instead
        [], "orca", {}, {"tool": "Orca"}, {"tool": "my-cmd"},
        {"tool": "orca", "x": 1},
        {"tool": "orca", "runtimes": "claude-code"}, {"tool": "orca", "runtimes": ["qwen-code"]},
        {"tool": "orca", "runtimes": ["codex", "codex"]}, {"tool": "gnomish", "runtimes": []},
        {"tool": "bb", "image": "x"}, {"tool": "gnomish", "image": "Ubuntu:22"},
        {"tool": "gnomish", "image": "-x"}, {"tool": "gnomish", "image": "a" * 201},
        {"tool": "gnomish", "image": 5},
        {"tool": "gnomish", "write": "yes"}, {"tool": "orca", "write": True},
        {"tool": "orca", "approve": "short"}, {"tool": "orca", "approve": "has space here"},
        {"tool": "orca", "approve": "x" * 201}, {"tool": "bb", "approve": FP},
        {"tool": "legion"}, {"tool": "legion", "read_words": "yes"},
        {"tool": "legion", "read_words": False}, {"tool": "orca", "read_words": True},
    ]
    for spec in bad:
        r = await _queue(c, me, "tool_connect", spec)
        assert r.status_code == 400, (spec, r.text)
    good = [
        ({"tool": "orca", "runtimes": ["codex", "claude-code"]},
         {"tool": "orca", "runtimes": ["claude-code", "codex"]}),
        ({"tool": "orca", "approve": FP}, {"tool": "orca", "approve": FP}),
        ({"tool": "bb", "runtimes": []}, {"tool": "bb", "runtimes": []}),
        ({"tool": "gnomish", "image": "ghcr.io/acme/box:1.2@sha256-ab", "write": True},
         {"tool": "gnomish", "image": "ghcr.io/acme/box:1.2@sha256-ab", "write": True}),
        ({"tool": "gnomish", "image": ""}, {"tool": "gnomish"}),
        ({"tool": "legion", "read_words": True}, {"tool": "legion", "read_words": True}),
    ]
    for spec, kept in good:
        r = await _queue(c, me, "tool_connect", spec)
        assert r.status_code == 201, (spec, r.text)
        assert r.json()["spec"] == kept
    # a runtime that computer does not have
    await _beat(c, key, tools=[ORCA], jobs=KINDS, agents=["claude-code"])
    r = await _queue(c, me, "tool_connect", {"tool": "orca", "runtimes": ["codex"]})
    assert r.status_code == 400 and "no codex" in r.json()["detail"]
    # a tool it did not report
    r = await _queue(c, me, "tool_connect", {"tool": "bb"})
    assert r.status_code == 400 and "reported" in r.json()["detail"]
    for spec in ({"tool": "bb"}, {"tool": "orca", "runtimes": []}, {}, {"tool": "nope"}):
        assert (await _queue(c, me, "tool_disconnect", spec)).status_code == 400, spec
    r = await _queue(c, me, "tool_disconnect", {"tool": "orca"})
    assert r.status_code == 201 and r.json()["spec"] == {"tool": "orca"}


async def test_steps_go_on_as_it_works_and_done_says_the_level_strictly(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=ALL, jobs=KINDS, agents=["claude-code", "codex"])
    job = (await _queue(c, me, "tool_connect", {"tool": "bb", "runtimes": ["codex"]})).json()
    url = await _run(c, key, job["job_id"])
    step = {"what": "ACP agent added", "done": True}
    r = await c.post(f"{url}/progress", headers=key, json={"progress": {"steps": [step]}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    bb = next(t for t in m["tools"] if t["name"] == "bb")
    assert bb["last_change"] == {"job_id": job["job_id"], "kind": "tool_connect",
                                 "state": "running", "ts": bb["last_change"]["ts"],
                                 "level": None, "steps": [step], "why": ""}
    for steps in ([{"what": "x"}], [{"what": "", "done": True}],
                  [{"what": "x" * 201, "done": True}], [step] * 21, "x",
                  [{"what": "x", "done": True, "more": 1}]):
        r = await c.post(f"{url}/progress", headers=key, json={"progress": {"steps": steps}})
        assert r.status_code == 400, steps
    bad = [
        {"state": "done"}, {"state": "done", "result": {"steps": [step]}},
        {"state": "done", "result": {"level": "great"}},
        {"state": "done", "result": {"level": "per_call", "x": 1}},
        {"state": "done", "result": {"level": "per_call", "why": "x" * 301}},
        {"state": "done", "result": {"level": "per_call", "why": 5}},
        {"state": "done", "result": {"level": "per_call", "steps": [{"what": 1, "done": True}]}},
        # only adding Orca asks to trust a plugin
        {"state": "done", "result": {"level": "none", "ask": {
            "kind": "orca_approve", "fingerprint": FP, "plugin": "axor"}}},
        {"state": "failed", "result": {"level": "none", "why": "x"}},
        {"state": "failed", "result": "broke"},
    ]
    for body in bad:
        r = await c.post(f"{url}/complete", headers=key, json=body)
        assert r.status_code == 400, (body, r.text)
    done = {"level": "per_call", "steps": [step, {"what": "guard in Codex", "done": True}],
            "why": "checked through codex"}
    r = await c.post(f"{url}/complete", headers=key, json={"state": "done", "result": done})
    assert r.status_code == 200, r.text
    assert (await c.get(f"/v1/machine-jobs/{job['job_id']}", headers=me)
            ).json()["progress"]["result"] == done
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    bb = next(t for t in m["tools"] if t["name"] == "bb")
    assert (bb["last_change"]["state"], bb["last_change"]["level"], bb["last_change"]["steps"],
            bb["last_change"]["why"]) == ("done", "per_call", done["steps"],
                                          "checked through codex")
    # the next heartbeat says what it is now
    await _beat(c, key, tools=[{**BB, "connected": ["entry", "guard"]}], jobs=KINDS)
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    assert m["tools"][0]["connected"] == ["entry", "guard"]


async def test_orca_asks_its_person_to_trust_the_plugin_and_the_answer_is_a_new_add(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=ALL, jobs=KINDS, agents=["claude-code"])
    job = (await _queue(c, me, "tool_connect", {"tool": "orca", "runtimes": ["claude-code"]})
           ).json()
    url = await _run(c, key, job["job_id"])
    for ask in ({"kind": "trust", "fingerprint": FP, "plugin": "axor"},
                {"kind": "orca_approve", "fingerprint": "no", "plugin": "axor"},
                {"kind": "orca_approve", "fingerprint": FP, "plugin": ""},
                {"kind": "orca_approve", "fingerprint": FP, "plugin": "x" * 101},
                {"kind": "orca_approve", "fingerprint": FP}, "approve"):
        r = await c.post(f"{url}/complete", headers=key,
                         json={"state": "done", "result": {"level": "none", "ask": ask}})
        assert r.status_code == 400, ask
    steps = [{"what": "plugin axor: Orca asks you to trust it", "done": False}]
    r = await c.post(f"{url}/complete", headers=key, json={"state": "done", "result": {
        "level": "none", "steps": steps,
        "ask": {"kind": "orca_approve", "fingerprint": FP, "plugin": "axor"}}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    orca = next(t for t in m["tools"] if t["name"] == "orca")
    assert orca["last_change"]["ask"] == {"kind": "orca_approve", "fingerprint": FP,
                                          "plugin": "axor"}
    again = await _queue(c, me, "tool_connect", {"tool": "orca", "runtimes": ["claude-code"],
                                                 "approve": FP})
    assert again.status_code == 201, again.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    orca = next(t for t in m["tools"] if t["name"] == "orca")
    assert orca["last_change"]["job_id"] == again.json()["job_id"]
    assert "ask" not in orca["last_change"] and orca["last_change"]["state"] == "queued"


async def test_a_failed_change_says_why_and_a_remove_ends_alike(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=ALL, jobs=KINDS)
    job = (await _queue(c, me, "tool_connect", {"tool": "gnomish", "write": False})).json()
    url = await _run(c, key, job["job_id"])
    r = await c.post(f"{url}/complete", headers=key, json={
        "state": "failed", "error": "exit 1",
        "result": {"why": "docker is not running", "steps": [
            {"what": "image axor-gnomish:0.7", "done": False}]}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    g = next(t for t in m["tools"] if t["name"] == "gnomish")["last_change"]
    assert (g["state"], g["why"], g["level"]) == ("failed", "docker is not running", None)
    assert g["steps"] == [{"what": "image axor-gnomish:0.7", "done": False}]
    # failed with only an error: that is its why
    job = (await _queue(c, me, "tool_disconnect", {"tool": "gnomish"})).json()
    url = await _run(c, key, job["job_id"])
    r = await c.post(f"{url}/complete", headers=key,
                     json={"state": "failed", "error": "no gnomish"})
    assert r.status_code == 200, r.text
    got = (await c.get(f"/v1/machine-jobs/{job['job_id']}", headers=me)).json()
    assert got["progress"]["result"] == {"why": "no gnomish"}
    # a remove that is done says the level it left
    job = (await _queue(c, me, "tool_disconnect", {"tool": "bb"})).json()
    url = await _run(c, key, job["job_id"])
    assert (await c.post(f"{url}/complete", headers=key, json={"state": "done"})).status_code == 400
    r = await c.post(f"{url}/complete", headers=key, json={"state": "done", "result": {
        "level": "none", "steps": [{"what": "ACP agent removed", "done": True}]}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    b = next(t for t in m["tools"] if t["name"] == "bb")["last_change"]
    assert (b["kind"], b["state"], b["level"]) == ("tool_disconnect", "done", "none")


async def test_while_it_runs_its_steps_are_the_notes_axor_wrap_sends(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=ALL, jobs=KINDS, agents=["claude-code", "codex"])
    job = (await _queue(c, me, "tool_connect", {"tool": "orca", "runtimes": ["claude-code"]})
           ).json()
    url = await _run(c, key, job["job_id"])
    r = await c.post(f"{url}/progress", headers=key, json={"progress": {
        "done": 1, "total": 3, "current": "guard in Claude Code",
        "notes": ["plugin axor installed", "hooks.json kept — not done", " — not done"]}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    orca = next(t for t in m["tools"] if t["name"] == "orca")["last_change"]
    assert orca["steps"] == [{"what": "plugin axor installed", "done": True},
                             {"what": "hooks.json kept", "done": False}]
    assert orca["current"] == "guard in Claude Code"
    # failed as axor-wrap ends it: error is why, and result {why}
    r = await c.post(f"{url}/complete", headers=key, json={
        "state": "failed", "error": "Orca shows another fingerprint: A then B",
        "result": {"why": "Orca shows another fingerprint: A then B"}})
    assert r.status_code == 200, r.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    orca = next(t for t in m["tools"] if t["name"] == "orca")["last_change"]
    assert orca["why"] == "Orca shows another fingerprint: A then B" and "current" not in orca
    assert [s["what"] for s in orca["steps"]] == ["plugin axor installed", "hooks.json kept"]


async def test_t3_code_is_added_for_the_agents_named_and_removed_alike(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    t3 = {**ORCA, "name": "t3code", "version": "0.1.17", "level": "none", "connected": []}
    await _beat(c, key, tools=[t3], jobs=KINDS, agents=["claude-code", "codex"])
    for spec in ({"tool": "t3code", "image": "x"}, {"tool": "t3code", "approve": FP},
                 {"tool": "t3code", "write": True}, {"tool": "t3code", "read_words": True},
                 {"tool": "t3code", "runtimes": ["qwen-code"]}, {"tool": "T3code"}):
        assert (await _queue(c, me, "tool_connect", spec)).status_code == 400, spec
    r = await _queue(c, me, "tool_connect",
                     {"tool": "t3code", "runtimes": ["codex", "claude-code"]})
    assert r.status_code == 201
    assert r.json()["spec"] == {"tool": "t3code", "runtimes": ["claude-code", "codex"]}
    url = await _run(c, key, r.json()["job_id"])
    steps = [{"what": "T3 Code: axor is one of its providers (a local ACP command)", "done": True},
             {"what": "t3code · claude-code: passed", "done": True}]
    done = await c.post(f"{url}/complete", headers=key,
                        json={"state": "done", "result": {"level": "per_call", "steps": steps}})
    assert done.status_code == 200, done.text
    [m] = (await c.get("/v1/tools", headers=me)).json()["machines"]
    change = m["tools"][0]["last_change"]
    assert (change["kind"], change["level"], change["steps"]) == ("tool_connect", "per_call", steps)
    r = await _queue(c, me, "tool_disconnect", {"tool": "t3code"})
    assert r.status_code == 201 and r.json()["spec"] == {"tool": "t3code"}


@pytest.mark.parametrize("name", ["paseo", "vibekanban", "gastown", "claudesquad"])
async def test_the_tools_that_run_both_agents_are_added_for_the_agents_named(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey, name: str) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    row = {**ORCA, "name": name, "version": "0.3.1", "level": "none", "connected": []}
    await _beat(c, key, tools=[row], jobs=KINDS, agents=["claude-code", "codex"])
    for spec in ({"tool": name, "image": "x"}, {"tool": name, "approve": FP},
                 {"tool": name, "runtimes": ["qwen-code"]}, {"tool": name.upper()}):
        assert (await _queue(c, me, "tool_connect", spec)).status_code == 400, spec
    r = await _queue(c, me, "tool_connect", {"tool": name, "runtimes": ["codex", "claude-code"]})
    assert r.status_code == 201, r.text
    assert r.json()["spec"] == {"tool": name, "runtimes": ["claude-code", "codex"]}
    r = await _queue(c, me, "tool_disconnect", {"tool": name})
    assert r.status_code == 201 and r.json()["spec"] == {"tool": name}


async def test_symphony_guards_codex_only_and_not_on_windows(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    row = {**ORCA, "name": "symphony", "version": "0.1.0", "level": "none", "connected": []}
    await _beat(c, key, tools=[row], jobs=KINDS, agents=["claude-code", "codex"], platform="linux")
    for runtimes in (["claude-code"], ["codex", "claude-code"]):
        r = await _queue(c, me, "tool_connect", {"tool": "symphony", "runtimes": runtimes})
        assert r.status_code == 400 and "codex" in r.json()["detail"], runtimes
    r = await _queue(c, me, "tool_connect", {"tool": "symphony", "runtimes": ["codex"]})
    assert r.status_code == 201 and r.json()["spec"] == {"tool": "symphony", "runtimes": ["codex"]}
    await _beat(c, key, tools=[row], jobs=KINDS, agents=["codex"], platform="windows")
    r = await _queue(c, me, "tool_connect", {"tool": "symphony", "runtimes": ["codex"]})
    assert r.status_code == 400 and "Windows" in r.json()["detail"]


async def test_a_tool_the_plane_does_not_know_is_still_refused(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    c = client
    me, key = await _developer(c, priv, "ada")
    await _beat(c, key, tools=[{**ORCA, "connected": []}], jobs=KINDS, agents=["claude-code"])
    for spec in ({"tool": "cursor"}, {"tool": "cursor", "runtimes": ["claude-code"]},
                 {"tool": "orca", "runtimes": ["claude-code", "qwen-code"]}):
        assert (await _queue(c, me, "tool_connect", spec)).status_code == 400, spec
