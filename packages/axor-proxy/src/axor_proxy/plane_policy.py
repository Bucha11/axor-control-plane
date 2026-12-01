"""The tools and their manifests, from the plane, when no file gives them.

The proxy took them as two files: tools.json (where each tool lives) and
axor.manifests.json (what each one does), downloaded from the onboarding and
put beside it — and downloaded again, and the proxy restarted, after every
change in Policy. The plane already holds both. Without ``--config`` /
``--manifests`` the proxy reads them from ``GET /v1/plane/{node}/policy`` on
its ingest key, and again every few seconds (``If-None-Match``: the plane
answers 304 while the policy's version has not moved), so a change in Policy
is what the running proxy decides with, no restart.

Given as files they win, as before: a part given as a file is never read from
the plane. A conversation under way keeps the rules it started with (its
ledger was built against them); the next one takes the new rules.

Rules follow the plane freely; where a tool's calls go does not. The addresses
are those of the first read at start (the person who started the proxy with
its key vouched for them). Afterwards a changed or new address is taken only
when an operator signed it — a ``tool_addr:<tool> = {url}`` command in the
node's desired state, checked against this proxy's own operator keys exactly
as an MCP approval is (axor_proxy.reconcile). Until then the calls keep going
to the old address (a new tool has none: it is refused), and the plane is told
which addresses wait, so Policy can ask an operator to sign.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

_log = logging.getLogger("axor.proxy.policy")

ADDR_KEY = "tool_addr:"


class PolicyUnavailable(Exception):
    """The plane did not give the policy (no tools yet, no key, unreachable)."""


class PlanePolicy:
    def __init__(
        self,
        plane_url: str,
        node_id: str,
        *,
        ingest_key: str | None = None,
        tools: bool = True,
        manifests: bool = True,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        node = f"{plane_url.rstrip('/')}/v1/plane/{quote(node_id, safe='')}"
        self.url = f"{node}/policy"
        self.report_url = f"{node}/addresses"
        self.headers = {"authorization": f"Bearer {ingest_key}"} if ingest_key else {}
        self.want_tools = tools
        self.want_manifests = manifests
        self.client = client
        self.version: int | None = None
        self._etag: str | None = None
        self._last: dict[str, Any] = {}  # the policy last read, to retry what waits
        self._read = False  # a policy was applied: later address changes need a signature
        self._ours: dict[str, str] = {}  # the addresses from the plane in force
        self.held: dict[str, str] = {}   # addresses that wait for a signature

    def _body(self, r: httpx.Response) -> dict[str, Any] | None:
        if r.status_code == 304:
            return None
        if r.status_code != 200:
            try:
                detail = r.json().get("detail") or r.json().get("error")
            except ValueError:
                detail = r.text[:200]
            raise PolicyUnavailable(f"{r.status_code} from {self.url}: {detail}")
        self._etag = r.headers.get("etag")
        body = r.json()
        if self.want_manifests and not body.get("manifests"):
            raise PolicyUnavailable(f"{self.url} gave no manifests")
        return body

    def read_now(self, transport: httpx.BaseTransport | None = None) -> dict[str, Any]:
        """The first read, before the server starts: what it starts with."""
        try:
            with httpx.Client(timeout=15.0, transport=transport) as c:
                body = self._body(c.get(self.url, headers=self.headers))
        except httpx.HTTPError as exc:
            raise PolicyUnavailable(f"{self.url}: {exc}") from exc
        assert body is not None  # no etag was sent: never a 304
        return body

    async def read(self) -> dict[str, Any] | None:
        """The policy if it changed since the last read, else None."""
        if self.client is None:
            self.client = httpx.AsyncClient(timeout=15.0)
        headers = dict(self.headers)
        if self._etag:
            headers["if-none-match"] = self._etag
        try:
            r = await self.client.get(self.url, headers=headers)
        except httpx.HTTPError as exc:
            raise PolicyUnavailable(f"{self.url}: {exc}") from exc
        return self._body(r)

    def apply(self, body: dict[str, Any], tools: dict[str, Any], guard: Any = None,  # noqa: ANN401 - Guard
              approved: dict[str, str] | None = None) -> dict[str, str]:
        """Put the plane's policy to work: the manifests in ``guard``, the
        tools' addresses in ``tools`` (the proxy's own table). ``approved``
        None is the first read, whose addresses are taken as they are; after
        it an address that changed is taken only if ``approved`` (signed) has
        it. Returns the addresses left waiting."""
        held: dict[str, str] = {}
        if self.want_tools:
            given: dict[str, str] = {}
            for name, url in (body.get("tools") or {}).items():
                # the proxy forwards to http(s) only, as the onboarding checks
                if isinstance(url, str) and urlsplit(url).scheme in ("http", "https"):
                    given[str(name)] = url
                else:
                    _log.warning("axor proxy: %s's address from the plane is not "
                                 "http(s) — not forwarded to", name)
            in_force: dict[str, str] = {}
            for name, url in given.items():
                if approved is None or self._ours.get(name) == url or approved.get(name) == url:
                    in_force[name] = url
                else:
                    held[name] = url
                    if name in self._ours:   # the calls keep going where they went
                        in_force[name] = self._ours[name]
            for name in set(self._ours) - set(in_force):
                tools.pop(name, None)
            tools.update(in_force)
            self._ours = in_force
        if self.want_manifests and guard is not None and body.get("manifests"):
            guard.use(list(body["manifests"]))
        self._read = True
        before, self.version = self.version, body.get("version")
        if before is not None and before != self.version:
            _log.info("axor proxy: policy v%s from the plane is in use", self.version)
        return held

    async def _approved(self, pins: Any) -> dict[str, str]:  # noqa: ANN401 - reconcile.Pinning
        """The addresses operators signed for this node (tool -> url)."""
        if pins is None or pins.backend_url is None:
            return {}
        try:
            snap = await pins._desired()
        except (httpx.HTTPError, ValueError) as exc:
            _log.info("axor proxy: signed addresses not read from the plane (%s)", exc)
            return {}
        out: dict[str, str] = {}
        for key, value in pins.signed(snap or {}, ADDR_KEY, "a tool address").items():
            if isinstance(value, dict) and isinstance(value.get("url"), str):
                out[key[len(ADDR_KEY):]] = value["url"]
        return out

    async def _report(self, held: dict[str, str]) -> None:
        """Tell the plane which addresses wait, so Policy can ask for a
        signature (and stop asking once none waits)."""
        for name, url in held.items():
            if self.held.get(name) != url:
                _log.warning("axor proxy: a new address for %s (%s) waits for an operator's "
                             "signature — its calls keep going to the old one", name, url)
        self.held = held
        assert self.client is not None
        try:
            await self.client.post(self.report_url, json={"held": held}, headers=self.headers)
        except httpx.HTTPError as exc:
            _log.info("axor proxy: waiting addresses not reported (%s)", exc)

    async def refresh(self, tools: dict[str, Any], guard: Any = None,  # noqa: ANN401
                      pins: Any = None) -> bool:  # noqa: ANN401 - reconcile.Pinning
        """Read again; True when something changed and was applied."""
        try:
            body = await self.read()
        except PolicyUnavailable as exc:
            _log.info("axor proxy: policy not read from the plane (%s) — "
                      "keeping the one in use", exc)
            return False
        if body is None and not self.held:
            return False
        if body is None:
            body = self._last
        self._last = body
        changed = self.want_tools and any(
            self._ours.get(n) != u for n, u in (body.get("tools") or {}).items())
        # the first policy read is the one vouched for, as at start
        approved = None if not self._read else await self._approved(pins) if changed else {}
        held = self.apply(body, tools, guard, approved)
        if held != self.held:
            await self._report(held)
        return True

    async def run(self, tools: dict[str, Any], guard: Any, every_s: float,  # noqa: ANN401
                  pins: Any = None) -> None:  # noqa: ANN401
        """Read again every ``every_s`` seconds, for as long as the proxy runs."""
        while True:
            await asyncio.sleep(every_s)
            with contextlib.suppress(Exception):
                await self.refresh(tools, guard, pins)
