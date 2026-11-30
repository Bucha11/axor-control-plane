// Shared fakes for the package tests: a recording Transport, a Signer, an ApiEnv.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parseApiError } from "../src/errors.ts";
import type { ApiEnv } from "../src/api.ts";
import type { Transport } from "../src/http.ts";
import type { Signature, Signer } from "../src/signing.ts";
import { appendToken, readJson } from "../src/http.ts";

export function vectors<T = any>(name: string): T {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(readFileSync(resolve(here, "../../../test-vectors", name), "utf8")) as T;
}

export interface Call { path: string; method: string; headers: Record<string, string>; body: unknown }

export const words = {
  scopeWords: (need: string, have: string[]) => `[${have.join(",")}] can't change this — ${need} can`,
  unauthorized: () => "you are signed out — sign in again",
};

/** A Transport that records each request and answers with `reply`. */
export function fakeTransport(reply: (c: Call) => Response = () => json({})): Transport & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (path, init = {}) => {
      const h: Record<string, string> = {};
      new Headers(init.headers).forEach((v, k) => { h[k] = v; });
      const c: Call = {
        path, method: (init.method ?? "GET").toUpperCase(), headers: h,
        body: typeof init.body === "string" ? JSON.parse(init.body) : init.body ?? null,
      };
      calls.push(c);
      return reply(c);
    },
    json: (r) => readJson(r, (status, text) => parseApiError(status, text, words)),
    urlWithToken: (p) => appendToken(p, "tok"),
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** A Signer with a fixed operator and a fake signature over the payload. */
export function fakeSigner(over: Partial<Signer> = {}, operator: string | null = "op_alice"): Signer & { signed: unknown[] } {
  const signed: unknown[] = [];
  const sign = async (p: unknown): Promise<Signature | null> => {
    signed.push(p);
    return operator ? { operator, sig: "ab".repeat(32) } : null;
  };
  return {
    signed,
    operatorId: async () => operator,
    sign,
    armed: () => operator !== null,
    signOwn: sign,
    ownReady: () => operator !== null,
    ownPublicKey: async () => "pub-hex",
    setOwnOperatorId: async () => undefined,
    ...over,
  };
}

export function fakeEnv(over: Partial<ApiEnv> = {}): ApiEnv & { tracked: unknown[][] } {
  const tracked: unknown[][] = [];
  return {
    tracked,
    identityBase: "/identity",
    apiToken: () => "",
    sessionSettled: async () => undefined,
    vaultCredsToken: () => "",
    vaultSigningToken: () => "",
    signingKeyId: () => "",
    sealSecret: async (k, s) => `sealed(${k},${s})`,
    track: (...a) => { tracked.push(a); },
    blobUrl: () => "blob:x",
    ...over,
  };
}
