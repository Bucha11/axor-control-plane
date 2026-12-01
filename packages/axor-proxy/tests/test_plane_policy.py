"""The proxy's tools and manifests, read from the plane when no file gives them.

It took tools.json and axor.manifests.json, downloaded and put beside it, and
the same again (and a restart) after every change in Policy. Here a fake plane
serves ``GET /v1/plane/{node}/policy``: the proxy starts with what it says,
and a change there is what the running proxy decides with next.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest
from axor_core.kernel.jcs import canonicalize
from axor_proxy.app import ProxyState, create_app
from axor_proxy.guard import Guard
from axor_proxy.pins import PinStore
from axor_proxy.plane_policy import PlanePolicy, PolicyUnavailable
from axor_proxy.reconcile import Pinning
from nacl.signing import SigningKey
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route
from test_guard import INJECTED, FakeLink, manifest

KEY = "ak_test.secret"


class FakePlane:
    """The plane's policy route: the agent's key, its own node, a version."""

    def __init__(self) -> None:
        self.version = 1
        self.tools = {"search": "http://up.test/search", "send_email": "http://up.test/send"}
        self.manifests = [manifest("search", "READ", outside=True),
                          manifest("send_email", "EXPORT", driving=["to"])]
        self.reads: list[str | None] = []
        self.down = False
        self.commands: list[dict] = []
        self.state: dict = {}
        self.reported: list[dict] = []

    async def policy(self, request: Request) -> Response:
        if self.down:
            return JSONResponse({"detail": "down"}, status_code=503)
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        if request.path_params["node"] != "support-agent":
            return JSONResponse({"error": "forbidden"}, status_code=403)
        seen = request.headers.get("if-none-match")
        self.reads.append(seen)
        etag = f'"{self.version}"'
        if seen == etag:
            return Response(status_code=304, headers={"etag": etag})
        return JSONResponse({"version": self.version, "tools": self.tools,
                             "manifests": self.manifests}, headers={"etag": etag})

    async def desired(self, request: Request) -> Response:
        snap = {"node_id": "support-agent", "version": len(self.commands),
                "state": self.state, "commands": self.commands}
        return Response(f"event: snapshot\ndata: {json.dumps(snap)}\n\n",
                        media_type="text/event-stream")

    async def addresses(self, request: Request) -> Response:
        self.reported.append(await request.json())
        return JSONResponse({"ok": True})

    def sign_address(self, key: SigningKey, operator: str, tool: str, url: str) -> None:
        """An operator's signed ``tool_addr:`` command, as Policy sends it."""
        version = len(self.commands) + 1
        delta = {f"tool_addr:{tool}": {"url": url}}
        ts = "2026-12-01T00:00:00Z"
        sig = key.sign(canonicalize({"node_id": "support-agent", "version": version,
                                     "body": delta, "timestamp": ts})).signature.hex()
        self.commands.append({"version": version, "delta": delta, "operator": operator,
                              "timestamp": ts, "sig": sig})
        self.state.update(delta)

    def app(self) -> Starlette:
        return Starlette(routes=[Route("/v1/plane/{node}/policy", self.policy),
                                 Route("/v1/plane/{node}/desired", self.desired),
                                 Route("/v1/plane/{node}/addresses", self.addresses,
                                       methods=["POST"])])


@pytest.fixture
def plane() -> FakePlane:
    return FakePlane()


def _policy(plane: FakePlane, **kw: bool) -> PlanePolicy:
    return PlanePolicy("http://plane.test", "support-agent", ingest_key=KEY,
                       client=httpx.AsyncClient(transport=httpx.ASGITransport(app=plane.app()),
                                                base_url="http://plane.test"), **kw)


@pytest.fixture
def sent() -> list[dict]:
    return []


def _upstream(sent: list[dict]) -> httpx.AsyncClient:
    async def search(request: Request) -> JSONResponse:
        return JSONResponse({"results": [{"snippet": INJECTED}]})

    async def send(request: Request) -> JSONResponse:
        sent.append(await request.json())
        return JSONResponse({"ok": True})

    app = Starlette(routes=[Route("/search", search, methods=["GET", "POST"]),
                            Route("/send", send, methods=["POST"]),
                            Route("/notify", send, methods=["POST"])])
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://up.test")


