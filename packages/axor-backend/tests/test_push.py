"""Web Push to a person's devices (docs/push-v0.1.md).

The browser is played by the same reference implementation the plane encrypts
with (http_ece), from the receiving side: what arrives must open with the
subscription's own keys, and the VAPID token must verify with the key the
plane publishes.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os

import httpx
import pytest
from axor_backend import push as push_mod
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_machine_jobs import _developer, _machine

pytest.importorskip("jwt")
http_ece = pytest.importorskip("http_ece")


FCM = "https://fcm.googleapis.com/fcm/send"


def b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class Browser:
    """A push subscription: the keys a browser hands out, and the means to
    open what is pushed to it."""

    def __init__(self, endpoint: str = f"{FCM}/sub/1") -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        self.endpoint = endpoint

    def subscription(self) -> dict:
        pub = self.key.public_key().public_bytes(serialization.Encoding.X962,
                                                 serialization.PublicFormat.UncompressedPoint)
        return {"endpoint": self.endpoint, "keys": {"p256dh": b64e(pub), "auth": b64e(self.auth)}}

    def open(self, body: bytes) -> dict:
        return json.loads(http_ece.decrypt(body, private_key=self.key, auth_secret=self.auth,
                                           version="aes128gcm"))


class PushService:
    """Where the plane POSTs: records, answers what it is told to."""

    def __init__(self) -> None:
        self.got: list[tuple[str, bytes, dict]] = []
        self.status: dict[str, list[int]] = {}

    async def __call__(self, url: str, body: bytes, headers: dict) -> int:
        self.got.append((url, body, headers))
        answers = self.status.get(url) or [201]
        return answers.pop(0) if len(answers) > 1 else answers[0]


def _app(c: httpx.AsyncClient):  # noqa: ANN202
    return c._transport.app  # noqa: SLF001


async def _wire(c: httpx.AsyncClient) -> PushService:
    service = PushService()
    p = _app(c).state.push
    p._post = service  # noqa: SLF001
    p._sleep = lambda _s: asyncio.sleep(0)  # noqa: SLF001
    return service


def _verify_vapid(header: str, endpoint: str, public_b64: str) -> dict:
    token = header.split("t=", 1)[1].split(",", 1)[0]
    assert header.endswith(f"k={public_b64}")
    head, body, sig = token.split(".")
    raw = b64d(sig)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), b64d(public_b64))
    pub.verify(der, f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))
    claims = json.loads(b64d(body))
    assert claims["aud"] == "https://fcm.googleapis.com"
    return claims


# ── the primitives ───────────────────────────────────────────────────────────
def test_what_the_plane_sends_opens_with_the_subscriptions_keys() -> None:
    browser = Browser()
    sub = browser.subscription()
    data = push_mod.encrypt(b'{"v":1,"kind":"test"}', sub["keys"]["p256dh"], sub["keys"]["auth"])
    assert browser.open(data) == {"v": 1, "kind": "test"}
    vapid = push_mod.new_vapid()
    claims = _verify_vapid(push_mod.vapid_header(vapid, sub["endpoint"], "mailto:a@b.c"),
                           sub["endpoint"], vapid["public"])
    assert claims["sub"] == "mailto:a@b.c"


# ── devices ──────────────────────────────────────────────────────────────────
async def test_a_person_registers_their_device_and_only_they_see_it(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, ada_key = await _developer(client, priv, "ada")
    bob, _ = await _developer(client, priv, "bob")
    key = (await client.get("/v1/notifications/push/key", headers=ada)).json()
    assert len(b64d(key["vapid_public_key"])) == 65
    browser = Browser()
    r = await client.post("/v1/notifications/push/devices", headers=ada,
                          json={**browser.subscription(), "label": "iPhone"})
    assert r.status_code == 201, r.text
    dev = r.json()["id"]
    again = await client.post("/v1/notifications/push/devices", headers=ada,
                              json={**browser.subscription(), "label": "iPhone · Safari"})
    assert again.json()["id"] == dev                              # same endpoint, same device
    (mine,) = (await client.get("/v1/notifications/push/devices", headers=ada)).json()["devices"]
    assert mine["label"] == "iPhone · Safari" and "endpoint" not in mine and "auth" not in mine
    assert (await client.get("/v1/notifications/push/devices",
                             headers=bob)).json()["devices"] == []
    assert (await client.put(f"/v1/notifications/push/devices/{dev}", headers=bob,
                             json={"topics": []})).status_code == 404
    r = await client.put(f"/v1/notifications/push/devices/{dev}", headers=ada,
                         json={"topics": ["agents"]})
    assert r.json()["topics"] == ["agents"]
    # an API key does not register devices; an http endpoint is refused
    assert (await client.post("/v1/notifications/push/devices", headers=ada_key,
                              json=browser.subscription())).status_code == 403
    assert (await client.post("/v1/notifications/push/devices", headers=ada, json={
        **browser.subscription(), "endpoint": "http://push.example/x"})).status_code == 400
    assert (await client.delete(f"/v1/notifications/push/devices/{dev}",
                                headers=ada)).status_code == 200


async def test_delivery_encrypts_signs_retries_and_forgets_dead_subscriptions(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, _ = await _developer(client, priv, "ada")
    service = await _wire(client)
    browser = Browser()
    dev = (await client.post("/v1/notifications/push/devices", headers=ada,
                             json=browser.subscription())).json()["id"]
    assert (await client.post(f"/v1/notifications/push/devices/{dev}/test",
                              headers=ada)).status_code == 200
    ((url, body, headers),) = service.got
    assert url == browser.endpoint and headers["Content-Encoding"] == "aes128gcm"
    pub = (await client.get("/v1/notifications/push/key", headers=ada)).json()["vapid_public_key"]
    _verify_vapid(headers["Authorization"], url, pub)
    assert browser.open(body)["kind"] == "test"

    service.got.clear()
    service.status[browser.endpoint] = [500, 503, 201]
    await client.post(f"/v1/notifications/push/devices/{dev}/test", headers=ada)
    assert len(service.got) == 3                                  # two retries, then through

    service.status[browser.endpoint] = [410]
    await client.post(f"/v1/notifications/push/devices/{dev}/test", headers=ada)
    assert (await client.get("/v1/notifications/push/devices",
                             headers=ada)).json()["devices"] == []  # gone with the subscription


async def test_workspace_alerts_reach_devices_that_want_them_once(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, _ = await _developer(client, priv, "ada")
    bob, _ = await _developer(client, priv, "bob")
    service = await _wire(client)
    a, b = Browser(f"{FCM}/a"), Browser(f"{FCM}/b")
    await client.post("/v1/notifications/push/devices", headers=ada, json=a.subscription())
    await client.post("/v1/notifications/push/devices", headers=bob,
                      json={**b.subscription(), "topics": ["sessions"]})
    notifier = _app(client).state.notifier
    await notifier.emit("node_stale", "checkout-agent", {})
    await notifier.emit("node_stale", "checkout-agent", {})        # debounced
    await _app(client).state.push.drain()
    assert [u for u, _, _ in service.got] == [f"{FCM}/a"]
    msg = a.open(service.got[0][1])
    assert (msg["kind"], msg["title"], msg["body"]) == ("node_stale", "checkout-agent",
                                                         "stopped reporting")


async def test_a_sealed_session_notice_reaches_only_the_paired_browser(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    service = await _wire(client)
    paired, other = Browser(f"{FCM}/p"), Browser(f"{FCM}/o")
    await client.post("/v1/notifications/push/devices", headers=ada,
                      json={**paired.subscription(), "remote_device": "d-0123456789abcdef"})
    await client.post("/v1/notifications/push/devices", headers=ada, json=other.subscription())
    await client.post("/v1/remote/hosts/m-laptop/up", headers=key, json={"frames": [
        {"type": "devices", "sealed": True, "devices": [{"id": "d-0123456789abcdef"}]}]})
    sealed = {"n": 7, "nonce": "A" * 16, "ct": "c2VjcmV0"}
    r = await client.post("/v1/remote/hosts/m-laptop/notify", headers=key, json={
        "device": "d-0123456789abcdef", "kind": "session_permission", "tag": "s:1",
        "sealed": sealed})
    assert r.status_code == 202 and r.json() == {"devices": 1}
    await _app(client).state.push.drain()
    ((url, body, headers),) = service.got
    assert url == paired.endpoint and headers["Urgency"] == "high"
    msg = paired.open(body)
    assert msg["sealed"] == {"machine_id": "m-laptop", "to": "d-0123456789abcdef", **sealed}
    assert "secret" not in json.dumps(msg)                          # the plane only relays
    # a finished task goes as itself, not urgent; a kind the plane does not know is refused
    service.got.clear()
    assert (await client.post("/v1/remote/hosts/m-laptop/notify", headers=key, json={
        "device": "d-0123456789abcdef", "kind": "session_done", "tag": "s:1",
        "sealed": {**sealed, "n": 8}})).status_code == 202
    await _app(client).state.push.drain()
    ((_, body, headers),) = service.got
    assert headers["Urgency"] == "normal" and paired.open(body)["kind"] == "session_done"
    assert (await client.post("/v1/remote/hosts/m-laptop/notify", headers=key, json={
        "device": "d-0123456789abcdef", "kind": "session_gone", "sealed": sealed})
    ).status_code == 400
    # a device the laptop did not pair is refused; a person cannot ask for this
    assert (await client.post("/v1/remote/hosts/m-laptop/notify", headers=key, json={
        "device": "d-fedcba9876543210", "kind": "session_waiting", "sealed": sealed})
    ).status_code == 403
    assert (await client.post("/v1/remote/hosts/m-laptop/notify", headers=ada, json={
        "device": "d-0123456789abcdef", "kind": "session_waiting", "sealed": sealed})
    ).status_code in (403, 404)


# ── where the plane posts ────────────────────────────────────────────────────
@pytest.mark.parametrize("endpoint", [
    "https://127.0.0.1/x", "https://localhost/x", "https://169.254.169.254/latest",
    "https://10.0.0.5/push", "https://push.example/x", "https://fcm.googleapis.com.evil.io/x",
    "https://fcm.googleapis.com:8443/x", "https://user@fcm.googleapis.com/x",
    "http://fcm.googleapis.com/fcm/send/x", "https://storage.googleapis.com/x",
    "https://mail.google.com/x"])
async def test_an_endpoint_that_is_not_a_push_service_is_refused(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey, endpoint: str) -> None:  # noqa: F811
    ada, _ = await _developer(client, priv, "ada")
    r = await client.post("/v1/notifications/push/devices", headers=ada,
                          json={**Browser(endpoint).subscription()})
    assert r.status_code == 400, endpoint


def test_the_known_push_services_are_let_through() -> None:
    for url in (f"{FCM}/abc", "https://jmt17.google.com/fcm/send/abc",
                "https://updates.push.services.mozilla.com/wpush/v2/x",
                "https://wns2-par02p.notify.windows.com/w/?token=x",
                "https://web.push.apple.com/QGx", "https://api.push.apple.com/x"):
        assert push_mod.push_endpoint_ok(url), url


async def test_a_stored_endpoint_is_checked_again_before_each_send(
        client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    """A row that predates the check, or a push host that now resolves inside
    the network: nothing is posted."""
    import socket

    service = await _wire(client)
    p = _app(client).state.push
    browser = Browser("https://push.example/old")
    await p.to_device({"id": "pd-1", **browser.subscription(),
                       "p256dh": browser.subscription()["keys"]["p256dh"],
                       "auth": browser.subscription()["keys"]["auth"]}, {"kind": "test"})
    assert service.got == []

    monkeypatch.setattr(socket, "getaddrinfo",
                        lambda *a, **k: [(socket.AF_INET, 1, 6, "", ("127.0.0.1", 443))])
    with pytest.raises(Exception, match="private network"):
        await push_mod._default_post(f"{FCM}/x", b"", {})  # noqa: SLF001


async def test_someone_elses_endpoint_is_not_taken_over_and_keys_manage_nothing(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, ada_key = await _developer(client, priv, "ada")
    bob, _ = await _developer(client, priv, "bob")
    browser = Browser()
    dev = (await client.post("/v1/notifications/push/devices", headers=ada,
                             json={**browser.subscription(), "label": "Ada"})).json()["id"]
    r = await client.post("/v1/notifications/push/devices", headers=bob,
                          json={**browser.subscription(), "label": "Bob"})
    assert r.status_code == 409
    assert (await client.get("/v1/notifications/push/devices",
                             headers=bob)).json()["devices"] == []
    (mine,) = (await client.get("/v1/notifications/push/devices", headers=ada)).json()["devices"]
    assert (mine["id"], mine["label"]) == (dev, "Ada")
    # the laptop's key reads, tests and removes none of them
    assert (await client.get("/v1/notifications/push/devices",
                             headers=ada_key)).status_code == 403
    assert (await client.post(f"/v1/notifications/push/devices/{dev}/test",
                              headers=ada_key)).status_code == 403
    assert (await client.delete(f"/v1/notifications/push/devices/{dev}",
                                headers=ada_key)).status_code == 403


async def test_one_row_per_endpoint_in_a_workspace(client: httpx.AsyncClient) -> None:  # noqa: F811
    from axor_backend.storage import push_devices
    from sqlalchemy.exc import IntegrityError

    store = _app(client).state.store
    row = {"org_id": "o", "endpoint": f"{FCM}/x", "p256dh": "k", "auth": "a",
           "created_ts": "2026-11-30T00:00:00Z"}
    async with store.engine.begin() as conn:
        await conn.execute(push_devices.insert().values(device_id="pd-1", **row))
    with pytest.raises(IntegrityError):
        async with store.engine.begin() as conn:
            await conn.execute(push_devices.insert().values(device_id="pd-2", **row))


async def test_the_first_vapid_key_stored_wins_a_race(client: httpx.AsyncClient) -> None:  # noqa: F811
    """Two first calls both read "none" and both make a key: the second must
    not replace the one the first already handed to a browser."""
    p = _app(client).state.push
    store = p.store
    first = push_mod.new_vapid()
    await store.set_setting(push_mod.SETTING_KEY, first)   # the other caller, already done
    real = store.get_setting
    stale = [None]                                         # one read from before it wrote

    async def stale_read(key: str):  # noqa: ANN202
        return stale.pop() if stale else await real(key)

    store.get_setting = stale_read
    try:
        got = await p.vapid()
    finally:
        del store.get_setting
    assert got["public"] == first["public"]
    assert (await store.get_setting(push_mod.SETTING_KEY))["public"] == first["public"]


async def test_a_phone_rings_for_what_needs_its_person_not_for_every_alert(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    """A coding session that stopped reporting (it most often finished), a
    refused call (stopped already), a policy note: in the Inbox, no push. A
    dangerous call let through does ring, a coding session's or not; a
    production agent's silence does too."""
    ada, _ = await _developer(client, priv, "ada")
    service = await _wire(client)
    a = Browser(f"{FCM}/a")
    await client.post("/v1/notifications/push/devices", headers=ada, json=a.subscription())
    r = await client.post("/v1/plane/qwen-runner-7/profile", headers=ada,
                          json={"kind": "coding", "agent": "qwen-code"})
    assert r.status_code < 300, r.text
    notifier = _app(client).state.notifier
    quiet = (("node_stale", "claude-code-laptop-s1"), ("node_stale", "qwen-runner-7"),
             ("refused", "codex-laptop-s2"), ("refused", "checkout-agent"),
             ("evidence_run", "codex-laptop-s2"), ("level_transition_up", "checkout-agent"),
             ("heat_threshold", "checkout-agent"), ("behavioral_drift", "checkout-agent"))
    for trigger, node in quiet:
        await notifier.emit(trigger, node, {})
    await _app(client).state.push.drain()
    assert service.got == []
    await notifier.emit("dangerous_let_through", "codex-laptop-s2", {"call": "rm -rf ~"})
    await notifier.emit("node_stale", "checkout-agent", {})
    await _app(client).state.push.drain()
    assert sorted(a.open(body)["kind"] for _, body, _ in service.got) == [
        "dangerous_let_through", "node_stale"]



