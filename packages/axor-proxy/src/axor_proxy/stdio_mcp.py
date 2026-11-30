"""stdio-MCP gateway — front a *local* MCP server (the `command:` kind every
desktop client config is full of) with the same proxied-tool surface as an
HTTP endpoint.

Most MCP servers in the wild are stdio processes (`npx …`, `uvx …`), not HTTP
services. Without a gateway they are invisible to the proxy — and "point us at
your MCP server" fails at first contact. This module closes that gap: the
proxy spawns the process, speaks JSON-RPC over newline-delimited stdio
(MCP stdio transport), and exposes it at /t/{name}/ like any other tool —
fault injection and observation included.

Trust posture: the process runs *locally, next to the proxy*, spawned from an
operator-supplied command. That is config, not runtime input — the same trust
class as the tool table itself. Auth passthrough is moot here (no wire to
carry headers on); observation still records sizes/hashes only, never raw
bodies.
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from typing import Any

from axor_proxy.mcp import PROTOCOL_VERSION, McpError, all_tools

# A stderr tail is kept for diagnostics (MCP servers log there); bounded so a
# chatty server cannot grow memory.
_STDERR_TAIL = 4096


class StdioMcpServer:
    """One spawned stdio MCP server: subprocess + serialized JSON-RPC calls.

    MCP stdio framing is newline-delimited JSON. Calls are serialized under a
    lock — stdio has no multiplexing worth fighting for at proxy volumes. The
    server's stdout is read all the time, not only while a call waits, so a
    `tools/list_changed` reaches `on_list_changed` when the server sends it,
    not at the next call; other notifications are skipped.
    """

    def __init__(self, command: list[str], rpc_timeout: float = 15.0) -> None:
        self.command = command
        self.rpc_timeout = rpc_timeout
        self.server_name = "mcp-server"
        self.protocol_version = PROTOCOL_VERSION
        self.tools: list[dict[str, Any]] = []
        # Called when the server says its tool list changed
        # (`notifications/tools/list_changed`) — the pin re-checks it.
        self.on_list_changed: Callable[[], None] | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()
        self._next_id = 0
        self._stderr_tail = b""
        self._stderr_task: asyncio.Task | None = None
        self._stdout_task: asyncio.Task | None = None
        self._waiting: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._closed_why: str | None = None

    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    async def start(self) -> None:
        """Spawn the process and run the MCP handshake + tools/list."""
        try:
            self._proc = await asyncio.create_subprocess_exec(
                *self.command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except (OSError, ValueError) as exc:
            raise McpError(f"cannot spawn {self.command[0]!r}: {exc}") from exc
        # Drain stderr continuously — an unread pipe fills and deadlocks the
        # server. Keep only a bounded tail for error messages.
        self._stderr_task = asyncio.get_running_loop().create_task(
            self._drain_stderr()
        )
        self._stdout_task = asyncio.get_running_loop().create_task(self._read_stdout())

        init = await self.rpc({
            "jsonrpc": "2.0", "method": "initialize",
            "params": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "axor-proxy", "version": "0.1"},
            },
        })
        result = (init or {}).get("result")
        if not isinstance(result, dict):
            raise McpError(f"initialize: malformed result{self._stderr_hint()}")
        info = result.get("serverInfo", {})
        self.server_name = info.get("name", "mcp-server")
        self.protocol_version = result.get("protocolVersion", PROTOCOL_VERSION)

        await self.rpc({"jsonrpc": "2.0", "method": "notifications/initialized"})

        self.tools = await self.list_tools()

    async def list_tools(self) -> list[dict[str, Any]]:
        """Every tool the server lists now, whole, across all pages."""
        async def page(cursor: str | None) -> dict[str, Any]:
            params: dict[str, Any] = {"cursor": cursor} if cursor else {}
            listed = await self.rpc({"jsonrpc": "2.0", "method": "tools/list", "params": params})
            result = (listed or {}).get("result")
            if not isinstance(result, dict):
                raise McpError(f"tools/list: malformed result{self._stderr_hint()}")
            return result

        return await all_tools(page)

    async def rpc(self, payload: dict[str, Any]) -> dict[str, Any] | None:
        """Send one JSON-RPC message. Requests get an id assigned here and the
        matching response is returned; notifications (no id in MCP semantics —
        method starts with 'notifications/') return None."""
        if self._proc is None or not self.alive:
            raise McpError(f"server process not running{self._stderr_hint()}")
        is_notification = str(payload.get("method", "")).startswith("notifications/")
        msg = dict(payload)
        if not is_notification:
            self._next_id += 1
            msg["id"] = self._next_id
        line = json.dumps(msg, separators=(",", ":")).encode() + b"\n"

        async with self._lock:
            assert self._proc.stdin is not None
            if self._closed_why is not None:
                raise McpError(self._closed_why)
            answer: asyncio.Future[dict[str, Any]] | None = None
            if not is_notification:
                answer = asyncio.get_running_loop().create_future()
                self._waiting[msg["id"]] = answer
            try:
                self._proc.stdin.write(line)
                await self._proc.stdin.drain()
                if answer is None:
                    return None
                return await asyncio.wait_for(answer, timeout=self.rpc_timeout)
            except TimeoutError as exc:
                raise McpError(
                    f"rpc timeout after {self.rpc_timeout}s{self._stderr_hint()}"
                ) from exc
            except (ConnectionError, BrokenPipeError, OSError) as exc:
                raise McpError(f"server pipe broke: {exc}{self._stderr_hint()}") from exc
            finally:
                if not is_notification:
                    self._waiting.pop(msg["id"], None)

    async def _read_stdout(self) -> None:
        """Every line the server writes: a response goes to the call waiting
        for its id, `tools/list_changed` to `on_list_changed`, the rest is
        skipped. EOF means the process died: waiting calls fail with it."""
        assert self._proc is not None and self._proc.stdout is not None
        while True:
            raw = await self._proc.stdout.readline()
            if not raw:
                self._closed_why = f"server closed stdout{self._stderr_hint()}"
                for waiting in self._waiting.values():
                    if not waiting.done():
                        waiting.set_exception(McpError(self._closed_why))
                return
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError:
                continue  # not JSON-RPC (stray print) — skip, stderr is for logs
            if not isinstance(parsed, dict):
                continue
            waiting = self._waiting.get(parsed.get("id"))  # type: ignore[arg-type]
            if waiting is not None and "method" not in parsed:
                if not waiting.done():
                    waiting.set_result(parsed)
            elif parsed.get("method") == "notifications/tools/list_changed" \
                    and self.on_list_changed is not None:
                self.on_list_changed()

    async def _drain_stderr(self) -> None:
        assert self._proc is not None and self._proc.stderr is not None
        while True:
            chunk = await self._proc.stderr.read(1024)
            if not chunk:
                return
            self._stderr_tail = (self._stderr_tail + chunk)[-_STDERR_TAIL:]

    def _stderr_hint(self) -> str:
        tail = self._stderr_tail.decode(errors="replace").strip()
        return f" · stderr: {tail[-300:]}" if tail else ""

    async def close(self) -> None:
        if self._stderr_task is not None:
            self._stderr_task.cancel()
        if self._stdout_task is not None:
            self._stdout_task.cancel()
        if self._proc is None or self._proc.returncode is not None:
            return
        self._proc.terminate()
        try:
            await asyncio.wait_for(self._proc.wait(), timeout=3.0)
        except TimeoutError:
            self._proc.kill()
            await self._proc.wait()


async def discover_stdio(command: list[str]) -> StdioMcpServer:
    """Spawn + handshake a stdio MCP server; returns the live server handle
    (caller owns it — register it or close it). Raises McpError on anything
    that is not a healthy MCP server, with the process cleaned up."""
    server = StdioMcpServer(command)
    try:
        await server.start()
    except McpError:
        await server.close()
        raise
    return server
