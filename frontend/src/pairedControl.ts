// Approve from the phone. A browser paired with the laptop a session runs on,
// with control rights, allows the session's refused calls once and pauses,
// resumes, stops or limits it — sealed to that laptop (remoteStore.sendRemote),
// whose daemon hands it to the session's own Axor sidecar. No operator key:
// the laptop trusts the device it paired, the plane can neither read nor forge
// the command, and it learns only the outcome (the laptop's `control` report).
// Agents on no machine this browser is paired with (production agents, team
// runners) still take an operator key, as before.
import type { NodeInfo, RemoteHost, RemoteInnerCommand, RemoteSession } from "./api";
import { answers, onRemoteFrame, sendRemote, useRemote } from "./remoteStore";

export interface PairedSession { machineId: string; host: string; session: RemoteSession }

/** Whether `nodeId` is the node a laptop session reports as (axor-wrap's
 *  sidecar: `<agent>-<host>-<first 8 of its id>`), or one of its subagents
 *  (`<that>.<type>-<tail>`). */
export function reportsAs(nodeId: string, s: Pick<RemoteSession, "agent" | "session_id">): boolean {
  const tail = (s.session_id ?? "").slice(0, 8);
  if (tail.length < 8 || !nodeId.startsWith(`${s.agent}-`)) return false;
  return nodeId.endsWith(`-${tail}`) || nodeId.includes(`-${tail}.`);
}

/** Whether this browser drives the machine: it holds the machine's pair key,
 *  and the machine lists this device with control. */
export function controls(h: RemoteHost, dev: string | null, keyed: Record<string, boolean>,
                         revoked: Record<string, boolean>): boolean {
  if (!dev || !keyed[h.machine_id] || revoked[h.machine_id]) return false;
  return h.devices?.find((d) => d.id === dev)?.rights === "control";
}

/** The laptop session `nodeId` reports as, on a machine this browser controls. */
export function pairedSession(hosts: RemoteHost[] | null, dev: string | null, keyed: Record<string, boolean>,
                              revoked: Record<string, boolean>, nodeId: string): PairedSession | null {
  for (const h of hosts ?? []) {
    if (!controls(h, dev, keyed, revoked)) continue;
    const session = h.sessions.find((s) => reportsAs(nodeId, s));
    if (session) return { machineId: h.machine_id, host: h.host, session };
  }
  return null;
}

export function usePairedSession(nodeId: string | undefined): PairedSession | null {
  const hosts = useRemote((s) => s.hosts);
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  return nodeId ? pairedSession(hosts, dev, keyed, revoked, nodeId) : null;
}

/** Whether this browser drives `machineId` (a session's own screen). */
export function useControls(machineId: string | undefined): boolean {
  const h = useRemote((s) => s.hosts?.find((x) => x.machine_id === machineId));
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  return !!h && controls(h, dev, keyed, revoked);
}

const ANSWER_MS = 30_000;

/** Sends a command sealed to the laptop and waits for its result: resolves
 *  when the laptop carried it out, throws with the laptop's words when not. */
export async function sendToLaptop(machineId: string, cmd: RemoteInnerCommand): Promise<void> {
  const seen: { ref: number; id?: string; ok: boolean; error?: string | null }[] = [];
  let wake: () => void = () => undefined;
  const off = onRemoteFrame((m, f) => {
    if (m === machineId && f.type === "result") { seen.push(f); wake(); }
  });
  try {
    const sent = await sendRemote(machineId, cmd);
    if (!sent) throw new Error("this laptop does not encrypt for its devices — pair this phone with it again");
    const deadline = Date.now() + ANSWER_MS;
    for (;;) {
      const got = seen.find((f) => answers(f, sent));
      if (got) {
        if (!got.ok) throw new Error(got.error || "the laptop refused it");
        return;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("the laptop did not answer — is it on and connected?");
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, left); });
    }
  } finally {
    off();
  }
}

/** What to do on a phone with neither a pairing nor an operator key — one line. */
export const PAIR_HINT = "To do this from your phone, pair it with the laptop: on the laptop, open Sessions and press Pair a phone.";

/** A pause, a resume or a stop for an agent node, carried out by the laptop it
 *  runs on when this browser controls that laptop: true when it was (the
 *  operator's signed command is then not needed), false when the node is on no
 *  machine this browser controls, or the command is not one a laptop takes from
 *  its device. A resume lifts the device's pause; one an operator commanded
 *  stays theirs to lift. */
export async function commandViaPairing(node: Pick<NodeInfo, "node_id" | "desired" | "profile"> | undefined,
                                        state: Record<string, unknown>, ask?: number): Promise<boolean> {
  if (!node) return false;
  const st = useRemote.getState();
  const p = pairedSession(st.hosts, st.dev, st.keyed, st.revoked, node.node_id);
  if (!p) return false;
  const keys = Object.keys(state).join(",");
  const hold = keys === "paused" ? (state.paused === true ? "paused" : "running")
    : keys === "stopped" && state.stopped === true ? "stopped" : null;
  if (!hold) return false;
  if (hold === "running") {
    if (node.profile?.held?.state !== "paused") return false;
    await sendToLaptop(p.machineId, { type: "hold", session: p.session.id, state: "running" });
    return node.desired?.state.paused !== true;
  }
  await sendToLaptop(p.machineId, { type: "hold", session: p.session.id, state: hold, ...(ask != null ? { ask } : {}) });
  return true;
}
