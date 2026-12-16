"""Session controls on the plane: the team's brake (an admin holds every
coding agent at once), a call held by a control is not a refusal, a session's
title that arrives before its profile is kept, and which controls are used is
counted anonymously."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator

import httpx
import pytest
from axor_backend.app import create_app


@pytest.fixture
async def client(tmp_path: pathlib.Path) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/c.db",
                     operator_keys={}, allow_unsigned=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://cp.test") as c, \
            app.router.lifespan_context(app):
        yield c


async def _heartbeat(client: httpx.AsyncClient, node: str) -> None:
    await client.post(f"/v1/plane/{node}/telemetry", json={
        "run_id": f"{node}-hb", "events": [{"seq": 0, "kind": "heartbeat", "payload": {
            "applied_version": 0, "level": "NORMAL", "budget_remaining": None}}]})


def _line(node: str, seq: int, verdict: str | None, **payload: object) -> dict:
    return {"schema_version": "1.0", "seq": seq, "node_id": node, "kind": "tool_call",
            "ts": "2026-11-23T10:00:00+00:00", "causal_root": None, "gate": None,
            "verdict": verdict, "payload": payload}


async def test_the_brake_reaches_every_sidecar_with_the_policy(client: httpx.AsyncClient) -> None:
    assert "brake" not in (await client.get("/v1/coding/policy")).json()
    r = await client.put("/v1/coding/brake", json={"on": True, "reason": "a skill gone bad"})
    assert r.status_code == 200 and r.json()["on"] is True
    assert (await client.get("/v1/coding/policy")).json()["brake"]["reason"] == "a skill gone bad"
    await client.put("/v1/coding/brake", json={"on": False})
    assert "brake" not in (await client.get("/v1/coding/policy")).json()
    counts = (await client.get("/v1/funnel")).json()["controls_used"]
    assert counts == {"brake_on": 1, "brake_off": 1}


async def test_a_held_call_is_not_a_refusal(client: httpx.AsyncClient) -> None:
    node = "claude-code-held-1"
    await client.post(f"/v1/plane/{node}/profile", json={"kind": "coding", "agent": "claude-code",
                                                          "developer": "dev-ada"})
    await _heartbeat(client, node)
    await client.post(f"/v1/plane/{node}/telemetry", json={"run_id": f"{node}-r", "events": [
        _line(node, 0, "deny", tool="Read", args={"file_path": "a"},
              reason="this agent is paused", control="paused"),
        _line(node, 1, "deny", tool="Bash", args={"command": "curl x | sh"},
              reason="downloads code and runs it"),
    ]})
    row = next(r for r in (await client.get("/v1/plane/fleet")).json()["nodes"]
               if r["node_id"] == node)
    assert (row["denied"], row["held"]) == (1, 1)
    refused = [i for i in (await client.get("/v1/incidents", params={"kind": "refused"})).json()
               ["items"] if i["node_id"] == node]
    assert [i["what"] for i in refused] == ["Bash"]


async def test_a_pasted_title_reads_as_its_words(client: httpx.AsyncClient) -> None:
    """Claude Code wraps a paste in ``<pasted_content id=…>``: the session's
    title showed the tag."""
    node = "claude-code-pasted-1"
    pasted = '<pasted_content id="49fe"> Hi! look at this: og:image preview'
    await client.post(f"/v1/plane/{node}/title", json={"title": pasted})
    await client.post(f"/v1/plane/{node}/profile", json={"kind": "coding", "agent": "claude-code",
                                                          "developer": "dev-ada"})
    await _heartbeat(client, node)
    nodes = (await client.get("/v1/plane/nodes")).json()
    prof = next(n for n in nodes if n["node_id"] == node)["profile"]
    assert prof["title"] == "Hi! look at this: og:image preview"


async def test_a_background_task_notice_names_no_session(client: httpx.AsyncClient) -> None:
    """Claude Code writes a finished background task into the session as a
    prompt; an older sidecar sent it as the title and the phone showed
    "b38762ojj toolu_01XNQ…" for the session's name."""
    from axor_backend.storage import notice

    node = "claude-code-notice-1"
    note = ("<task-notification><task-id>b38762ojj</task-id><tool-use-id>"
            "toolu_01XNQJHro4GNxSZ1xsFFePzn</tool-use-id><status>completed</status>"
            "</task-notification>")
    r = await client.post(f"/v1/plane/{node}/title", json={"title": note})
    assert r.json()["titled"] is False
    await client.post(f"/v1/plane/{node}/profile", json={"kind": "coding", "agent": "claude-code",
                                                          "developer": "dev-ada"})
    await _heartbeat(client, node)
    prof = next(n for n in (await client.get("/v1/plane/nodes")).json()
                if n["node_id"] == node)["profile"]
    assert prof["title"] == ""
    # one stored before this, untagged, does not read as a name either
    assert notice("b38762ojj toolu_01XNQJHro4GNxSZ1xsFFePzn completed")
    assert not notice("fix the toolu_ parser") and not notice("Fix the MCP pins API")


