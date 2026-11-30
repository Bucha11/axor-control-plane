// createApi over a fake Transport: the right method, path, headers and body for
// a handful of representative endpoints, and refusals said as the web says them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.ts";
import { ApiError, parseApiError } from "../src/errors.ts";
import { fakeEnv, fakeSigner, fakeTransport, json, words } from "./helpers.ts";
import type { Call } from "./helpers.ts";

const JSON_CT = { "content-type": "application/json" };

test("command: signed POST to the node's command door", async () => {
  const t = fakeTransport(() => json({ node_id: "n/1", version: 5, state: {} }));
  const s = fakeSigner();
  const api = createApi(t, s, fakeEnv());
  const out = await api.command("n/1", 5, { paused: true, replan: { goal: "g", operator: "op_ui" } });
  assert.deepEqual(out, { node_id: "n/1", version: 5, state: {} });
  const [c] = t.calls;
  assert.equal(c.method, "POST");
  assert.equal(c.path, "/v1/plane/n%2F1/command");
  assert.deepEqual(c.headers, JSON_CT);
  const body = c.body as Record<string, unknown>;
  assert.deepEqual(Object.keys(body), ["version", "state", "operator", "timestamp", "sig"]);
  assert.deepEqual(body.state, { paused: true, replan: { goal: "g", operator: "op_alice" } });
  assert.equal(body.operator, "op_alice");
  assert.equal(body.sig, "ab".repeat(32));
  assert.deepEqual(s.signed, [{ node_id: "n/1", version: 5, body: body.state, timestamp: body.timestamp }]);
});

test("command: a signature refusal is said with what to do (QA-003, QA-083, QA-173)", async () => {
  const refuse = (detail: string) => () => json({ detail }, 403);
  const codeOf = async (detail: string, signer = fakeSigner()) => {
    const api = createApi(fakeTransport(refuse(detail)), signer, fakeEnv());
    const e = await api.command("n", 1, {}).then(() => null, (x: unknown) => x);
    assert.ok(e instanceof ApiError);
    return [e.code, e.status];
  };
  assert.deepEqual(await codeOf("no operator keys registered"), ["operator_key_needed", 403]);
  assert.deepEqual(await codeOf("operator key op_x was revoked"), ["operator_key_revoked", 403]);
  assert.deepEqual(await codeOf("sig_invalid"), ["operator_key_unknown", 403]);
  assert.deepEqual(await codeOf("sig_invalid", fakeSigner({}, null)), ["operator_key_needed", 403]);
  assert.deepEqual(await codeOf("node is paused"), ["", 403]);   // a refusal on the merits, as it was
});

