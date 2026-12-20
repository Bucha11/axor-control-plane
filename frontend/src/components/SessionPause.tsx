// Pause / Resume from a session's own screen: the same signed pause command
// Agents sends (POST /v1/plane/{node}/command, `paused`), to the agent node
// the session reports as (needsYou.ts sessionNode). A session that reports
// no node has nothing to pause from here — no button.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleStop, Gauge, Loader2, MoreHorizontal, Pause, Play, Square, SquareTerminal, Users } from "lucide-react";
import { navigate } from "../router";
import { budgetCapState, budgetCapTarget, nextCommandVersion, nodeBudgetCap, nodePaused, nodeStopped, pauseState } from "@axor/client";
import { api, ApiError } from "../api";
import type { NodeInfo, RemoteSession } from "../api";
import { sessionNode } from "../needsYou";
import { errorWords } from "../refusal";
import { isGuestToken, useApp } from "../store";
import { useHasScope, useMay, useMine } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import { askConfirm } from "./Ask";
import { Loading, NeedsALook, RunsPanel } from "../tabs/ControlTab";
import MakeKeyAndSend, { needsKey } from "./MakeKeyAndSend";
import { commandViaPairing, sendToLaptop, usePairedSession } from "../pairedControl";
import ShareSession from "./ShareSession";

/** Every agent node, polled: what each laptop session reports as. */
export function useNodes(): NodeInfo[] {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const q = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 10_000, enabled: !guest });
  return q.data ?? [];
}

