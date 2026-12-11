// What needs the person — one definition, read by every screen that says it:
// Agents' header and its "needs you" agents, the Inbox, Sessions and the menu's
// badges. Two halves:
//   - the plane's: GET /v1/inbox — `total` (asks, held messages, pair requests,
//     incidents that need a look, keys to vouch for) and `nodes`, how many of
//     those are about each agent;
//   - the laptop's: sessions on the person's machines that ask them something
//     (`asks`, `permission`), known only to a device paired with the machine:
//     the plane cannot read them (E2E).
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "./api";
import type { Inbox, RemoteSession } from "./api";
import { useFinishedSessions, useWaitingSessions, type WaitingSession } from "./remoteStore";

export const INBOX_POLL_MS = 15_000;

/** The plane's half. `missing`: the plane has no /v1/inbox yet. */
export function useInbox(pollMs: number | false = INBOX_POLL_MS) {
  const q = useQuery({
    queryKey: ["inbox"],
    queryFn: api.inbox,
    // react-query pauses the interval while the page is hidden
    // stop on 404 (a plane without /v1/inbox) and on 401/403 (signed out, or
    // not allowed): polling those every minute only fills the plane's logs
    refetchInterval: (query) => (query.state.error instanceof ApiError
      && [401, 403, 404].includes(query.state.error.status) ? false : pollMs),
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: 5_000,
  });
  const missing = q.error instanceof ApiError && q.error.status === 404;
  return { ...q, missing };
}

export interface NeedsYou {
  /** what waits on a person — someone is stopped until they answer: the
   *  number every screen and badge says. Incidents are not in it: the work
   *  went on (`toLook`). */
  total: number;
  /** to look at, nobody waiting: new incidents and rules to offer */
  toLook: number;
  /** everything else the Inbox lists, nobody waiting: the plane's to-look
   *  items and sessions that finished a task since last opened here — the
   *  quiet number on the Inbox's tab when nothing waits */
  quiet: number;
  inbox: Inbox | undefined;
  sessions: WaitingSession[];
  /** the plane's items by the agent they are about */
  byNode: Record<string, number>;
}

export function useNeedsYou(pollMs: number | false = INBOX_POLL_MS): NeedsYou {
  const q = useInbox(pollMs);
  const sessions = useWaitingSessions();
  const finished = useFinishedSessions();
  return {
    quiet: (q.data?.to_look ?? 0) + finished.length,
    // a plane before `waiting` counted everything in `total`
    total: (q.data?.waiting ?? q.data?.total ?? 0) + sessions.length,
    toLook: q.data?.to_look ?? 0,
    inbox: q.data,
    sessions,
    byNode: q.data?.nodes ?? {},
  };
}

/** The agent node a laptop session reports as (axor-wrap's sidecar names it
 *  `<agent>-<host>-<first 8 of the session id>`), among `nodeIds`; null when
 *  it reports none. */
export function sessionNode(nodeIds: Iterable<string>, s: Pick<RemoteSession, "agent" | "session_id">): string | null {
  const tail = (s.session_id ?? "").slice(0, 8);
  if (tail.length < 8) return null;
  for (const id of nodeIds) {
    if (id.startsWith(`${s.agent}-`) && id.endsWith(`-${tail}`)) return id;
  }
  return null;
}

/** "1 needs you" / "3 need you". */
export function needWords(n: number): string {
  return `${n} need${n === 1 ? "s" : ""} you`;
}
