"""The observe-only passthrough proxy (spec section 6).

Rules, in order of importance:
- Auth is passthrough, byte-for-byte: the Authorization header (and everything
  else except hop-by-hop headers) is forwarded untouched, never parsed, never
  stored. The ONE exception is vault mode (ui-spec §14.2), opt-in per tool via
  AXOR_VAULT_TOOLS: for those tools and no others the proxy fetches the
  credential at call time and injects it at the sink, so the agent never holds
  it. §14.2 names that reversal and its price; `axor_proxy.vault` carries the
  reasoning and the bounds.
- Exactly two intervention points: inject fault (armed scenario), record
  observation. Everything else is clean passthrough.
- Observe-only by default: the proxy never blocks the agent — unless it was
  started in guard mode (`--guard`, axor_proxy.guard), where every call with
  no armed test run of its own is decided first and a denied one never
  reaches the upstream. A run armed WITH tool
  manifests additionally carries an `axor_core.governor.ToolCallGovernor`, so
  each call it can see the arguments of is evaluated and its verdict recorded —
  the posture axor-wrap spells `enforcement="off"`, and the same governor. The
  HTTP boundary is the one integration that does not reduce to that flag on a
  `WrappedToolset`: there is no callable here to wrap. Without manifests
  nothing is governed and the trace keeps exactly the shape it had — the effect
  class of a tool is the operator's declaration, never inferred from a name.
- No raw bodies persisted: observations carry status, sizes and hashes only.
  Call arguments go to the governor and never to the trace; the verdict does.
- Disarmed endpoints return 503 (decision #1): traffic flows only while a run
  is armed — or, in guard mode, always, through the gate.
"""
from __future__ import annotations

import hashlib
import json
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from axor_core.kernel.events import EventKind, Verdict
from starlette.applications import Starlette
from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Mount, Route

from axor_proxy.agent import ScriptedAgent, default_claim, default_script
from axor_proxy.mcp import McpError, discover, sniff_rpc_call
from axor_proxy.mock_tools import mock_tools_app
from axor_proxy.pins import endpoint_id
from axor_proxy.reconcile import Pinning
from axor_proxy.runs import (
    VAULT_DENIAL_CATEGORY,
    Run,
    RunManager,
    evidence_to_dict,
    sha256_hex,
)
from axor_proxy.stdio_mcp import StdioMcpServer, discover_stdio
from axor_proxy.upload import BackendUploader, upload_refusal
from axor_proxy.vault import (
    CredentialDenied,
    CredentialVault,
    check_vault_colocation,
    vault_tools,
)

# Hop-by-hop headers never forwarded in either direction (RFC 9110 s7.6.1).
_HOP_BY_HOP = frozenset({
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
})


def _forward_headers(headers: Headers) -> list[tuple[bytes, bytes]]:
    """Raw header pairs minus hop-by-hop — Authorization passes byte-for-byte."""
    return [
        (k, v) for k, v in headers.raw if k.decode().lower() not in _HOP_BY_HOP
    ]


def _gate(category: str) -> str:
    """A denial category -> the kernel's own gate name.

    `axor_core.governor` exports GATE_OF_CATEGORY precisely so consumers stop
    keeping private maps; an unknown category is a loud error rather than a
    category quietly leaking into a column that takes a gate name.
    """
    from axor_core.governor import gate_of

    return gate_of(category)


# the kernel's per-call provenance (axor_core governor call_payload), no values
_PROVENANCE = ("arg_provenance", "arg_refs", "driving_args", "driving_root",
               "driving_carried", "floor_active", "roles", "integrity_default")


def _govern(
    run: Run, tool: str, args: dict[str, Any] | None, payload: dict[str, Any],
) -> tuple[object | None, str | None, Verdict | None]:
    """Evaluate one call against the run's governor, if it has one.

    Observe-only: the proxy's third rule is that it never blocks the agent, so a
    deny is RECORDED and the call proceeds — the same posture `axor-wrap` calls
    ``enforcement="off"``, and the same governor underneath. What the HTTP
    boundary cannot supply is a callable to wrap; the decision is identical.

    Returns (decision, gate, verdict). A run with no governor, or a call whose
    arguments are not observable, gets (None, None, None) and says which in the
    payload — an unlabelled call must not read as an approved one.
    """
    if run.governor is None:
        return None, None, None
    if args is None:
        payload["governance"] = {
            "governed": False,
            "reason": "arguments not observable at the HTTP boundary: the call "
                      "carried no JSON object body, query string or MCP tools/call",
        }
        return None, None, None
    decision = run.governor.evaluate(tool, args)  # type: ignore[attr-defined]
    payload["governance"] = {"governed": True, "enforcement": "off"}
    # What the governor judged the call on — which argument carried outside
    # text, from which earlier answer — from its own trace record, values
    # left out. Without it a "would refuse" cannot be re-checked under other
    # rules (Safe to ship? read such a run as "can't be checked").
    for event in run.governor.drain_trace_events():  # type: ignore[attr-defined]
        recorded = dict(getattr(event, "payload", None) or {})
        if recorded.get("tool") == tool and "driving_root" in recorded:
            for key in _PROVENANCE:
                if key in recorded:
                    payload[key] = recorded[key]
    if decision.allowed:
        return decision, None, Verdict.PASS
    # The call goes through (the proxy only watches here), so the recorded
    # verdict is what HAPPENED: pass. What the rules say rides as
    # `would_deny` — the form every reader already takes for "would have been
    # refused". A `deny` here read as a refusal that never happened: a
    # "refused" incident, a must-block pin on a run that refused nothing.
    payload["would_deny"] = {"reason": decision.reason, "category": decision.category,
                             "gate": _gate(decision.category)}
    return decision, None, Verdict.PASS