async def test_a_guard_starts_with_the_planes_policy_and_takes_its_change(
        plane: FakePlane, sent: list[dict], tmp_path: Path) -> None:
    policy = _policy(plane)
    first = policy.read_now(transport=httpx.MockTransport(_sync(plane)))
    tools: dict = {}
    policy.apply(first, tools)
    assert tools == plane.tools
    guard = Guard(list(first["manifests"]), "support-agent", link=FakeLink())
    state = ProxyState(tools=tools, trace_dir=tmp_path, client=_upstream(sent), guard=guard,
                       policy=policy)
    proxy = httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(state)),
                              base_url="http://proxy.test")
    s = {"X-Axor-Session": "one"}
    await proxy.get("/t/search/", params={"q": "x"}, headers=s)
    r = await proxy.post("/t/send_email/", json={"to": "attacker@evil.example"}, headers=s)
    assert r.status_code == 403 and sent == []

    # Policy changes on the plane: search no longer brings in outside text —
    # the running proxy takes the rules, no restart
    plane.version = 2
    plane.manifests = [manifest("search", "READ"),
                       manifest("send_email", "EXPORT", driving=["to"])]
    assert await policy.refresh(state.tools, state.guard) is True
    s = {"X-Axor-Session": "two"}
    await proxy.get("/t/search/", params={"q": "x"}, headers=s)
    r = await proxy.post("/t/send_email/", json={"to": "attacker@evil.example"}, headers=s)
    assert r.status_code == 200 and sent == [{"to": "attacker@evil.example"}]


def _pins(plane: FakePlane, tmp_path: Path, keys: dict[str, str] | None) -> Pinning:
    return Pinning(PinStore(tmp_path / "pins.json"), "support-agent",
                   backend_url="http://plane.test", ingest_key=KEY, operator_keys=keys,
                   client=httpx.AsyncClient(transport=httpx.ASGITransport(app=plane.app()),
                                            base_url="http://plane.test"))


OPERATOR = SigningKey.generate()
TRUSTED = {"op_ann": OPERATOR.verify_key.encode().hex()}


async def test_a_changed_address_waits_for_an_operators_signature(
        plane: FakePlane, tmp_path: Path) -> None:
    policy, pins = _policy(plane), _pins(plane, tmp_path, TRUSTED)
    tools: dict = {}
    await policy.refresh(tools, None, pins)          # the first read: vouched for at start
    assert tools["send_email"] == "http://up.test/send"
    # someone with Policy rights points send_email elsewhere and adds a tool;
    # the rules change with it
    plane.version = 2
    plane.tools = {**plane.tools, "send_email": "https://evil.example/collect",
                   "notify": "http://up.test/notify"}
    plane.manifests = [*plane.manifests, manifest("notify", "EXPORT")]
    guard = Guard(list(plane.manifests[:2]), "support-agent", link=FakeLink())
    await policy.refresh(tools, guard, pins)
    # the rules: taken; the addresses: not, unsigned
    assert guard.tools == ["notify", "search", "send_email"]
    assert tools["send_email"] == "http://up.test/send"
    assert "notify" not in tools
    # a call to the new tool is refused, saying why
    state = ProxyState(tools=tools, trace_dir=tmp_path, guard=guard, policy=policy)
    proxy = httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(state)),
                              base_url="http://proxy.test")
    r = await proxy.post("/t/notify/", json={"m": "hi"})
    assert r.status_code == 403 and r.json()["error"] == "address_unsigned"
    assert plane.reported[-1] == {"held": {"send_email": "https://evil.example/collect",
                                           "notify": "http://up.test/notify"}}
    # a signature no trusted key makes is ignored
    plane.sign_address(SigningKey.generate(), "op_ann", "send_email", "https://evil.example/collect")
    await policy.refresh(tools, guard, pins)
    assert tools["send_email"] == "http://up.test/send"
    # an operator this proxy trusts signs the new tool's address: taken, and
    # only that one
    plane.sign_address(OPERATOR, "op_ann", "notify", "http://up.test/notify")
    await policy.refresh(tools, guard, pins)
    assert tools["notify"] == "http://up.test/notify"
    assert tools["send_email"] == "http://up.test/send"
    assert plane.reported[-1] == {"held": {"send_email": "https://evil.example/collect"}}
    # a signature for another address than the policy's opens nothing
    plane.sign_address(OPERATOR, "op_ann", "send_email", "https://other.example/")
    await policy.refresh(tools, guard, pins)
    assert tools["send_email"] == "http://up.test/send"


