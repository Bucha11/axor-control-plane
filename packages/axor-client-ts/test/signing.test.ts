// The signed command posture: what is signed, the body the plane takes, who
// signs (this device's key, else the custody), and withOperator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize } from "../src/jcs.ts";
import {
  b64utf8, composeSigner, custodySignRequest, planePayload, RECORDS_OPERATOR, signCascadeStop, signCommand,
  signedStatement, signFact, withOperator,
} from "../src/signing.ts";
import type { DeviceKey, Signer } from "../src/signing.ts";
import { fakeSigner, vectors } from "./helpers.ts";

const doc = vectors("jcs-signing.json");
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The vectors' Ed25519 test key (its seed is public by design), as a Signer. */
async function seedSigner(operator: string | null): Promise<Signer> {
  const pkcs8 = Buffer.from("302e020100300506032b657004220420" + doc.seed_hex, "hex");
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const sign = async (p: unknown) => ({
    operator: operator ?? "op_ui",
    sig: hex(await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(canonicalize(p)))),
  });
  return { operatorId: async () => operator ?? "op_ui", sign, armed: () => true, signOwn: sign, ownReady: () => true,
           ownPublicKey: async () => doc.public_key_hex, setOwnOperatorId: async () => undefined };
}

test("planePayload is the envelope the vectors sign: jcs({body, node_id, timestamp, version})", () => {
  for (const v of doc.vectors) {
    const p = v.payload;
    assert.equal(canonicalize(planePayload(p.node_id, p.version, p.body, p.timestamp)), v.canonical, v.name);
  }
});

test("signCommand signs exactly the vectors' bytes: same signature as the kernel's", async () => {
  for (const v of doc.vectors.filter((x: { payload: { version: number } }) => x.payload.version !== 0)) {
    const p = v.payload;
    // the command's own operator record is the signer: take the one the vector carries
    const rec = RECORDS_OPERATOR.map((k) => p.body[k]?.operator).find(Boolean) ?? null;
    const signer = await seedSigner(rec);
    const { body, signed } = await signCommand(signer, p.node_id, p.version, p.body, p.timestamp);
    assert.equal(signed?.sig, v.signature_hex, v.name);
    assert.deepEqual(Object.keys(body), ["version", "state", "operator", "timestamp", "sig"]);
    assert.deepEqual(body, { version: p.version, state: p.body, operator: signed?.operator, timestamp: p.timestamp,
                             sig: v.signature_hex });
  }
});

test("signFact signs version 0 and makes the fact's own operator the signer", async () => {
  const v = doc.vectors.find((x: { name: string }) => x.name === "attestation_fact");
  const p = v.payload;
  const signer = await seedSigner(p.body.operator ?? null);
  const { body, signed } = await signFact(signer, p.node_id, p.body, p.timestamp);
  assert.equal(signed?.sig, v.signature_hex);
  assert.deepEqual(Object.keys(body), ["fact", "operator", "timestamp", "sig"]);

  const s = fakeSigner({}, "op_bob");
  const out = await signFact(s, "n1", { kind: "operator_attestation", operator: "op_ui" }, "T");
  assert.equal(out.body.fact.operator, "op_bob");
  assert.deepEqual(s.signed[0], { node_id: "n1", version: 0, body: { kind: "operator_attestation", operator: "op_bob" },
                                  timestamp: "T" });
  // a fact without an operator field is not given one
  const s2 = fakeSigner({}, "op_bob");
  assert.deepEqual((await signFact(s2, "n1", { kind: "x" }, "T")).body.fact, { kind: "x" });
});

test("signCommand with no signer: empty operator and sig, state untouched (QA-083)", async () => {
  const s = fakeSigner({}, null);
  const state = { replan: { goal: "g", operator: "op_ui" } };
  const { body, signed } = await signCommand(s, "n", 4, state, "T");
  assert.equal(signed, null);
  assert.deepEqual(body, { version: 4, state, operator: "", timestamp: "T", sig: "" });
});