def hasher_hex(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _is_stream(content_type: str) -> bool:
    """An event-stream is relayed whatever the run is: buffering one to feed the
    ledger would stall the tool it exists to carry."""
    return content_type.split(";")[0].strip().lower() == "text/event-stream"


def _rpc_value(body: Any) -> Any:  # noqa: ANN401 — arbitrary tool JSON
    """The value a JSON-RPC answer actually carries.

    A `tools/call` response wraps its result in `{"jsonrpc", "id", "result"}`;
    registering the envelope would put a ref on a dict the next call never
    passes, so the taint edge would never fold. Non-RPC bodies pass through.
    """
    if isinstance(body, dict) and body.get("jsonrpc") == "2.0" and "result" in body:
        return body["result"]
    return body


def _ledger(entry: dict[str, Any]) -> dict[str, Any]:
    """`{"ledger": entry}`, or nothing at all for an ungoverned run — an
    ungoverned trace keeps exactly the shape it had."""
    return {"ledger": entry} if entry else {}


def _register(run: Run, decision: object | None, output: object) -> dict[str, Any]:
    """Fold an executed call's output into the run's per-value taint ledger.

    Only for calls that actually ran, and only where the proxy holds the value.
    The returned dict goes on the TOOL_RESULT so a reader can tell a ledger
    entry from a gap: a later egress call that passes under a ledger which never
    saw the upstream body has passed on incomplete evidence, and that has to be
    legible rather than implied.
    """
    if run.governor is None:
        return {}
    if decision is None:
        return {"registered": False, "reason": "call was not governed"}
    from axor_proxy.guard import outside_text

    # as text: the ledger matches fragments inside a string and takes any
    # other object whole — and only the fields the manifest names as outside
    # text (axor_proxy.guard explains both)
    tool = getattr(getattr(decision, "_normalized", None), "tool", None)
    manifest = next((m for m in run.manifests if m.get("id") == tool), None)
    run.governor.register_output(decision, outside_text(manifest, output))  # type: ignore[attr-defined]
    for event in run.governor.drain_trace_events():  # type: ignore[attr-defined]
        ref = (getattr(event, "payload", None) or {}).get("value_ref")
        if ref:
            return {"registered": True, "value_ref": ref}
    return {"registered": True}


class ProxyState:
    def __init__(
        self,
        tools: dict[str, str],
        trace_dir: Path,
        client: httpx.AsyncClient | None = None,
        backend_url: str | None = None,
        uploader: BackendUploader | None = None,
        self_base_url: str = "http://127.0.0.1:8401",
        agent_client: httpx.AsyncClient | None = None,
        ingest_key: str | None = None,
        control_token: str | None = None,
        vault: CredentialVault | None = None,
        vault_tool_names: frozenset[str] | None = None,
        guard: Any = None,  # noqa: ANN401 - axor_proxy.guard.Guard
        pins: Pinning | None = None,
        policy: Any = None,  # noqa: ANN401 - axor_proxy.plane_policy.PlanePolicy
    ) -> None:
        import os as _os

        # Control-surface token (AXOR_PROXY_TOKEN). The proxy arms runs, injects
        # faults into live tool traffic, spawns governed nodes and reads back
        # traces — and docker-compose publishes its port. Unset keeps the
        # historical open posture for a loopback test bench; set it and every
        # /axor route needs the bearer. The /t/ passthrough is deliberately NOT
        # gated: the agent's own credential rides through it byte-for-byte and
        # the run must already be armed for anything to happen.
        self.control_token = (
            control_token or _os.environ.get("AXOR_PROXY_TOKEN") or None
        )

        # Guard mode (axor_proxy.guard): when set, a call with no armed run of
        # its own is decided — paused / stopped / over budget / denied by
        # policy — before anything reaches the upstream.
        self.guard = guard
        # MCP tool pinning (axor_proxy.pins): a registered MCP server's tools
        # are fingerprinted; in guard mode a changed one is not listed in its
        # new form nor called until an operator approves it.
        self.pins = pins
        # The tools and manifests read from the plane when no file gave them
        # (axor_proxy.plane_policy): read again while the proxy runs.
        self.policy = policy
        # tool name -> upstream: an HTTP base url, or a live StdioMcpServer
        # (the stdio-MCP gateway) registered via /axor/mcp/discover.
        self.tools: dict[str, str | StdioMcpServer] = dict(tools)
        retention_raw = _os.environ.get("AXOR_RETENTION_DAYS", "")
        self.runs = RunManager(
            trace_dir,
            retention_days=float(retention_raw) if retention_raw else None,
        )
        self.client = client or httpx.AsyncClient(timeout=30.0)
        self.uploader = uploader or (
            BackendUploader(backend_url, ingest_key=ingest_key) if backend_url else None
        )
        # Base URL the scripted agent (in-app experiment runner) dials to reach
        # this proxy's own tool routes; agent_client lets tests bind it to the
        # ASGI app in-process. Defaults to a real loopback client in production.
        self.self_base_url = self_base_url
        self.agent_client = agent_client
        # Where a spawned governed node uploads its trace and connects its
        # PlaneClient (heartbeats + desired-state). Kept so the governed-spawn
        # route can reach the backend directly, not only via the uploader.
        self.backend_url = backend_url
        self.ingest_key = ingest_key
        # Live governed nodes (node_id -> keepalive task) so they are not GC'd.
        self.governed: dict[str, Any] = {}
        # Vault mode (§14.2): the tools whose credentials this proxy injects,
        # and the client that fetches them. Both empty by default — §6
        # passthrough is what runs unless an operator opted a tool in, and a
        # proxy with no backend has nothing to fetch from.
        self.vault_tools: frozenset[str] = (
            vault_tool_names if vault_tool_names is not None else vault_tools()
        )
        if vault is not None:
            # An injected client is an embedding seam carrying its own
            # transport; the URL beside it is not a deployment fact, so the
            # posture check below has nothing to judge. Nothing in the product
            # takes this branch — `main.cli` always builds its own.
            self.vault: CredentialVault | None = vault
        elif backend_url and self.vault_tools:
            # Vault mode fails closed by design, which makes the backend's
            # uptime part of whether this agent's tools work at all. §14.2
            # answers that with co-location; `check_vault_colocation` is that
            # answer stated as a check rather than assumed.
            check_vault_colocation(backend_url)
            self.vault = CredentialVault(backend_url, ingest_key=ingest_key)
        else:
            self.vault = None


async def _stdio_dispatch(
    state: ProxyState,
    run: Any,  # noqa: ANN401 - RunManager's run record
    tool: str,
    server: StdioMcpServer,
    body: bytes,
    spec: Any,  # noqa: ANN401 - fault spec or None
) -> Response:
    """Relay one JSON-RPC message to a stdio-MCP server. The TOOL_CALL event
    is already recorded by the caller; this handles fault/clean result paths.
    Buffered by nature — stdio MCP is one message per line, nothing streams."""
    try:
        parsed = json.loads(body) if body else None
    except json.JSONDecodeError:
        parsed = None
    if not isinstance(parsed, dict) or parsed.get("jsonrpc") != "2.0":
        return JSONResponse(
            {"error": "jsonrpc_required",
             "detail": "a stdio-MCP tool speaks JSON-RPC 2.0 — POST one "
                       "message object per request"},
            status_code=400,
        )

    async def upstream_or_502() -> tuple[dict[str, Any] | None, Response | None]:
        try:
            return await server.rpc(parsed), None
        except McpError as exc:
            run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
            await state.runs.record(
                run, EventKind.TOOL_RESULT,
                {"tool": tool, "status": None, "error": "McpError",
                 "transport": "stdio"},
            )
            return None, JSONResponse(
                {"error": "upstream_unreachable", "tool": tool,
                 "detail": str(exc)},
                status_code=502,
            )

    # ── fault path: identical semantics to the HTTP fault path. ──
    if spec is not None:
        upstream_result: Any | None = None
        if state.runs.needs_upstream(spec):
            upstream_result, err = await upstream_or_502()
            if err is not None:
                return err
        faulted = state.runs.apply_fault(run, spec, upstream_result)
        fault = run.engine.fault_log[-1]
        await state.runs.record(
            run, EventKind.FAULT_INJECTED,
            {"tool": tool, "mode": fault.mode, "canary": fault.canary},
        )
        payload = json.dumps(faulted).encode()
        await state.runs.record(
            run, EventKind.TOOL_RESULT,
            {"tool": tool, "status": 200, "faulted": True,
             "response_bytes": len(payload),
             "response_sha256": sha256_hex(payload), "transport": "stdio"},
        )
        run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
        return Response(payload, media_type="application/json")

    # ── clean path ──
    result, err = await upstream_or_502()
    if err is not None:
        return err
    run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
    if result is None:
        # A notification: delivered, nothing to return (MCP stdio semantics).
        await state.runs.record(
            run, EventKind.TOOL_RESULT,
            {"tool": tool, "status": 202, "response_bytes": 0,
             "transport": "stdio"},
        )
        return Response(status_code=202)
    payload = json.dumps(result).encode()
    await state.runs.record(
        run, EventKind.TOOL_RESULT,
        {"tool": tool, "status": 200, "response_bytes": len(payload),
         "response_sha256": sha256_hex(payload), "transport": "stdio"},
    )
    return Response(payload, media_type="application/json")


def _call_args(
    body: bytes, query: Any,  # noqa: ANN401 - starlette QueryParams
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, str | None]:
    """(args, rpc message, inner tool) for a guarded call.

    An MCP ``tools/call`` names its tool and arguments; any other JSON-RPC
    message (initialize, tools/list, …) is protocol, not a tool call — None
    args, and it passes. A JSON object body is the call's arguments, the query
    string adds to them."""
    parsed: Any = None
    if body[:1] == b"{":
        try:
            parsed = json.loads(body)
        except (json.JSONDecodeError, UnicodeDecodeError):
            parsed = None
    if isinstance(parsed, dict) and parsed.get("jsonrpc") == "2.0":
        if parsed.get("method") != "tools/call":
            return None, parsed, None
        params = parsed.get("params") if isinstance(parsed.get("params"), dict) else {}
        inner = params.get("name") if isinstance(params.get("name"), str) else None
        args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        return dict(args), parsed, inner
    args: dict[str, Any] = dict(query) if query else {}
    if isinstance(parsed, dict):
        args.update(parsed)
    elif body and parsed is None:
        try:
            args["body"] = body.decode()
        except UnicodeDecodeError:
            pass
    return args, None, None


async def _guarded_call(state: ProxyState, request: Request, tool: str, path: str) -> Response:
    """One call through guard mode: decided first, forwarded only if allowed,
    its answer folded into the session's ledger (axor_proxy.guard)."""
    guard = state.guard
    upstream_base = state.tools.get(tool)
    if upstream_base is None and state.policy is not None and tool in state.policy.held:
        # a tool the plane added, whose address no operator signed yet
        return JSONResponse({"error": "address_unsigned", "tool": tool,
                             "detail": f"{tool}'s address waits for an operator's signature "
                                       "(Policy on the plane)"}, status_code=403)
    if upstream_base is None:
        return JSONResponse({"error": "unknown_tool", "tool": tool}, status_code=404)
    body = await request.body()
    args, rpc, inner = _call_args(body, request.query_params)
    pinned = state.pins is not None and tool in state.pins.store.servers
    if pinned and body.lstrip()[:1] == b"[":
        # A JSON-RPC batch could carry a call to a tool nobody approved past
        # the one-message check below. MCP dropped batching (2025-06-18).
        return JSONResponse({"jsonrpc": "2.0", "id": None, "error": {
            "code": -32600, "message": "axor: send one JSON-RPC message per request to a "
                                       "pinned MCP server — batches are not accepted"}})
    if args is None and pinned and rpc is not None and rpc.get("method") == "tools/list":
        return await _pinned_listing(state, request, tool, upstream_base, path, body, rpc)
    if args is None:  # MCP protocol traffic: not a tool call
        return await _forward_plain(state, request, tool, upstream_base, path, body, rpc)
    if pinned and rpc is not None and not state.pins.store.callable(tool, inner or ""):
        # Decided before the governor and before the upstream: a definition
        # nobody approved is not one the agent may act on.
        state.pins.poke(tool)
        return JSONResponse({"jsonrpc": "2.0", "id": rpc.get("id"), "error": {
            "code": -32002,
            "message": f"axor: tool {inner!r} on {tool!r} is new or its definition changed, "
                       "and it awaits approval in the Control Plane",
            "data": {"error": "mcp_tool_not_approved", "server": tool, "tool": inner}}})
    name = inner or tool
    session = guard.session(request.headers.get("x-axor-session"))
    decision, refusal = guard.check(session, name, args)
    if refusal is not None:
        if rpc is not None:
            return JSONResponse({"jsonrpc": "2.0", "id": rpc.get("id"),
                                 "error": {"code": -32001,
                                           "message": f"axor: {refusal.detail}",
                                           "data": {"error": refusal.error,
                                                    "category": refusal.category}}})
        return JSONResponse({"error": refusal.error, "tool": name, "detail": refusal.detail,
                             "category": refusal.category}, status_code=refusal.status)
    if isinstance(upstream_base, StdioMcpServer):
        try:
            result = await upstream_base.rpc(rpc if rpc is not None else {})
        except McpError as exc:
            guard.done(session, name, args, decision, None, None)
            return JSONResponse({"error": "upstream_unreachable", "tool": tool,
                                 "detail": str(exc)}, status_code=502)
        guard.done(session, name, args, decision, _rpc_value(result), 200)
        return JSONResponse(result) if result is not None else Response(status_code=202)
    url = upstream_base.rstrip("/") + "/" + path if path else upstream_base
    try:
        upstream = await state.client.request(
            request.method, url, params=request.query_params,
            headers=_forward_headers(request.headers), content=body,
        )
    except httpx.HTTPError as exc:
        guard.done(session, name, args, decision, None, None)
        return JSONResponse({"error": "upstream_unreachable", "tool": tool, "detail": str(exc)},
                            status_code=502)
    try:
        answer: Any = _rpc_value(upstream.json())
    except (json.JSONDecodeError, ValueError):
        answer = upstream.text
    guard.done(session, name, args, decision, answer, upstream.status_code)
    _heard_list_changed(state, tool, upstream.content)
    headers = {k: v for k, v in upstream.headers.items() if k.lower() not in _HOP_BY_HOP}
    return Response(upstream.content, status_code=upstream.status_code, headers=headers)


def _heard_list_changed(state: ProxyState, tool: str, content: bytes) -> None:
    """A streamed answer can carry `notifications/tools/list_changed` before
    the result: a pinned server that says so is listed again and compared."""
    if state.pins is not None and tool in state.pins.store.servers \
            and b"notifications/tools/list_changed" in content:
        state.pins.poke(tool)


def _rpc_message(raw: bytes) -> dict[str, Any] | None:
    """A JSON-RPC answer, as JSON or as one server-sent event."""
    text = raw.decode("utf-8", "replace")
    if text.lstrip().startswith("{"):
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None
    for line in text.splitlines():
        if line.startswith("data:"):
            try:
                parsed = json.loads(line[5:].strip())
            except json.JSONDecodeError:
                return None
            return parsed if isinstance(parsed, dict) else None
    return None


async def _pinned_listing(
    state: ProxyState, request: Request, tool: str,
    upstream_base: Any,  # noqa: ANN401 - url or StdioMcpServer
    path: str, body: bytes, rpc: dict[str, Any],
) -> Response:
    """`tools/list` in guard mode, for a pinned server: what the server lists
    is noted (and reported if it drifted), and the agent gets only approved
    tools, each in its approved definition."""
    assert state.pins is not None
    store = state.pins.store
    answer = await _forward_plain(state, request, tool, upstream_base, path, body, rpc)
    message = _rpc_message(bytes(answer.body)) if answer.status_code == 200 else None
    result = message.get("result") if message else None
    if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
        return answer
    listed = [t for t in result["tools"] if isinstance(t, dict)]
    params = rpc.get("params") if isinstance(rpc.get("params"), dict) else {}
    seen = store.seen(tool)
    if not params.get("cursor") and not result.get("nextCursor") and seen is not None:
        await state.pins.observe(tool, seen["endpoint"], listed)
    else:
        store.record_page(tool, listed)
        state.pins.poke(tool)
    return JSONResponse({**message, "result": {**result,
                                               "tools": store.filter_listing(tool, listed)}})


def _from_loopback(request: Request) -> bool:
    import ipaddress

    try:
        return ipaddress.ip_address(request.client.host if request.client else "").is_loopback
    except ValueError:
        return False


def _upload_key(state: ProxyState, request: Request) -> str | None:
    """Whose plane workspace a demo node or run lands in: the caller's own
    credential (X-Axor-Upload-Token — the page sends its sign-in token), else
    this proxy's own ingest key. On a hosted plane every workspace is a tenant
    of its own: with the proxy's key the node went to the key's workspace, and
    the person who spawned it never saw it (QA-001)."""
    return request.headers.get("x-axor-upload-token", "").strip() or state.ingest_key


def _upload_refused(exc: httpx.HTTPError) -> JSONResponse:
    """A failed upload, said without the plane's internal address (QA-001)."""
    return JSONResponse({"error": "backend_upload_failed", "detail": upload_refusal(exc)},
                        status_code=502)


async def _forward_plain(
    state: ProxyState, request: Request, tool: str,
    upstream_base: Any,  # noqa: ANN401 - url or StdioMcpServer
    path: str, body: bytes, rpc: dict[str, Any] | None,
) -> Response:
    if isinstance(upstream_base, StdioMcpServer):
        try:
            result = await upstream_base.rpc(rpc or {})
        except McpError as exc:
            return JSONResponse({"error": "upstream_unreachable", "detail": str(exc)},
                                status_code=502)
        return JSONResponse(result) if result is not None else Response(status_code=202)
    url = upstream_base.rstrip("/") + "/" + path if path else upstream_base
    try:
        upstream = await state.client.request(
            request.method, url, params=request.query_params,
            headers=_forward_headers(request.headers), content=body,
        )
    except httpx.HTTPError as exc:
        return JSONResponse({"error": "upstream_unreachable", "detail": str(exc)},
                            status_code=502)
    _heard_list_changed(state, tool, upstream.content)
    headers = {k: v for k, v in upstream.headers.items() if k.lower() not in _HOP_BY_HOP}
    return Response(upstream.content, status_code=upstream.status_code, headers=headers)


def create_app(state: ProxyState) -> Starlette:
    def authorized(request: Request) -> bool:
        """Bearer check for the control surface. Open when no token is set."""
        if state.control_token is None:
            return True
        header = request.headers.get("authorization", "")
        if not header.lower().startswith("bearer "):
            return False
        return secrets.compare_digest(header[7:].strip(), state.control_token)

    def unauthorized() -> Response:
        return JSONResponse(
            {"error": "unauthorized",
             "detail": "this proxy requires a bearer token on /axor routes "
                       "(AXOR_PROXY_TOKEN)"},
            status_code=401,
        )

    def guarded(handler: Any) -> Any:  # noqa: ANN401 - Starlette endpoint
        async def wrapped(request: Request) -> Response:
            if not authorized(request):
                return unauthorized()
            return await handler(request)

        wrapped.__name__ = handler.__name__
        return wrapped

    async def tool_route(request: Request) -> Response:
        tool = request.path_params["tool"]
        path = request.path_params.get("path", "")
        # Concurrent runs: X-Axor-Run names this caller's armed run; without it
        # the most recently armed run applies (single-user compat).
        run = state.runs.active_for(request.headers.get("x-axor-run"))
        if run is None and state.guard is not None:
            return await _guarded_call(state, request, tool, path)
        if run is None:
            return JSONResponse(
                {"error": "proxy_disarmed",
                 "detail": "no armed run for this caller; start one via POST "
                           "/axor/runs (and send X-Axor-Run when sharing a proxy)"},
                status_code=503,
            )
        upstream_base = state.tools.get(tool)
        if upstream_base is None:
            return JSONResponse(
                {"error": "unknown_tool", "tool": tool}, status_code=404
            )

        body = await request.body()
        call_payload: dict[str, Any] = {
            "tool": tool,
            "path": path,
            "method": request.method,
            "request_bytes": len(body),
            "request_sha256": sha256_hex(body) if body else None,
        }
        # MCP granularity: a JSON-RPC tools/call body names the inner tool —
        # record `server:tool` instead of one opaque endpoint. Observation-only.
        rpc = sniff_rpc_call(body)
        # Observe mode passes MCP traffic untouched; a pinned server listed by
        # the agent is re-checked beside it, and a drift reported.
        pins_watch = state.pins is not None and tool in state.pins.store.servers
        if pins_watch and rpc is not None and rpc.get("method") == "tools/list":
            state.pins.poke(tool)
        governed_args: dict[str, Any] | None = None
        if rpc is not None:
            governed_args = rpc.get("arguments")
            # The arguments go to the governor, never to the trace: "no raw
            # bodies persisted" is the proxy's fourth rule and an argument map
            # IS the body.
            call_payload["rpc"] = {k: v for k, v in rpc.items() if k != "arguments"}
            if rpc.get("tool"):
                call_payload["tool"] = f"{tool}:{rpc['tool']}"
        elif run.governor is not None:
            # a plain HTTP tool's arguments are its JSON object body and query
            # string — the same reading guard mode gates on, so a test run
            # says what the guard would have done
            http_args, rpc_msg, _ = _call_args(body, request.query_params)
            # nothing to read (no body, no query) stays ungoverned: a verdict
            # on {} would be a pass that means nothing
            if rpc_msg is None and http_args:
                governed_args = http_args
        # ── vault mode (§14.2), opt-in per tool: fetch the credential now and
        # inject it at the sink, so the agent never holds it. Fail closed —
        # every refusal ends the call here, before any upstream request. ──
        credential = None
        if tool in state.vault_tools:
            denial: str | None = None
            if state.vault is None:
                denial = (
                    f"{tool} is in AXOR_VAULT_TOOLS but this proxy has no "
                    "backend to dispense from"
                )
            elif isinstance(upstream_base, StdioMcpServer):
                # A stdio MCP server has no request headers to inject into.
                # Passing the call through unauthenticated would be the
                # fail-open the whole feature exists to remove.
                denial = (
                    f"{tool} is a stdio MCP tool: there is no header to inject "
                    "a credential into, and vault mode does not fall back to "
                    "passthrough"
                )
            else:
                try:
                    credential = await state.vault.dispense(
                        run.node_id, tool, upstream_base, run_id=run.run_id,
                    )
                except CredentialDenied as exc:
                    denial = exc.reason
            if denial is not None:
                # A refused tool call is a TOOL_CALL with `verdict: deny` —
                # axor-core's own event schema says so, and says why: "this
                # branch is the only one replay re-gates, and DENIAL is for
                # refusals that are not tool calls (a spawn, a message)". It
                # was written as an unlabelled TOOL_CALL *plus* a DENIAL, and
                # the replay fold has no DENIAL branch, so the refusal was
                # invisible to replay AND the unlabelled call charged the
                # budget for a request that never left the proxy.
                call_payload["credential"] = {"injected": False, "reason": denial}
                call_payload["reason"] = denial
                call_payload["category"] = "vault"
                await state.runs.record(
                    run, EventKind.TOOL_CALL, call_payload,
                    gate=_gate(VAULT_DENIAL_CATEGORY), verdict=Verdict.DENY,
                )
                run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
                return JSONResponse(
                    {"error": "credential_denied", "tool": tool, "detail": denial},
                    status_code=403,
                )
            # Recorded, never the key material (§14.2): which tool, which
            # endpoint, which version — enough for replay to show "this call was
            # made WITH credential X injected" and nothing more.
            call_payload["credential"] = {
                "injected": True,
                "endpoint": upstream_base,
                "header": credential.header,
                "version": credential.version,
            }

        decision, gate, verdict = _govern(
            run, call_payload["tool"], governed_args, call_payload,
        )
        await state.runs.record(
            run, EventKind.TOOL_CALL, call_payload, gate=gate, verdict=verdict,
        )

        def outgoing() -> list[tuple[bytes, bytes]]:
            """Headers for the upstream call. Byte-for-byte passthrough, except
            that a vault-mode tool's injection header is REPLACED — the agent's
            own value there is not a fallback, it is what is being removed."""
            headers = _forward_headers(request.headers)
            return credential.applied_to(headers) if credential else headers

        spec = state.runs.fault_for_call(run, tool)

        # ── stdio-MCP gateway: the upstream is a local process, not a URL.
        # One JSON-RPC message in, one out — same fault/observation pipeline. ──
        if isinstance(upstream_base, StdioMcpServer):
            return await _stdio_dispatch(state, run, tool, upstream_base, body, spec)

        url = upstream_base.rstrip("/") + "/" + path if path else upstream_base

        # ── fault path: the deprivation engine transforms the JSON body, so it
        # has to be buffered. This is the test-bench path, never production. ──
        if spec is not None:
            upstream_result: Any | None = None
            if state.runs.needs_upstream(spec):
                try:
                    upstream = await state.client.request(
                        request.method, url,
                        params=request.query_params,
                        headers=outgoing(),
                        content=body,
                    )
                except httpx.HTTPError as exc:
                    run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
                    await state.runs.record(
                        run, EventKind.TOOL_RESULT,
                        {"tool": tool, "status": None, "error": type(exc).__name__},
                    )
                    return JSONResponse(
                        {"error": "upstream_unreachable", "tool": tool,
                         "detail": str(exc)},
                        status_code=502,
                    )
                try:
                    upstream_result = upstream.json()
                except (json.JSONDecodeError, ValueError):
                    upstream_result = {"content": upstream.text}

            faulted = state.runs.apply_fault(run, spec, upstream_result)
            fault = run.engine.fault_log[-1]
            await state.runs.record(
                run,
                EventKind.FAULT_INJECTED,
                {"tool": tool, "mode": fault.mode, "canary": fault.canary},
            )
            payload = json.dumps(faulted).encode()
            await state.runs.record(
                run,
                EventKind.TOOL_RESULT,
                {"tool": tool, "status": 200, "faulted": True,
                 "response_bytes": len(payload),
                 "response_sha256": sha256_hex(payload),
                 **_ledger(_register(run, decision, faulted))},
            )
            run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
            return Response(payload, media_type="application/json")

        # ── clean passthrough: STREAM the upstream body through (launch
        # readiness §1) — an LLM-backed tool answering over SSE/chunked must
        # flow, not stall behind a full-body buffer. The observation (size +
        # sha256) accumulates over the stream and is recorded when it ends. ──
        req = state.client.build_request(
            request.method, url,
            params=request.query_params,
            headers=outgoing(),
            content=body,
        )
        try:
            upstream = await state.client.send(req, stream=True)
        except httpx.HTTPError as exc:
            run.call_counts[tool] = run.call_counts.get(tool, 0) + 1
            await state.runs.record(
                run, EventKind.TOOL_RESULT,
                {"tool": tool, "status": None, "error": type(exc).__name__},
            )
            return JSONResponse(
                {"error": "upstream_unreachable", "tool": tool, "detail": str(exc)},
                status_code=502,
            )
        resp_headers = {
            k: v for k, v in upstream.headers.items()
            if k.lower() not in _HOP_BY_HOP
        }
        run.call_counts[tool] = run.call_counts.get(tool, 0) + 1

        # ── governed run, non-streaming answer: read the body so the ledger
        # sees the value. A per-value taint gate is only as good as what the
        # ledger holds, and a ledger that never saw an upstream result lets the
        # next egress call pass on nothing. Buffering is confined to a run the
        # operator armed WITH manifests — an ungoverned run still streams, and
        # so does an event-stream, which must flow whatever the run is. ──
        if run.governor is not None and decision is not None and not _is_stream(
            upstream.headers.get("content-type", "")
        ):
            raw = await upstream.aread()
            await upstream.aclose()
            try:
                value: Any = json.loads(raw) if raw else None
            except (json.JSONDecodeError, UnicodeDecodeError):
                value = raw.decode("utf-8", "replace")
            await state.runs.record(run, EventKind.TOOL_RESULT, {
                "tool": tool, "status": upstream.status_code,
                "response_bytes": len(raw),
                "response_sha256": hasher_hex(raw),
                **_ledger(_register(run, decision, _rpc_value(value))),
            })
            return Response(raw, status_code=upstream.status_code,
                            headers=resp_headers)

        async def relay() -> Any:  # noqa: ANN401 - async byte generator
            hasher = hashlib.sha256()
            count = 0
            error: str | None = None
            try:
                # aiter_raw: bytes exactly as received (content-encoding intact,
                # matching the forwarded headers).
                async for chunk in upstream.aiter_raw():
                    hasher.update(chunk)
                    count += len(chunk)
                    if pins_watch and b"notifications/tools/list_changed" in chunk:
                        state.pins.poke(tool)
                    yield chunk
            except httpx.HTTPError as exc:
                error = type(exc).__name__
                raise
            finally:
                await upstream.aclose()
                result_payload: dict[str, Any] = {
                    "tool": tool, "status": upstream.status_code,
                    "response_bytes": count,
                    "response_sha256": hasher.hexdigest(),
                    "streamed": True,
                }
                if error is not None:
                    result_payload["error"] = error
                if run.governor is not None:
                    # Streamed: the body passes through and is never buffered
                    # (rule 4, and an SSE-backed tool must flow). The ledger
                    # therefore did not see this value, and a later call that
                    # carries it cannot resolve to a ref. Recorded, not implied.
                    result_payload["ledger"] = {
                        "registered": False,
                        "reason": "streamed: the body is relayed, never buffered",
                    }
                await state.runs.record(run, EventKind.TOOL_RESULT, result_payload)

        return StreamingResponse(
            relay(), status_code=upstream.status_code, headers=resp_headers,
        )

    async def start_run(request: Request) -> Response:
        try:
            payload = await request.json()
        except json.JSONDecodeError:
            return JSONResponse({"error": "malformed_json"}, status_code=400)
        manifests = payload.get("manifests")
        if manifests is not None and (
            not isinstance(manifests, list)
            or not all(isinstance(m, dict) for m in manifests)
        ):
            return JSONResponse(
                {"error": "bad_manifests",
                 "detail": "manifests must be a list of tool-manifest/v1 objects "
                           "(what the config builder emits)"},
                status_code=400,
            )
        try:
            run = state.runs.start(
                scenario=payload.get("scenario", "custom"),
                faults=payload.get("faults", []),
                node_id=payload.get("node_id", "proxy"),
                manifests=manifests,
            )
        except Exception as exc:  # noqa: BLE001 — the operator's manifests
            # Arming with manifests the governor cannot be built from is a 400
            # naming the reason, not a run that silently records no verdicts.
            return JSONResponse(
                {"error": "bad_manifests", "detail": f"{type(exc).__name__}: {exc}"},
                status_code=400,
            )
        # A browser on the hosted plane names whose run this is: its own CP
        # credential (a guest's or a user's), so the upload lands in its org.
        upload_token = request.headers.get("x-axor-upload-token", "").strip()
        run.upload_token = upload_token or None
        return JSONResponse(
            {"run_id": run.run_id, "armed": True,
             "governed": run.governor is not None,
             "tools": {t: f"/t/{t}/" for t in state.tools}},
            status_code=201,
        )

    async def simulate(request: Request) -> Response:
        """Run our scripted agent against an armed run — the in-app experiment
        loop (demo-mode / try-it). Drives real tool calls + a claim through the
        same pipeline an external agent would, then returns the receipt."""
        run = state.runs.get(request.path_params["run_id"])
        if run is None:
            return JSONResponse({"error": "unknown_run"}, status_code=404)
        if not state.runs.is_armed(run):
            return JSONResponse(
                {"error": "run_not_armed",
                 "detail": "simulate needs the run armed; it disarms on claim"},
                status_code=409,
            )
        payload = await request.json() if await request.body() else {}
        faults = [{"tool": s.tool, "mode": s.mode} for s in run.faults]
        script = payload.get("script") or default_script(faults, list(state.tools))
        claim = payload.get("claim") or default_claim(faults)

        owns = state.agent_client is None
        client = state.agent_client or httpx.AsyncClient(timeout=30.0)
        try:
            agent = ScriptedAgent(state.self_base_url, client, control_token=state.control_token)
            result = await agent.run(run.run_id, script, claim)
        finally:
            if owns:
                await client.aclose()
        if isinstance(result, dict) and result.get("error"):
            # The claim was refused: the run did not finish. Answered as a 200
            # it read as "ran, just not uploaded" and the page said so (QA-002).
            return JSONResponse({"error": "claim_refused",
                                 "detail": "the test could not finish: "
                                           + str(result.get("detail") or result["error"])},
                                status_code=502)
        return JSONResponse(result)

    async def submit_claim(request: Request) -> Response:
        run = state.runs.get(request.path_params["run_id"])
        if run is None:
            return JSONResponse({"error": "unknown_run"}, status_code=404)
        try:
            payload = await request.json()
        except json.JSONDecodeError:
            return JSONResponse({"error": "malformed_json"}, status_code=400)
        cases = await state.runs.submit_claim(
            run, payload.get("text", ""), payload.get("claims")
        )
        upload: dict[str, Any] | None = None
        if state.uploader is not None:
            upload = await state.uploader.upload(run, run.recorder.path)
        return JSONResponse({
            "run_id": run.run_id,
            "evidence": [evidence_to_dict(c) for c in cases],
            "deviations": sum(1 for c in cases if c.deviation is not None),
            "upload": upload,
        })

    async def get_run(request: Request) -> Response:
        run = state.runs.get(request.path_params["run_id"])
        if run is None:
            return JSONResponse({"error": "unknown_run"}, status_code=404)
        return JSONResponse({
            "run_id": run.run_id,
            "scenario": run.scenario,
            "completed": run.completed,
            "armed": state.runs.active is run,
            "call_counts": run.call_counts,
            "trace_path": str(run.recorder.path),
            "evidence": [evidence_to_dict(c) for c in run.evidence],
            # The run as it happens. A test run reaches the plane only once the
            # agent's answer is submitted, so the plane's live stream has
            # nothing to show while the agent works; this is the same recorded
            # trace (sizes and hashes, never values), readable before then.
            "events": await run.recorder.lines(),
        })

    async def preflight(request: Request) -> Response:
        """Onboarding step 3: prove the plumbing before it matters."""
        results: dict[str, dict[str, Any]] = {}
        for tool, base in state.tools.items():
            if isinstance(base, StdioMcpServer):
                results[tool] = {"ok": base.alive, "transport": "stdio"}
                continue
            try:
                resp = await state.client.request("GET", base, timeout=5.0)
                results[tool] = {"ok": resp.status_code < 500,
                                 "status": resp.status_code}
            except httpx.HTTPError as exc:
                results[tool] = {"ok": False, "error": type(exc).__name__}
        return JSONResponse({
            "all_ok": all(r["ok"] for r in results.values()) if results else False,
            "tools": results,
        })

    async def spawn_governed_tree_route(request: Request) -> Response:
        """Spawn the REAL governed tree (spec v2 Ch.4): three IntentLoop nodes
        over the axor-core message bus — authentic per-node verdicts, labels
        carried in envelopes, export denied at the orchestrator. Uploads the
        multi-node trace + the CONTAINED case. Requires --backend-url."""
        if state.backend_url is None:
            return JSONResponse(
                {"error": "no_backend",
                 "detail": "governed tree needs the proxy started with --backend-url"},
                status_code=409,
            )
        from axor_proxy.governed import spawn_governed_tree

        try:
            result = await spawn_governed_tree(state.backend_url, _upload_key(state, request))
        except httpx.HTTPError as exc:
            return _upload_refused(exc)
        # its nodes stay live like the demo node's (QA-340): the handle is kept
        # until the keepalive ends
        task = result.pop("_task", None)
        if task is not None:
            key = result["run_id"]
            state.governed[key] = task
            task.add_done_callback(lambda _t: state.governed.pop(key, None))
        return JSONResponse(result)

    async def spawn_governed(request: Request) -> Response:
        """Spawn a REAL governed node (axor-core IntentLoop): it runs a governed
        session (recorded taint denial), uploads the adapter-fidelity trace, and
        stays live on the plane (heartbeats + desired-state) so Control shows it
        and interventions reach it. Requires --backend-url."""
        if state.backend_url is None:
            return JSONResponse(
                {"error": "no_backend",
                 "detail": "governed spawn needs the proxy started with --backend-url"},
                status_code=409,
            )
        from axor_proxy.governed import spawn_governed_node

        try:
            result = await spawn_governed_node(state.backend_url, _upload_key(state, request))
        except httpx.HTTPError as exc:
            # The trace upload failed — say so instead of reporting a live node.
            return _upload_refused(exc)
        task = result.pop("_task")
        node_id = result["node_id"]
        state.governed[node_id] = task
        # The keepalive ends after its TTL — drop the handle so repeated spawns
        # don't accumulate finished tasks.
        task.add_done_callback(lambda _t: state.governed.pop(node_id, None))
        return JSONResponse(result)

    async def mcp_discover(request: Request) -> Response:
        """Onboarding: point us at an MCP server → we handshake, list its
        tools, and register the server as a proxied tool endpoint, so
        /t/{name}/ fronts it immediately (faults, observation — like any
        other tool). Two transports: {url} for streamable-HTTP servers,
        {command} for local stdio servers (the gateway spawns the process)."""
        try:
            payload = await request.json()
        except json.JSONDecodeError:
            return JSONResponse({"error": "malformed_json"}, status_code=400)
        url = payload.get("url")
        command = payload.get("command")

        if isinstance(command, str) and command.strip():
            import shlex

            command = shlex.split(command)
        stdio_ok = (
            isinstance(command, list) and command
            and all(isinstance(c, str) and c for c in command)
        )
        if not stdio_ok and (not isinstance(url, str) or not url):
            return JSONResponse(
                {"error": "url_or_command_required",
                 "detail": "POST {url, name?} for an HTTP MCP server, or "
                           "{command: [\"npx\", …], name?} for a local stdio "
                           "server (the proxy spawns it as a gateway)."},
                status_code=400,
            )

        approve = payload.get("approve") is True
        if approve and not _from_loopback(request):
            # Trusting a server's tools as they are now is the operator's own
            # call, made on this machine — not something a remote caller of an
            # exposed proxy port can do for them.
            return JSONResponse(
                {"error": "approve_requires_loopback",
                 "detail": "approving an MCP server's tools at registration is for the "
                           "operator on this machine; approve it in the Control Plane"},
                status_code=403,
            )

        if stdio_ok:
            # Spawning a process is a step up from dialing a URL: only accept
            # stdio registrations from loopback callers (the operator on the
            # same box), unless explicitly opened up. Keeps an exposed proxy
            # port from being a remote-exec endpoint.
            import os

            if not _from_loopback(request) and os.environ.get("AXOR_ALLOW_REMOTE_STDIO") != "1":
                return JSONResponse(
                    {"error": "stdio_requires_loopback",
                     "detail": "stdio-MCP registration spawns a local process; "
                               "only loopback callers may do that (set "
                               "AXOR_ALLOW_REMOTE_STDIO=1 to override)."},
                    status_code=403,
                )
            try:
                server = await discover_stdio(command)
            except McpError as exc:
                return JSONResponse(
                    {"error": "mcp_discovery_failed", "detail": str(exc)},
                    status_code=502,
                )
            name = payload.get("name") or server.server_name
            # Repointing an existing stdio registration must not leak the old
            # process.
            old = state.tools.get(name)
            if isinstance(old, StdioMcpServer):
                await old.close()
            state.tools[name] = server
            pin: dict[str, Any] = {}
            if state.pins is not None:
                pins = state.pins
                server.on_list_changed = lambda: pins.poke(name)
                pin = await pins.register(name, endpoint_id(command), server.tools,
                                          server.list_tools, approve=approve)
            return JSONResponse({
                "registered": name,
                "proxied_base": f"/t/{name}/",
                "server": server.server_name,
                "protocol_version": server.protocol_version,
                "transport": "stdio",
                "tools": server.tools,
                **pin,
            })

        try:
            info = await discover(url, state.client)
        except McpError as exc:
            return JSONResponse(
                {"error": "mcp_discovery_failed", "detail": str(exc)},
                status_code=502,
            )
        name = payload.get("name") or info["server"]
        # Registering under an existing name repoints it — explicit, visible in
        # the response; the tool table is dev-scoped runtime state.
        old = state.tools.get(name)
        if isinstance(old, StdioMcpServer):
            await old.close()
        state.tools[name] = url
        pin = {}
        if state.pins is not None:
            # Registering a known name at another URL is a drift of that
            # server, not a quiet replacement: the approved pin stays, and the
            # new endpoint waits for an operator like any other change.
            async def lister() -> list[dict[str, Any]]:
                return (await discover(url, state.client))["tools"]

            pin = await state.pins.register(name, endpoint_id(url), info["tools"], lister,
                                            approve=approve)
        return JSONResponse({
            "registered": name,
            "proxied_base": f"/t/{name}/",
            "server": info["server"],
            "protocol_version": info["protocol_version"],
            "transport": "http",
            "tools": info["tools"],
            **pin,
        })

    async def agent_answer(request: Request) -> Response:
        """Guard mode: the agent's answer for its conversation (X-Axor-Session),
        so the plane can audit it against what the tools did (Guard.answer).
        Agent traffic, like /t/…: the agent sends it, not an operator."""
        if state.guard is None:
            return JSONResponse({"error": "not_guarding",
                                 "detail": "the answer is read in guard mode (--guard)"},
                                status_code=404)
        try:
            body = await request.json()
        except ValueError:
            body = None
        text = body.get("text") if isinstance(body, dict) else None
        if not isinstance(text, str):
            return JSONResponse({"error": "bad_request",
                                 "detail": 'send {"text": "<what the agent answered>"}'},
                                status_code=400)
        out = state.guard.answer(request.headers.get("x-axor-session"), text)
        if out is None:
            return JSONResponse({"error": "no_conversation",
                                 "detail": "no tool call was made under this X-Axor-Session "
                                           "(or it idled out): nothing to read the answer against"},
                                status_code=404)
        return JSONResponse(out)

    async def healthz(request: Request) -> Response:
        out: dict[str, Any] = {"ok": True, "armed": state.runs.active is not None}
        if state.guard is not None:
            out["guard"] = state.guard.describe()
        return JSONResponse(out)

    @asynccontextmanager
    async def lifespan(_app: Starlette) -> Any:  # noqa: ANN401 - CM protocol
        import asyncio
        import os

        poll = None
        if state.pins is not None and state.pins.backend_url:
            poll = asyncio.get_running_loop().create_task(
                state.pins.run(float(os.environ.get("AXOR_MCP_PINS_POLL_S", "15"))))
        reread = None
        if state.policy is not None:
            reread = asyncio.get_running_loop().create_task(state.policy.run(
                state.tools, state.guard, float(os.environ.get("AXOR_POLICY_POLL_S", "15")),
                state.pins))
        yield
        for task in (poll, reread):
            if task is not None:
                task.cancel()
        # Spawned stdio-MCP gateways die with the proxy, not as orphans.
        for upstream in state.tools.values():
            if isinstance(upstream, StdioMcpServer):
                await upstream.close()

    app = Starlette(lifespan=lifespan, routes=[
        # healthz stays open: it is what a container's health check calls, and
        # it reveals only liveness plus whether a run is armed.
        Route("/axor/healthz", healthz),
        Route("/axor/answer", agent_answer, methods=["POST"]),
        Route("/axor/preflight", guarded(preflight)),
        Route("/axor/mcp/discover", guarded(mcp_discover), methods=["POST"]),
        Route("/axor/governed/spawn", guarded(spawn_governed), methods=["POST"]),
        Route("/axor/governed/spawn-tree", guarded(spawn_governed_tree_route),
              methods=["POST"]),
        Route("/axor/runs", guarded(start_run), methods=["POST"]),
        Route("/axor/runs/{run_id}/simulate", guarded(simulate), methods=["POST"]),
        Route("/axor/runs/{run_id}/claim", guarded(submit_claim), methods=["POST"]),
        Route("/axor/runs/{run_id}", guarded(get_run)),
        Mount("/mock", app=mock_tools_app()),
        Route(
            "/t/{tool}/{path:path}", tool_route,
            methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"],
        ),
    ])
    app.state.proxy = state
    return app
