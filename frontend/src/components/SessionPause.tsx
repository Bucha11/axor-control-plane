// Pause / Resume from a session's own screen: the same signed pause command
// Agents sends (POST /v1/plane/{node}/command, `paused`), to the agent node
// the session reports as (needsYou.ts sessionNode). A session that reports
// no node has nothing to pause from here — no button.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge, Loader2, MoreHorizontal, Pause, Play, Square } from "lucide-react";
import { budgetCapState, budgetCapTarget, nextCommandVersion, nodeBudgetCap, nodePaused, nodeStopped, pauseState,
         stopState } from "@axor/client";
import { api, ApiError } from "../api";
import type { NodeInfo, RemoteSession } from "../api";
import { sessionNode } from "../needsYou";
import { errorWords } from "../refusal";
import { isGuestToken, useApp } from "../store";
import { useHasScope, useMay, useMine } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import { navigate } from "../router";
import { confirmStop } from "../tabs/ControlTab";
import { askConfirm } from "./Ask";
import MakeKeyAndSend, { needsKey } from "./MakeKeyAndSend";
import { commandViaPairing, sendToLaptop, usePairedSession } from "../pairedControl";

/** Every agent node, polled: what each laptop session reports as. */
export function useNodes(): NodeInfo[] {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const q = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 10_000, enabled: !guest });
  return q.data ?? [];
}

/** The node a session reports as, among `nodes`. */
export function nodeOf(nodes: NodeInfo[], s: Pick<RemoteSession, "agent" | "session_id">): NodeInfo | undefined {
  const id = sessionNode(nodes.map((n) => n.node_id), s);
  return id ? nodes.find((n) => n.node_id === id) : undefined;
}

/** Paused by an operator's command or from a device paired with the laptop. */
export function isPaused(n: NodeInfo | undefined): boolean {
  return nodePaused(n);
}

/** "paused", on a session's row and in its header. */
export function PausedBadge() {
  return (
    <span data-testid="session-paused" style={{ fontFamily: SANS, fontSize: 12, whiteSpace: "nowrap", borderRadius: 4,
      padding: "1px 6px", color: C.amber, border: `1px solid ${C.amber}` }}>paused</span>
  );
}

// live: working, asking, waiting for a permission, or idle (no status said yet)
const LIVE: RemoteSession["status"][] = ["working", "asks", "permission", "unknown"];

export function SessionPauseButton({ session }: { session: RemoteSession }) {
  const qc = useQueryClient();
  const node = nodeOf(useNodes(), session);
  const mayOperate = useHasScope()("operate");
  const mine = useMine();
  const canAdmin = useMay()("stop_others");
  const [err, setErr] = useState<Error | null>(null);
  const paused = isPaused(node);
  const command = useMutation({
    // on a laptop this browser is paired with: sent there, no operator key (pairedControl.ts)
    mutationFn: async (n: NodeInfo) => (await commandViaPairing(n, pauseState(!isPaused(n)))
      ? undefined : api.command(n.node_id, nextCommandVersion(n), pauseState(!isPaused(n)))),
    onMutate: () => setErr(null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["nodes"] }),
    onError: (e: Error) => {
      setErr(e);
      // another tab (or person) commanded it first: the state as it is now
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
  });
  if (!node || node.example || !mayOperate || (!mine(node.profile?.developer) && !canAdmin)) return null;
  if (nodeStopped(node)) return null;
  // only while the session is live: a done or ended one has nothing to hold
  if (!LIVE.includes(session.status)) return null;
  return (
    <>
      <button data-testid="session-pause" disabled={command.isPending} onClick={() => command.mutate(node)}
        title={paused ? "Let the agent go on from where it paused" : "Hold the agent before its next tool call"}
        style={btn({ padding: "3px 10px", color: paused ? C.text : C.amber, borderColor: paused ? C.steel : C.amber })}>
        {command.isPending ? <Loader2 size={12} className="animate-spin" /> : paused ? <Play size={12} /> : <Pause size={12} />}
        {paused ? "Resume" : "Pause"}
      </button>
      {err && (
        <span role="alert" data-testid="session-pause-error" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red,
          flexBasis: "100%" }}>
          {err instanceof ApiError && err.status === 409
            ? "the agent was commanded elsewhere just now — try again"
            : errorWords(err.message)}
          {needsKey(err) && <MakeKeyAndSend what={paused ? "resume" : "pause"} send={() => command.mutate(node)} />}
        </span>
      )}
    </>
  );
}

// the calls limit offered: N more calls from where the session is now, as the
// agent page's budget cap takes it for a coding session — chosen, not typed
const CAP_CHOICES = [20, 100, 500];

/** "⋯" beside Pause: Stop, a calls limit, and what it did (the agent's page) —
 *  the agent page's commands, to the node the session reports as. */
