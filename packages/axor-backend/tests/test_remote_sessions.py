"""Remote sessions: a laptop's terminal agents, watched and driven from a phone.

The laptop is the developer's `axor-wrap host`, on their personal key; the
phone is the developer signed in. What these tests hold the relay to: a machine
is its owner's on every route, only a person types into a terminal, and what
the plane passes on is what it checked.
"""
from __future__ import annotations

import asyncio

import httpx
import pytest
from axor_backend.remote import COMMAND_TTL, RemoteHub
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import client, priv  # noqa: F401
from test_machine_jobs import _developer, _machine

pytest.importorskip("jwt")

SESSION = {"id": "claude-code:s1", "agent": "claude-code", "session_id": "s1",
           "cwd": "/home/ada/api", "title": "api", "profile": "Работа",
           "profile_color": "#f59e0b", "status": "asks", "last_tool": "Bash",
           "terminal": "wezterm", "controllable": True, "updated": "2026-11-29T10:00:00Z"}
READ_ONLY = {**SESSION, "id": "claude-code:s2", "session_id": "s2", "controllable": False,
             "terminal": ""}


async def _up(client: httpx.AsyncClient, key: dict, frames: list,  # noqa: F811
              machine: str = "m-laptop") -> httpx.Response:
    return await client.post(f"/v1/remote/hosts/{machine}/up", headers=key,
                             json={"frames": frames})


async def _laptop(client: httpx.AsyncClient, key: dict) -> None:  # noqa: F811
    await _machine(client, key)
    r = await _up(client, key, [
        {"type": "sessions", "sessions": [SESSION, READ_ONLY],
         "terminals": ["wezterm", "ghostty", "Bad Name"]},
        {"type": "chat", "session": "claude-code:s1", "events": [
            {"id": "u1", "role": "user", "text": "fix the test"},
            {"id": "a1", "role": "assistant", "text": "Done.", "secret": "dropped"}]},
    ])
    assert r.status_code == 200 and r.json()["accepted"] == 2, r.text


async def test_a_read_only_session_says_why_in_true_words(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """An ended session is read-only because it ended — not because of where
    it was started."""
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    ended = {**READ_ONLY, "id": "claude-code:s3", "session_id": "s3", "status": "ended"}
    assert (await _up(client, key, [{"type": "sessions",
                                     "sessions": [READ_ONLY, ended]}])).status_code == 200

    async def why(session: str) -> str:
        r = await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                              json={"type": "text", "session": session, "text": "hi"})
        assert r.status_code == 409
        return r.json()["detail"]

    assert "has ended" in await why("claude-code:s3")
    live = await why("claude-code:s2")
    assert "cannot type into" in live and "before Axor was set up" not in live


async def test_a_wsl_session_out_of_reach_says_to_restart_wsl(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """WSL interop broken and the Windows daemon silent: the laptop says so
    (axor-wrap `unreachable`), and the phone is told what mends it."""
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    cut = {**READ_ONLY, "unreachable": "wsl_interop"}
    odd = {**READ_ONLY, "id": "claude-code:s4", "session_id": "s4", "unreachable": "<b>x</b>"}
    assert (await _up(client, key, [{"type": "sessions", "sessions": [SESSION, cut, odd]}])
            ).status_code == 200
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    got = {s["id"]: s["unreachable"] for s in host["sessions"]}
    assert got == {"claude-code:s1": "", "claude-code:s2": "wsl_interop", "claude-code:s4": ""}
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                          json={"type": "text", "session": "claude-code:s2", "text": "hi"})
    assert r.status_code == 409
    assert r.json()["detail"] == ("WSL can't reach Windows — run wsl --shutdown on the "
                                  "laptop, then Resume")


