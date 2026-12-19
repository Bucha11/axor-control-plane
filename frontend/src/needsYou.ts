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
import { useApp } from "./store";
import type { Inbox, RemoteSession } from "./api";
import { hostSlug } from "./nodeNames";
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
  /** to look at, nobody waiting: new incidents, rules to offer, what went quiet */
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

/** What the Inbox has to look at: in a coding menu, only incidents that put
 *  the work in doubt (a refusal held — the agent asks when it is stopped on
 *  one) and rules to offer; else every new incident. */
export function toLook(d: Inbox | undefined, coding: boolean): number {
  if (!d) return 0;
  const caught = d.incidents?.caught;
  return coding && caught ? caught.new + (d.suggestions?.length ?? 0) + (d.service?.length ?? 0) : d.to_look ?? 0;
}

export function useNeedsYou(pollMs: number | false = INBOX_POLL_MS): NeedsYou {
  const q = useInbox(pollMs);
  const sessions = useWaitingSessions();
  const finished = useFinishedSessions();
  const coding = useApp((s) => s.journey) === "coding";
  return {
    quiet: toLook(q.data, coding) + finished.length,
    // a plane before `waiting` counted everything in `total`
    total: (q.data?.waiting ?? q.data?.total ?? 0) + sessions.length,
    toLook: toLook(q.data, coding),
    inbox: q.data,
    sessions,
    byNode: q.data?.nodes ?? {},
  };
}

/** The agent node a laptop session reports as (axor-wrap's sidecar names it
 *  `<agent>-<host>-<first 8 of the session id>`), among `nodeIds`; null when
 *  it reports none. One session can have reported under two names (Windows'
 *  and its WSL's, once the same): the one of `host` — another only when it is
 *  the only one (a machine renamed since). */
export function sessionNode(nodeIds: Iterable<string>, s: Pick<RemoteSession, "agent" | "session_id">,
                            host: string): string | null {
  const tail = (s.session_id ?? "").slice(0, 8);
  if (tail.length < 8) return null;
  const found = [...nodeIds].filter((id) => id.startsWith(`${s.agent}-`) && id.endsWith(`-${tail}`));
  return found.find((id) => id === `${s.agent}-${hostSlug(host)}-${tail}`) ?? (found.length === 1 ? found[0] : null);
}

/** "1 needs you" / "3 need you". */
export function needWords(n: number): string {
  return `${n} need${n === 1 ? "s" : ""} you`;
}
