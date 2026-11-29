// GET /v1/inbox and the actions the Inbox screen takes from it, over the fake
// Transport (contract: docs/remote-sessions-protocol-v0.1.md, "Inbox").
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.ts";
import { ApiError } from "../src/errors.ts";
import type { Inbox } from "../src/types/index.ts";
import { fakeEnv, fakeSigner, fakeTransport, json } from "./helpers.ts";

const SAMPLE: Inbox = {
  held_messages: [{ id: 12, node_id: "n1", title: "api: fix the test", from_node: "n2", from_title: "web",
                    text: "please run the migration", ts: "2026-11-29T10:00:00Z", taint: ["web"] }],
  pair_requests: [{ id: 3, node_id: "n1", title: "api", by: "bob@acme.io", ts: "2026-11-29T10:01:00Z" }],
  incidents: { new: 1, items: [{ id: "made_up:n1:0", kind: "made_up", ts: null, node_id: "n1", run_id: "r",
                                 seq: 1, what: "x", detail: "", count: 1, status: "new" }] },
  operator_keys: [{ operator_id: "op_x", label: "iPhone", created_ts: "2026-11-29T09:00:00Z" }],
  total: 4,
};

test("inbox: one GET, the answer as the contract says", async () => {
  const t = fakeTransport(() => json(SAMPLE));
  const api = createApi(t, fakeSigner(), fakeEnv());
  const out = await api.inbox();
  assert.deepEqual(out, SAMPLE);
  assert.deepEqual(t.calls.map((c) => [c.method, c.path, c.body]), [["GET", "/v1/inbox", null]]);
});

test("inbox: a plane without the route is a 404 ApiError the screen can recognise", async () => {
  const api = createApi(fakeTransport(() => json({ detail: "Not Found" }, 404)), fakeSigner(), fakeEnv());
  const e = await api.inbox().then(() => null, (x: unknown) => x);
  assert.ok(e instanceof ApiError);
  assert.equal(e.status, 404);
});

test("inbox actions: a held message sent on or dismissed, a pair request decided", async () => {
  const t = fakeTransport(() => json({ id: 12, status: "sent" }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  await api.decideAgentMessage("node/1", 12, true);
  await api.decideAgentMessage("node/1", 12, false);
  await api.decidePairRequest(3, true);
  assert.deepEqual(t.calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/v1/coding/say/node%2F1/held/12", { send: true }],
    ["POST", "/v1/coding/say/node%2F1/held/12", { send: false }],
    ["POST", "/v1/pair/requests/3", { accept: true }],
  ]);
});
