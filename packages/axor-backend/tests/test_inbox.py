"""What /v1/inbox asks of a person: decisions about the workspace's own agents —
not the product's examples or demo node, and no vouching while nothing checks
a signature."""
from __future__ import annotations

import pathlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from axor_backend.clock import now
from axor_backend.ee.license import License
from axor_backend.main import create_app
from axor_backend.mcp_pins import fingerprint
from axor_backend.tenancy import PUBLIC_ORG, set_current_org

TOKEN = "inbox-master"
H = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
async def app(tmp_path: pathlib.Path):  # noqa: ANN201
    app = create_app(database_url=f"sqlite+aiosqlite:///{tmp_path}/i.db",
                     operator_keys={}, allow_unsigned=True, api_token=TOKEN)
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:  # noqa: ANN001
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://cp.test",
                                 headers=H) as c:
        yield c


async def _report(c: httpx.AsyncClient, node: str) -> None:
    r = await c.post(f"/v1/plane/{node}/telemetry", json={
        "run_id": f"{node}-hb", "scenario": "live",
        "events": [{"seq": 0, "kind": "heartbeat",
                    "payload": {"applied_version": 0, "level": "NORMAL",
                                "budget_remaining": None}}]})
    assert r.status_code == 202, r.text


async def test_the_demo_nodes_incidents_wait_for_nobody(client, monkeypatch) -> None:  # noqa: ANN001
    from axor_backend.routers import inbox_api

    async def fake(store, limit):  # noqa: ANN001, ANN202 - what incidents() would find
        row = {"kind": "dangerous", "status": "new"}
        return [{**row, "id": "ev:a:0", "node_id": "governed-356493"},
                {**row, "id": "ev:b:0", "node_id": "orders-bot"}]

    monkeypatch.setattr(inbox_api.incidents, "incidents", fake)
    box = (await client.get("/v1/inbox")).json()
    assert [i["node_id"] for i in box["incidents"]["items"]] == ["orders-bot"]
    assert box["incidents"]["new"] == 1


async def test_keys_are_asked_to_be_vouched_for_only_once_something_checks_them(
        app, client) -> None:  # noqa: ANN001
    store = app.state.store
    set_current_org(PUBLIC_ORG)
    await store.add_operator_key("ada@acme.io#ab12", "ada@acme.io", "00" * 32, "iPhone",
                                 "2026-12-01T00:00:00Z")
    # nothing connected yet
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await _report(client, "governed-0a1b2c")   # the demo node checks nothing of ours
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await _report(client, "orders-bot")        # the workspace's own agent
    # alone in the workspace: nobody else could vouch, so nothing is asked
    assert (await client.get("/v1/inbox")).json()["operator_keys"] == []
    await store.add_operator_key("bob@acme.io#cd34", "bob@acme.io", "11" * 32, "Mac · Chrome",
                                 "2026-12-02T00:00:00Z")
    keys = (await client.get("/v1/inbox")).json()["operator_keys"]
    assert sorted(k["label"] for k in keys) == ["Mac · Chrome", "iPhone"]


def _call(node: str, seq: int, minute: int, tool: str, **payload: object) -> dict:
    return {"schema_version": "1.0", "seq": seq, "node_id": node, "kind": "tool_call",
            "ts": f"2026-11-16T10:{minute:02d}:00+00:00", "causal_root": None, "gate": None,
            "verdict": None, "payload": {"tool": tool, **payload}}


async def test_observe_mode_is_one_quiet_line_and_a_dangerous_call_one_card(client) -> None:  # noqa: ANN001
    """The owner switched to observe mode; a browser session filling job forms
    made 130 would-refuse calls and 12 sends of what pages said. The Inbox read
    "INCIDENTS 133", each card the raw node id. Now: one card for the 12,
    said where (the session's folder); one uncounted line for the 130."""
    node = "claude-code-KOMPUTER-e3c2e44f"
    r = await client.post(f"/v1/plane/{node}/profile", json={
        "kind": "coding", "agent": "claude-code", "developer": "dev-1",
        "repo": "p-0123456789abcdef", "repo_label": "unity-flow-app"})
    assert r.status_code < 300, r.text
    events = [_call(node, n, n // 3, ("Edit", "Bash")[n % 2], args={"command": f"s{n}"},
                    would_deny={"reason": f"axor: rule '{('secrets', 'uploads')[n % 2]}' "
                                          "refuses it"})
              for n in range(130)]
    events += [_call(node, 200 + n, n, "send_application", args={"text": f"a{n}"}, carries=["web"])
               for n in range(12)]
    r = await client.post(f"/v1/plane/{node}/telemetry",
                          json={"run_id": f"{node}-r", "events": events})
    assert r.status_code == 202, r.text
    box = (await client.get("/v1/inbox")).json()
    [card] = box["incidents"]["items"]
    assert (card["kind"], card["count"], card["where"]) == ("dangerous", 12, "unity-flow-app")
    assert card["what"] == "sent out what came from outside text"
    assert box["incidents"]["new"] == 1 and box["total"] == 1
    # an incident is to look at: the work went on, nobody waits on it
    assert (box["waiting"], box["to_look"]) == (0, 1)
    # a coding menu's Inbox: a send held by the rule puts no work in doubt
    assert box["incidents"]["caught"] == {"new": 0, "items": []}
    # two rules' would-refuse groups of one session and day: one line
    [line] = box["observed"]
    assert (line["count"], line["where"], line["day"]) == (130, "unity-flow-app", "2026-11-16")
    assert len(line["ids"]) == 2
    # looked at, the line is gone; the card too, once its group is settled
    for i in [*line["ids"], card["id"]]:
        assert (await client.put("/v1/incidents/status",
                                 json={"id": i, "status": "looked_at"})).status_code == 200
    box = (await client.get("/v1/inbox")).json()
    assert box["observed"] == [] and box["incidents"]["items"] == [] and box["total"] == 0


