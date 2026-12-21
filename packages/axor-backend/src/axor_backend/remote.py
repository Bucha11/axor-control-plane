"""The relay between a developer's laptop and their phone (remote sessions).

A laptop's ``axor-wrap host`` posts what its terminal sessions are doing
(sessions, the chat read from each agent's transcript, a pane's screen) and
long-polls for what its owner typed on the phone. The phone long-polls a feed
of the first and posts the second. The plane only carries it.

Phase 1.0 of docs/mobile-app-v0.2.md, and honest about what that means:

* **In memory, per process.** Nothing here is written to disk: a restart drops
  the cache; ``boot`` (new each process, in every answer to the laptop) tells
  it so and it resends its whole picture, the phone sees ``reset`` and
  refetches. One backend process is the deployment shape this
  prototype assumes.
* **No end-to-end encryption yet** (phase 1.2): the plane can read what passes.
  So the cache is bounded and short-lived, and an owner sees only their own
  machines — the same owner rule machines_api keeps for jobs.

Everything is keyed by (org, owner): the tenant the request is scoped to and
the person whose machine it is (a personal key's minter, a signed-in user).
"""
from __future__ import annotations

import asyncio
import json
import secrets
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

FEED_MAX = 2000          # items a phone can catch up on after a dropped poll
FEED_BYTES = 32_000_000  # ...and their size, per (org, owner): the oldest go first
INBOX_MAX = 200          # commands waiting for a laptop that is not polling
INBOX_BYTES = 4_000_000  # ...and their size, per machine
CHAT_MAX = 500           # events kept per session for a phone opening it
CACHE_BYTES = 16_000_000  # chats and screens kept per (org, owner): least recently
                          # written go first
BODY_BYTES = 8_000_000   # one request posted to the relay (/up, /send)
ONLINE_SECONDS = 60
MACHINE_TTL = 3600.0    # seconds offline after which a machine's state is dropped
SWEEP_SECONDS = 60.0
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
    # phase 1.2: the laptop encrypts for its paired devices (it says so in a
    # `devices` frame), and which devices those are — metadata, never keys
    sealed: bool | None = None          # None: it has not said yet
    devices: list[dict[str, Any]] = field(default_factory=list)
    chats: dict[str, deque[dict[str, Any]]] = field(default_factory=dict)
    screens: dict[str, str] = field(default_factory=dict)
    inbox: deque[dict[str, Any]] = field(default_factory=deque)
    inbox_sizes: deque[int] = field(default_factory=deque)
    inbox_bytes: int = 0
    inbox_seq: int = 0
    inbox_wake: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class _Space:
    machines: dict[str, _Machine] = field(default_factory=dict)
    feed: deque[dict[str, Any]] = field(default_factory=deque)
    feed_sizes: deque[int] = field(default_factory=deque)
    feed_bytes: int = 0
    feed_seq: int = 0
    # what chats and screens hold, by (machine, "chat" | "screen", session),
    # least recently written first
    cache: dict[tuple[str, str, str], int] = field(default_factory=dict)
    cache_bytes: int = 0
    feed_wake: asyncio.Event = field(default_factory=asyncio.Event)