test("cascadeStop and appendFact: signed bodies", async () => {
  const t = fakeTransport(() => json({ stopped: ["a"], count: 1 }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  await api.cascadeStop("root", 3);
  await api.appendFact("n", { kind: "operator_attestation", operator: "op_ui" });
  assert.equal(t.calls[0].path, "/v1/plane/root/cascade-stop");
  assert.deepEqual(Object.keys(t.calls[0].body as object), ["version", "operator", "timestamp", "sig"]);
  assert.equal(t.calls[1].path, "/v1/plane/n/facts");
  assert.deepEqual((t.calls[1].body as { fact: unknown }).fact, { kind: "operator_attestation", operator: "op_alice" });
});

test("selfHeal: the plane shapes the cut, then it goes through the signed command door", async () => {
  const t = fakeTransport((c) => c.path.endsWith("/excision-request")
    ? json({ state: { pending_excision: { id: "e1" } }, version: 8 })
    : json({ node_id: "n", version: 8, state: {} }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  await api.selfHeal("n", "drift", true);
  assert.deepEqual(t.calls.map((c) => [c.method, c.path]), [
    ["POST", "/v1/plane/n/repair/excision-request"], ["POST", "/v1/plane/n/command"]]);
  assert.deepEqual(t.calls[0].body, { reason: "drift", include_escalated: true });
  assert.deepEqual((t.calls[1].body as { state: unknown }).state, { pending_excision: { id: "e1", operator: "op_alice" } });
});

test("refusals read as the web reads them", async () => {
  const cases: [number, string, string, string][] = [
    [400, JSON.stringify({ detail: "bad node id" }), "bad node id", ""],
    [422, JSON.stringify({ detail: [{ msg: "Value error, too long" }, { msg: "missing" }] }), "too long; missing", ""],
    [409, JSON.stringify({ detail: { code: "stale", detail: "someone saved first" } }), "someone saved first", "stale"],
    [403, JSON.stringify({ error: "forbidden", need: "admin", have: ["member"] }), "[member] can't change this — admin can", "forbidden"],
    [403, JSON.stringify({ error: "plan_required" }), "plan required", "plan_required"],
    [500, "Internal Server Error", "the plane could not answer (HTTP 500) — try again in a moment", ""],
    [502, JSON.stringify({ detail: "Bad Gateway" }), "the plane could not answer (HTTP 502) — try again in a moment", ""],
    [413, "<html>413 Request Entity Too Large</html>", "that is too large for the plane to take in one request — send less at a time", ""],
    [404, "<html>nope</html>", "the request was refused (HTTP 404)", ""],
    [404, "", "the request was refused (HTTP 404)", ""],
    [418, "  short and plain  ", "short and plain", ""],
    [401, JSON.stringify({ detail: "token expired" }), "you are signed out — sign in again", "unauthorized"],
  ];
  for (const [status, text, want, code] of cases) {
    const api = createApi(fakeTransport(() => new Response(text, { status })), fakeSigner(), fakeEnv());
    const e = await api.listRuns().then(() => null, (x: unknown) => x);
    assert.ok(e instanceof ApiError, `${status} ${text}`);
    assert.equal(e.message, want, `${status} ${text}`);
    assert.equal(e.code, code, `${status} ${text}`);
    assert.equal(e.status, status);
    assert.equal(e.name, "ApiError");
  }
  const long = parseApiError(400, JSON.stringify({ detail: "x".repeat(700) }), words);
  assert.equal(long.message, `${"x".repeat(600)}…`);
  assert.equal(parseApiError(400, "y".repeat(400), words).message, "y".repeat(300));
});

test("vault routes carry their own token, and only when there is one", async () => {
  const t = fakeTransport(() => json({ enrolled: [] }));
  let creds = "ct";
  const api = createApi(t, fakeSigner(), fakeEnv({ vaultCredsToken: () => creds, vaultSigningToken: () => "st" }));
  await api.vaultCredsHealth();
  creds = "";
  await api.vaultCredsHealth();
  await api.vaultSigningKeys();
  assert.deepEqual(t.calls.map((c) => c.headers), [
    { "x-vault-creds-token": "ct" }, {}, { "x-vault-signing-token": "st" }]);

  await api.vaultEnroll({ tool: "t", endpoint: "e", secret: "s3cret", scope_nodes: [], header: "h", scheme: "s" }, "pk");
  const enroll = t.calls.at(-1) as Call;
  assert.equal(enroll.path, "/v1/vault/creds/enroll");
  assert.deepEqual(enroll.body, { tool: "t", endpoint: "e", scope_nodes: [], header: "h", scheme: "s",
                                  sealed_secret: "sealed(pk,s3cret)" });
  await api.vaultRotate("t", "e", "s3cret", null);
  assert.deepEqual((t.calls.at(-1) as Call).body, { tool: "t", endpoint: "e", secret: "s3cret" });
});

test("guest sessions: what only an account has is not asked for", async () => {
  const t = fakeTransport(() => json({ machines: [{ machine_id: "m" }] }));
  let token = "";
  let settled = 0;
  const env = fakeEnv({ apiToken: () => token, sessionSettled: async () => { settled++; token = "gs_guest"; } });
  const api = createApi(t, fakeSigner(), env);
  assert.deepEqual(await api.machines(), { machines: [] });
  assert.equal(settled, 1);
  assert.equal(t.calls.length, 0);
  token = "user-token";
  assert.deepEqual(await api.machines(), { machines: [{ machine_id: "m" }] });
  assert.equal(settled, 1);
  assert.equal(t.calls[0].path, "/v1/machines");
});

test("uploads on the caller's behalf carry its token; identity routes use the identity base", async () => {
  const t = fakeTransport(() => json({}));
  let token = "tok-1";
  const api = createApi(t, fakeSigner(), fakeEnv({ apiToken: () => token, identityBase: "https://id.example" }));
  await api.startRun("s", [{ tool: "a", mode: "timeout" }]);
  token = "";
  await api.spawnGoverned();
  await api.identityMe();
  await api.removeMember("org 1", "u/2");
  assert.deepEqual(t.calls[0].headers, { ...JSON_CT, "x-axor-upload-token": "tok-1" });
  assert.deepEqual(t.calls[0].body, { scenario: "s", faults: [{ tool: "a", mode: "timeout" }], node_id: "proxy" });
  assert.deepEqual(t.calls[1].headers, {});
  assert.equal(t.calls[2].path, "https://id.example/v1/me");
  assert.deepEqual([t.calls[3].method, t.calls[3].path], ["DELETE", "https://id.example/v1/orgs/org%201/members/u%2F2"]);
});

test("query strings, links and long-polls", async () => {
  const t = fakeTransport(() => json({ items: [], total: 0, actions: [], steps: [], next: 0 }));
  const api = createApi(t, fakeSigner(), fakeEnv());
  await api.audit({ action: "pause", who: "", limit: 5 });
  await api.searchSteps({ tool: "bash", text: "", outcome: "refused" });
  await api.remoteFeed(7, 99, undefined, "d-1");
  assert.deepEqual(t.calls.map((c) => c.path), [
    "/v1/audit?action=pause&limit=5", "/v1/runs/search?tool=bash&outcome=refused",
    "/v1/remote/feed?after=7&wait=25&device=d-1"]);
  assert.equal(api.exportUrl("r 1", 2), "/v1/runs/r%201/cases/2/export?format=html&token=tok");
});

test("compliance pack: signed by the custody key when armed", async () => {
  const t = fakeTransport(() => new Response("{}", { headers: { "content-disposition": 'attachment; filename="p.json"' } }));
  const api = createApi(t, fakeSigner(), fakeEnv({ signingKeyId: () => "key-9", vaultSigningToken: () => "st" }));
  const out = await api.compliancePack("2026-01-01", "2026-02-01");
  assert.equal(out.name, "p.json");
  assert.equal(t.calls[0].path, "/v1/audit/compliance?from=2026-01-01&to=2026-02-01&format=json&sign=key-9");
  assert.deepEqual(t.calls[0].headers, { "x-vault-signing-token": "st" });
  // not armed: unsigned, no custody header
  const t2 = fakeTransport(() => new Response("{}"));
  await createApi(t2, fakeSigner({}, null), fakeEnv({ signingKeyId: () => "key-9" })).compliancePack("a", "b", "html");
  assert.equal(t2.calls[0].path, "/v1/audit/compliance?from=a&to=b&format=html");
  assert.deepEqual(t2.calls[0].headers, {});
});

test("operator keys: register this device's key, then bind the id the plane gave it", async () => {
  const t = fakeTransport(() => json({ operator_id: "op_new" }));
  const bound: string[] = [];
  const api = createApi(t, fakeSigner({ setOwnOperatorId: async (id) => { bound.push(id); } }), fakeEnv());
  assert.deepEqual(await api.registerOperatorKey("laptop"), { operator_id: "op_new" });
  assert.deepEqual(t.calls[0].body, { pubkey: "pub-hex", label: "laptop" });
  assert.deepEqual(bound, ["op_new"]);
  assert.equal(api.canSign(), true);
  // a statement without a key to sign it with is refused before anything is sent
  const none = createApi(fakeTransport(), fakeSigner({}, null), fakeEnv());
  await assert.rejects(none.signCodingPolicy(), /no operator key/);
});

test("notes: signed when this device can sign", async () => {
  const t = fakeTransport(() => json({ id: 1 }));
  await createApi(t, fakeSigner(), fakeEnv()).sayToAgent("n", "hello");
  const body = t.calls[0].body as { text: string; signed: { payload: { kind: string; text: string }; operator: string } };
  assert.equal(body.text, "hello");
  assert.equal(body.signed.payload.kind, "note");
  assert.equal(body.signed.operator, "op_alice");
  const t2 = fakeTransport(() => json({ id: 1 }));
  await createApi(t2, fakeSigner({}, null), fakeEnv()).sayToAgent("n", "hello");
  assert.deepEqual(t2.calls[0].body, { text: "hello" });
});

test("one endpoint built on another, the funnel, and a 422 that is an answer", async () => {
  const t = fakeTransport((c) => c.path === "/v1/coding/rules" && c.method === "GET"
    ? json({ exceptions: [{ rule: "a" }], version: 4 })
    : c.path.endsWith("/lab-package") ? json({ detail: { reasons: ["no tools"] } }, 422)
      : json({ seeded: [], nodes: [], sentinel_node: "", probe_node: "" }));
  const env = fakeEnv();
  const api = createApi(t, fakeSigner(), env);
  await api.addCodingException({ rule: "b" });
  assert.deepEqual(t.calls.map((c) => [c.method, c.path]), [["GET", "/v1/coding/rules"], ["PUT", "/v1/coding/exceptions"]]);
  assert.deepEqual(t.calls[1].body, { exceptions: [{ rule: "a" }, { rule: "b" }], version: 4 });
  await api.seedFleet();
  assert.deepEqual(env.tracked, [["demo_fleet_loaded"]]);
  assert.deepEqual(await api.labPackage("r"), { ok: false, reasons: ["no tools"] });
});