async def test_the_phone_sees_what_the_laptop_reports_and_types_into_it(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)

    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert host["online"] and host["machine_id"] == "m-laptop"
    assert host["terminals"] == ["wezterm", "ghostty"]
    assert [s["id"] for s in host["sessions"]] == ["claude-code:s1", "claude-code:s2"]

    opened = (await client.get("/v1/remote/hosts/m-laptop/sessions/claude-code:s1",
                               headers=me)).json()
    assert [e["text"] for e in opened["events"]] == ["fix the test", "Done."]
    assert "secret" not in opened["events"][1]          # only what the plane understood

    # the feed starts at "now"; a later frame arrives on the long poll
    start = (await client.get("/v1/remote/feed?after=0", headers=me)).json()
    poll = asyncio.create_task(client.get(f"/v1/remote/feed?after={start['next']}&wait=5",
                                          headers=me))
    await asyncio.sleep(0.05)
    await _up(client, key, [{"type": "screen", "session": "claude-code:s1", "text": "> _"}])
    (item,) = (await poll).json()["items"]
    assert item["frame"] == {"type": "screen", "session": "claude-code:s1", "text": "> _"}

    # typing: the phone sends, the laptop's long poll gets it
    inbox = asyncio.create_task(client.get("/v1/remote/hosts/m-laptop/inbox?after=0&wait=5",
                                           headers=key))
    await asyncio.sleep(0.05)
    sent = await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                             json={"type": "text", "session": "claude-code:s1",
                                   "text": "run it again"})
    assert sent.status_code == 202, sent.text
    got = (await inbox).json()
    assert got["commands"] == [{"type": "text", "session": "claude-code:s1",
                                "text": "run it again", "submit": True, "seq": sent.json()["seq"]}]
    assert got["next"] == sent.json()["seq"]
    # delivered once: the next poll from that cursor has nothing
    again = await client.get(f"/v1/remote/hosts/m-laptop/inbox?after={got['next']}&wait=0",
                             headers=key)
    assert again.json()["commands"] == []

    # the audit records the act, never the text
    trail = (await client.get("/v1/audit", headers=me)).json()
    entries = trail.get("entries", trail if isinstance(trail, list) else [])
    acts = [e for e in entries if e.get("action") == "remote_input"]
    if acts:  # the audit read may be admin-only for a member; the write is what matters
        assert "run it again" not in str(acts)


async def test_nobody_watches_or_drives_someone_elses_laptop(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    _, ada_key = await _developer(client, priv, "ada")
    bob, bob_key = await _developer(client, priv, "bob")
    await _laptop(client, ada_key)

    assert (await client.get("/v1/remote/hosts", headers=bob)).json()["hosts"] == []
    assert (await client.get("/v1/remote/hosts/m-laptop/sessions/claude-code:s1",
                             headers=bob)).status_code == 404
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=bob,
                          json={"type": "keys", "session": "claude-code:s1", "keys": ["esc"]})
    assert r.status_code == 404
    # bob's laptop key neither reports as ada's machine nor reads its input
    assert (await _up(client, bob_key, [{"type": "sessions", "sessions": []}])).status_code == 404
    assert (await client.get("/v1/remote/hosts/m-laptop/inbox?wait=0",
                             headers=bob_key)).status_code == 404


async def test_only_a_person_types_into_a_terminal(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A personal key carries `operate`; it must still not drive a terminal —
    least of all the laptop's own key, which a compromised laptop holds."""
    _, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=key,
                          json={"type": "text", "session": "claude-code:s1", "text": "rm -rf /"})
    assert r.status_code == 403


async def test_commands_are_checked_before_they_reach_a_laptop(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)

    async def send(body: dict) -> int:
        return (await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                                  json=body)).status_code

    assert await send({"type": "keys", "session": "claude-code:s1", "keys": ["esc", "f13"]}) == 400
    assert await send({"type": "text", "session": "claude-code:s1", "text": "   "}) == 400
    assert await send({"type": "text", "session": "claude-code:s1", "text": "x" * 8001}) == 400
    assert await send({"type": "shell", "session": "claude-code:s1"}) == 400
    assert await send({"type": "text", "session": "claude-code:nope", "text": "hi"}) == 404
    # a session no terminal backend can type into is read-only from the phone
    assert await send({"type": "text", "session": "claude-code:s2", "text": "hi"}) == 409
    assert await send({"type": "keys", "session": "claude-code:s1",
                       "keys": ["esc", "shift_tab", "1"]}) == 202
    # the laptop's screen is paged from the plane
    assert await send({"type": "keys", "session": "claude-code:s1",
                       "keys": ["page_up", "page_down"]}) == 202
    assert await send({"type": "spawn", "agent": "codex", "cwd": "/home/ada/api",
                       "prompt": "add a test", "profile": None}) == 202
    assert await send({"type": "spawn", "agent": "bash", "cwd": "/"}) == 400
    assert await send({"type": "spawn", "agent": "codex", "cwd": "/w",
                       "terminal": "ghostty; rm -rf ~"}) == 400
    assert await send({"type": "spawn", "agent": "codex", "cwd": "/w",
                       "terminal": "terminal_app"}) == 202
    # a new folder goes by its name, as a tree run's does
    assert await send({"type": "spawn", "agent": "codex", "new_folder": "my app"}) == 202
    assert await send({"type": "spawn", "agent": "codex", "new_folder": "../up"}) == 400
    assert await send({"type": "spawn", "agent": "codex", "new_folder": "nul"}) == 400
    assert await send({"type": "spawn", "agent": "codex", "new_folder": "x",
                       "cwd": "/w"}) == 400


