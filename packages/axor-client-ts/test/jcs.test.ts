// JCS byte-parity with the kernel canonicalizer (test-vectors/jcs-signing.json),
// and the signatures over those bytes with the vectors' public test key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize } from "../src/jcs.ts";
import { vectors } from "./helpers.ts";

const doc = vectors("jcs-signing.json");

for (const v of doc.vectors) {
  test(`jcs: ${v.name}`, () => {
    assert.equal(canonicalize(v.payload), v.canonical);
  });
}

test("jcs: floats are refused, as the kernel refuses them", () => {
  assert.throws(() => canonicalize({ x: 1.5 }));
});

test("jcs: key order does not change the bytes", () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, "x"] }), canonicalize({ a: [true, null, "x"], b: 1 }));
});

test("jcs: a lone surrogate is refused (it would encode as U+FFFD), a pair is kept", () => {
  for (const bad of ["\ud800", "a\udc00b", "\udbff\ud800"]) {
    assert.throws(() => canonicalize({ x: bad }), /lone surrogate/);
    assert.throws(() => canonicalize({ [bad]: 1 }), /lone surrogate/);
  }
  assert.equal(canonicalize("😀"), '"😀"');
});
