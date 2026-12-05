// Pause / Resume from a session's own screen: the same signed pause command
// Agents sends (POST /v1/plane/{node}/command, `paused`), to the agent node
// the session reports as (needsYou.ts sessionNode). A session that reports
// no node has nothing to pause from here — no button.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pause, Play } from "lucide-react";
import { nextCommandVersion, pauseState } from "@axor/client";
import { api, ApiError } from "../api";
import type { NodeInfo, RemoteSession } from "../api";
import { sessionNode } from "../needsYou";
import { errorWords } from "../refusal";
import { isGuestToken, useApp } from "../store";
import { useHasScope, useMay, useMine } from "../team";
import { C, MONO, btn } from "../theme";
import MakeKeyAndSend, { needsKey } from "./MakeKeyAndSend";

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

export function isPaused(n: NodeInfo | undefined): boolean {
  return n?.desired?.state.paused === true;
}

/** "paused", on a session's row and in its header. */
export function PausedBadge() {
  return (
    <span data-testid="session-paused" style={{ fontFamily: MONO, fontSize: 10.5, whiteSpace: "nowrap", borderRadius: 4,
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
    mutationFn: (n: NodeInfo) => api.command(n.node_id, nextCommandVersion(n), pauseState(!isPaused(n))),
    onMutate: () => setErr(null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["nodes"] }),
    onError: (e: Error) => {
      setErr(e);
      // another tab (or person) commanded it first: the state as it is now
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
  });
  if (!node || node.example || !mayOperate || (!mine(node.profile?.developer) && !canAdmin)) return null;
  if (node.desired?.state.stopped === true) return null;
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
        <span role="alert" data-testid="session-pause-error" style={{ fontFamily: MONO, fontSize: 11, color: C.red,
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
