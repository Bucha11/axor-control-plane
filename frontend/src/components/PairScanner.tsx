// "Scan the laptop's code", on the phone: the camera opens in this page, reads
// the QR the laptop's Pair a phone shows, and opens the same pairing route
// (#/sessions/pair?m=&k=&c=) in this page — so the device key lands in this
// app's storage. On an iPhone a home-screen app keeps its own storage apart
// from Safari's, and the camera app opens links in Safari: scanning from in
// here is the only way the app itself gets paired.
//
// The code is read and used here; like the link the camera app opens, it never
// goes to the plane (the route keeps it in the hash).
import { useEffect, useRef, useState } from "react";
import { Loader2, ScanLine, X } from "lucide-react";
import { isIOS } from "../deviceLabel";
import { isStandalone } from "../pwa";
import { navigate } from "../router";
import { C, MONO, btn, SANS } from "../theme";

const NOT_OURS = "That is not an Axor pairing code. Scan the code on the laptop's Sessions → Pair a phone.";

/** The pairing route's hash from a scanned text, or null if it is not one of this plane's. */
export function pairHash(text: string): string | null {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return null; }
  if (url.origin !== window.location.origin) return null;
  const [path, query = ""] = url.hash.replace(/^#\/?/, "").split("?");
  if (path !== "sessions/pair") return null;
  const q = new URLSearchParams(query);
  if (!q.get("m") || !q.get("k") || !q.get("c")) return null;
  return url.hash;
}

function cameraWords(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Axor is not allowed to use the camera. On iPhone: open Settings → Safari → Camera, choose Allow "
      + "(or Ask), then come back and tap Scan again. On Android: tap the lock beside the address bar "
      + "(or long-press the Axor icon → App info) → Permissions → Camera → Allow.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "This device has no camera Axor can use.";
  if (name === "NotReadableError") return "The camera is busy in another app. Close it there and tap Scan again.";
  return "The camera did not open here. You can scan the laptop's code with the phone's camera app instead.";
}

type Found = (hash: string) => void;

function Scanner({ stream, onClose, onFound }: {
  stream: Promise<MediaStream>; onClose: () => void; onFound: Found;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [foreign, setForeign] = useState(false);
  const [live, setLive] = useState(false);

  useEffect(() => {
    // the stream is the button's: it stops the camera (this may run twice, in dev)
    let done = false;
    let timer = 0;
    const stop = () => { done = true; window.clearTimeout(timer); };
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    void (async () => {
      try {
        // the decoder only now, while the camera starts
        const [s, { default: jsQR }] = await Promise.all([stream, import("jsqr")]);
        if (done) return;
        const v = video.current!;
        v.srcObject = s;
        await v.play().catch(() => undefined);
        setLive(true);
        const tick = () => {
          if (done) return;
          if (ctx && v.videoWidth) {
            const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            canvas.width = Math.round(v.videoWidth * scale);
            canvas.height = Math.round(v.videoHeight * scale);
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
            if (qr?.data) {
              const hash = pairHash(qr.data);
              if (hash) { stop(); onFound(hash); return; }
              setForeign(true);
            }
          }
          timer = window.setTimeout(tick, 150);
        };
        tick();
      } catch (e) {
        if (!done) setProblem(cameraWords(e));
      }
    })();
    return stop;
  }, [stream, onFound]);

  return (
    <div data-testid="pair-scanner" role="dialog" aria-label="Scan the laptop's code"
      // a camera's viewfinder: black in either theme, its words white (on purpose, not the tokens)
      style={{ position: "fixed", inset: 0, zIndex: 1000, background: "#000", display: "flex",
        flexDirection: "column", fontFamily: SANS, color: "#fff" }}>
      <div className="flex items-center justify-between" style={{ padding: "12px 14px", gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Scan the laptop&apos;s code</span>
        <button data-testid="pair-scanner-close" onClick={onClose} aria-label="close"
          style={btn({ padding: "5px 10px", color: "#fff", borderColor: "#555" })}>
          <X size={14} /> Close
        </button>
      </div>
      <div style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden" }}>
        <video ref={video} data-testid="pair-scanner-video" playsInline muted autoPlay
          style={{ width: "100%", height: "100%", objectFit: "cover", display: problem ? "none" : "block" }} />
        {!problem && (
          <div aria-hidden style={{ position: "absolute", left: "50%", top: "50%", width: "min(70vw, 280px)",
            aspectRatio: "1", transform: "translate(-50%, -50%)", border: "2px solid rgba(255,255,255,0.85)",
            borderRadius: 14 }} />
        )}
      </div>
      <div style={{ padding: "12px 16px 20px", fontSize: 14, lineHeight: 1.6 }}>
        {problem ? (
          <div data-testid="pair-scanner-problem" role="alert" style={{ color: C.amber }}>{problem}</div>
        ) : foreign ? (
          <div data-testid="pair-scanner-foreign" role="alert" style={{ color: C.amber }}>{NOT_OURS}</div>
        ) : live ? (
          <span style={{ color: "#ddd" }}>Point the camera at the code on the laptop&apos;s screen.</span>
        ) : (
          <span className="flex items-center gap-2" style={{ color: "#ddd" }}>
            <Loader2 size={13} className="animate-spin" /> opening the camera…
          </span>
        )}
      </div>
    </div>
  );
}

/** The button that opens the camera; a found code opens the pairing route here. */
export function PairScanButton({ testId = "pair-scan" }: { testId?: string }) {
  const [stream, setStream] = useState<Promise<MediaStream> | null>(null);
  // the camera goes off when the scanner closes, finds the code, or this goes away
  useEffect(() => () => {
    stream?.then((s) => s.getTracks().forEach((t) => t.stop())).catch(() => undefined);
  }, [stream]);
  const close = () => setStream(null);
  const found = useRef<Found>((hash) => { setStream(null); window.location.hash = hash; }).current;
  const open = () => {
    // started on the tap itself: iOS opens the camera only from a gesture
    const md = navigator.mediaDevices;
    setStream(md?.getUserMedia
      ? md.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      : Promise.reject(new Error("no camera API")));
  };
  return (
    <>
      <button data-testid={testId} onClick={open}
        style={btn({ padding: "5px 12px", color: C.text, borderColor: C.steel })}>
        <ScanLine size={13} /> Scan the laptop&apos;s code
      </button>
      {/* no camera (or none allowed): the code the laptop shows under its QR */}
      <button data-testid={`${testId}-type`} onClick={() => navigate("sessions/pair-code")}
        style={{ background: "none", border: "none", padding: "0 0 0 10px", cursor: "pointer", color: C.steel,
          fontFamily: SANS, fontSize: 14, textDecoration: "none" }}>
        Type a code instead
      </button>
      {stream && <Scanner stream={stream} onClose={close} onFound={found} />}
    </>
  );
}

/** On an iPhone's browser (not the home-screen app): the app keeps its own keys. */
export function AppHasOwnKeys() {
  if (!isIOS() || isStandalone()) return null;
  return (
    <div data-testid="pair-app-own-keys" style={{ fontSize: 13, color: C.dim, lineHeight: 1.6, marginBottom: 14 }}>
      If you use Axor as an app on your home screen, pair from inside it: Sessions → Scan the laptop&apos;s code —
      the app and Safari keep separate keys.
    </div>
  );
}