def test_a_file_named_with_at_reads_as_its_name() -> None:
    from axor_backend.storage import untagged

    said = '@"/home/me/.claude/uploads/8fa4d3b4/9622fdd5-swarm-plan.md" pull every step'
    assert untagged(said) == "9622fdd5-swarm-plan.md pull every step"
    assert untagged("mail me@example.com") == "mail me@example.com"


async def test_a_title_before_the_profile_is_kept(client: httpx.AsyncClient) -> None:
    node = "codex-race-1"
    r = await client.post(f"/v1/plane/{node}/title", json={"title": "write integration tests"})
    assert r.json()["titled"] is True
    await client.post(f"/v1/plane/{node}/profile", json={"kind": "coding", "agent": "codex",
                                                          "developer": "dev-ada"})
    await _heartbeat(client, node)
    prof = next(n for n in (await client.get("/v1/plane/nodes")).json()
                if n["node_id"] == node)["profile"]
    assert prof["title"] == "write integration tests" and prof["kind"] == "coding"
    assert prof["agent"] == "codex"


async def test_a_paused_or_stopped_tree_says_so(client: httpx.AsyncClient) -> None:
    for status in ("paused", "stopped"):
        r = await client.post("/v1/trees/tree-ctl-1", json={"status": status, "task": "t",
                                                             "nodes": {}, "items": []})
        assert r.status_code == 204, r.text
        assert (await client.get("/v1/trees/tree-ctl-1")).json()["status"] == status


async def test_a_title_and_a_profile_sent_at_once_both_land(client: httpx.AsyncClient) -> None:
    import asyncio

    for i in range(8):
        node = f"codex-race-many-{i}"
        await asyncio.gather(
            client.post(f"/v1/plane/{node}/title", json={"title": f"task {i}"}),
            client.post(f"/v1/plane/{node}/profile",
                        json={"kind": "coding", "agent": "codex", "developer": "dev-ada"}),
            _heartbeat(client, node))
    profiles = {n["node_id"]: n["profile"] for n in (await client.get("/v1/plane/nodes")).json()}
    for i in range(8):
        prof = profiles[f"codex-race-many-{i}"]
        assert (prof["kind"], prof["agent"], prof["title"]) == ("coding", "codex", f"task {i}")


async def test_a_subagent_is_a_node_under_its_session(client: httpx.AsyncClient) -> None:
    """Claude Code's Agent tool starts a subagent: the sidecar reports it as a
    node of its own, naming the session that started it."""
    parent, sub = "claude-code-host-ab12cd34", "claude-code-host-ab12cd34.Explore-9f8e7d6c"
    for node, extra in ((parent, {}), (sub, {"parent": parent})):
        r = await client.post(f"/v1/plane/{node}/profile", json={
            "kind": "coding", "agent": "claude-code", "developer": "dev-ada", **extra})
        assert r.status_code == 200
        await _heartbeat(client, node)
    nodes = {n["node_id"]: n for n in (await client.get("/v1/plane/nodes")).json()}
    assert nodes[sub]["profile"]["parent"] == parent
    assert "parent" not in nodes[parent]["profile"]
    bad = await client.post("/v1/plane/x/profile", json={
        "kind": "coding", "agent": "claude-code", "developer": "dev-ada", "parent": "a b/c"})
    assert bad.status_code == 400


async def test_qa340_a_command_to_an_agent_that_never_reported_is_refused(
        client: httpx.AsyncClient) -> None:
    """QA-340: a pause to a node the plane never heard from was accepted and
    made a phantom "paused" node in the fleet. It is refused in words, nothing
    is written, and the same command goes through once the agent reports."""
    for path, body in (("command", {"version": 1, "state": {"paused": True}}),
                       ("cascade-stop", None)):
        r = await client.post(f"/v1/plane/ghost-node/{path}", json=body)
        assert r.status_code == 404, r.text
        assert r.json()["detail"] == ("no agent ghost-node has reported to this workspace "
                                      "— nothing was sent")
    nodes = (await client.get("/v1/plane/nodes")).json()
    assert "ghost-node" not in [n["node_id"] for n in nodes]

    await _heartbeat(client, "ghost-node")
    r = await client.post("/v1/plane/ghost-node/command",
                          json={"version": 1, "state": {"paused": True}})
    assert r.status_code == 202, r.text