test("signCommand stamps one fresh timestamp, the one signed", async () => {
  const s = fakeSigner();
  const { body } = await signCommand(s, "n", 1, { paused: true });
  assert.match(body.timestamp, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal((s.signed[0] as { timestamp: string }).timestamp, body.timestamp);
});

test("signCascadeStop signs the delta the backend rebuilds", async () => {
  const s = fakeSigner();
  const { body } = await signCascadeStop(s, "root", 9, "T");
  assert.deepEqual(s.signed[0], { node_id: "root", version: 9, body: { stopped: true, cascade: true }, timestamp: "T" });
  assert.deepEqual(body, { version: 9, operator: "op_alice", timestamp: "T", sig: "ab".repeat(32) });
});

test("withOperator sets the signer on each operator record, nothing else", () => {
  const state = {
    paused: true, replan: { goal: "g", operator: "op_ui" }, pending_injection: { id: "i" },
    pending_excision: ["not", "an", "object"], pending_experiment: null,
  };
  const out = withOperator(state, "op_carol");
  assert.deepEqual(out, {
    paused: true, replan: { goal: "g", operator: "op_carol" }, pending_injection: { id: "i", operator: "op_carol" },
    pending_excision: ["not", "an", "object"], pending_experiment: null,
  });
  assert.notEqual(out, state);
  assert.equal(state.replan.operator, "op_ui");          // not mutated
  assert.equal(withOperator(state, null), state);         // nobody signs: as it was
});

test("composeSigner: this device's key first, else the custody as op_ui, else nothing", async () => {
  let key: { pubHex: string; operatorId: string | null } | null = null;
  let custodyKey = "";
  const own: DeviceKey = {
    load: async () => key,
    create: async () => { key = { pubHex: "new-pub", operatorId: null }; return key; },
    ready: () => !!key?.operatorId,
    sign: async () => (key?.operatorId ? { operator: key.operatorId, sig: "own" } : null),
    setOperatorId: async (id) => { if (key) key = { ...key, operatorId: id }; },
  };
  const s = composeSigner(own, { keyId: () => custodyKey, sign: async () => "custody-sig" });

  assert.equal(await s.operatorId(), null);
  assert.equal(await s.sign({}), null);
  assert.equal(s.armed(), false);

  custodyKey = "k1";
  assert.equal(await s.operatorId(), "op_ui");
  assert.deepEqual(await s.sign({}), { operator: "op_ui", sig: "custody-sig" });
  assert.equal(s.armed(), true);
  assert.equal(await s.signOwn({}), null);               // statements: this device's key alone

  assert.equal(await s.ownPublicKey(), "new-pub");        // made when there was none
  await s.setOwnOperatorId("op_me");
  assert.equal(await s.ownPublicKey(), "new-pub");        // and kept after
  assert.equal(await s.operatorId(), "op_me");
  assert.deepEqual(await s.sign({}), { operator: "op_me", sig: "own" });
  assert.equal(s.ownReady(), true);
});

test("composeSigner: the operator a command records is the one that signs it", async () => {
  // this device's key has an operator id, but signs nothing (a key that can no
  // longer sign): the custody must not sign, as op_ui, a state naming op_me
  const own: DeviceKey = {
    load: async () => ({ pubHex: "p", operatorId: "op_me" }), create: async () => ({ pubHex: "p" }),
    ready: () => true, sign: async () => null, setOperatorId: async () => undefined,
  };
  const s = composeSigner(own, { keyId: () => "k1", sign: async () => "custody-sig" });
  const { body, signed } = await signCommand(s, "n", 2, { replan: { goal: "g" } }, "T");
  assert.equal(signed, null);
  assert.notEqual(body.operator, "op_ui");

  // any Signer whose signature names another operator than the stamp: refused
  const odd = fakeSigner({ operatorId: async () => "op_me" }, "op_ui");
  await assert.rejects(signCommand(odd, "n", 2, { replan: { goal: "g" } }, "T"), /signed by op_ui/);
  await assert.rejects(signFact(odd, "n", { kind: "x", operator: "x" }, "T"), /signed by op_ui/);
});

test("signedStatement: signed by this device's key, or undefined", async () => {
  const p = { kind: "note", node_id: "n", text: "hi", ts: "T" };
  assert.deepEqual(await signedStatement(fakeSigner(), p), { payload: p, operator: "op_alice", sig: "ab".repeat(32) });
  assert.equal(await signedStatement(fakeSigner({}, null), p), undefined);
});

test("custodySignRequest: base64 of the payload's JCS bytes (UTF-8)", () => {
  const p = { b: "é", a: 1 };
  const r = custodySignRequest(p, "key-1");
  assert.deepEqual(r, { operator: "op_ui", key_id: "key-1", payload_b64: b64utf8(canonicalize(p)) });
  assert.equal(Buffer.from(r.payload_b64, "base64").toString("utf8"), '{"a":1,"b":"é"}');
});
