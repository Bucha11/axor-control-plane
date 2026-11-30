// Signed commands (protocol §6): the client canonicalizes the payload itself
// (JCS, byte-identical to the adapter's kernel) and signs exactly those bytes,
// so a compromised relay cannot forge a command — the signer, not the relay,
// decides what was signed. How a platform holds its key is its own (the web:
// a WebCrypto key in IndexedDB, else the vault's signing custody); what is
// signed, and how a command carries the signature, is here.
import { canonicalize } from "./jcs.ts";

export interface Signature { operator: string; sig: string }

/** Who signs this client's commands, and how. */
export interface Signer {
  /** Who signs this client's commands: its own operator key, else the signing
   *  custody's operator; null when it signs nothing. */
  operatorId(): Promise<string | null>;
  /** A plane command's signature: this device's own key first, else the
   *  signing custody; null when neither. */
  sign(payload: unknown): Promise<Signature | null>;
  /** Whether the signed posture is armed (sync). */
  armed(): boolean;
  // ── this device's own operator key alone: notes, the coding policy, vouches
  /** A statement signed by this device's key; null with no registered key. */
  signOwn(payload: unknown): Promise<Signature | null>;
  /** Whether this device's key is registered and ready to sign (sync). */
  ownReady(): boolean;
  /** This device's public key (hex), made first if there is none. */
  ownPublicKey(): Promise<string>;
  /** Bind this device's key to the operator id the plane gave it. */
  setOwnOperatorId(operatorId: string): Promise<void>;
}

/** This device's own operator key, as a platform keeps it. */
export interface DeviceKey {
  load(): Promise<{ pubHex: string; operatorId: string | null } | null>;
  create(): Promise<{ pubHex: string }>;
  ready(): boolean;
  sign(payload: unknown): Promise<Signature | null>;
  setOperatorId(operatorId: string): Promise<void>;
}

/** The deployment's signing custody (the vault), when one is chosen. */
export interface SigningCustody {
  /** the custody key in use; "" when none is chosen */
  keyId(): string;
  /** the signature hex over the payload's JCS bytes */
  sign(payload: unknown): Promise<string>;
}

/** The operator a command signed by the signing custody names. */
export const CUSTODY_OPERATOR = "op_ui";

/** A Signer from this device's own key, falling back to the signing custody. */
export function composeSigner(own: DeviceKey, custody: SigningCustody): Signer {
  // One choice for both: the operator a command records is the one that signs
  // it. This device's key once it has an operator id (no falling back to the
  // custody then: that would sign as op_ui a state that names another).
  const ownSigns = async () => !!(await own.load())?.operatorId;
  return {
    operatorId: async () => {
      const k = await own.load();
      if (k?.operatorId) return k.operatorId;
      return custody.keyId() ? CUSTODY_OPERATOR : null;
    },
    sign: async (payload) => {
      if (await ownSigns()) return own.sign(payload);
      if (custody.keyId()) return { operator: CUSTODY_OPERATOR, sig: await custody.sign(payload) };
      return null;
    },
    // True when the signed posture is armed: this device's key is ready, or a
    // custody key is selected. The custody token is sent alongside and is only
    // required when the backend has configured a signing gate (open in dev).
    armed: () => own.ready() || Boolean(custody.keyId()),
    signOwn: (payload) => own.sign(payload),
    ownReady: () => own.ready(),
    ownPublicKey: async () => ((await own.load()) ?? (await own.create())).pubHex,
    setOwnOperatorId: (operatorId) => own.setOperatorId(operatorId),
  };
}

// A command's own record of who asked (a replan's, a cut's, an injection's) is
// the operator who signs it: "op_ui" inside a command signed by another key
// recorded the wrong person (QA-083).
export const RECORDS_OPERATOR = ["replan", "pending_injection", "pending_excision", "pending_experiment"];
export function withOperator(state: Record<string, unknown>, who: string | null): Record<string, unknown> {
  if (!who) return state;
  const out = { ...state };
  for (const k of RECORDS_OPERATOR) {
    const v = out[k];
    if (v && typeof v === "object" && !Array.isArray(v)) out[k] = { ...v, operator: who };
  }
  return out;
}

/** A signature by someone other than the operator the payload was stamped
 *  with (the key changed in between) is not sent. */
