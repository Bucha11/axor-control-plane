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
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

_log = logging.getLogger("axor.proxy.policy")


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
        self.url = f"{plane_url.rstrip('/')}/v1/plane/{quote(node_id, safe='')}/policy"
        self.headers = {"authorization": f"Bearer {ingest_key}"} if ingest_key else {}
        self.want_tools = tools
        self.want_manifests = manifests
        self.client = client
        self.version: int | None = None
        self._etag: str | None = None
        self._ours: set[str] = set()  # the tool names the plane gave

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

    def apply(self, body: dict[str, Any], tools: dict[str, Any], guard: Any = None) -> None:  # noqa: ANN401 - Guard
        """Put the plane's policy to work: the tools' addresses in ``tools``
        (the proxy's own table), the manifests in ``guard``."""
        if self.want_tools:
            given: dict[str, str] = {}
            for name, url in (body.get("tools") or {}).items():
                # the proxy forwards to http(s) only, as the onboarding checks
                if isinstance(url, str) and urlsplit(url).scheme in ("http", "https"):
                    given[str(name)] = url
                else:
                    _log.warning("axor proxy: %s's address from the plane is not "
                                 "http(s) — not forwarded to", name)
            for name in self._ours - set(given):
                tools.pop(name, None)
            tools.update(given)
            self._ours = set(given)
        if self.want_manifests and guard is not None and body.get("manifests"):
            guard.use(list(body["manifests"]))
        before, self.version = self.version, body.get("version")
        if before is not None and before != self.version:
            _log.info("axor proxy: policy v%s from the plane is in use", self.version)

    async def refresh(self, tools: dict[str, Any], guard: Any = None) -> bool:  # noqa: ANN401
        """Read again; True when something changed and was applied."""
        try:
            body = await self.read()
        except PolicyUnavailable as exc:
            _log.info("axor proxy: policy not read from the plane (%s) — "
                      "keeping the one in use", exc)
            return False
        if body is None:
            return False
        self.apply(body, tools, guard)
        return True

    async def run(self, tools: dict[str, Any], guard: Any, every_s: float) -> None:  # noqa: ANN401
        """Read again every ``every_s`` seconds, for as long as the proxy runs."""
        while True:
            await asyncio.sleep(every_s)
            with contextlib.suppress(Exception):
                await self.refresh(tools, guard)
