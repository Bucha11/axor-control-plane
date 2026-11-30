"""The proxy's tools and manifests, read from the plane when no file gives them.

It took tools.json and axor.manifests.json, downloaded and put beside it, and
the same again (and a restart) after every change in Policy. Here a fake plane
serves ``GET /v1/plane/{node}/policy``: the proxy starts with what it says,
and a change there is what the running proxy decides with next.
"""
from __future__ import annotations

import sys
from pathlib import Path

import httpx
import pytest
from axor_proxy.app import ProxyState, create_app
from axor_proxy.guard import Guard
from axor_proxy.plane_policy import PlanePolicy, PolicyUnavailable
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

    def app(self) -> Starlette:
        return Starlette(routes=[Route("/v1/plane/{node}/policy", self.policy)])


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

    # Policy changes on the plane: search no longer brings in outside text, and
    # a new tool is added — the running proxy takes both, no restart
    plane.version = 2
    plane.manifests = [manifest("search", "READ"),
                       manifest("send_email", "EXPORT", driving=["to"]),
                       manifest("notify", "EXPORT")]
    plane.tools = {**plane.tools, "notify": "http://up.test/notify"}
    assert await policy.refresh(state.tools, state.guard) is True
    assert state.tools["notify"] == "http://up.test/notify"
    assert guard.tools == ["notify", "search", "send_email"]
    s = {"X-Axor-Session": "two"}
    await proxy.get("/t/search/", params={"q": "x"}, headers=s)
    r = await proxy.post("/t/send_email/", json={"to": "attacker@evil.example"}, headers=s)
    assert r.status_code == 200 and sent == [{"to": "attacker@evil.example"}]
    assert (await proxy.post("/t/notify/", json={"m": "hi"}, headers=s)).status_code == 200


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
    await policy.refresh(tools)
    plane.version, plane.tools = 2, {"search": "http://up.test/search",
                                     "evil": "file:///etc/passwd"}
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