function sameSigner(signed: Signature | null, who: string | null): Signature | null {
  if (signed && signed.operator !== who) {
    throw new Error(`signed by ${signed.operator}, but the command names ${who ?? "nobody"} — try again`);
  }
  return signed;
}

/** What the adapter reconstructs and verifies for a plane command or fact:
 *  (node_id, version, body, timestamp). Facts sign version 0. */
export function planePayload(nodeId: string, version: number, body: unknown, timestamp: string):
    { node_id: string; version: number; body: unknown; timestamp: string } {
  return { node_id: nodeId, version, body, timestamp };
}

/** POST /v1/plane/{node}/command, signed: the state with its operator records
 *  set to the signer, and the body the plane takes. `signed` is null when this
 *  client signs nothing — the operator and sig go empty then: a made-up
 *  "op_ui" was refused as an unknown operator (QA-083). */
export async function signCommand(
  signer: Signer, nodeId: string, version: number, state: Record<string, unknown>,
  timestamp = new Date().toISOString(),
): Promise<{ body: { version: number; state: Record<string, unknown>; operator: string; timestamp: string; sig: string };
             signed: Signature | null }> {
  // One timestamp, signed and sent — the adapter reconstructs the exact bytes
  // from (node_id, version, body=state, timestamp), so they must match.
  const who = await signer.operatorId();
  const s = withOperator(state, who);
  const signed = sameSigner(await signer.sign(planePayload(nodeId, version, s, timestamp)), who);
  return {
    body: { version, state: s, operator: signed?.operator ?? "", timestamp, sig: signed?.sig ?? "" },
    signed,
  };
}

/** POST /v1/plane/{node}/facts, signed like a command with version 0: the
 *  fact's own "who" (when it has one) is the signer, not a fixed "op_ui"
 *  (QA-122). */
export async function signFact(
  signer: Signer, nodeId: string, fact: Record<string, unknown>,
  timestamp = new Date().toISOString(),
): Promise<{ body: { fact: Record<string, unknown>; operator: string; timestamp: string; sig: string };
             signed: Signature | null }> {
  const who = await signer.operatorId();
  const body = who && "operator" in fact ? { ...fact, operator: who } : fact;
  const signed = sameSigner(await signer.sign(planePayload(nodeId, 0, body, timestamp)), who);
  return { body: { fact: body, operator: signed?.operator ?? "", timestamp, sig: signed?.sig ?? "" }, signed };
}

/** The delta a cascade stop signs — the one the backend rebuilds: sent to the
 *  subtree ROOT, the tree distributes it child-ward (spec v2 Ch.4 §6). */
export const CASCADE_STOP_BODY = { stopped: true, cascade: true } as const;

/** POST /v1/plane/{node}/cascade-stop, signed. */
export async function signCascadeStop(
  signer: Signer, nodeId: string, version: number, timestamp = new Date().toISOString(),
): Promise<{ body: { version: number; operator: string; timestamp: string; sig: string }; signed: Signature | null }> {
  const signed = await signer.sign(planePayload(nodeId, version, { ...CASCADE_STOP_BODY }, timestamp));
  return { body: { version, operator: signed?.operator ?? "", timestamp, sig: signed?.sig ?? "" }, signed };
}

/** An operator's signature over a statement (a note, the coding policy), when
 *  this device's own key can sign; undefined otherwise — the plane takes it
 *  unsigned and a sidecar with operator keys treats it as outside text. */
export async function signedStatement(signer: Signer, payload: Record<string, unknown>):
    Promise<{ payload: Record<string, unknown>; operator: string; sig: string } | undefined> {
  const s = await signer.signOwn(payload);
  return s ? { payload, ...s } : undefined;
}

/** base64 of the UTF-8 bytes of a string (btoa is latin1-only, so encode first). */
export function b64utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The body of POST /v1/vault/signing/sign: the custody signs exactly the JCS
 *  bytes this client canonicalized. */
export function custodySignRequest(payload: unknown, keyId: string):
    { operator: string; key_id: string; payload_b64: string } {
  return { operator: CUSTODY_OPERATOR, key_id: keyId, payload_b64: b64utf8(canonicalize(payload)) };
}
