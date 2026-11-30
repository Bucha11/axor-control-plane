"""Keeping MCP pins honest at runtime (axor_proxy.pins holds the rule).

`Pinning` notes what each registered server lists, says so to the plane when it
changed, and takes approvals back. It never approves anything by itself: a
drift is recorded and reported, and stays refused until an operator signs an
approval for exactly that snapshot.

Two directions to the plane, both with the proxy's ingest key:

- out: a `mcp_drift` line on the node's telemetry (names of tools and fields,
  hashes — never the text of a description or schema, the proxy keeps sizes
  and hashes, not bodies), and the full snapshot to `POST /v1/mcp/snapshots`,
  where an operator reads the diff. Whatever did not get through is sent again
  at the next look.
- in: the node's desired state (`GET /v1/plane/{node}/desired`). An approval
  is a signed operator command `mcp_pin:<server> = {endpoint, hash}`; its
  signature is checked HERE, against the operator keys this proxy was given
  locally (`AXOR_OPERATOR_KEYS`) — never keys that came over the channel — and
  it opens only the snapshot it names, which must be the one this proxy saw.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
from axor_core.kernel.jcs import canonicalize
from nacl.exceptions import BadSignatureError
from nacl.signing import VerifyKey

from axor_proxy.pins import PinStore, diff, snapshot

_log = logging.getLogger("axor_proxy.pins")

PIN_KEY = "mcp_pin:"
# Re-checks of one server are at most this often: a server that sends
# list_changed in a burst is listed once.
DEBOUNCE_S = 2.0

Lister = Callable[[], Awaitable[list[dict[str, Any]]]]


def _verified(node_id: str, command: dict[str, Any], keys: dict[str, str]) -> dict[str, Any] | None:
    """The delta of a signed command, if an operator key given locally signed
    it over (node_id, version, delta, timestamp) — the bytes PlaneSession and
    the backend sign and check."""
    try:
        version = int(command["version"])
        delta = dict(command["delta"])
        operator, timestamp, sig = command["operator"], command["timestamp"], command["sig"]
        key = keys.get(operator) if isinstance(operator, str) else None
        if key is None or not isinstance(timestamp, str) or not isinstance(sig, str):
            return None
        message = canonicalize({"node_id": node_id, "version": version,
                                "body": delta, "timestamp": timestamp})
        VerifyKey(bytes.fromhex(key)).verify(message, bytes.fromhex(sig))
    except (KeyError, TypeError, ValueError, BadSignatureError):
        return None
    return delta


class Pinning:
    def __init__(
        self,
        store: PinStore,
        node_id: str,
        *,
        backend_url: str | None = None,
        ingest_key: str | None = None,
        operator_keys: dict[str, str] | None = None,
        client: httpx.AsyncClient | None = None,
        log_path: Path | None = None,
    ) -> None:
        self.store = store
        self.node_id = node_id
        self.backend_url = backend_url.rstrip("/") if backend_url else None
        self.ingest_key = ingest_key
        self.operator_keys = dict(operator_keys or {})
        self.client = client or httpx.AsyncClient(timeout=10.0)
        self.log_path = log_path
        self.listers: dict[str, Lister] = {}
        self._unsent: dict[str, dict[str, Any]] = {}
        self._last: dict[str, float] = {}
        self._tasks: set[asyncio.Task] = set()
        self._ignored: set[Any] = set()  # unverified approvals already warned about
        if self.backend_url and not self.operator_keys:
            _log.warning("axor proxy: AXOR_OPERATOR_KEYS is not set — MCP tool approvals "
                         "from the plane are taken unsigned. Set it to the operators' "
                         "public keys so only they can approve a changed tool.")

    # ── registration and re-checks ──────────────────────────────────────────

    async def register(self, server: str, endpoint: str, tools: list[dict[str, Any]],
                       lister: Lister, *, approve: bool = False) -> dict[str, Any]:
        """A server registered (or registered again). What it lists is seen,
        not approved — unless the operator on this machine said so."""
        self.listers[server] = lister
        snap = snapshot(endpoint, tools)
        self.store.record_seen(server, snap)
        if approve:
            self.store.approve(server, endpoint, snap["server_hash"])
        await self._report(server, local_approved=approve)
        return {"server_hash": snap["server_hash"], "status": self.store.status(server)}

    async def observe(self, server: str, endpoint: str, tools: list[dict[str, Any]]) -> None:
        """What the server lists now (a full listing)."""
        snap = snapshot(endpoint, tools)
        if self.store.record_seen(server, snap) and self.store.status(server) != "approved":
            await self._report(server)

    async def reconcile(self, server: str) -> None:
        lister = self.listers.get(server)
        seen = self.store.seen(server)
        if lister is None or seen is None:
            return
        try:
            tools = await lister()
        except Exception as exc:  # noqa: BLE001 - a server down is not a drift
            _log.info("axor proxy: could not list %s's tools (%s)", server, exc)
            return
        await self.observe(server, seen["endpoint"], tools)
        await self.pull_approvals()

    def poke(self, server: str) -> None:
        """Re-check a server soon (it said its list changed, or the agent
        listed it). Never more often than DEBOUNCE_S."""
        now = time.monotonic()
        if now - self._last.get(server, -DEBOUNCE_S) < DEBOUNCE_S:
            return
        self._last[server] = now
        task = asyncio.get_running_loop().create_task(self.reconcile(server))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # ── to the plane ─────────────────────────────────────────────────────────

    async def _report(self, server: str, *, local_approved: bool = False) -> None:
        seen = self.store.seen(server)
        if seen is None:
            return
        approved = self.store.approved(server)
        if self.store.status(server) == "approved":
            line = {"kind": "mcp_pinned", "payload": {"server": server,
                                                      "server_hash": seen["server_hash"],
                                                      "local_approved": local_approved}}
        else:
            line = {"kind": "mcp_drift", "payload": {"server": server, **diff(approved, seen)}}
        # (node, seq) is what the plane dedupes on: a counter kept in the pin
        # file, so a restart does not number a new line like an old one
        line = {"seq": self.store.next_seq(), **line}
        self._log(line)
        self._unsent[server] = {
            "line": line,
            "snapshot": {"node": self.node_id, "server": server, **seen,
                         "approved_hash": approved["server_hash"] if approved else None,
                         "approved_endpoint": approved["endpoint"] if approved else None,
                         "local_approved": local_approved},
        }
        await self.flush()

    def _log(self, line: dict[str, Any]) -> None:
        if self.log_path is None:
            return
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.log_path, "a") as f:
            f.write(json.dumps({"ts": time.time(), **line}) + "\n")

    def _headers(self) -> dict[str, str]:
        return {"authorization": f"Bearer {self.ingest_key}"} if self.ingest_key else {}

    async def flush(self) -> None:
        """Send what the plane has not acknowledged yet; keep it otherwise."""
        if self.backend_url is None:
            return
        for server, item in list(self._unsent.items()):
            try:
                r = await self.client.post(f"{self.backend_url}/v1/mcp/snapshots",
                                           json=item["snapshot"], headers=self._headers())
                r.raise_for_status()
                r = await self.client.post(
                    f"{self.backend_url}/v1/plane/{self.node_id}/telemetry",
                    json={"run_id": f"{self.node_id}-mcp", "scenario": "mcp-pins",
                          "events": [item["line"]]},
                    headers=self._headers())
                r.raise_for_status()
            except httpx.HTTPError as exc:
                _log.info("axor proxy: MCP pin report to the plane not sent (%s); "
                          "sent again at the next look", exc)
                return
            if self._unsent.get(server) is item:
                del self._unsent[server]

    # ── from the plane ───────────────────────────────────────────────────────

    async def _desired(self) -> dict[str, Any] | None:
        """The node's desired-state snapshot: the first event of its stream."""
        assert self.backend_url is not None
        url = f"{self.backend_url}/v1/plane/{self.node_id}/desired"
        async with self.client.stream("GET", url, headers=self._headers()) as r:
            if r.status_code != 200:
                return None
            event = ""
            async for line in r.aiter_lines():
                if line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:") and event == "snapshot":
                    return json.loads(line[5:].strip())
        return None

    def signed(self, snap: dict[str, Any], prefix: str, what: str) -> dict[str, Any]:
        """The desired-state values under ``prefix`` an operator signed, as
        {key: value}, the latest version of each — checked HERE against the
        operator keys given locally. With none given, the plane's word (its
        state) is taken, as the warning at start said."""
        found: dict[str, tuple[int, Any]] = {}
        if self.operator_keys:
            for command in snap.get("commands") or []:
                if not isinstance(command, dict):
                    continue
                if not any(str(k).startswith(prefix) for k in (command.get("delta") or {})):
                    continue
                delta = _verified(self.node_id, command, self.operator_keys)
                if delta is None:
                    # the plane keeps listing it: say so once, not every poll
                    if (prefix, command.get("version")) not in self._ignored:
                        self._ignored.add((prefix, command.get("version")))
                        _log.warning("axor proxy: %s with a signature no local operator "
                                     "key verifies was ignored", what)
                    continue
                version = int(command["version"])
                for key, value in delta.items():
                    if key.startswith(prefix) and version >= found.get(key, (0, None))[0]:
                        found[key] = (version, value)
        else:
            for key, value in (snap.get("state") or {}).items():
                if str(key).startswith(prefix):
                    found[key] = (0, value)
        return {key: value for key, (_, value) in found.items()}

    async def pull_approvals(self) -> int:
        """Apply the operators' approvals the plane holds for this node. The
        number applied; a plane that cannot be reached applies none."""
        if self.backend_url is None:
            return 0
        await self.flush()
        try:
            snap = await self._desired()
        except (httpx.HTTPError, ValueError) as exc:
            _log.info("axor proxy: approvals not read from the plane (%s)", exc)
            return 0
        if not snap:
            return 0
        pins = self.signed(snap, PIN_KEY, "an MCP approval")
        applied = 0
        for key, value in pins.items():
            server = key[len(PIN_KEY):]
            if not isinstance(value, dict) or self.store.status(server) == "approved":
                continue
            if self.store.approve(server, str(value.get("endpoint")), str(value.get("hash"))):
                applied += 1
                await self._report(server)
        return applied

    async def run(self, every_s: float) -> None:
        """Look for approvals every `every_s` seconds, for as long as the proxy runs."""
        while True:
            await asyncio.sleep(every_s)
            with contextlib.suppress(Exception):
                await self.pull_approvals()
