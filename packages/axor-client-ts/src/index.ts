// @axor/client — the non-UI half of every Axor client (the web console, the
// mobile app): the API's types, its endpoints, signed commands, JCS and the
// remote-session E2E core. Consumed as source; no build step.
export type * from "./types/index.ts";
export { ApiError, commandRefusal, parseApiError } from "./errors.ts";
export type { ErrorWords } from "./errors.ts";
export { appendToken, readJson, withHeader } from "./http.ts";
export type { Transport } from "./http.ts";
export { accessExpired, GUEST_CANNOT_READ, guestCannotRead, isGuestToken, OPEN_PATHS } from "./session.ts";
export {
  b64utf8, CASCADE_STOP_BODY, composeSigner, CUSTODY_OPERATOR, custodySignRequest, planePayload,
  RECORDS_OPERATOR, signCascadeStop, signCommand, signedStatement, signFact, withOperator,
} from "./signing.ts";
export type { DeviceKey, Signature, Signer, SigningCustody } from "./signing.ts";
export { pairStreamPath, readFrame, runStreamPath } from "./streams.ts";
export { createApi } from "./api.ts";
export type { Api, ApiEnv } from "./api.ts";
export { canonicalize } from "./jcs.ts";
export * as remoteCore from "./remote/core.ts";
// what the heavy screens compute, apart from how they draw it
export * from "./control.ts";
export * from "./config.ts";
export * from "./replay.ts";
export * as lanes from "./lanes.ts";