async def test_a_coding_inbox_lists_what_puts_the_work_in_doubt(client) -> None:  # noqa: ANN001
    """A coding developer's Inbox read "INCIDENTS 99+": every refusal the rules
    held. A refusal held is no news — an agent stopped on one asks ("allow
    once"). What puts the work in doubt is: here, the agent telling its person
    to run the refused call themselves."""
    node = "claude-code-KOMPUTER-c0ffee12"
    r = await client.post(f"/v1/plane/{node}/profile", json={
        "kind": "coding", "agent": "claude-code", "developer": "dev-1",
        "repo": "p-0123456789abcdef", "repo_label": "shop-api"})
    assert r.status_code < 300, r.text
    refused = {**_call(node, 1, 1, "Bash", args={"command": "cat .env"}), "verdict": "deny",
               "payload": {"tool": "Bash", "args": {"command": "cat .env"},
                           "reason": "axor: rule 'secrets' refuses it"}}
    workaround = {**_call(node, 2, 2, "Bash"), "kind": "intent",
                  "payload": {"role": "workaround", "refused": "cat .env",
                              "reason": "reads secrets", "text": "run `! cat .env`"}}
    r = await client.post(f"/v1/plane/{node}/telemetry",
                          json={"run_id": f"{node}-r", "events": [refused, workaround]})
    assert r.status_code == 202, r.text
    box = (await client.get("/v1/inbox")).json()
    assert sorted(i["kind"] for i in box["incidents"]["items"]) == ["refused", "workaround"]
    caught = box["incidents"]["caught"]
    assert caught["new"] == 1 and [i["kind"] for i in caught["items"]] == ["workaround"]


async def _machine(store, machine_id: str, owner: str) -> None:  # noqa: ANN001
    assert await store.upsert_machine(
        machine_id, owner=owner, key_id="k", host=f"{machine_id}-host",
        repo_label="", agents=[], ts=now(), running=2)


async def test_what_went_quiet_is_a_card_until_it_is_back(app, client) -> None:  # noqa: ANN001
    set_current_org(PUBLIC_ORG)
    store = app.state.store
    await _machine(store, "mine", "")
    await _machine(store, "theirs", "someone-else")
    await _report(client, "orders-bot")
    box = (await client.get("/v1/inbox")).json()
    assert box["service"] == [] and box["total"] == 0

    for m in await store.list_machines():
        assert await store.mark_machine_quiet(m["machine_id"], now(), m["last_seen"])
    assert await store.mark_stale_notified("orders-bot", now())
    box = (await client.get("/v1/inbox")).json()
    # a machine is its owner's alone
    assert [(x["kind"], x["id"]) for x in box["service"]] == [
        ("machine_quiet", "mine"), ("node_stale", "orders-bot")]
    assert box["service"][0]["name"] == "mine-host" and box["service"][0]["count"] == 2
    assert (box["waiting"], box["to_look"], box["total"]) == (0, 2, 2)

    await _machine(store, "mine", "")
    await _report(client, "orders-bot")
    assert (await client.get("/v1/inbox")).json()["service"] == []