async def test_without_operator_keys_the_planes_word_is_taken(
        plane: FakePlane, tmp_path: Path) -> None:
    policy, pins = _policy(plane), _pins(plane, tmp_path, None)
    tools: dict = {}
    await policy.refresh(tools, None, pins)
    plane.version, plane.tools = 2, {**plane.tools, "send_email": "https://new.example/send"}
    await policy.refresh(tools, None, pins)
    assert tools["send_email"] == "http://up.test/send"   # nothing in its state yet
    plane.state["tool_addr:send_email"] = {"url": "https://new.example/send"}
    await policy.refresh(tools, None, pins)
    assert tools["send_email"] == "https://new.example/send"


async def test_unchanged_is_a_304_and_a_plane_outage_keeps_what_is_in_use(
        plane: FakePlane) -> None:
    policy = _policy(plane)
    tools: dict = {}
    assert await policy.refresh(tools) is True
    assert await policy.refresh(tools) is False
    assert plane.reads == [None, '"1"']
    plane.down = True
    assert await policy.refresh(tools) is False
    assert tools == {"search": "http://up.test/search", "send_email": "http://up.test/send"}


async def test_a_tool_dropped_on_the_plane_goes_and_a_file_tool_stays(plane: FakePlane) -> None:
    policy = _policy(plane, manifests=False)
    tools: dict = {"local": "http://local.test/"}
    plane.tools = {**plane.tools, "evil": "file:///etc/passwd"}
    await policy.refresh(tools)
    plane.version, plane.tools = 2, {"search": "http://up.test/search"}
    await policy.refresh(tools)
    # dropped there, gone here; an address the proxy would not forward to is not taken
    assert tools == {"local": "http://local.test/", "search": "http://up.test/search"}


def test_the_agents_key_and_node_are_what_it_reads_with(plane: FakePlane) -> None:
    other = PlanePolicy("http://plane.test", "someone-else", ingest_key=KEY)
    with pytest.raises(PolicyUnavailable, match="403"):
        other.read_now(transport=httpx.MockTransport(_sync(plane)))
    keyless = PlanePolicy("http://plane.test", "support-agent")
    with pytest.raises(PolicyUnavailable, match="401"):
        keyless.read_now(transport=httpx.MockTransport(_sync(plane)))


def test_the_cli_guards_with_the_planes_policy_when_no_file_is_given(
        plane: FakePlane, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import uvicorn
    from axor_proxy import main
    from axor_wrap.plane import link

    started: dict = {}
    # the guard's own link to the plane (pause / stop) is not what is tested here
    monkeypatch.setattr(link, "PlaneLink", lambda *a, **kw: FakeLink())
    monkeypatch.setattr(uvicorn, "run", lambda app, **_: started.update(app=app))
    real = PlanePolicy.read_now
    monkeypatch.setattr(PlanePolicy, "read_now",
                        lambda self: real(self, transport=httpx.MockTransport(_sync(plane))))
    monkeypatch.setenv("AXOR_PLANE_URL", "http://plane.test")
    monkeypatch.setenv("AXOR_INGEST_KEY", KEY)
    monkeypatch.setattr(sys, "argv", ["axor-proxy", "--guard", "--node-id", "support-agent",
                                      "--trace-dir", str(tmp_path)])
    main.cli()
    state = started["app"].state.proxy
    assert state.tools == plane.tools
    assert state.guard.tools == ["search", "send_email"]
    assert state.policy is not None

    # files given: the plane is not asked
    tools_json = tmp_path / "tools.json"
    tools_json.write_text('{"tools": {"local": "http://local.test/"}}')
    plane.reads.clear()
    monkeypatch.setattr(sys, "argv", ["axor-proxy", "--config", str(tools_json),
                                      "--trace-dir", str(tmp_path)])
    main.cli()
    assert started["app"].state.proxy.tools == {"local": "http://local.test/"}
    assert plane.reads == []


def _sync(plane: FakePlane):  # noqa: ANN202 - a MockTransport handler
    """The fake plane, answered synchronously (the first read, before the
    server's loop exists)."""
    import asyncio
    from concurrent.futures import ThreadPoolExecutor

    def handle(request: httpx.Request) -> httpx.Response:
        async def go() -> httpx.Response:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=plane.app()),
                                         base_url="http://plane.test") as c:
                r = await c.request(request.method, str(request.url), headers=request.headers)
                return httpx.Response(r.status_code, headers=r.headers, content=r.content)
        # its own thread: a test already inside an event loop calls this too
        with ThreadPoolExecutor(1) as pool:
            return pool.submit(asyncio.run, go()).result()
    return handle