export function SessionMoreMenu({ session, title }: { session: RemoteSession; title: string }) {
  const qc = useQueryClient();
  const node = nodeOf(useNodes(), session);
  const mayOperate = useHasScope()("operate");
  const mine = useMine();
  const canAdmin = useMay()("stop_others");
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<{ e: Error; what: string; again: () => void } | null>(null);
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, enabled: open && !!node });
  // a laptop this browser is paired with takes Stop and the limit from it (pairedControl.ts)
  const paired = usePairedSession(node?.node_id);
  const command = useMutation({
    mutationFn: async ({ n, state, more }: { n: NodeInfo; state: Record<string, unknown>; what: string;
                                             more?: number | null }) => {
      if (paired && more !== undefined) {
        await sendToLaptop(paired.machineId, { type: "cap", session: paired.session.id, more });
        return;
      }
      if (await commandViaPairing(n, state)) return;
      return api.command(n.node_id, nextCommandVersion(n), state);
    },
    onMutate: () => setErr(null),
    onSuccess: () => { setOpen(false); void qc.invalidateQueries({ queryKey: ["nodes"] }); },
    onError: (e: Error, vars) => {
      setErr({ e, what: vars.what, again: () => command.mutate(vars) });
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
  });
  if (!node || node.example) return null;
  const stopped = nodeStopped(node);
  // as the agent page: operate scope, and a teammate's session only for whoever may stop others
  const operable = mayOperate && (mine(node.profile?.developer) || canAdmin) && !stopped;
  const cur = nodeBudgetCap(node);
  const calls = fleet.data?.nodes.find((r) => r.node_id === node.node_id)?.calls ?? 0;
  // while it runs a cap can only be lowered: no choice above the one it has
  const choices = CAP_CHOICES.map((k) => ({ k, n: budgetCapTarget(k, true, calls) }))
    .filter(({ n }) => cur == null || n < cur);
  const send = (state: Record<string, unknown>, what: string, more?: number | null) =>
    command.mutate({ n: node, state, what, more });
  // the item clicked wears the spinner until the plane takes it
  const doing = (what: string) => command.isPending && command.variables?.what === what;
  const spin = <Loader2 size={11} className="animate-spin" />;
  const item: React.CSSProperties = { background: "none", border: "none", cursor: "pointer", fontFamily: SANS,
    fontSize: 13, color: C.text, padding: "5px 10px", textAlign: "left", display: "flex", alignItems: "center",
    gap: 6, width: "100%" };
  return (
    <>
      <span style={{ position: "relative", display: "inline-flex" }}>
        <button data-testid="session-more" aria-label="more" aria-expanded={open} onClick={() => setOpen(!open)}
          style={btn({ padding: "3px 8px" })}>
          <MoreHorizontal size={13} />
        </button>
        {open && (
          <div role="menu" data-testid="session-more-menu"
            style={{ position: "absolute", top: "100%", right: 0, marginTop: 4, zIndex: 20, minWidth: 200,
                     background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "4px 0" }}>
            {operable && <>
              <button role="menuitem" data-testid="session-stop" disabled={command.isPending} style={{ ...item, color: C.red }}
                onClick={async () => { if (await confirmStop(`“${title}”`, false)) send(stopState(), "stop"); }}>
                {doing("stop") ? spin : <Square size={11} />} Stop
              </button>
              <div data-testid="session-cap" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, padding: "6px 10px 2px",
                                                      borderTop: `1px solid ${C.line}`, marginTop: 4 }}>
                calls limit: <span style={{ color: C.text }}>{cur == null ? "none"
                  : fleet.isPending ? `${cur.toLocaleString("en-US")} · …`
                  : `${cur.toLocaleString("en-US")} · ${Math.max(0, cur - calls)} left`}</span>
              </div>
              {choices.map(({ k, n }) => (
                <button key={k} role="menuitem" data-testid={`session-cap-${k}`} disabled={command.isPending || fleet.isPending} style={item}
                  onClick={async () => {
                    if (cur == null && !await askConfirm(
                      `Cap this session at ${k} more tool call${k === 1 ? "" : "s"}?\n\nWhile it runs the cap can only be lowered, never raised: when it is spent every call is refused (429) until you remove the cap and restart the agent.`)) return;
                    send(budgetCapState(n), `a call cap of ${n}`, k);
                  }}>
                  {doing(`a call cap of ${n}`) ? spin : <Gauge size={11} />} {k} more calls
                </button>
              ))}
              {cur != null && (
                <button role="menuitem" data-testid="session-cap-remove" disabled={command.isPending} style={item}
                  title="Takes effect when the agent's process restarts"
                  onClick={() => send(budgetCapState(null), "remove the cap", null)}>
                  {doing("remove the cap") && spin} remove the limit
                </button>
              )}
            </>}
            <button role="menuitem" data-testid="session-what-it-did"
              style={{ ...item, color: C.steel, ...(operable ? { borderTop: `1px solid ${C.line}`, marginTop: 4 } : {}) }}
              onClick={() => navigate(`govern/${encodeURIComponent(node.node_id)}`)}>
              What it did →
            </button>
          </div>
        )}
      </span>
      {err && (
        <span role="alert" data-testid="session-more-error" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red,
          flexBasis: "100%" }}>
          {err.e instanceof ApiError && err.e.status === 409
            ? "the agent was commanded elsewhere just now — try again"
            : errorWords(err.e.message)}
          {needsKey(err.e) && <MakeKeyAndSend what={err.what} send={err.again} />}
        </span>
      )}
    </>
  );
}