class RemoteHub:
    def __init__(self, clock: Any = time.time) -> None:  # noqa: ANN401 - a callable
        self._spaces: dict[Owner, _Space] = {}
        self._clock = clock
        self.boot = secrets.token_hex(8)     # this process: a laptop seeing it change resends
        self._swept = 0.0
        # set when a space is made, for a phone waiting on an owner with none yet
        self._born = asyncio.Event()

    # ── laptop side ──────────────────────────────────────────────────────────
    def _space(self, who: Owner) -> _Space:
        """Made by a laptop's report (or a machine its owner has), never by a read."""
        space = self._spaces.get(who)
        if space is None:
            space = self._spaces[who] = _Space()
            self._born.set()
            self._born = asyncio.Event()
        return space

    def _sweep(self) -> None:
        """Drop machines offline past MACHINE_TTL, and a space left with none."""
        now = self._clock()
        if now - self._swept < SWEEP_SECONDS:
            return
        self._swept = now
        for who, space in list(self._spaces.items()):
            for m in list(space.machines.values()):
                if now - m.last_seen > MACHINE_TTL:
                    for kind, session in [(k, s) for mid, k, s in space.cache
                                          if mid == m.machine_id]:
                        self._drop(space, m, kind, session)
                    del space.machines[m.machine_id]
            if not space.machines:
                del self._spaces[who]

    def _machine(self, who: Owner, machine_id: str, host: str = "") -> _Machine:
        space = self._space(who)
        m = space.machines.get(machine_id)
        if m is None:
            m = space.machines[machine_id] = _Machine(machine_id)
        if host:
            m.host = host
        return m

    def register(self, who: Owner, machine_id: str, host: str = "",
                 sealed: bool | None = None) -> None:
        """Known to its owner (it sent a heartbeat), not necessarily online."""
        self._sweep()
        m = self._machine(who, machine_id, host)
        if sealed is not None:
            m.sealed = sealed

    def up(self, who: Owner, machine_id: str, frames: list[dict[str, Any]],
           host: str = "") -> int:
        """Apply the laptop's frames to the cache and pass them to the feed."""
        self._sweep()
        m = self._machine(who, machine_id, host)
        m.last_seen = self._clock()
        space = self._space(who)
        for frame in frames:
            kind = frame["type"]
            # chats and screens are kept only for sessions the machine listed
            listed = kind in ("chat", "screen") and \
                any(s["id"] == frame["session"] for s in m.sessions)
            if kind == "sessions":
                m.sessions = frame["sessions"]
                m.terminals = frame.get("terminals") or []
                live = {s["id"] for s in m.sessions}
                for gone in [k for k in m.chats if k not in live]:
                    self._drop(space, m, "chat", gone)
                for gone in [k for k in m.screens if k not in live]:
                    self._drop(space, m, "screen", gone)
            elif kind == "chat" and listed:
                chat = m.chats.get(frame["session"])
                if chat is None or frame.get("reset"):
                    chat = m.chats[frame["session"]] = deque(maxlen=CHAT_MAX)
                chat.extend(frame["events"])
                self._keep(space, m, "chat", frame["session"], _size(list(chat)))
            elif kind == "screen" and listed:
                m.screens[frame["session"]] = frame["text"]
                self._keep(space, m, "screen", frame["session"], len(frame["text"]))
            elif kind == "devices":
                m.devices, m.sealed = frame["devices"], frame["sealed"]
                if m.sealed:
                    # whatever was cached in the clear before is not kept
                    for k in list(m.chats):
                        self._drop(space, m, "chat", k)
                    for k in list(m.screens):
                        self._drop(space, m, "screen", k)
                    m.sessions = []
            self._feed(space, machine_id, frame)
        if frames:
            self._wake_feed(space)
        return len(frames)

    def tell(self, who: Owner, machine_id: str, frame: dict[str, Any]) -> None:
        """The plane's own word to every device of this person."""
        space = self._spaces.get(who)
        if space is not None:
            self._feed(space, machine_id, frame)
            self._wake_feed(space)

    def _feed(self, space: _Space, machine_id: str, frame: dict[str, Any]) -> None:
        space.feed_seq += 1
        item = {"seq": space.feed_seq, "machine_id": machine_id, "frame": frame}
        if len(space.feed) >= FEED_MAX:
            self._pop_feed(space)
        space.feed.append(item)
        space.feed_sizes.append(_size(item))
        space.feed_bytes += space.feed_sizes[-1]
        while space.feed_bytes > FEED_BYTES and len(space.feed) > 1:
            self._pop_feed(space)

    @staticmethod
    def _wake_feed(space: _Space) -> None:
        space.feed_wake.set()
        space.feed_wake = asyncio.Event()

    @staticmethod
    def _pop_feed(space: _Space) -> None:
        space.feed.popleft()
        space.feed_bytes -= space.feed_sizes.popleft()

    def _keep(self, space: _Space, m: _Machine, kind: str, session: str, size: int) -> None:
        key = (m.machine_id, kind, session)
        space.cache_bytes += size - space.cache.pop(key, 0)
        space.cache[key] = size
        while space.cache_bytes > CACHE_BYTES:
            machine_id, k, sid = next(iter(space.cache))
            self._drop(space, space.machines[machine_id], k, sid)

    @staticmethod
    def _drop(space: _Space, m: _Machine, kind: str, session: str) -> None:
        (m.chats if kind == "chat" else m.screens).pop(session, None)
        space.cache_bytes -= space.cache.pop((m.machine_id, kind, session), 0)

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
        return {"commands": commands, "boot": self.boot,
                "next": commands[-1]["seq"] if commands else m.inbox_seq}

    def _pending(self, m: _Machine, after: int) -> list[dict[str, Any]]:
        # A command older than COMMAND_TTL is dropped, not delivered late: text
        # typed on the phone an hour ago must not land in a terminal now.
        if after > m.inbox_seq:
            after = 0
        fresh_after = self._clock() - COMMAND_TTL
        return [{k: v for k, v in c.items() if k != "at"} for c in m.inbox
                if c["seq"] > after and c["at"] >= fresh_after]

    def touch(self, who: Owner, machine_id: str) -> None:
        """Heard from, in the view of a person who chats with a team runner:
        it reports as the team, and each of them has a copy of its state."""
        m = self._get(who, machine_id)
        if m is not None:
            m.last_seen = self._clock()

    def copy_state(self, team: Owner, who: Owner, machine_id: str) -> None:
        """A person who just came to a team runner sees it as the team does;
        its sealed frames come to them once it knows their device."""
        theirs, held = self._get(who, machine_id), self._get(team, machine_id)
        if theirs is not None and held is not None and held.last_seen:
            theirs.last_seen, theirs.terminals = held.last_seen, held.terminals
            theirs.devices, theirs.sealed = held.devices, held.sealed

    def forget(self, who: Owner, machine_id: str) -> None:
        """The machine is this person's no more."""
        space = self._spaces.get(who)
        m = space.machines.pop(machine_id, None) if space else None
        if m is not None:
            for kind, session in [(k, s) for mid, k, s in space.cache if mid == machine_id]:
                self._drop(space, m, kind, session)

    # ── phone side ───────────────────────────────────────────────────────────
    def online(self, m: _Machine) -> bool:
        return self._clock() - m.last_seen <= ONLINE_SECONDS

    def hosts(self, who: Owner) -> list[dict[str, Any]]:
        space = self._spaces.get(who)
        out = []
        for m in space.machines.values() if space else ():
            out.append({"machine_id": m.machine_id, "host": m.host,
                        "online": self.online(m),
                        "last_seen": _iso(m.last_seen) if m.last_seen else None,
                        "sessions": m.sessions, "terminals": m.terminals,
                        "sealed": bool(m.sealed), "devices": m.devices})
        return sorted(out, key=lambda h: (not h["online"], h["host"], h["machine_id"]))

    def _get(self, who: Owner, machine_id: str) -> _Machine | None:
        space = self._spaces.get(who)
        return space.machines.get(machine_id) if space else None

    def session(self, who: Owner, machine_id: str, session_id: str) -> dict[str, Any] | None:
        m = self._get(who, machine_id)
        if m is None:
            return None
        found = next((s for s in m.sessions if s["id"] == session_id), None)
        if found is None:
            return None
        return {"session": found, "events": list(m.chats.get(session_id, ())),
                "screen": m.screens.get(session_id)}

    async def feed(self, who: Owner, after: int, wait: float,
                   device: str | None = None) -> dict[str, Any]:
        space = self._spaces.get(who)
        if space is None:
            if after > 0:
                return {"items": [], "next": 0, "reset": True}
            # nothing reported here yet: wait for a first report, keep no room for it
            await _until(self._born, wait)
            space = self._spaces.get(who)
            return self._items(space, 0, device) if space else {"items": [], "next": 0}
        if after <= 0 and space.feed_seq > 0:
            # a fresh client starts at "now": history comes from session()
            return {"items": [], "next": space.feed_seq}
        after = max(after, 0)   # an empty feed: wait for its first item instead
        if after > space.feed_seq or (space.feed and after < space.feed[0]["seq"] - 1):
            return {"items": [], "next": space.feed_seq, "reset": True}
        if after == space.feed_seq:
            await _until(space.feed_wake, wait)
        return self._items(space, after, device)

    @staticmethod
    def _items(space: _Space, after: int, device: str | None) -> dict[str, Any]:
        fresh = [i for i in space.feed if i["seq"] > after]
        # a sealed frame goes only to the device it was sealed for
        items = [i for i in fresh if i["frame"]["type"] != "sealed"
                 or (device is not None and i["frame"]["to"] == device)]
        return {"items": items, "next": fresh[-1]["seq"] if fresh else after}

    def send(self, who: Owner, machine_id: str, command: dict[str, Any]) -> int:
        m = self._machine(who, machine_id)
        m.inbox_seq += 1
        m.inbox.append({**command, "seq": m.inbox_seq, "at": self._clock()})
        m.inbox_sizes.append(_size(command))
        m.inbox_bytes += m.inbox_sizes[-1]
        while len(m.inbox) > INBOX_MAX or (m.inbox_bytes > INBOX_BYTES and len(m.inbox) > 1):
            m.inbox.popleft()
            m.inbox_bytes -= m.inbox_sizes.popleft()
        m.inbox_wake.set()
        m.inbox_wake = asyncio.Event()
        return m.inbox_seq

    def devices_of(self, who: Owner, machine_id: str) -> list[dict[str, Any]]:
        m = self._get(who, machine_id)
        return list(m.devices) if m else []

    def session_of(self, who: Owner, machine_id: str, session_id: str) -> dict[str, Any] | None:
        m = self._get(who, machine_id)
        if m is None:
            return None
        return next((s for s in m.sessions if s["id"] == session_id), None)


