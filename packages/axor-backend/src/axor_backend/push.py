"""Web Push to a person's devices (docs/push-v0.1.md).

The plane encrypts each message to the browser's subscription keys (RFC 8291,
aes128gcm, through ``http_ece``, the reference implementation) and signs a
VAPID JWT (RFC 8292, ES256) with a key it makes once per workspace and keeps
in the settings store. The push service (Google, Apple, Mozilla) sees neither
the content nor who it is for beyond the endpoint.

What only a laptop knows — a session under end-to-end encryption waiting for
its person — arrives here already sealed with the pair key; the plane adds a
clear, contentless title around it and the service worker opens the rest.

Delivery is off the caller's path, at most ATTEMPTS tries; a subscription the
push service says is gone (404/410) is removed.

The plane posts only to the push services browsers use (PUSH_HOSTS), checked
when a device is registered and again before each send, where the host must
also resolve to a public address; redirects are not followed.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import secrets
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlparse

from axor_backend.clock import now
from axor_backend.tenancy import current_org_id

_log = logging.getLogger("axor.push")

TOPICS = ("sessions", "agents", "prod")
ATTEMPTS = 3
TTL_S = 6 * 3600
MAX_PAYLOAD = 3000
DEBOUNCE_S = 300.0
SENT_MAX = 10_000        # debounce slots kept; the oldest go first
NONE_TTL_S = 30.0        # how long "this workspace has no push devices" is believed
SETTING_KEY = "push_vapid"
# Where browsers' subscriptions point: FCM (Chrome, Edge, Android — Chrome
# also hands out jmt17.google.com/fcm/send/…), Mozilla, Windows (WNS), Apple.
# "*." is any name under it.
PUSH_HOSTS = ("fcm.googleapis.com", "android.googleapis.com", "jmt17.google.com",
              "updates.push.services.mozilla.com", "*.push.services.mozilla.com",
              "*.notify.windows.com", "web.push.apple.com", "*.push.apple.com")

Post = Callable[[str, bytes, dict[str, str]], Awaitable[int]]


def b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def push_endpoint_ok(url: str) -> bool:
    """An https:// address of a known push service, on its default port."""
    try:
        u = urlparse(url)
        port = u.port
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    if u.scheme != "https" or u.username or u.password or port not in (None, 443):
        return False
    return any(host == h or (h.startswith("*.") and host.endswith(h[1:])) for h in PUSH_HOSTS)


# ── VAPID ────────────────────────────────────────────────────────────────────
def new_vapid() -> dict[str, str]:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    pub = key.public_key().public_bytes(serialization.Encoding.X962,
                                        serialization.PublicFormat.UncompressedPoint)
    return {"private_pem": pem, "public": b64e(pub)}


