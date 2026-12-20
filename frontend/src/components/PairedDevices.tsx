// Settings → Machines: the devices paired with each of your machines, what each
// may do there, and the step down for one — watch only, or gone. The Sessions
// list says only a machine's name and whether it is on.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api, type RemoteDevice, type RemoteHost, type RemoteRights } from "../api";
import * as remoteCrypto from "../remoteCrypto";
import { sendRemote, useRemote } from "../remoteStore";
import { machineName } from "../machineName";
import { errorWords } from "../refusal";
import { C, MONO, btn, SANS } from "../theme";

/** What this browser may do on a machine. */
export type Access =
  | { kind: "plain" }                 // the machine does not encrypt (protocol v0.1)
  | { kind: "loading" }               // the stored pair key is still being read
  | { kind: "unpaired" }
  | { kind: "revoked" }
  | { kind: "paired"; deviceId: string; rights: RemoteRights; allowSpawn: boolean };

export function accessOf(h: RemoteHost | undefined, dev: string | null, keyed: Record<string, boolean>,
  revoked: Record<string, boolean>): Access {
  // a team runner knows this browser by itself, in a few seconds
  if (h?.runner && (!keyed[h.machine_id] || !dev)) return { kind: remoteCrypto.supported() ? "loading" : "unpaired" };
  // a machine this browser holds a key for is sealed here, whatever the plane says
  if (!h || (!h.sealed && !keyed[h.machine_id])) return { kind: "plain" };
  const m = h.machine_id;
  if (revoked[m]) return { kind: "revoked" };
  if (!remoteCrypto.supported()) return { kind: "unpaired" };
  if (keyed[m] === undefined) return { kind: "loading" };
  if (!keyed[m] || !dev) return { kind: "unpaired" };
  const me = h.devices?.find((d) => d.id === dev);
  // until the machine reports this device, it has what pairing gives: everything
  return { kind: "paired", deviceId: dev, rights: me?.rights ?? "control", allowSpawn: me ? !!me.allow_spawn : true };
}

const rightsWords = (rights: RemoteRights | undefined, start: boolean | undefined) =>
  rights !== "control" ? "watches only" : start ? "types and starts sessions" : "types, starts no sessions";

/** The devices paired with a machine, each a step down away: watch only, or
 *  gone. Sent sealed; the laptop takes a `rights` command only when it lowers. */
function HostDevices({ machineId, devices, me }: { machineId: string; devices: RemoteDevice[]; me: string }) {
  const [asking, setAsking] = useState<{ id: string; to: "view" | "none" } | null>(null);
  const [sent, setSent] = useState<Record<string, "view" | "none">>({});
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const small: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 };
  const lower = async (d: RemoteDevice, to: "view" | "none") => {
    setSending(true);
    setProblem(null);
    try {
      await sendRemote(machineId, { type: "rights", device: d.id, rights: to, allow_spawn: false });
      setSent((m) => ({ ...m, [d.id]: to }));
    } catch (e) {
      setProblem(errorWords(e instanceof Error ? e.message : String(e)));
    }
    setSending(false);
    setAsking(null);
  };
  return (
    <div data-testid="host-devices">
      {devices.map((d) => {
        const name = d.label || d.id;
        const ask = asking?.id === d.id ? asking.to : null;
        return (
          <div key={d.id} data-testid={`host-device-${d.id}`} className="flex items-center gap-2 flex-wrap"
            style={{ ...small, padding: "8px 0", borderTop: `1px solid ${C.line}` }}>
            <span style={{ flex: 1, minWidth: 150 }}>
              <span style={{ display: "block", fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>{name}{d.id === me ? " (this device)" : ""}</span>
              <span>{rightsWords(d.rights, d.allow_spawn)}</span>
            </span>
            {sent[d.id] ? (
              <span style={{ color: C.green }}>
                {sent[d.id] === "view" ? "set to view only" : "removed"} — the laptop applies it
              </span>
            ) : ask ? (
              <span data-testid={`host-device-confirm-${d.id}`} className="flex items-center gap-2 flex-wrap">
                <span style={{ color: C.amber }}>
                  {ask === "view"
                    ? `${name} will only watch: no typing, no new sessions.`
                    : `${name} will no longer see or steer this machine.`}
                </span>
                <button data-testid={`host-device-yes-${d.id}`} onClick={() => void lower(d, ask)} disabled={sending}
                  style={btn({ padding: "3px 10px", fontSize: 12, color: C.red, borderColor: C.red })}>
                  {sending && <Loader2 size={11} className="animate-spin" />}
                  {ask === "view" ? "view only" : "remove"}
                </button>
                <button onClick={() => setAsking(null)} style={btn({ padding: "3px 10px", fontSize: 12 })}>cancel</button>
              </span>
            ) : (
              <>
                {d.rights === "control" && (
                  <button data-testid={`host-device-view-${d.id}`} onClick={() => setAsking({ id: d.id, to: "view" })}
                    style={btn({ padding: "3px 10px", fontSize: 12 })}>view only</button>
                )}
                <button data-testid={`host-device-remove-${d.id}`} onClick={() => setAsking({ id: d.id, to: "none" })}
                  style={btn({ padding: "3px 10px", fontSize: 12 })}>remove</button>
              </>
            )}
          </div>
        );
      })}
      {problem && <div role="alert" style={{ ...small, color: C.red }}>{problem}</div>}
    </div>
  );
}

/** Each machine that hosts sessions, with its paired devices. */
export default function PairedDevices() {
  const hosts = useRemote((s) => s.hosts);
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const note: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 };
  if (!hosts) return <div style={note}><Loader2 size={12} className="animate-spin" /></div>;
  if (!hosts.length) return <div data-testid="paired-devices-none" style={note}>No machine of yours runs sessions yet.</div>;
  return (
    <>
      {hosts.map((h) => {
        const a = accessOf(h, dev, keyed, revoked);
        return (
          <div key={h.machine_id} data-testid={`machine-devices-${h.machine_id}`} style={{ marginBottom: 18 }}>
            <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 6 }}>
              <span style={{ width: 7, height: 7, borderRadius: 10, background: h.online ? C.green : C.dim }} />
              <span style={{ fontFamily: MONO, fontSize: 14, color: C.text, fontWeight: 700, overflowWrap: "anywhere" }}>
                {machineName(h.machine_id, h.host, machines.data?.machines ?? [])}</span>
              {h.sealed && <span title="end-to-end encrypted: the plane cannot see the content" data-testid="host-sealed"
                style={{ ...note, color: C.dim }}>encrypted</span>}
            </div>
            {a.kind === "paired" && h.devices?.length ? <HostDevices machineId={h.machine_id} devices={h.devices} me={a.deviceId} />
              : a.kind === "paired" ? <div data-testid="host-rights" style={note}>this device {rightsWords(a.rights, a.allowSpawn)}</div>
              : a.kind === "plain" ? <div style={note}>It does not encrypt, so no device is paired with it.</div>
              : a.kind === "loading" ? <div style={note}><Loader2 size={12} className="animate-spin" /></div>
              : <div data-testid="machine-devices-unpaired" style={note}>Only a device paired with it sees the list — this one is not.</div>}
          </div>
        );
      })}
    </>
  );
}