PAIRING_TTL = 300.0


class Pairings:
    """Pairing requests between a phone and a laptop, for PAIRING_TTL seconds.
    The plane carries the device's public key and the proof; the code and the
    laptop's key never come here (docs/remote-sessions-e2e-v0.1.md §3)."""

    def __init__(self, clock: Any = time.time) -> None:  # noqa: ANN401
        self._items: dict[str, dict[str, Any]] = {}
        self._wake: dict[str, asyncio.Event] = {}
        self._waiting: dict[str, int] = {}     # waiters per wake key
        self._clock = clock

    def _expire(self) -> None:
        now = self._clock()
        for pid, p in self._items.items():
            if p["status"] == "pending" and now - p["at"] > PAIRING_TTL:
                p["status"] = "expired"
                self._bump(f"p:{pid}")
        for pid in [k for k, p in self._items.items() if now - p["at"] > 2 * PAIRING_TTL]:
            del self._items[pid]

    def _bump(self, key: str) -> None:
        ev = self._wake.pop(key, None)
        if ev is not None:
            ev.set()

    def create(self, who: Owner, machine_id: str, request: dict[str, Any]) -> str:
        import secrets

        self._expire()
        mine = [p for p in self._items.values() if p["who"] == who and p["status"] == "pending"]
        if len(mine) >= 10:
            raise ValueError("too many pairings waiting — answer them on the laptop first")
        pid = "p-" + secrets.token_hex(8)
        self._items[pid] = {"who": who, "machine_id": machine_id, "status": "pending",
                            "at": self._clock(), **request}
        self._bump(f"m:{who}:{machine_id}")
        return pid

    async def _wait(self, key: str, wait: float) -> None:
        if wait <= 0:
            return
        ev = self._wake.setdefault(key, asyncio.Event())
        self._waiting[key] = self._waiting.get(key, 0) + 1
        try:
            await _until(ev, wait)
        finally:
            # the last waiter out takes the key with it
            self._waiting[key] -= 1
            if not self._waiting[key]:
                del self._waiting[key]
                if self._wake.get(key) is ev:
                    del self._wake[key]

    async def status(self, who: Owner, pid: str, wait: float) -> dict[str, Any] | None:
        self._expire()
        p = self._items.get(pid)
        if p is None or p["who"] != who:
            return None
        if p["status"] == "pending":
            await self._wait(f"p:{pid}", wait)
            self._expire()
        return {"status": p["status"], "machine_id": p["machine_id"],
                "device_id": p["device_id"]}

    async def pending(self, who: Owner, machine_id: str, wait: float) -> list[dict[str, Any]]:
        def waiting() -> list[dict[str, Any]]:
            self._expire()
            return [{"pairing_id": pid, **{k: p[k] for k in
                                           ("device_id", "device_pub", "label", "proof")}}
                    for pid, p in self._items.items()
                    if p["who"] == who and p["machine_id"] == machine_id
                    and p["status"] == "pending"]
        found = waiting()
        if not found:
            await self._wait(f"m:{who}:{machine_id}", wait)
            found = waiting()
        return found

    def decide(self, who: Owner, machine_id: str, pid: str, status: str) -> bool:
        self._expire()
        p = self._items.get(pid)
        if p is None or p["who"] != who or p["machine_id"] != machine_id \
                or p["status"] != "pending":
            return False
        p["status"] = status
        self._bump(f"p:{pid}")
        return True


