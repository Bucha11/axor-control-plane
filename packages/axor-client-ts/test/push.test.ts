// Web push endpoints (docs/push-v0.1.md, "HTTP") over the fake transport.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.ts";
import { ApiError } from "../src/errors.ts";
import { fakeEnv, fakeSigner, fakeTransport, json } from "./helpers.ts";

const JSON_CT = { "content-type": "application/json" };

test("push: key and the device list are plain GETs", async () => {
  const t = fakeTransport((c) => c.path.endsWith("/key")
    ? json({ vapid_public_key: "BAAA" })
    : json({ devices: [{ id: "pd-1", label: "Mac · Chrome", topics: ["prod"], remote_device: null,
      created_ts: "2026-01-01T00:00:00Z", last_ok_ts: null }] }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  assert.deepEqual(await api.pushKey(), { vapid_public_key: "BAAA" });
  const { devices } = await api.pushDevices();
  assert.equal(devices[0].id, "pd-1");
  assert.deepEqual(t.calls.map((c) => [c.method, c.path, c.body]), [
    ["GET", "/v1/notifications/push/key", null],
    ["GET", "/v1/notifications/push/devices", null],
  ]);
});

test("push: register posts the subscription, label, remote device and topics", async () => {
  const t = fakeTransport(() => json({ id: "pd-7" }, 201));
  const api = createApi(t, fakeSigner(), fakeEnv());
  const body = {
    endpoint: "https://push.example/abc", keys: { p256dh: "BKEY", auth: "AUTH" }, label: "iPhone · Safari",
    remote_device: "d-0123456789abcdef", topics: ["sessions", "agents", "prod"] as ("sessions" | "agents" | "prod")[],
  };
  assert.deepEqual(await api.pushRegister(body), { id: "pd-7" });
  const [c] = t.calls;
  assert.equal(c.method, "POST");
  assert.equal(c.path, "/v1/notifications/push/devices");
  assert.deepEqual(c.headers, JSON_CT);
  assert.deepEqual(c.body, body);
  assert.deepEqual(Object.keys(c.body as object), ["endpoint", "keys", "label", "remote_device", "topics"]);
});

test("push: update, test and remove address the device by id", async () => {
  const t = fakeTransport((c) => c.method === "DELETE" ? new Response(null, { status: 204 })
    : c.path.endsWith("/test") ? json({ sent: true }) : json({ id: "pd/1", topics: ["prod"] }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  await api.pushUpdate("pd/1", { topics: ["prod"] });
  await api.pushUpdate("pd/1", { topics: [], label: "phone" });
  assert.deepEqual(await api.pushTest("pd/1"), { sent: true });
  assert.equal(await api.pushRemove("pd/1"), undefined);
  assert.deepEqual(t.calls.map((c) => [c.method, c.path, c.body]), [
    ["PUT", "/v1/notifications/push/devices/pd%2F1", { topics: ["prod"] }],
    ["PUT", "/v1/notifications/push/devices/pd%2F1", { topics: [], label: "phone" }],
    ["POST", "/v1/notifications/push/devices/pd%2F1/test", null],
    ["DELETE", "/v1/notifications/push/devices/pd%2F1", null],
  ]);
  assert.deepEqual(t.calls[0].headers, JSON_CT);
});

test("push: an empty test answer is fine; refusals and an older plane's 404 are ApiErrors", async () => {
  const empty = createApi(fakeTransport(() => new Response(null, { status: 202 })), fakeSigner(), fakeEnv());
  assert.deepEqual(await empty.pushTest("pd-1"), {});
  const old = createApi(fakeTransport(() => json({ detail: "Not Found" }, 404)), fakeSigner(), fakeEnv());
  for (const call of [() => old.pushKey(), () => old.pushRemove("pd-1"), () => old.pushTest("pd-1"),
    () => old.pushRegister({ endpoint: "https://x", keys: { p256dh: "a", auth: "b" }, label: "l",
      remote_device: null, topics: [] })]) {
    const e = await call().then(() => null, (x: unknown) => x);
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 404);
  }
});
