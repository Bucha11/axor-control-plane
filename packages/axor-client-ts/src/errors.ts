// How a refused request is said. One place for both clients, so a 403 reads
// the same sentence on the web and on the phone.

/** A request the plane refused, said as a person reads it. The message is the
 *  plane's own sentence (`detail`), never the raw body: `403 {"detail": …}`
 *  reached the screen as JSON on many pages (QA run 2026-11-27). `status` and
 *  `code` (`account_required`, `plan_required`, …) are for code to branch on. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ApiError";
  }
}

/** The words a client says in its own voice rather than the plane's: who may
 *  change something (a scope refusal), and why a credential was refused (a 401
 *  — which depends on the client's session: guest, signed out, …). */
export interface ErrorWords {
  scopeWords(need: string, have: string[]): string;
  /** the sentence for a 401; read only when the status is 401 */
  unauthorized(): string;
}

/** The ApiError for a refused response's status and body text. */
export function parseApiError(status: number, text: string, words: ErrorWords): ApiError {
  let code = "";
  let wordsOut = "";
  try {
    const body = JSON.parse(text) as { detail?: unknown; error?: unknown };
    const d = body.detail;
    if (typeof body.error === "string") code = body.error;
    if (typeof d === "string") wordsOut = d;
    else if (Array.isArray(d)) {
      // a validation error: what was wrong with each field, not the input back
      wordsOut = d.map((x) => (x && typeof x === "object" && "msg" in x ? String((x as { msg: unknown }).msg) : ""))
        .filter(Boolean).join("; ").replace(/^Value error,\s*/i, "");
    } else if (d && typeof d === "object") {
      const o = d as { code?: unknown; error?: unknown; detail?: unknown; message?: unknown };
      code = String(o.code ?? o.error ?? code ?? "");
      wordsOut = String(o.detail ?? o.message ?? "");
    }
    // a scope refusal: who the caller is and who can, not "forbidden" (QA-195)
    if (!wordsOut && body.error === "forbidden" && typeof (body as { need?: unknown }).need === "string") {
      const b = body as { need: string; have?: unknown };
      wordsOut = words.scopeWords(b.need, Array.isArray(b.have) ? b.have.map(String) : []);
    }
    if (!wordsOut && typeof body.error === "string") wordsOut = body.error.replace(/_/g, " ");
  } catch { /* not JSON */ }
  // not the plane's sentence: a proxy's or server's own page ("Internal Server
  // Error", nginx's HTML — "413 Request Entity Too Large") is said in words,
  // never shown raw (QA-234, QA-217)
  if (status >= 500 && /^(internal server error|bad gateway|service unavailable|gateway time-?out)$/i.test(wordsOut.trim())) {
    wordsOut = "";   // the status phrase, not a sentence (QA-461)
  }
  if (!wordsOut) {
    wordsOut = status === 413 ? "that is too large for the plane to take in one request — send less at a time"
      : status >= 500 ? `the plane could not answer (HTTP ${status}) — try again in a moment`
      : /^\s*</.test(text) || !text.trim() ? `the request was refused (HTTP ${status})`
        : text.trim().slice(0, 300);
  }
  // a refused credential is said in this app's words, never the plane's raw
  // 401 text (QA-236); the reason, if any, is on the session-ended banner
  if (status === 401) {
    code = code || "unauthorized";
    wordsOut = words.unauthorized();
  }
  return new ApiError(status, code, wordsOut.length > 600 ? `${wordsOut.slice(0, 600)}…` : wordsOut);
}

/** A command the plane refused for its signature, said with what to do: the
 *  raw "no operator keys registered" left an operator nowhere to go (QA-003). */
export function commandRefusal(e: unknown, hasKey = true): unknown {
  if (!(e instanceof ApiError) || e.status !== 403) return e;
  if (/no operator keys registered/.test(e.message)) {
    return new ApiError(403, "operator_key_needed",
      "this workspace signs every command, and it has no operator key yet — an owner or admin "
      + "makes one for this browser in Settings → workspace → operator keys");
  }
  // revoked on purpose: "not one the workspace knows — register it" sent its
  // holder to register the key that was taken away (QA-173)
  if (/was revoked/.test(e.message)) {
    return new ApiError(403, "operator_key_revoked",
      "this browser's operator key was revoked — an owner or admin took it away. To sign again, "
      + "make a new one in Settings → workspace → operator keys and have it vouched for");
  }
  // this browser has no key at all: it sent no operator, and saying its key
  // is unknown read as if it had one (QA-083)
  if (!hasKey && /sig_invalid|unknown operator|operator=/.test(e.message)) {
    return new ApiError(403, "operator_key_needed",
      "this workspace signs every command, and this browser has no operator key — make one in "
      + "Settings → workspace → operator keys");
  }
  if (/sig_invalid|unknown operator|operator=/.test(e.message)) {
    return new ApiError(403, "operator_key_unknown",
      "this browser's operator key is not one the workspace knows — register it in "
      + "Settings → workspace → operator keys");
  }
  return e;
}
