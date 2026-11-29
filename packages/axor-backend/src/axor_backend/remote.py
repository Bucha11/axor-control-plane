"""The relay between a developer's laptop and their phone (remote sessions).

A laptop's ``axor-wrap host`` posts what its terminal sessions are doing
(sessions, the chat read from each agent's transcript, a pane's screen) and
long-polls for what its owner typed on the phone. The phone long-polls a feed
of the first and posts the second. The plane only carries it.

Phase 1.0 of docs/mobile-app-v0.2.md, and honest about what that means:

* **In memory, per process.** Nothing here is written to disk: a restart drops
  the cache, the laptop resends its snapshot within a second, the phone sees
  ``reset`` and refetches. One backend process is the deployment shape this
  prototype assumes.
* **No end-to-end encryption yet** (phase 1.2): the plane can read what passes.
  So the cache is bounded and short-lived, and an owner sees only their own
  machines — the same owner rule machines_api keeps for jobs.

Everything is keyed by (org, owner): the tenant the request is scoped to and
the person whose machine it is (a personal key's minter, a signed-in user).
"""
from __future__ import annotations

import asyncio
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

FEED_MAX = 2000          # items a phone can catch up on after a dropped poll
INBOX_MAX = 200          # commands waiting for a laptop that is not polling
CHAT_MAX = 500           # events kept per session for a phone opening it
ONLINE_SECONDS = 60
COMMAND_TTL = 120.0     # seconds a command waits for a laptop before it is dropped
MAX_WAIT = 25.0

Owner = tuple[str, str]  # (org, owner)


@dataclass
class _Machine:
    machine_id: str
    host: str = ""
    last_seen: float = 0.0
    sessions: list[dict[str, Any]] = field(default_factory=list)
    terminals: list[str] = field(default_factory=list)
    chats: dict[str, deque[dict[str, Any]]] = field(default_factory=dict)
    screens: dict[str, str] = field(default_factory=dict)
    inbox: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=INBOX_MAX))
    inbox_seq: int = 0
    inbox_wake: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class _Space:
    machines: dict[str, _Machine] = field(default_factory=dict)
    feed: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=FEED_MAX))
    feed_seq: int = 0
    feed_wake: asyncio.Event = field(default_factory=asyncio.Event)


