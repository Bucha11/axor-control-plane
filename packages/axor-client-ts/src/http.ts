// The seam between the shared client and a platform. Everything about WHO is
// asking — the session, refreshing it, a guest token, where it is kept — lives
// in the platform's Transport (the web builds one from its zustand store and
// identity refresh; the phone from its own keychain). The client only says
// what to ask for.

export interface Transport {
  /** An authenticated request to a path of the plane (`/v1/…`, `/axor/…`, or
   *  the identity service's base + `/v1/…`). Resolves with the response as it
   *  came, refusals included: reading it is `json`'s job. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** The body of an OK response; a refused one throws (an ApiError, said in
   *  the platform's words — see `readJson` and `parseApiError`). */
  json<T>(r: Response): Promise<T>;
  /** The path with the session's credential in the query, for what cannot
   *  carry a header (EventSource, a link the browser opens). */
  urlWithToken(path: string): string;
}

/** The body of an OK response, or the error `toError` makes of a refused one
 *  (from its status and body text). What a Transport's `json` normally is. */
export async function readJson<T>(resp: Response, toError: (status: number, text: string) => Error): Promise<T> {
  if (!resp.ok) throw toError(resp.status, await resp.text());
  return resp.json() as Promise<T>;
}

/** `init` with one more header (left out when `value` is empty). The headers
 *  already there are kept as a plain record, as every caller here passes them. */
export function withHeader(init: RequestInit, name: string, value: string): RequestInit {
  return {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      ...(value ? { [name]: value } : {}),
    },
  };
}

/** `url` with `token=` appended (nothing when there is no token). */
export function appendToken(url: string, token: string): string {
  if (!token) return url;
  return url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token);
}