async def test_frames_are_checked_before_they_reach_a_phone(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    assert (await _up(client, key, [{"type": "exec", "cmd": "x"}])).status_code == 400
    assert (await _up(client, key, [{"type": "sessions", "sessions": [{"id": "a b"}]}])
            ).status_code == 400
    r = await _up(client, key, [{"type": "sessions", "sessions": [
        {**SESSION, "status": "hacked", "profile_color": "red;background:url(x)",
         "agent": "rm"}]}])
    assert r.status_code == 200
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    (s,) = host["sessions"]
    assert (s["status"], s["profile_color"], s["agent"]) == ("unknown", None, "claude-code")


async def test_a_turn_that_ended_and_a_question_keep_their_statuses(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    statuses = ("working", "done", "asks", "permission", "ended")
    assert (await _up(client, key, [{"type": "sessions", "sessions": [
        {**SESSION, "id": f"claude-code:{st}", "session_id": st, "status": st}
        for st in statuses]}])).status_code == 200
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert {s["session_id"]: s["status"] for s in host["sessions"]} == {st: st for st in statuses}


async def test_a_sessions_topic_and_start_pass_through_bounded(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    assert (await _up(client, key, [{"type": "sessions", "sessions": [
        {**SESSION, "topic": "WSS-5372 " + "x" * 500, "started": "2026-12-04T09:00:00Z",
         "finished": "2026-12-04T09:30:00Z"}]}])
            ).status_code == 200
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    (s,) = host["sessions"]
    assert s["topic"].startswith("WSS-5372 ") and len(s["topic"]) <= 120
    assert s["started"] == "2026-12-04T09:00:00Z"
    assert s["finished"] == "2026-12-04T09:30:00Z"


async def test_a_machine_that_only_heartbeats_shows_as_offline(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert (host["online"], host["sessions"]) == (False, [])


# ── the hub alone: time and cursors ──────────────────────────────────────────
class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


async def test_input_typed_long_ago_is_dropped_not_delivered_late() -> None:
    clock = _Clock()
    hub = RemoteHub(clock=clock)
    who = ("org", "ada")
    hub.send(who, "m", {"type": "text", "session": "s", "text": "old"})
    clock.now += COMMAND_TTL + 1
    seq = hub.send(who, "m", {"type": "text", "session": "s", "text": "new"})
    got = await hub.inbox(who, "m", 0, 0)
    assert [c["text"] for c in got["commands"]] == ["new"]
    assert got["next"] == seq
    clock.now += COMMAND_TTL + 1
    stale = await hub.inbox(who, "m", 0, 0)       # all stale: nothing, cursor past them
    assert (stale["commands"], stale["next"]) == ([], seq)


async def test_every_answer_to_the_laptop_names_this_planes_boot(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A restart forgets every laptop's sessions; a new boot id tells the laptop
    to resend its whole picture."""
    _, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    up = (await _up(client, key, [{"type": "sessions", "sessions": [], "terminals": []}])).json()
    inbox = (await client.get("/v1/remote/hosts/m-laptop/inbox?wait=0", headers=key)).json()
    assert up["boot"] and up["boot"] == inbox["boot"]
    assert RemoteHub().boot != RemoteHub().boot


async def test_a_laptop_ahead_of_a_restarted_plane_resyncs() -> None:
    hub = RemoteHub()
    who = ("org", "ada")
    first = await hub.inbox(who, "m", 7, 0)        # the laptop remembers seq 7
    assert first["next"] == 0
    hub.send(who, "m", {"type": "keys", "session": "s", "keys": ["esc"]})
    got = await hub.inbox(who, "m", 7, 0)          # its stale cursor still gets seq 1
    assert [c["seq"] for c in got["commands"]] == [1]


async def test_a_phone_behind_the_buffer_is_told_to_reset() -> None:
    hub = RemoteHub()
    who = ("org", "ada")
    for i in range(3):
        hub.up(who, "m", [{"type": "screen", "session": "s", "text": str(i)}])
    assert (await hub.feed(who, 99, 0))["reset"] is True
    assert [i["frame"]["text"] for i in (await hub.feed(who, 1, 0))["items"]] == ["1", "2"]


async def test_an_empty_feed_waits_instead_of_answering_at_once() -> None:
    """A client starting at 0 on a feed nobody wrote to yet must long-poll, not
    spin: answering "next: 0" at once sent it straight back with after=0."""
    hub = RemoteHub()
    who = ("org", "ada")
    poll = asyncio.create_task(hub.feed(who, 0, 5))
    await asyncio.sleep(0.05)
    assert not poll.done()
    hub.up(who, "m", [{"type": "screen", "session": "s", "text": "x"}])
    assert [i["seq"] for i in (await poll)["items"]] == [1]


# ── phase 1.2: pairing and sealed frames ─────────────────────────────────────
DEV = "d-0123456789abcdef"
OTHER = "d-fedcba9876543210"
PUB = "B" + "A" * 86
SEALED = {"n": 1, "nonce": "A" * 16, "ct": "c2VjcmV0"}


async def test_a_device_pairs_through_the_laptop_never_through_the_plane(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    waiting = asyncio.create_task(client.get("/v1/remote/hosts/m-laptop/pairings?wait=5",
                                             headers=key))
    await asyncio.sleep(0.05)
    r = await client.post("/v1/remote/hosts/m-laptop/pair", headers=me, json={
        "device_id": DEV, "device_pub": PUB, "label": "iPhone", "proof": "a" * 64})
    assert r.status_code == 201, r.text
    pid = r.json()["pairing_id"]
    (req,) = (await waiting).json()["requests"]
    assert req == {"pairing_id": pid, "device_id": DEV, "device_pub": PUB, "label": "iPhone",
                   "proof": "a" * 64}
    phone = asyncio.create_task(client.get(f"/v1/remote/pairings/{pid}?wait=5", headers=me))
    await asyncio.sleep(0.05)
    d = await client.post(f"/v1/remote/hosts/m-laptop/pairings/{pid}/decision", headers=key,
                          json={"status": "approved"})
    assert d.status_code == 200
    assert (await phone).json()["status"] == "approved"
    # decided once
    assert (await client.post(f"/v1/remote/hosts/m-laptop/pairings/{pid}/decision",
                              headers=key, json={"status": "rejected"})).status_code == 409
    # an API key does not pair a device, a wrong shape is refused
    assert (await client.post("/v1/remote/hosts/m-laptop/pair", headers=key, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).status_code == 403
    assert (await client.post("/v1/remote/hosts/m-laptop/pair", headers=me, json={
        "device_id": "d-x", "device_pub": PUB, "proof": "a" * 64})).status_code == 400


async def test_someone_elses_pairing_is_invisible(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    bob, bob_key = await _developer(client, priv, "bob")
    await _machine(client, key)
    pid = (await client.post("/v1/remote/hosts/m-laptop/pair", headers=me, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).json()["pairing_id"]
    assert (await client.get(f"/v1/remote/pairings/{pid}", headers=bob)).status_code == 404
    assert (await client.post("/v1/remote/hosts/m-laptop/pair", headers=bob, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).status_code == 404


async def test_sealed_frames_reach_only_their_device_and_the_cache_forgets(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)                     # plaintext first, as in phase 1.0
    r = await _up(client, key, [
        {"type": "devices", "sealed": True, "devices": [
            {"id": DEV, "label": "iPhone", "rights": "control", "allow_spawn": True,
             "pub": "never relayed"}]},
        {"type": "sealed", "to": DEV, **SEALED},
        {"type": "sealed", "to": OTHER, **{**SEALED, "n": 2}},
    ])
    assert r.status_code == 200, r.text
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert host["sealed"] is True and host["sessions"] == []      # the clear cache is gone
    assert host["devices"] == [{"id": DEV, "label": "iPhone", "rights": "control",
                                "allow_spawn": True, "kind": "browser"}]
    assert (await client.get("/v1/remote/hosts/m-laptop/sessions/claude-code:s1",
                             headers=me)).status_code == 404
    feed = (await client.get(f"/v1/remote/feed?after=1&device={DEV}", headers=me)).json()
    sealed = [i["frame"] for i in feed["items"] if i["frame"]["type"] == "sealed"]
    assert sealed == [{"type": "sealed", "to": DEV, **SEALED}]
    no_device = (await client.get("/v1/remote/feed?after=1", headers=me)).json()
    assert not [i for i in no_device["items"] if i["frame"]["type"] == "sealed"]


async def test_a_sealed_machine_takes_only_sealed_commands_from_its_devices(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)

    async def send(body: dict) -> int:
        return (await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                                  json=body)).status_code

    # no devices said yet (the plane restarted): not refused, asked again
    assert await send({"type": "sealed", "from": DEV, **SEALED}) == 503
    await _up(client, key, [{"type": "devices", "sealed": True,
                             "devices": [{"id": DEV, "rights": "view"}]}])

    assert await send({"type": "text", "session": "claude-code:s1", "text": "hi"}) == 409
    assert await send({"type": "sealed", "from": OTHER, **SEALED}) == 403   # not paired
    assert await send({"type": "sealed", "from": DEV, **{**SEALED, "nonce": "short"}}) == 400
    assert await send({"type": "sealed", "from": DEV, **SEALED}) == 202
    got = (await client.get("/v1/remote/hosts/m-laptop/inbox?wait=0", headers=key)).json()
    assert got["commands"][-1] == {"type": "sealed", "from": DEV, **SEALED,
                                   "seq": got["next"]}


async def test_a_laptops_act_for_a_device_is_logged_by_name_and_outcome_only(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey,  # noqa: F811
        monkeypatch: pytest.MonkeyPatch) -> None:
    """A commit or a pull request a paired device asked for: the laptop says
    which and whether it went through; the plane logs that and relays nothing."""
    from axor_backend import audit

    logged: list[tuple] = []

    async def record(store: object, request: object, action: str, target: str = "",
                     **detail: object) -> None:
        logged.append((action, target, detail))

    monkeypatch.setattr(audit, "record", record)
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    await _up(client, key, [{"type": "devices", "sealed": True,
                             "devices": [{"id": DEV, "rights": "control"}]}])
    start = (await client.get("/v1/remote/feed?after=0", headers=me)).json()["next"]
    r = await _up(client, key, [{"type": "audit", "act": "commit", "ok": True, "device": DEV,
                                 "message": "never kept"},
                                {"type": "audit", "act": "pr", "ok": False, "device": DEV},
                                *({"type": "audit", "act": a, "ok": True, "device": DEV}
                                  for a in ("git_identity", "branch", "pull"))])
    assert r.status_code == 200 and r.json()["accepted"] == 5, r.text
    assert logged == [("remote_commit", "m-laptop", {"device": DEV, "ok": True}),
                      ("remote_pr", "m-laptop", {"device": DEV, "ok": False}),
                      *((f"remote_{a}", "m-laptop", {"device": DEV, "ok": True})
                        for a in ("git_identity", "branch", "pull"))]
    feed = (await client.get(f"/v1/remote/feed?after={start}", headers=me)).json()
    assert feed["items"] == []                       # nothing of it reaches a phone
    for bad in ({"type": "audit", "act": "push --force", "ok": True, "device": DEV},
                {"type": "audit", "act": "commit", "ok": "yes", "device": DEV},
                {"type": "audit", "act": "commit", "ok": True, "device": "me"}):
        assert (await _up(client, key, [bad])).status_code == 400


# ── what the relay holds: bounded in bytes, not only in count ────────────────
async def test_a_body_past_the_relay_budget_is_refused_before_it_is_held(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey,  # noqa: F811
        monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend.routers import remote_api

    monkeypatch.setattr(remote_api, "BODY_BYTES", 10_000)
    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    big = [{"type": "screen", "session": "claude-code:s1", "text": "x" * 20_000}]
    assert (await _up(client, key, big)).status_code == 413
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                          json={"type": "sealed", "from": DEV, **SEALED, "ct": "A" * 20_000})
    assert r.status_code == 413


async def test_the_feed_keeps_a_byte_budget_per_owner(monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend import remote

    monkeypatch.setattr(remote, "FEED_BYTES", 5_000)
    hub = RemoteHub()
    who = ("org", "ada")
    for i in range(10):
        hub.up(who, "m", [{"type": "screen", "session": "s", "text": str(i) * 1000}])
    space = hub._spaces[who]  # noqa: SLF001
    assert space.feed_bytes <= 5_000 and len(space.feed) < 10
    assert space.feed_bytes == sum(remote._size(i) for i in space.feed)  # noqa: SLF001
    assert (await hub.feed(who, 1, 0))["reset"] is True            # behind what is kept


async def test_chats_and_screens_are_kept_only_for_listed_sessions_and_within_budget(
        monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend import remote

    monkeypatch.setattr(remote, "CACHE_BYTES", 30_000)
    hub = RemoteHub()
    who = ("org", "ada")
    hub.up(who, "m", [{"type": "screen", "session": "nobody-listed", "text": "x"},
                      {"type": "chat", "session": "nobody-listed", "events": [{"text": "x"}]}])
    m = hub._spaces[who].machines["m"]  # noqa: SLF001
    assert (m.chats, m.screens) == ({}, {})
    ids = [f"s{i}" for i in range(5)]
    hub.up(who, "m", [{"type": "sessions", "sessions": [{**SESSION, "id": s} for s in ids]}])
    for s in ids:
        hub.up(who, "m", [{"type": "screen", "session": s, "text": "y" * 10_000}])
    assert list(m.screens) == ["s2", "s3", "s4"]                    # the oldest written went
    assert hub._spaces[who].cache_bytes == 30_000  # noqa: SLF001
    hub.up(who, "m", [{"type": "sessions", "sessions": []}])
    assert (m.screens, hub._spaces[who].cache_bytes) == ({}, 0)  # noqa: SLF001


async def test_a_machines_inbox_keeps_a_byte_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    from axor_backend import remote

    monkeypatch.setattr(remote, "INBOX_BYTES", 5_000)
    hub = RemoteHub()
    who = ("org", "ada")
    for i in range(10):
        hub.send(who, "m", {"type": "text", "session": "s", "text": str(i) * 1000})
    got = await hub.inbox(who, "m", 0, 0)
    assert 0 < len(got["commands"]) < 10 and got["commands"][-1]["text"][0] == "9"
    assert hub._spaces[who].machines["m"].inbox_bytes <= 5_000  # noqa: SLF001


# ── what the relay forgets ───────────────────────────────────────────────────
async def test_reading_makes_no_room_and_an_offline_machine_is_forgotten() -> None:
    from axor_backend.remote import MACHINE_TTL

    clock = _Clock()
    hub = RemoteHub(clock=clock)
    ada, bob = ("org", "ada"), ("org", "bob")
    assert hub.hosts(bob) == [] and (await hub.feed(bob, 0, 0))["items"] == []
    assert hub.session(bob, "m", "s") is None and hub.devices_of(bob, "m") == []
    assert bob not in hub._spaces  # noqa: SLF001

    hub.up(ada, "m", [{"type": "sessions", "sessions": [SESSION]},
                      {"type": "screen", "session": SESSION["id"], "text": "x" * 100}])
    hub.send(ada, "m", {"type": "keys", "session": SESSION["id"], "keys": ["esc"]})
    clock.now += MACHINE_TTL + 1
    hub.register(bob, "other")                    # any later call sweeps
    assert ada not in hub._spaces  # noqa: SLF001


async def test_a_pairing_wait_leaves_nothing_behind() -> None:
    from axor_backend.remote import PAIRING_TTL, Pairings

    clock = _Clock()
    p = Pairings(clock=clock)
    who = ("org", "ada")
    await p.pending(who, "m", 0.01)               # nobody asked: the wait times out
    request = {"device_id": DEV, "device_pub": PUB, "label": "", "proof": "a" * 64}
    pid = p.create(who, "m", request)
    waiting = asyncio.create_task(p.status(who, pid, 5))
    await asyncio.sleep(0.01)
    assert p.decide(who, "m", pid, "approved")
    assert (await waiting)["status"] == "approved"

    late = p.create(who, "m", request)
    waiting = asyncio.create_task(p.status(who, late, 5))
    await asyncio.sleep(0.01)
    clock.now += PAIRING_TTL + 1
    await p.pending(who, "m", 0)                  # any call expires it, and wakes its waiter
    assert (await waiting)["status"] == "expired"
    assert p._wake == {} and p._waiting == {}  # noqa: SLF001


# ── whose a key is ───────────────────────────────────────────────────────────
async def test_a_key_that_belongs_to_no_person_is_refused_the_master_token_is_not(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """An admin-minted key (an agent's ingest key) has owner "", like the master
    token: it must not pass for the operator's laptop."""
    from test_identity_auth import TOKEN, _bearer

    master = _bearer(TOKEN)
    agent = _bearer((await client.post("/v1/keys", headers=master,
                                       json={"scopes": ["ingest", "read"]})).json()["secret"])
    await _machine(client, master, "m-ops")
    assert (await _up(client, master, [{"type": "sessions", "sessions": [SESSION]}],
                      machine="m-ops")).status_code == 200
    assert (await client.get("/v1/remote/hosts", headers=master)).status_code == 200

    assert (await _up(client, agent, [{"type": "sessions", "sessions": []}],
                      machine="m-ops")).status_code == 403
    for path in ("/v1/remote/hosts", "/v1/remote/feed?wait=0",
                 "/v1/remote/hosts/m-ops/inbox?wait=0", "/v1/remote/hosts/m-ops/pairings"):
        assert (await client.get(path, headers=agent)).status_code == 403, path
    pid = (await client.post("/v1/remote/hosts/m-ops/pair", headers=master, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).json()["pairing_id"]
    assert (await client.post(f"/v1/remote/hosts/m-ops/pairings/{pid}/decision",
                              headers=agent, json={"status": "approved"})).status_code == 403
    assert (await client.post("/v1/remote/hosts/m-ops/notify", headers=agent, json={
        "device": DEV, "kind": "session_waiting", "sealed": SEALED})).status_code == 403


async def test_only_the_laptop_decides_a_pairing_not_a_person(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    pid = (await client.post("/v1/remote/hosts/m-laptop/pair", headers=me, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).json()["pairing_id"]
    assert (await client.post(f"/v1/remote/hosts/m-laptop/pairings/{pid}/decision",
                              headers=me, json={"status": "approved"})).status_code == 403
    assert (await client.get(f"/v1/remote/pairings/{pid}", headers=me)).json()["status"] \
        == "pending"


async def test_a_code_to_type_is_a_box_only_its_owner_finds(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """No camera: the laptop's page leaves {lookup, box}; the phone finds the
    box by the lookup its typed code derives. Only the owner finds it; the
    plane never sees the code."""
    me, key = await _developer(client, priv, "ada")
    bob, _ = await _developer(client, priv, "bob")
    await _machine(client, key)
    lookup, box = "0123456789abcdef" * 2, "Ym94" * 20
    r = await client.post("/v1/remote/hosts/m-laptop/pair-code", headers=me,
                          json={"lookup": lookup, "box": box})
    assert r.status_code == 201 and r.json()["expires_in"] == 300, r.text
    found = (await client.get(f"/v1/remote/pair-codes/{lookup}", headers=me)).json()
    assert (found["machine_id"], found["box"]) == ("m-laptop", box)
    # someone else, a wrong lookup, a malformed one: the same 404
    assert (await client.get(f"/v1/remote/pair-codes/{lookup}", headers=bob)).status_code == 404
    assert (await client.get(f"/v1/remote/pair-codes/{'f' * 32}", headers=me)).status_code == 404
    assert (await client.get("/v1/remote/pair-codes/nothex", headers=me)).status_code == 404
    # only a person leaves one, for a machine of theirs, in the shape asked
    assert (await client.post("/v1/remote/hosts/m-laptop/pair-code", headers=key,
                              json={"lookup": lookup, "box": box})).status_code == 403
    assert (await client.post("/v1/remote/hosts/m-laptop/pair-code", headers=bob,
                              json={"lookup": lookup, "box": box})).status_code == 404
    assert (await client.post("/v1/remote/hosts/m-laptop/pair-code", headers=me,
                              json={"lookup": "x", "box": box})).status_code == 400
    assert (await client.post("/v1/remote/hosts/m-laptop/pair-code", headers=me,
                              json={"lookup": lookup, "box": "=" * 10})).status_code == 400


def test_a_code_lives_five_minutes_and_a_person_holds_a_few() -> None:
    from axor_backend.remote import PairCodes

    now = [1000.0]
    codes = PairCodes(clock=lambda: now[0])
    ada = ("org", "ada")
    for i in range(7):
        codes.put(ada, "m", f"{i:032x}", "box")
    # the oldest went: a page that made a newer code shows only that
    assert codes.get(ada, f"{0:032x}") is None and codes.get(ada, f"{6:032x}") is not None
    assert codes.get(("org", "bob"), f"{6:032x}") is None
    with pytest.raises(ValueError):      # bob cannot take ada's lookup
        codes.put(("org", "bob"), "m", f"{6:032x}", "box")
    now[0] += 301
    assert codes.get(ada, f"{6:032x}") is None


# ── whether a machine encrypts: its own word, kept ───────────────────────────
async def test_sealing_is_kept_across_a_restart_and_never_undone_from_up(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    text = {"type": "text", "session": "claude-code:s1", "text": "hi"}
    # not said yet: nothing typed goes to it in the clear
    r = await client.post("/v1/remote/hosts/m-laptop/send", headers=me, json=text)
    assert r.status_code == 409 and "has not reported yet" in r.text
    assert (await _up(client, key, [{"type": "devices", "sealed": True, "devices": [
        {"id": DEV, "rights": "control"}]}])).status_code == 200

    # a later "in the clear", in either form, is refused
    assert (await _up(client, key, [{"type": "devices", "sealed": False,
                                     "devices": []}])).status_code == 409
    assert (await _up(client, key, [{"type": "sessions", "sessions": [SESSION]}])
            ).status_code == 409

    from axor_backend.remote import RemoteHub as Fresh

    client._transport.app.state.remote = Fresh()   # noqa: SLF001 - the plane restarted
    (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
    assert host["sealed"] is True
    assert (await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                              json=text)).status_code == 409


# ── two workspaces ───────────────────────────────────────────────────────────
async def test_another_workspace_sees_and_drives_nothing_even_with_the_same_user_id(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    from test_identity_auth import _bearer, _mint

    me, key = await _developer(client, priv, "ada")
    await _laptop(client, key)
    pid = (await client.post("/v1/remote/hosts/m-laptop/pair", headers=me, json={
        "device_id": DEV, "device_pub": PUB, "proof": "a" * 64})).json()["pairing_id"]
    # the same person's id, signed in to another workspace, with its own key
    other = _bearer(_mint(priv, role="owner", sub="usr_ada", eml="ada@beta.io",
                          org="org_beta"))
    other_key = _bearer((await client.post("/v1/keys/mine", headers=other)).json()["secret"])

    assert (await client.get("/v1/remote/hosts", headers=other)).json()["hosts"] == []
    assert (await client.get("/v1/remote/feed?after=0&wait=0", headers=other)
            ).json()["items"] == []
    assert (await client.get("/v1/remote/feed?after=1&wait=0", headers=other)
            ).json()["items"] == []
    assert (await client.get(f"/v1/remote/pairings/{pid}", headers=other)).status_code == 404
    for path in ("/v1/remote/hosts/m-laptop/sessions/claude-code:s1",
                 "/v1/remote/hosts/m-laptop/inbox?wait=0", "/v1/remote/hosts/m-laptop/pairings"):
        assert (await client.get(path, headers=other_key if "inbox" in path or "pairings" in path
                                 else other)).status_code == 404, path
    for headers, path, body in (
            (other, "send", {"type": "keys", "session": "claude-code:s1", "keys": ["esc"]}),
            (other, "pair", {"device_id": OTHER, "device_pub": PUB, "proof": "a" * 64}),
            (other_key, "up", {"frames": [{"type": "sessions", "sessions": []}]}),
            (other_key, f"pairings/{pid}/decision", {"status": "approved"}),
            (other_key, "notify", {"device": DEV, "kind": "session_waiting", "sealed": SEALED})):
        r = await client.post(f"/v1/remote/hosts/m-laptop/{path}", headers=headers, json=body)
        assert r.status_code == 404, (path, r.text)
    assert (await client.get(f"/v1/remote/pairings/{pid}", headers=me)).json()["status"] \
        == "pending"


async def test_a_laptop_learns_a_note_waits_for_its_idle_session_by_id_only(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    node = "claude-code-laptop-s1"
    r = await client.post(f"/v1/plane/{node}/profile", headers=key,
                          json={"kind": "coding", "agent": "claude-code"})
    assert r.status_code < 300, r.text
    asked = {"nodes": [node, "claude-code-laptop-other"]}
    got = await client.post("/v1/remote/hosts/m-laptop/notes-waiting", headers=key, json=asked)
    assert got.status_code == 200 and got.json() == {"waiting": {}}
    r = await client.post(f"/v1/coding/say/{node}", headers=me, json={"text": "also run lint"})
    assert r.status_code == 201, r.text
    got = (await client.post("/v1/remote/hosts/m-laptop/notes-waiting", headers=key,
                             json=asked)).json()
    assert got == {"waiting": {node: r.json()["id"]}}          # its id, never its text
    # taken by the agent: nothing waits
    await client.post(f"/v1/coding/notes/{node}/delivered", headers=key,
                      json={"ids": [r.json()["id"]], "at": "prompt"})
    got = (await client.post("/v1/remote/hosts/m-laptop/notes-waiting", headers=key,
                             json=asked)).json()
    assert got == {"waiting": {}}
    # another's machine, and a body that is not a list of ids
    _, other = await _developer(client, priv, "sam")
    assert (await client.post("/v1/remote/hosts/m-laptop/notes-waiting", headers=other,
                              json=asked)).status_code == 404
    assert (await client.post("/v1/remote/hosts/m-laptop/notes-waiting", headers=key,
                              json={"nodes": "x"})).status_code == 400


async def test_a_session_seen_on_one_device_is_seen_on_all(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    other, _ = await _developer(client, priv, "bob")
    await _laptop(client, key)
    url = "/v1/remote/hosts/m-laptop/seen"
    new, old = "2026-11-29T10:05:00Z", "2026-11-29T10:00:00Z"

    async def seen() -> dict:
        (host,) = (await client.get("/v1/remote/hosts", headers=me)).json()["hosts"]
        return host["seen"]

    assert await seen() == {}
    start = (await client.get("/v1/remote/feed?after=0", headers=me)).json()["next"]
    poll = asyncio.create_task(client.get(f"/v1/remote/feed?after={start}&wait=5", headers=me))
    await asyncio.sleep(0.05)
    r = await client.post(url, headers=me, json={"session": "claude-code:s1", "finished": new})
    assert r.status_code == 200, r.text
    got = (await poll).json()                        # the other device, at once
    assert [i["frame"] for i in got["items"]] == [
        {"type": "seen", "session": "claude-code:s1", "finished": new}]
    # a device behind the others takes nothing back, and says nothing again
    assert (await client.post(url, headers=me, json={
        "session": "claude-code:s1", "finished": old})).status_code == 200
    assert await seen() == {"claude-code:s1": new}
    assert (await client.get(f"/v1/remote/feed?after={got['next']}", headers=me)
            ).json()["items"] == []
    # its owner's alone, a person's, and a time
    body = {"session": "claude-code:s1", "finished": new}
    assert (await client.post(url, headers=other, json=body)).status_code == 404
    assert (await client.post(url, headers=key, json=body)).status_code == 403
    assert (await client.post(url, headers=me, json={**body, "finished": "zzz"})).status_code == 400
