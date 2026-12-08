// "Pair a phone", on the laptop's own Sessions page: the laptop's Axor (its
// loopback API, localDaemon.ts) makes the code, this page draws it as a QR,
// the phone scans it, and the person compares the short code both screens
// show and says yes here. Nothing to type, no terminal.
//
// Also what a page says when the laptop this browser runs on reports to
// another workspace (or on another person's key): the phone would show
// nothing, and nothing said why.
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import qrcode from "qrcode-generator";
import { api } from "../api";
import {
  type LocalFound, type LocalPairing, type LocalPairStatus, answerLocalPairing, laptopHere, localPairingStatus, reprobeLocal, startLocalPairing,
  useLocalDaemon,
} from "../localDaemon";
import { loadRemoteHosts } from "../remoteStore";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn, SANS } from "../theme";
import { PairScanButton } from "./PairScanner";
import { ShowPairCode } from "./PairByCode";
import { useOnPhone } from "./SetupOnLaptop";

/** The laptop this browser runs on, and whether it reports here as yours. */
export function useLaptopHere(enabled = true) {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const local = useLocalDaemon(enabled && !guest);
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: enabled && !guest });
  return { local, ...laptopHere(local, machines.data?.machines) };
}

/** "This laptop is connected to another workspace — reconnect it here". */
export function WrongLaptop({ where, host, testId = "laptop-elsewhere" }: {
  where: "elsewhere" | "someone-else"; host?: string; testId?: string;
}) {
  const name = host ? ` (${host})` : "";
  return (
    <div data-testid={testId} role="status" style={{ fontFamily: SANS, fontSize: 13.5, color: C.amber,
      border: `1px solid ${C.amber}`, borderRadius: 12, padding: "8px 10px", lineHeight: 1.6 }}>
      {where === "elsewhere"
        ? <>This laptop{name} is connected to another workspace, so its agents do not show here
          {" "}(nor on your phone signed in here). Reconnect it to this one: </>
        : <>This laptop{name} is connected with another person&apos;s key, so its agents are theirs here.
          {" "}Reconnect it with yours: </>}
      <button data-testid={`${testId}-connect`} onClick={() => navigate("connect")}
        style={{ ...btn({ display: "inline-flex", padding: "1px 9px", color: C.text, borderColor: C.amber }) }}>
        Connect
      </button>
    </div>
  );
}

/** Said where a laptop is picked and there is none: when the laptop this
 *  browser runs on reports to another workspace, that — else nothing. */
export function LaptopElsewhere({ testId }: { testId: string }) {
  const phone = useOnPhone();
  const { wrong } = useLaptopHere(!phone);
  if (!wrong) return null;
  return (
    <div style={{ marginBottom: 8 }}>
      <WrongLaptop where={wrong.where} host={wrong.host} testId={testId} />
    </div>
  );
}