class PairCodes:
    """Codes to type, for a phone without a camera (docs/remote-sessions-e2e-v0.1.md
    §3.2): a lookup id and a box only the code opens, for PAIRING_TTL seconds.
    The code itself never comes here."""

    MAX_PER_OWNER = 5

    def __init__(self, clock: Any = time.time) -> None:  # noqa: ANN401
        self._items: dict[str, dict[str, Any]] = {}
        self._clock = clock

    def _expire(self) -> None:
        now = self._clock()
        for k in [k for k, c in self._items.items() if now - c["at"] > PAIRING_TTL]:
            del self._items[k]

    def put(self, who: Owner, machine_id: str, lookup: str, box: str) -> None:
        self._expire()
        if lookup in self._items and self._items[lookup]["who"] != who:
            raise ValueError("that code is taken — make a new one")
        mine = sorted((c["at"], k) for k, c in self._items.items() if c["who"] == who)
        # the oldest goes: a page that made a new code no longer shows it
        for _, k in mine[: max(0, len(mine) - self.MAX_PER_OWNER + 1)]:
            del self._items[k]
        self._items[lookup] = {"who": who, "machine_id": machine_id, "box": box,
                               "at": self._clock()}

    def get(self, who: Owner, lookup: str) -> dict[str, Any] | None:
        self._expire()
        c = self._items.get(lookup)
        if c is None or c["who"] != who:
            return None
        return {"machine_id": c["machine_id"], "box": c["box"],
                "expires_in": max(0, int(PAIRING_TTL - (self._clock() - c["at"])))}


async def _until(ev: asyncio.Event, wait: float) -> None:
    if wait <= 0:
        return
    try:
        await asyncio.wait_for(ev.wait(), timeout=min(wait, MAX_WAIT))
    except TimeoutError:
        pass


def _size(value: Any) -> int:  # noqa: ANN401 - JSON
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def _iso(ts: float) -> str:
    from datetime import UTC, datetime

    return datetime.fromtimestamp(ts, UTC).isoformat()