async def test_a_workspace_with_no_devices_is_not_a_table_read_per_alert(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, _ = await _developer(client, priv, "ada")
    service = await _wire(client)
    store = _app(client).state.store
    reads = []
    real = store.push_devices_list

    async def counted():  # noqa: ANN202
        reads.append(1)
        return await real()

    store.push_devices_list = counted
    notifier = _app(client).state.notifier
    try:
        for node in ("a", "b", "c"):
            await notifier.emit("node_stale", node, {})
        assert len(reads) == 1
        # a device registered: the next alert looks again, and reaches it
        await client.post("/v1/notifications/push/devices", headers=ada,
                          json=Browser().subscription())
        await notifier.emit("node_stale", "d", {})
        await _app(client).state.push.drain()
    finally:
        del store.push_devices_list
    assert len(reads) == 2 and len(service.got) == 1


def test_a_full_debounce_map_drops_its_oldest_not_everything() -> None:
    p = push_mod.Push(store=None, clock=lambda: 1000.0)
    for i in range(push_mod.SENT_MAX):
        p._sent[(f"old-{i}", "x")] = 0.0  # noqa: SLF001
    p._sent[("pd-1", "alert")] = 999.0  # noqa: SLF001
    p._spawn([], {}, None)  # noqa: SLF001
    assert len(p._sent) == push_mod.SENT_MAX  # noqa: SLF001
    assert ("pd-1", "alert") in p._sent and ("old-0", "x") not in p._sent  # noqa: SLF001


async def test_another_workspace_sees_and_touches_none_of_the_devices(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    ada, _ = await _developer(client, priv, "ada")
    service = await _wire(client)
    dev = (await client.post("/v1/notifications/push/devices", headers=ada,
                             json=Browser().subscription())).json()["id"]
    other = _bearer(_mint(priv, role="owner", sub="usr_ada", eml="ada@beta.io",
                          org="org_beta"))
    assert (await client.get("/v1/notifications/push/devices",
                             headers=other)).json()["devices"] == []
    assert (await client.put(f"/v1/notifications/push/devices/{dev}", headers=other,
                             json={"label": "x"})).status_code == 404
    assert (await client.post(f"/v1/notifications/push/devices/{dev}/test",
                              headers=other)).status_code == 404
    assert (await client.delete(f"/v1/notifications/push/devices/{dev}",
                                headers=other)).status_code == 404
    assert service.got == []
    (mine,) = (await client.get("/v1/notifications/push/devices", headers=ada)).json()["devices"]
    assert mine["id"] == dev and mine["label"] == ""