/** The QR, as an SVG drawn here: the code never leaves this page. */
function Qr({ text, size = 220 }: { text: string; size?: number }) {
  const { n, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    }
    return { n: count + 8, path: d };
  }, [text]);
  return (
    <svg data-testid="pair-phone-qr" role="img" aria-label="pairing code for your phone's camera"
      width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges"
      style={{ background: "#fff", borderRadius: 12, display: "block" }}>
      <path d={path} fill="#000" />
    </svg>
  );
}

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.max(0, s % 60)).padStart(2, "0")}`;
}

type Phase =
  | { kind: "starting" }
  | { kind: "shown"; token: string; link: string; status: LocalPairStatus }
  | { kind: "error"; text: string };

function PairFlow({ base }: { base: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const [round, setRound] = useState(0);
  const [answering, setAnswering] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const plane = window.location.host;
  const tokenRef = useRef<string | null>(null);

  // a code: when the page opens, and again when asked — one per ask, even
  // where React runs an effect twice (each new code ends the one before)
  const started = useRef<{ base: string; round: number; code: Promise<LocalPairing> } | null>(null);
  useEffect(() => {
    let live = true;
    setPhase({ kind: "starting" });
    setAnswerError(null);
    if (started.current?.base !== base || started.current.round !== round) {
      started.current = { base, round, code: startLocalPairing(base) };
    }
    started.current.code
      .then((p) => {
        if (!live) return;
        tokenRef.current = p.pairing;
        setPhase({ kind: "shown", token: p.pairing, link: p.link,
                   status: { state: "waiting", expires_in: p.expires_in } });
      })
      .catch((e) => { if (live) setPhase({ kind: "error", text: (e as Error).message }); });
    return () => { live = false; };
  }, [base, round]);

  // how it goes: the phone's answer, the person's yes, the end
  const token = phase.kind === "shown" ? phase.token : null;
  const state = phase.kind === "shown" ? phase.status.state : null;
  useEffect(() => {
    if (!token || (state !== "waiting" && state !== "confirm")) return;
    let live = true;
    const t = setInterval(() => {
      localPairingStatus(base, token)
        .then((status) => {
          if (!live || tokenRef.current !== token) return;
          setPhase((p) => (p.kind === "shown" && p.token === token ? { ...p, status } : p));
        })
        .catch((e) => {
          if (!live || tokenRef.current !== token) return;
          // 404: another page (or tab) started a newer code
          if ((e as { status?: number }).status === 404) {
            setPhase((p) => (p.kind === "shown" && p.token === token
              ? { ...p, status: { state: "ended", expires_in: 0 } } : p));
          }
        });
    }, 1000);
    return () => { live = false; clearInterval(t); };
  }, [base, token, state]);

  // paired: the laptop lists it, and the sessions are sealed for it from now on
  useEffect(() => {
    if (state !== "paired") return;
    void reprobeLocal();
    loadRemoteHosts();
  }, [state]);

  const answer = async (yes: boolean) => {
    if (phase.kind !== "shown" || answering) return;
    setAnswering(true);
    setAnswerError(null);
    try {
      const status = await answerLocalPairing(base, phase.token, yes);
      setPhase((p) => (p.kind === "shown" && p.token === phase.token ? { ...p, status } : p));
    } catch (e) {
      setAnswerError((e as Error).message);
    } finally {
      setAnswering(false);
    }
  };

  if (phase.kind === "starting") {
    return (
      <div className="flex items-center gap-2" style={{ fontSize: 13.5, color: C.mut }}>
        <Loader2 size={13} className="animate-spin" /> making a code…
      </div>
    );
  }
  if (phase.kind === "error") {
    return (
      <div role="alert" data-testid="pair-phone-error" className="flex items-center gap-2 flex-wrap"
        style={{ fontSize: 13.5, color: C.red }}>
        <span>The laptop did not make a code: {phase.text}</span>
        <button onClick={() => setRound((r) => r + 1)} style={btn({ padding: "3px 10px" })}>try again</button>
      </div>
    );
  }
  const st = phase.status;
  const over = st.state === "expired" || st.state === "ended";
  return (
    <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
      <div style={{ opacity: over || st.state === "paired" ? 0.25 : 1 }}>
        <Qr text={phase.link} />
      </div>
      <div style={{ flex: 1, minWidth: 240 }}>
        <ol data-testid="pair-phone-steps" style={{ margin: 0, paddingLeft: 26, fontSize: 14, color: C.text,
          lineHeight: 1.7 }}>
          <li>On your phone open the Axor app ({plane}, signed in to the same account)</li>
          <li>Go to Sessions → Scan the laptop&apos;s code, and point it at this code</li>
          <li>Done — the phone can watch and type into this laptop&apos;s agents</li>
        </ol>
        <div data-testid="pair-phone-browser" style={{ fontSize: 12.5, color: C.dim, lineHeight: 1.6, marginTop: 6 }}>
          Use Axor in the phone&apos;s browser, not as an installed app? The phone&apos;s camera app works too.
        </div>
        {st.state === "waiting" && <ShowPairCode link={phase.link} />}
        <div data-testid="pair-phone-status" style={{ marginTop: 14, fontSize: 13.5, lineHeight: 1.6 }}>
          {st.state === "waiting" && (
            <span className="flex items-center gap-2" style={{ color: C.mut }}>
              <Loader2 size={12} className="animate-spin" />
              waiting for your phone… the code works for {mmss(st.expires_in)}
            </span>
          )}
          {st.state === "confirm" && (
            <div data-testid="pair-phone-confirm">
              <div style={{ color: C.text }}>
                Your phone ({st.label}) shows a code. Pair it only if it is the same:
              </div>
              <div data-testid="pair-phone-sas" style={{ fontSize: 34, letterSpacing: "0.12em", color: C.text,
                fontWeight: 700, margin: "6px 0 10px" }}>{st.sas}</div>
              <div className="flex items-center gap-2 flex-wrap">
                <button data-testid="pair-phone-yes" disabled={answering} onClick={() => void answer(true)}
                  style={btn({ color: C.text, borderColor: C.steel, padding: "7px 14px" })}>
                  {answering ? <Loader2 size={13} className="animate-spin" /> : null} Same code — pair this phone
                </button>
                <button data-testid="pair-phone-no" disabled={answering} onClick={() => void answer(false)}
                  style={btn({ padding: "7px 14px" })}>Not the same</button>
              </div>
              {answerError && <div role="alert" style={{ color: C.red, marginTop: 6 }}>{answerError}</div>}
            </div>
          )}
          {st.state === "paired" && (
            <span data-testid="pair-phone-done" style={{ color: C.green }}>
              Done — {st.label || "your phone"} can watch and type into this laptop&apos;s agents.
            </span>
          )}
          {over && (
            <span className="flex items-center gap-2 flex-wrap" style={{ color: C.amber }}>
              {st.state === "expired" ? "The code ran out." : "A newer code was made in another tab."}
              <button data-testid="pair-phone-again" onClick={() => setRound((r) => r + 1)}
                style={btn({ padding: "3px 10px", color: C.text })}>New code</button>
            </span>
          )}
          {st.error && st.state === "waiting" && (
            <div style={{ color: C.dim, fontSize: 12.5 }}>the plane is not answering the laptop: {st.error}</div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function PairPhone() {
  const phone = useOnPhone();
  // a fresh look: the laptop's Axor may have started since the page loaded
  useEffect(() => { if (!phone) void reprobeLocal(); }, [phone]);
  const { where, mine, wrong } = useLaptopHere(!phone);
  // two Axors on this computer (Windows and WSL): the person picks which one the phone drives
  const [pick, setPick] = useState<string | null>(null);
  const chosen: LocalFound | undefined = mine.length === 1 ? mine[0]
    : mine.find((f) => f.hello.machine_id === pick);
  const devices = chosen?.hello.devices ?? [];
  return (
    <div data-testid="pair-phone" style={{ fontFamily: SANS, overflowY: "auto", maxWidth: 640 }}>
      <div style={{ fontSize: 14, color: C.text, fontWeight: 700, marginBottom: 6 }}>Pair a phone</div>
      <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 14 }}>
        Once, with full rights: the phone sees this laptop&apos;s agent sessions, types into them and starts new
        ones. They are encrypted for the phone; the plane passes them on but cannot read them.
      </div>
      {phone ? (
        <div data-testid="pair-phone-on-phone" style={{ fontSize: 13.5, color: C.mut, lineHeight: 1.6 }}>
          <div style={{ marginBottom: 8 }}>
            On the laptop open Sessions and press Pair a phone, then scan the code it shows from here:
          </div>
          <PairScanButton testId="pair-phone-scan" />
        </div>
      ) : where === "unknown" ? (
        <div className="flex items-center gap-2" style={{ fontSize: 13.5, color: C.mut }}>
          <Loader2 size={13} className="animate-spin" /> looking for this laptop&apos;s Axor…
        </div>
      ) : where === "not-here" ? (
        <div data-testid="pair-phone-not-here" style={{ fontSize: 14, color: C.text, lineHeight: 1.7 }}>
          Open this page on the laptop itself — the one whose agents your phone will drive.
          <div style={{ fontSize: 13, color: C.dim, marginTop: 6 }}>
            On the laptop and still seeing this? Its Axor is not running or reports elsewhere — set it up again
            from{" "}
            <button onClick={() => navigate("connect")}
              style={{ background: "none", border: "none", padding: 0, color: C.steel, cursor: "pointer",
                fontFamily: SANS, fontSize: 13, textDecoration: "underline" }}>Connect</button>.
          </div>
        </div>
      ) : wrong && !mine.length ? (
        <WrongLaptop where={wrong.where} host={wrong.host} />
      ) : (
        <>
          {mine.length > 1 && (
            <div data-testid="pair-phone-pick" style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 14, color: C.text, marginBottom: 8 }}>
                This computer runs Axor twice. Which one will your phone drive?
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {mine.map((f) => (
                  <button key={f.hello.machine_id} data-testid={`pair-phone-pick-${f.hello.machine_id}`}
                    aria-pressed={chosen === f} onClick={() => setPick(f.hello.machine_id)}
                    style={btn({ color: C.text, padding: "7px 14px",
                                 border: `1px solid ${chosen === f ? C.steel : C.line}` })}>
                    {f.hello.host}
                  </button>
                ))}
              </div>
            </div>
          )}
          {chosen && <PairFlow key={chosen.base} base={chosen.base} />}
        </>
      )}
      {devices.length > 0 && where === "yours" && (
        <div data-testid="pair-phone-devices" style={{ marginTop: 20, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
          <div style={{ fontSize: 12, color: C.dim, letterSpacing: "0.1em" }}>PAIRED WITH THIS LAPTOP</div>
          {devices.map((d) => (
            <div key={d.id} data-testid={`pair-phone-device-${d.id}`}>
              {d.label || d.id} · {d.rights === "control" ? (d.allow_spawn ? "control + start" : "control") : "view"}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
