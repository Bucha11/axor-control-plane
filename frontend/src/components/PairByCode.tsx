// A code to type instead of a QR (docs/remote-sessions-e2e-v0.1.md §3.2), for
// a phone without a camera. Laptop side (`ShowPairCode`, in Pair a phone): an
// 8-character code is made here, and the QR's link is left on the plane sealed
// with a key only the code gives, under a lookup only the code gives. Phone
// side (`TypePairCode`): the code typed finds the box and opens it — then the
// pairing goes on as from the QR, the same SAS compared on both screens. The
// code never reaches the plane.
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api, ApiError } from "../api";
import {
  type PairLink, newPairCode, normalPairCode, openPairLink, pairCodeKeys, sealPairLink,
} from "../remoteCryptoCore";
import { errorWords } from "../refusal";
import { navigate } from "../router";
import { C, MONO, btn } from "../theme";

/** The three a pairing link carries (#/sessions/pair?m=&k=&c=), or null. */
export function linkParts(link: string): PairLink | null {
  const query = link.split("#")[1]?.split("?")[1] ?? "";
  const q = new URLSearchParams(query);
  const m = q.get("m"), k = q.get("k"), c = q.get("c");
  return m && k && c ? { m, k, c } : null;
}

/** Laptop: "No camera on the phone? Show a code to type" — the code made on
 *  the tap, for this pairing (`link`) only. */
export function ShowPairCode({ link }: { link: string }) {
  const [state, setState] = useState<{ kind: "off" } | { kind: "making" } | { kind: "shown"; code: string }
    | { kind: "error"; text: string }>({ kind: "off" });
  // a new pairing (a new QR) makes the code shown for the old one useless
  useEffect(() => setState({ kind: "off" }), [link]);
  const make = async () => {
    const parts = linkParts(link);
    if (!parts) { setState({ kind: "error", text: "the laptop's link carries no pairing" }); return; }
    setState({ kind: "making" });
    try {
      const code = newPairCode();
      const { lookup, key } = await pairCodeKeys(code);
      await api.remotePairCodePut(parts.m, { lookup, box: await sealPairLink(key, parts) });
      setState({ kind: "shown", code });
    } catch (e) {
      setState({ kind: "error", text: errorWords((e as Error).message) });
    }
  };
  if (state.kind === "shown") {
    return (
      <div data-testid="pair-phone-code-box" style={{ marginTop: 12 }}>
        <div style={{ fontSize: 11.5, color: C.mut, lineHeight: 1.6 }}>
          On the phone: Sessions → Type a code instead, and type
        </div>
        <div data-testid="pair-phone-code" style={{ fontSize: 30, letterSpacing: "0.14em", color: C.text,
          fontWeight: 700, margin: "4px 0" }}>{state.code}</div>
        <div style={{ fontSize: 11, color: C.dim, lineHeight: 1.5 }}>
          works with this QR, for as long as it does — then compare the short code both screens show
        </div>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 10, fontSize: 11.5, color: C.mut }}>
      <button data-testid="pair-phone-show-code" disabled={state.kind === "making"} onClick={() => void make()}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
          fontFamily: MONO, fontSize: 11.5, textDecoration: "underline" }}>
        No camera on the phone? Show a code to type
      </button>
      {state.kind === "making" && <Loader2 size={12} className="animate-spin" style={{ marginLeft: 6, verticalAlign: -2 }} />}
      {state.kind === "error" && (
        <div role="alert" data-testid="pair-phone-code-error" style={{ color: C.red, marginTop: 4 }}>
          could not make a code: {state.text}
        </div>
      )}
    </div>
  );
}

const field: React.CSSProperties = {
  background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 6, color: C.text, fontFamily: MONO,
  fontSize: 22, letterSpacing: "0.14em", padding: "8px 10px", textTransform: "uppercase", width: "100%",
  maxWidth: 260,
};

/** Phone: the code the laptop shows, typed; `onFound` gets the link it opens. */
export function TypePairCode({ onFound }: { onFound: (link: PairLink) => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const code = normalPairCode(typed);
  const go = async () => {
    if (!code || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const { lookup, key } = await pairCodeKeys(code);
      const found = await api.remotePairCode(lookup);
      let link: PairLink;
      try { link = await openPairLink(key, found.box); }
      catch { throw new Error("the plane's answer does not open with this code — make a new code on the laptop"); }
      // the box names the machine it was left for: a plane that says another is not believed
      if (link.m !== found.machine_id) throw new Error("the plane answered about another machine");
      onFound(link);
    } catch (e) {
      setProblem(e instanceof ApiError && e.status === 404
        ? "no such code — check it, or make a new one on the laptop (a code works for 5 minutes)"
        : errorWords((e as Error).message));
      setBusy(false);
    }
  };
  return (
    <div data-testid="pair-type-code" style={{ maxWidth: 520, margin: "0 auto", fontFamily: MONO }}>
      <div style={{ fontSize: 14, color: C.text, fontWeight: 700, marginBottom: 6 }}>Type the laptop&apos;s code</div>
      <div style={{ fontSize: 11.5, color: C.mut, lineHeight: 1.6, marginBottom: 14 }}>
        On the laptop: Sessions → Pair a phone → No camera on the phone? Show a code to type.
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }} className="flex items-center gap-2 flex-wrap">
        <input ref={input} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="ABCD-EFGH"
          aria-label="pairing code" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false}
          maxLength={12} data-testid="pair-code-input" style={field} disabled={busy} />
        <button type="submit" data-testid="pair-code-submit" disabled={!code || busy}
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 16px", opacity: code ? 1 : 0.5 })}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : null} Continue
        </button>
      </form>
      <div data-testid="pair-code-status" style={{ fontSize: 12, lineHeight: 1.6, marginTop: 10, minHeight: 18 }}>
        {busy && <span style={{ color: C.mut }}>finding the laptop…</span>}
        {problem && <span role="alert" style={{ color: C.red }}>{problem}</span>}
        {!busy && !problem && typed && !code && (
          <span style={{ color: C.dim }}>8 letters and digits, as the laptop shows them</span>
        )}
      </div>
      <button onClick={() => navigate("sessions")} style={btn({ padding: "6px 12px", marginTop: 14 })}>back to sessions</button>
    </div>
  );
}
