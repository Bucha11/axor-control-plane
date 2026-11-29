// The plane's server-sent event streams: where they are and how a frame reads.
// Opening one (EventSource on the web, a polyfill on the phone) and reopening
// it after a refused reconnect is the platform's.

/** A pair session's feed, live (events: step, notes, pair, control, ended). */
export function pairStreamPath(token: string, after: number): string {
  return `/v1/pair/${encodeURIComponent(token)}/stream?after=${after}`;
}

/** A run's live audit stream (event: `event`, each a KernelEvent). */
export function runStreamPath(runId: string): string {
  return `/v1/runs/${encodeURIComponent(runId)}/stream`;
}

/** Hand a frame's JSON data to `f`; a malformed frame is dropped (and so is
 *  whatever `f` throws on it — a bad frame never breaks the stream). */
export function readFrame<T>(data: unknown, f: (v: T) => void): void {
  try { f(JSON.parse(data as string) as T); } catch { /* malformed frame */ }
}