/** The node a session reports as, among `nodes`. */
export function nodeOf(nodes: NodeInfo[], s: Pick<RemoteSession, "agent" | "session_id">,
                       host: string): NodeInfo | undefined {
  const id = sessionNode(nodes.map((n) => n.node_id), s, host);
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

export function SessionPauseButton({ session, host }: { session: RemoteSession; host: string }) {
  const qc = useQueryClient();
  const node = nodeOf(useNodes(), session, host);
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
  // only while the session is live: a done or ended one has nothing to hold —
  // but a paused one keeps Resume (held, its agent ends its turn: done)
  if (!paused && !LIVE.includes(session.status)) return null;
  return (
    <>
      <button data-testid="session-pause" disabled={command.isPending} onClick={() => command.mutate(node)}
        title={paused ? "Let the agent go on from where it paused" : "Hold the agent before its next tool call"}
        style={btn({ padding: "3px 10px", color: paused ? C.text : C.amber, borderColor: paused ? C.steel : C.amber })}>
        {command.isPending ? <Loader2 size={12} className="animate-spin" /> : paused ? <Play size={12} /> : <Pause size={12} />}
        {paused ? "Resume" : "Pause"}
      </button>
      {err && (
        <span role="alert" data-testid="session-pause-error" style={{ fontFamily: SANS, fontSize: 13, color: C.red,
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

/** "⋯" beside Pause: interrupt the task, end the session (both typed into its
 *  terminal on the laptop), the laptop's screen when there is one to show
 *  (`onScreen`), and a calls limit (the agent page's, to the node the session
 *  reports as). What it did is the session's Activity tab. */
export function SessionMoreMenu({ session, host, title, machineId, canDrive, onScreen }: {
  session: RemoteSession; host: string; title: string; machineId: string; canDrive: boolean; onScreen?: () => void;
}) {
  const qc = useQueryClient();
  const node = nodeOf(useNodes(), session, host);
  const mayOperate = useHasScope()("operate");
  const mine = useMine();
  const canAdmin = useMay()("stop_others");
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<{ e: Error; what: string; again: () => void } | null>(null);
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, enabled: open && !!node });
  // a pair already open on it is where Share goes; else Share asks who, here
  const pairs = useQuery({ queryKey: ["pairs"], queryFn: api.pairs, enabled: open && !!node, retry: false });
  const paired_ = (pairs.data?.pairs ?? []).find((p) => p.yours && p.node_id === node?.node_id);
  const [sharing, setSharing] = useState(false);
  // a laptop this browser is paired with takes the limit from it (pairedControl.ts)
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
  // typed into its terminal on the laptop: Esc stops the task, the agent's own
  // exit command ends it (after Esc, so a running turn does not hold it)
  const working = session.status === "working" || session.status === "asks" || session.status === "permission";
  const typed = useMutation({
    mutationFn: async ({ what }: { what: "interrupt" | "end" }) => {
      if (what === "interrupt" || working) {
        await sendToLaptop(machineId, { type: "keys", session: session.id, keys: ["esc"] });
      }
      if (what === "end") {
        await sendToLaptop(machineId, { type: "text", session: session.id,
          text: session.agent === "claude-code" ? "/exit" : "/quit", submit: true });
      }
    },
    onMutate: () => setErr(null),
    onSuccess: () => setOpen(false),
    onError: (e: Error, vars) => setErr({ e, what: vars.what === "end" ? "end the session" : "interrupt it",
                                         again: () => typed.mutate(vars) }),
  });
  const live = canDrive && session.status !== "ended";
  const stopped = node ? nodeStopped(node) : false;
  // as the agent page: operate scope, and a teammate's session only for whoever may stop others
  const operable = !!node && !node.example && mayOperate && (mine(node.profile?.developer) || canAdmin) && !stopped;
  if (!live && !operable && !onScreen) return null;
  const cur = node ? nodeBudgetCap(node) : null;
  const calls = fleet.data?.nodes.find((r) => r.node_id === node?.node_id)?.calls ?? 0;
  // while it runs a cap can only be lowered: no choice above the one it has
  const choices = CAP_CHOICES.map((k) => ({ k, n: budgetCapTarget(k, true, calls) }))
    .filter(({ n }) => cur == null || n < cur);
  const send = (state: Record<string, unknown>, what: string, more?: number | null) =>
    node && command.mutate({ n: node, state, what, more });
  // the item clicked wears the spinner until the plane (or the laptop) takes it
  const doing = (what: string) => command.isPending && command.variables?.what === what;
  const busy = command.isPending || typed.isPending;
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
            style={{ position: "absolute", top: "100%", right: 0, marginTop: 4, zIndex: 20, minWidth: 220,
                     background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "4px 0" }}>
            {/* share this one: who to invite, then its pair (a pair open on it already: there) */}
            {live && node && !node.example && (
              <button role="menuitem" data-testid="session-share" style={item}
                onClick={() => { setOpen(false); if (paired_) navigate(`pair/${paired_.token}`); else setSharing(true); }}>
                <Users size={11} /> {paired_ ? "Open its pair" : "Share with a teammate"}
              </button>
            )}
            {onScreen && (
              <button role="menuitem" data-testid="session-show-screen" style={item}
                title="What its terminal shows now, with the keys to answer it"
                onClick={() => { setOpen(false); onScreen(); }}>
                <SquareTerminal size={11} /> Show the laptop's screen
              </button>
            )}
            {live && working && (
              <button role="menuitem" data-testid="session-interrupt" disabled={busy} style={item}
                title="Esc in its terminal: the task stops, the session stays open"
                onClick={() => typed.mutate({ what: "interrupt" })}>
                {typed.isPending && typed.variables?.what === "interrupt" ? spin : <CircleStop size={11} />} Interrupt the task
              </button>
            )}
            {live && (
              <button role="menuitem" data-testid="session-end" disabled={busy} style={{ ...item, color: C.red }}
                onClick={async () => {
                  if (await askConfirm(`End “${title}”?\n\nIts agent exits in its terminal on the laptop. The chat stays here, and Resume starts it again with the same chat.`))
                    typed.mutate({ what: "end" });
                }}>
                {typed.isPending && typed.variables?.what === "end" ? spin : <Square size={11} />} End the session
              </button>
            )}
            {operable && <>
              <div data-testid="session-cap" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, padding: "6px 10px 2px",
                ...(live || onScreen ? { borderTop: `1px solid ${C.line}`, marginTop: 4 } : {}) }}>
                calls limit: <span style={{ color: C.text }}>{cur == null ? "none"
                  : fleet.isPending ? `${cur.toLocaleString("en-US")} · …`
                  : `${cur.toLocaleString("en-US")} · ${Math.max(0, cur - calls)} left`}</span>
              </div>
              {choices.map(({ k, n }) => (
                <button key={k} role="menuitem" data-testid={`session-cap-${k}`} disabled={busy || fleet.isPending} style={item}
                  onClick={async () => {
                    if (cur == null && !await askConfirm(
                      `Cap this session at ${k} more tool call${k === 1 ? "" : "s"}?\n\nWhile it runs the cap can only be lowered, never raised: when it is spent every call is refused (429) until you remove the cap and restart the agent.`)) return;
                    send(budgetCapState(n), `a call cap of ${n}`, k);
                  }}>
                  {doing(`a call cap of ${n}`) ? spin : <Gauge size={11} />} {k} more calls
                </button>
              ))}
              {cur != null && (
                <button role="menuitem" data-testid="session-cap-remove" disabled={busy} style={item}
                  title="Takes effect when the agent's process restarts"
                  onClick={() => send(budgetCapState(null), "remove the cap", null)}>
                  {doing("remove the cap") && spin} remove the limit
                </button>
              )}
            </>}
          </div>
        )}
      </span>
      {err && (
        <span role="alert" data-testid="session-more-error" style={{ fontFamily: SANS, fontSize: 13, color: C.red,
          flexBasis: "100%" }}>
          {err.e instanceof ApiError && err.e.status === 409
            ? "the agent was commanded elsewhere just now — try again"
            : errorWords(err.e.message)}
          {needsKey(err.e) && <MakeKeyAndSend what={err.what} send={err.again} />}
        </span>
      )}
      {sharing && node && <ShareSession nodeId={node.node_id} title={title} onClose={() => setSharing(false)} />}
    </>
  );
}

/** What the session's agent did, from the plane: what needs a look, and its
 *  runs, each opening its calls. Was the agent page's ("What it did →"). */
export function SessionActivity({ session, host }: { session: RemoteSession; host: string }) {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 10_000, enabled: !guest });
  const node = nodeOf(nodes.data ?? [], session, host);
  const incidents = useQuery({ queryKey: ["incidents", "all", false], queryFn: () => api.incidents({}),
                               enabled: !!node, retry: false });
  if (!node && nodes.isPending && !guest) return <Loading what="activity" />;
  if (!node) {
    return <div data-testid="session-activity-none" style={{ fontFamily: SANS, fontSize: 14, color: C.dim }}>
      Axor has no calls from this session yet: they show here once its agent runs a tool.</div>;
  }
  return (
    <div data-testid="session-activity" className="axor-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
      <NeedsALook nodeId={node.node_id}
        items={(incidents.data?.items ?? []).filter((i) => i.node_id === node.node_id && i.status === "new")} />
      <RunsPanel nodeId={node.node_id} paused={false} stopped={false} disabled hideControls send={() => undefined} />
    </div>
  );
}
