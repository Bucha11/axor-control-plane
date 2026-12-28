// A swarm's signing request, signed from this phone (or browser) with the
// keys of a laptop it is paired with. The laptop says what it would sign in
// its own words (sealed to this device, past the plane); the yes names exactly
// those words (their digest), and the laptop signs only them. This device
// holds no key: the laptop's axor Keys signs, as `axor-wrap keys sign` would.
import { useState } from "react";
import { sendToLaptop, controls } from "../pairedControl";
import type { SignHow } from "../api";
import { useRemote } from "../remoteStore";
import { errorWords } from "../refusal";
import { C, MONO, btnPrimary, btnSecondary } from "../theme";

type Shown = { machine: string; host: string; lines: string[]; digest: string };

/** ``machine``: the one that must sign it; ``how``: what its owner chose here for it to say and sign. */
export function SignOnLaptop({ swarm, request, machine: only, how, onDone }: {
  swarm: string; request: string; machine?: string; how?: SignHow; onDone?: (signed: boolean) => void }) {
  const hosts = useRemote((s) => s.hosts);
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  const mine = (hosts ?? []).filter((h) => (!only || h.machine_id === only) && controls(h, dev, keyed, revoked)
    && h.devices?.find((d) => d.id === dev)?.allow_spawn);
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");

  // the way without this device: folded beside the button, open when it is the only one
  const terminal = (
    <details open={!mine.length} style={{ marginTop: 10, fontSize: 13, color: C.mut }}>
      <summary style={{ cursor: "pointer" }}>{mine.length ? "From that computer's terminal" : "On your computer, in a terminal"}</summary>
      <code style={{ fontFamily: MONO, overflowWrap: "anywhere" }}>{swarm === "@neighbour" ? `axor-wrap neighbour sign ${request}${how?.agents ? ` --agents ${how.agents}` : ""}${how?.runtimes?.length ? ` --runtime ${how.runtimes.join(",")}` : ""}`
        : `axor-wrap keys sign ${swarm} ${request}`}</code></details>
  );
  if (!mine.length) return terminal;

  const show = async (machine: string, host: string) => {
    setBusy(true); setSaid("");
    try {
      const got = await sendToLaptop(machine, { type: "sign_show", swarm, request, ...how });
      setShown({ machine, host, lines: got.lines ?? [], digest: got.digest ?? "" });
    } catch (e) {
      setSaid(errorWords(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(false); }
  };
  const answer = async (decline: boolean) => {
    if (!shown) return;
    setBusy(true); setSaid("");
    try {
      const got = await sendToLaptop(shown.machine, { type: "sign", swarm, request, digest: shown.digest, decline, ...how });
      setShown(null);
      setSaid(got.signed ? got.said || `signed on ${shown.host}` : "declined");
      onDone?.(!!got.signed);
    } catch (e) {
      // what was shown is no longer what the laptop would sign: look again
      setShown(null);
      setSaid(errorWords(e instanceof Error ? e.message : String(e)));
    } finally { setBusy(false); }
  };

  return (
    <div data-testid={`sign-on-laptop-${request}`} style={{ marginTop: 10 }}>
      {!shown && mine.map((h) => (
        <button key={h.machine_id} data-testid="sign-show" style={btnPrimary({ marginRight: 8 })} disabled={busy}
          onClick={() => void show(h.machine_id, h.host)}>Sign on {h.host}</button>
      ))}
      {shown && (
        <div style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: 10 }}>
          <div style={{ fontSize: 12.5, color: C.mut, marginBottom: 6 }}>{shown.host} will sign this, in its own words:</div>
          <pre data-testid="sign-lines" style={{ fontFamily: MONO, fontSize: 12.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>
            {shown.lines.join("\n")}</pre>
          <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
            <button data-testid="sign-yes" style={btnPrimary()} disabled={busy} onClick={() => void answer(false)}>Sign</button>
            <button data-testid="sign-no" style={btnSecondary()} disabled={busy} onClick={() => void answer(true)}>Decline</button>
          </div>
        </div>
      )}
      {said && <div data-testid="sign-said" style={{ fontSize: 13, color: C.mut, marginTop: 6 }}>{said}</div>}
      {terminal}
    </div>
  );
}