def vapid_header(vapid: dict[str, str], endpoint: str, subject: str,
                 now: float | None = None) -> str:
    """``Authorization: vapid t=<jwt>, k=<public key>`` for this endpoint."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    u = urlparse(endpoint)
    claims = {"aud": f"{u.scheme}://{u.netloc}", "exp": int((now or time.time()) + 12 * 3600),
              "sub": subject}
    head = b64e(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    body = b64e(json.dumps(claims, separators=(",", ":")).encode())
    signing = f"{head}.{body}".encode()
    key = serialization.load_pem_private_key(vapid["private_pem"].encode(), password=None)
    der = key.sign(signing, ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    sig = r.to_bytes(32, "big") + s.to_bytes(32, "big")
    return f"vapid t={head}.{body}.{b64e(sig)}, k={vapid['public']}"


def encrypt(payload: bytes, p256dh: str, auth: str) -> bytes:
    """RFC 8291 aes128gcm: a fresh sender key per message."""
    import http_ece
    from cryptography.hazmat.primitives.asymmetric import ec

    sender = ec.generate_private_key(ec.SECP256R1())
    return http_ece.encrypt(payload, salt=os.urandom(16), private_key=sender,
                            dh=b64d(p256dh), auth_secret=b64d(auth), version="aes128gcm")


async def _default_post(url: str, body: bytes, headers: dict[str, str]) -> int:
    import httpx

    from axor_backend.notifications import check_webhook_url

    # what the push host resolves to now, not when it was registered
    await asyncio.to_thread(check_webhook_url, url, True)
    async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
        resp = await client.post(url, content=body, headers=headers)
        return resp.status_code


class Push:
    """One per app. ``store`` is the plane's storage (push_devices, settings)."""

    def __init__(self, store: Any, *, post: Post | None = None,  # noqa: ANN401
                 subject: str | None = None, sleep: Callable[[float], Awaitable[None]]
                 | None = None, clock: Callable[[], float] = time.monotonic) -> None:
        self.store = store
        self._post = post or _default_post
        self._subject = subject or "mailto:push@axor.invalid"
        self._sleep = sleep or asyncio.sleep
        self._clock = clock
        self._sent: dict[tuple[str, str], float] = {}
        # workspaces seen with no devices, and when: every alert asks, and
        # most have none — they are not a table read each
        self._none: dict[str, float] = {}
        self._tasks: set[asyncio.Task] = set()

    async def vapid(self) -> dict[str, str]:
        held = await self.store.get_setting(SETTING_KEY)
        if isinstance(held, dict) and held.get("private_pem") and held.get("public"):
            return held
        made = new_vapid()
        if held is not None:
            # unreadable: replaced, as there is nothing to keep
            await self.store.set_setting(SETTING_KEY, made)
            return made
        # a concurrent first call may have won: the stored one is the key
        return await self.store.add_setting(SETTING_KEY, made)

    # ── routing ──────────────────────────────────────────────────────────────
    async def _devices(self, topic: str) -> list[dict[str, Any]]:
        org = current_org_id()
        if self._clock() - self._none.get(org, -1e9) < NONE_TTL_S:
            return []
        devices = await self.store.push_devices_list()
        if devices:
            self._none.pop(org, None)
        else:
            self._none[org] = self._clock()
        return [d for d in devices if topic in d["topics"]]

    def changed(self) -> None:
        """A device was registered in this workspace: look again."""
        self._none.pop(current_org_id(), None)

    async def to_workspace(self, message: dict[str, Any] | Callable[[], Awaitable[dict[str, Any]]],
                           *, debounce: str | None = None) -> int:
        """Topic `prod`: everyone in the workspace who turned it on. ``message``
        may be a callable: it is made either way, for the bell (`_keep`)."""
        devices = await self._devices("prod")
        if callable(message):
            message = await message()   # the bell keeps it, devices or not
        await self._keep(None, message, debounce)
        return self._spawn(devices, message, debounce)

    async def to_person(self, email: str, message: dict[str, Any]) -> int:
        """Topic `agents`: the devices of the session's own developer."""
        devices = [d for d in await self._devices("agents")
                   if email and d["email"] == email.lower()]
        if email:
            await self._keep(email.lower(), message, None)
        return self._spawn(devices, message, None)

    async def to_remote_device(self, owner: str, remote_device: str,
                               message: dict[str, Any]) -> int:
        """Topic `sessions`: the machine's owner's devices paired as
        ``remote_device`` — the only ones that can open what the laptop sealed."""
        devices = [d for d in await self._devices("sessions")
                   if d["owner"] == owner and d["remote_device"] == remote_device]
        return self._spawn(devices, message, None)

    async def to_owner(self, owner: str, message: dict[str, Any]) -> int:
        """Topic `sessions`: every device of a machine's owner (their machine
        went quiet — any of their devices may wake it, paired or not)."""
        devices = [d for d in await self._devices("sessions") if owner and d["owner"] == owner]
        if owner:
            await self._keep(owner, message, None)   # a user id: the bell reads by it too
        return self._spawn(devices, message, None)

    async def _keep(self, person: str | None, message: dict[str, Any],
                    debounce: str | None) -> None:
        """The bell's copy (routers/notices_api): what a push says, kept for whom
        it was meant. A debounced alert is kept once per its window; a problem
        keeping it never stops the push. Never called for a sealed remote push."""
        try:
            at = datetime.fromisoformat(now())
            since = (at - timedelta(seconds=DEBOUNCE_S)).isoformat() if debounce else ""
            # kept once per the push's own debounce key, not whatever its tag says
            kept = {**message, "tag": debounce} if debounce else message
            await self.store.add_notice(person, kept, at.isoformat(), same_within=since)
        except Exception as exc:  # noqa: BLE001 - the bell is a copy; the push goes on
            _log.warning("notice not kept: %s", exc)

    async def to_device(self, device: dict[str, Any], message: dict[str, Any]) -> None:
        await self._deliver(device, message)

    def _spawn(self, devices: list[dict[str, Any]], message: dict[str, Any],
               debounce: str | None) -> int:
        now = self._clock()
        n = 0
        for d in devices:
            if debounce is not None:
                slot = (d["id"], debounce)
                if now - self._sent.get(slot, -1e9) < DEBOUNCE_S:
                    continue
                self._sent.pop(slot, None)          # to the end: the newest
                self._sent[slot] = now
            task = asyncio.ensure_future(self._deliver(d, message))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
            n += 1
        while len(self._sent) > SENT_MAX:
            del self._sent[next(iter(self._sent))]
        return n

    async def drain(self) -> None:
        if self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    # ── one delivery ─────────────────────────────────────────────────────────
    async def _deliver(self, device: dict[str, Any], message: dict[str, Any]) -> None:
        from axor_backend.notifications import WebhookRefused

        if not push_endpoint_ok(device["endpoint"]):
            _log.warning("push to %s refused: not a known push service", device["id"])
            return
        body = json.dumps({"v": 1, **message}, ensure_ascii=False,
                          separators=(",", ":")).encode()
        if len(body) > MAX_PAYLOAD:
            _log.warning("push payload of %d bytes dropped (kind %s)", len(body),
                         message.get("kind"))
            return
        try:
            vapid = await self.vapid()
            data = encrypt(body, device["p256dh"], device["auth"])
        except Exception as exc:  # noqa: BLE001 - a bad subscription key: say, go on
            _log.warning("push to %s not encrypted: %s", device["id"], exc)
            return
        headers = {"TTL": str(TTL_S), "Content-Encoding": "aes128gcm",
                   "Content-Type": "application/octet-stream",
                   "Urgency": "high" if message.get("kind") == "session_permission" else "normal",
                   "Authorization": vapid_header(vapid, device["endpoint"], self._subject)}
        tag = message.get("tag")
        if isinstance(tag, str) and tag:
            # the push service collapses replaced messages by Topic (≤ 32 b64url)
            headers["Topic"] = b64e(tag.encode())[:32]
        for attempt in range(ATTEMPTS):
            try:
                status = await self._post(device["endpoint"], data, headers)
            except WebhookRefused as exc:
                _log.warning("push to %s refused: %s", device["id"], exc)
                return
            except Exception as exc:  # noqa: BLE001
                status, why = 0, str(exc)
            else:
                why = f"HTTP {status}"
            if 200 <= status < 300:
                await self.store.push_device_update(device["id"], last_ok_ts=now())
                return
            if status in (404, 410):
                # the browser unsubscribed or the subscription expired: gone
                await self.store.push_device_remove(device["id"])
                return
            if status in (400, 401, 403, 413):
                break                      # retrying the same request changes nothing
            await self._sleep(2 ** attempt)
        _log.warning("push to %s failed: %s", device["id"], why)


def new_device_id() -> str:
    return "pd-" + secrets.token_hex(8)