class RemoteHub:
    def __init__(self, clock: Any = time.time) -> None:  # noqa: ANN401 - a callable
        self._spaces: dict[Owner, _Space] = {}
        self._clock = clock

    # ── laptop side ──────────────────────────────────────────────────────────
    def _space(self, who: Owner) -> _Space:
        return self._spaces.setdefault(who, _Space())

    def _machine(self, who: Owner, machine_id: str, host: str = "") -> _Machine:
        space = self._space(who)
        m = space.machines.get(machine_id)
        if m is None:
            m = space.machines[machine_id] = _Machine(machine_id)
        if host:
            m.host = host
        return m

    def register(self, who: Owner, machine_id: str, host: str = "") -> None:
        """Known to its owner (it sent a heartbeat), not necessarily online."""
        self._machine(who, machine_id, host)

    def up(self, who: Owner, machine_id: str, frames: list[dict[str, Any]],
           host: str = "") -> int:
        """Apply the laptop's frames to the cache and pass them to the feed."""
        m = self._machine(who, machine_id, host)
        m.last_seen = self._clock()
        space = self._space(who)
        for frame in frames:
            kind = frame["type"]
            if kind == "sessions":
                m.sessions = frame["sessions"]
                m.terminals = frame.get("terminals") or []
                live = {s["id"] for s in m.sessions}
                for gone in [k for k in m.chats if k not in live]:
                    del m.chats[gone]
                for gone in [k for k in m.screens if k not in live]:
                    del m.screens[gone]
            elif kind == "chat":
                chat = m.chats.get(frame["session"])
                if chat is None or frame.get("reset"):
                    chat = m.chats[frame["session"]] = deque(maxlen=CHAT_MAX)
                chat.extend(frame["events"])
            elif kind == "screen":
                m.screens[frame["session"]] = frame["text"]
            space.feed_seq += 1
            space.feed.append({"seq": space.feed_seq, "machine_id": machine_id,
                               "frame": frame})
        if frames:
            space.feed_wake.set()
            space.feed_wake = asyncio.Event()
        return len(frames)

    async def inbox(self, who: Owner, machine_id: str, after: int,
                    wait: float) -> dict[str, Any]:
        m = self._machine(who, machine_id)
        m.last_seen = self._clock()
        commands = self._pending(m, after)
        if not commands and wait > 0:
            wake = m.inbox_wake
            try:
                await asyncio.wait_for(wake.wait(), timeout=min(wait, MAX_WAIT))
            except TimeoutError:
                pass
            m.last_seen = self._clock()
            commands = self._pending(m, after)
        # Nothing to give: the cursor moves to the newest seq, past commands
        # dropped as stale — and back to it when the laptop's cursor is AHEAD
        # (the plane restarted and counts from zero again), so it resyncs
        # instead of skipping what comes next.
        return {"commands": commands,
                "next": commands[-1]["seq"] if commands else m.inbox_seq}

    def _pending(self, m: _Machine, after: int) -> list[dict[str, Any]]:
        # A command older than COMMAND_TTL is dropped, not delivered late: text
        # typed on the phone an hour ago must not land in a terminal now.
        if after > m.inbox_seq:
            after = 0
        fresh_after = self._clock() - COMMAND_TTL
        return [{k: v for k, v in c.items() if k != "at"} for c in m.inbox
                if c["seq"] > after and c["at"] >= fresh_after]

    # ── phone side ───────────────────────────────────────────────────────────
    def online(self, m: _Machine) -> bool:
        return self._clock() - m.last_seen <= ONLINE_SECONDS

    def hosts(self, who: Owner) -> list[dict[str, Any]]:
        out = []
        for m in self._space(who).machines.values():
            out.append({"machine_id": m.machine_id, "host": m.host,
                        "online": self.online(m),
                        "last_seen": _iso(m.last_seen) if m.last_seen else None,
                        "sessions": m.sessions, "terminals": m.terminals})
        return sorted(out, key=lambda h: (not h["online"], h["host"], h["machine_id"]))

    def session(self, who: Owner, machine_id: str, session_id: str) -> dict[str, Any] | None:
        m = self._space(who).machines.get(machine_id)
        if m is None:
            return None
        found = next((s for s in m.sessions if s["id"] == session_id), None)
        if found is None:
            return None
        return {"session": found, "events": list(m.chats.get(session_id, ())),
                "screen": m.screens.get(session_id)}

    async def feed(self, who: Owner, after: int, wait: float) -> dict[str, Any]:
        space = self._space(who)
        if after <= 0 and space.feed_seq > 0:
            # a fresh client starts at "now": history comes from session()
            return {"items": [], "next": space.feed_seq}
        after = max(after, 0)   # an empty feed: wait for its first item instead
        if after > space.feed_seq or (space.feed and after < space.feed[0]["seq"] - 1):
            return {"items": [], "next": space.feed_seq, "reset": True}
        if after == space.feed_seq and wait > 0:
            wake = space.feed_wake
            try:
                await asyncio.wait_for(wake.wait(), timeout=min(wait, MAX_WAIT))
            except TimeoutError:
                pass
        items = [i for i in space.feed if i["seq"] > after]
        return {"items": items, "next": items[-1]["seq"] if items else after}

    def send(self, who: Owner, machine_id: str, command: dict[str, Any]) -> int:
        m = self._machine(who, machine_id)
        m.inbox_seq += 1
        m.inbox.append({**command, "seq": m.inbox_seq, "at": self._clock()})
        m.inbox_wake.set()
        m.inbox_wake = asyncio.Event()
        return m.inbox_seq

    def session_of(self, who: Owner, machine_id: str, session_id: str) -> dict[str, Any] | None:
        m = self._space(who).machines.get(machine_id)
        if m is None:
            return None
        return next((s for s in m.sessions if s["id"] == session_id), None)


def _iso(ts: float) -> str:
    from datetime import UTC, datetime

    return datetime.fromtimestamp(ts, UTC).isoformat()