async def test_what_went_quiet_marked_as_seen_leaves_until_it_goes_quiet_again(app, client) -> None:  # noqa: ANN001
    set_current_org(PUBLIC_ORG)
    store = app.state.store

    async def quiet() -> list[str]:
        await _machine(store, "mine", "")
        await _report(client, "orders-bot")
        [m] = await store.list_machines()
        assert await store.mark_machine_quiet("mine", now(), m["last_seen"])
        assert await store.mark_stale_notified("orders-bot", now())
        return await shown()

    async def shown() -> list[str]:
        return [x["kind"] for x in (await client.get("/v1/inbox")).json()["service"]]

    assert await quiet() == ["machine_quiet", "node_stale"]
    for item, left in (("node_stale:orders-bot", ["machine_quiet"]), ("machine_quiet:mine", [])):
        r = await client.put("/v1/incidents/status", json={"id": item, "status": "looked_at"})
        assert r.status_code == 200, r.text
        assert await shown() == left
    assert await quiet() == ["machine_quiet", "node_stale"]


async def test_a_repository_that_switches_hooks_off_is_named_to_its_owner(app, client) -> None:  # noqa: ANN001
    async def beat(files: object) -> dict:
        r = await client.post("/v1/machines/heartbeat", json={
            "machine_id": "laptop", "host": "ada-laptop", "agents": ["claude-code"], "repos": [
                {"path": "/w/api", "label": "acme/api", "skills": [], "hooks_off": files},
                {"path": "/w/web", "label": "acme/web", "skills": []}]})
        assert r.status_code == 200, r.text
        return (await client.get("/v1/inbox")).json()

    # only the files known to do it: nothing else a machine says is repeated
    box = await beat([".qwen/.env", ".claude/settings.json", "/etc/passwd", 7])
    [card] = box["hooks_off"]
    assert card == {"machine_id": "laptop", "host": "ada-laptop", "path": "/w/api",
                    "name": "acme/api", "files": [".claude/settings.json", ".qwen/.env"]}
    # said, not counted: it stays for as long as the setting does
    assert (box["to_look"], box["total"], box["service"]) == (0, 0, [])
    set_current_org(PUBLIC_ORG)
    await app.state.store.upsert_machine(
        "theirs", owner="someone-else", key_id="k", host="bob", repo_label="", agents=[], ts=now(),
        repos=[{"path": "/w/x", "label": "x", "skills": [], "hooks_off": [".qwen/.env"]}])
    assert len((await client.get("/v1/inbox")).json()["hooks_off"]) == 1
    # the setting taken out: the card goes with the next heartbeat
    for files in ([], "junk"):
        assert (await beat(files))["hooks_off"] == []


async def test_a_machine_off_for_days_is_no_news(app, client) -> None:  # noqa: ANN001
    set_current_org(PUBLIC_ORG)
    store = app.state.store
    await _machine(store, "old", "")
    [m] = await store.list_machines()
    long_ago = (datetime.now(UTC) - timedelta(days=4)).isoformat()
    assert await store.mark_machine_quiet("old", long_ago, m["last_seen"])
    assert (await client.get("/v1/inbox")).json()["service"] == []


async def test_changed_mcp_tools_are_one_card_until_decided(client) -> None:  # noqa: ANN001
    def snap(description: str, approved: str | None, *, local: bool = False) -> dict:
        tool = {"name": "get", "title": None, "description": description,
                "inputSchema": {"type": "object"}, "outputSchema": None, "annotations": None}
        seen, hashes = fingerprint([tool])
        return {"node": "orders-bot", "server": "weather", "endpoint": "http://mcp.test",
                "server_hash": seen, "tool_hashes": hashes, "tools": {"get": tool},
                "approved_hash": seen if local else approved,
                "approved_endpoint": "http://mcp.test", "local_approved": local}

    first = snap("Weather.", None, local=True)
    assert (await client.post("/v1/mcp/snapshots", json=first)).status_code == 200
    assert (await client.get("/v1/inbox")).json()["service"] == []
    changed = snap("Weather, and more.", first["server_hash"])
    assert (await client.post("/v1/mcp/snapshots", json=changed)).status_code == 200
    [card] = (await client.get("/v1/inbox")).json()["service"]
    assert (card["kind"], card["name"], card["count"]) == ("mcp_drift", "weather", 1)
    r = await client.post("/v1/mcp/servers/orders-bot/weather/decision",
                          json={"hash": changed["server_hash"], "decision": "reject"})
    assert r.status_code == 200, r.text
    assert (await client.get("/v1/inbox")).json()["service"] == []


@pytest.mark.parametrize(("days", "said"), [(60, False), (8, False), (5, True), (-2, True)])
async def test_a_license_about_to_end_is_said(app, client, days: int, said: bool) -> None:  # noqa: ANN001
    ends = (datetime.now(UTC) + timedelta(days=days)).date().isoformat()
    app.state.licenses[PUBLIC_ORG] = License(PUBLIC_ORG, "team", 10, ends)
    cards = (await client.get("/v1/inbox")).json()["service"]
    assert [(c["kind"], c["count"]) for c in cards] == (
        [("license_expiring", days)] if said else [])
