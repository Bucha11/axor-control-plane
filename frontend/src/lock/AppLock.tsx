// The lock screen and the setting that turns it on (see webauthn.ts for what
// the lock does and does not protect against).
//
// When the lock is on, the whole app is covered — on load, and when the page
// comes back after more than LOCK_AFTER_MS hidden — until Face ID / the
// fingerprint answers and the answer verifies here. While covered, everything
// else on the page is `inert` (no focus, no clicks, hidden from screen
// readers) and the cover is opaque.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { Fingerprint, Loader2, Lock } from "lucide-react";
import { C, MONO, btn, SANS } from "../theme";
import { wipeDevice } from "../signOut";
import {
  enroll, failureWords, loadCredential, saveCredential, unavailableReason, unlock, type LockCredential,
} from "./webauthn";

export const LOCK_AFTER_MS = 5 * 60 * 1000;

interface LockState {
  cred: LockCredential | null;
  locked: boolean;
}

// locked from the first render when a credential is kept: the app never shows
// unlocked for a frame
export const useLock = create<LockState>(() => {
  const cred = loadCredential();
  return { cred, locked: !!cred };
});

export function setLockCredential(c: LockCredential | null): void {
  saveCredential(c);
  useLock.setState({ cred: c, locked: false });
}

/** Mounted once at the root: watches visibility and shows the cover. */
export function AppLock() {
  const cred = useLock((s) => s.cred);
  const locked = useLock((s) => s.locked);
  const hiddenAt = useRef<number | null>(null);

  useEffect(() => {
    const away = () => { if (hiddenAt.current == null) hiddenAt.current = Date.now(); };
    const back = () => {
      const since = hiddenAt.current;
      hiddenAt.current = null;
      if (since != null && Date.now() - since > LOCK_AFTER_MS && useLock.getState().cred) {
        useLock.setState({ locked: true });
      }
    };
    const vis = () => (document.visibilityState === "hidden" ? away() : back());
    // a page restored from the back-forward cache comes back through pageshow
    const show = (e: PageTransitionEvent) => { if (e.persisted) back(); };
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("pagehide", away);
    window.addEventListener("pageshow", show);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("pagehide", away);
      window.removeEventListener("pageshow", show);
    };
  }, []);

  if (!cred || !locked) return null;
  return <LockScreen cred={cred} />;
}

function LockScreen({ cred }: { cred: LockCredential }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [resetAsk, setResetAsk] = useState(false);
  const host = useRef<HTMLDivElement | null>(null);
  if (!host.current && typeof document !== "undefined") {
    host.current = document.createElement("div");
    host.current.setAttribute("data-testid", "app-lock");
  }
  const button = useRef<HTMLButtonElement>(null);

  // everything else on the page is inert while the cover is up (portals and
  // dialogs included: they live in other children of <body>)
  useEffect(() => {
    const el = host.current!;
    document.body.appendChild(el);
    const others = Array.from(document.body.children).filter((c) => c !== el) as HTMLElement[];
    const was = others.map((c) => [c.inert, c.getAttribute("aria-hidden")] as const);
    for (const c of others) { c.inert = true; c.setAttribute("aria-hidden", "true"); }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      others.forEach((c, i) => {
        c.inert = was[i][0];
        if (was[i][1] == null) c.removeAttribute("aria-hidden"); else c.setAttribute("aria-hidden", was[i][1]!);
      });
      document.body.style.overflow = overflow;
      el.remove();
    };
  }, []);

  const tryUnlock = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    try {
      await unlock(cred);
      useLock.setState({ locked: false });
    } catch (e) {
      setProblem(failureWords(e));
      setBusy(false);
      button.current?.focus();
    }
  }, [cred]);

  // asked at once; a browser that wants a tap first refuses, and the button stays
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    if (document.visibilityState === "visible") void tryUnlock();
    else button.current?.focus();
  }, [tryUnlock]);

  // lost the credential (a reset phone, a deleted passkey): the way out signs
  // out of this browser and removes every credential the account left on it
  // (signOut.ts), so turning the lock off opens nothing
  const reset = async () => {
    await wipeDevice();
    setLockCredential(null);
  };

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="app locked" style={{
      position: "fixed", inset: 0, zIndex: 2147483647, background: C.bg, color: C.text,
      display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18,
      padding: "calc(24px + var(--axor-safe-top, env(safe-area-inset-top))) 24px calc(24px + env(safe-area-inset-bottom))",
      fontFamily: SANS, textAlign: "center",
    }}>
      <Lock size={34} style={{ color: C.steel }} />
      <div style={{ fontSize: 15, fontWeight: 700 }}>Axor is locked</div>
      <div style={{ fontSize: 14, color: C.mut, maxWidth: 300, lineHeight: 1.6 }}>
        open it with Face ID or a fingerprint
      </div>
      <button ref={button} data-testid="app-unlock" onClick={() => void tryUnlock()} disabled={busy}
        style={btn({ color: C.text, borderColor: C.steel, padding: "12px 22px", fontSize: 14 })}>
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Fingerprint size={15} />} Unlock
      </button>
      {problem && <div role="alert" style={{ fontSize: 13, color: C.amber }}>{problem}</div>}
      <div style={{ position: "absolute", bottom: "calc(18px + env(safe-area-inset-bottom))", fontSize: 13, color: C.dim }}>
        {resetAsk ? (
          <span>
            this signs out in this browser, removes from it the operator key, the storage tokens,
            push notifications and the keys for laptop sessions (they will have to be paired again), and turns the lock off{" "}
            <button onClick={() => void reset()} style={{ background: "none", border: "none", color: C.red,
              fontFamily: SANS, fontSize: 13, cursor: "pointer", padding: 0 }}>sign out</button>
            {" · "}
            <button onClick={() => setResetAsk(false)} style={{ background: "none", border: "none", color: C.mut,
              fontFamily: SANS, fontSize: 13, cursor: "pointer", padding: 0 }}>cancel</button>
          </span>
        ) : (
          <button onClick={() => setResetAsk(true)} style={{ background: "none", border: "none", color: C.dim,
            fontFamily: SANS, fontSize: 13, cursor: "pointer", padding: 0 }}>can't unlock?</button>
        )}
      </div>
    </div>,
    host.current!,
  );
}

/** The setting: "Блокировать по Face ID / отпечатку". */
export function LockToggle() {
  const cred = useLock((s) => s.cred);
  const [why, setWhy] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void unavailableReason().then((r) => { if (alive) setWhy(r); });
    return () => { alive = false; };
  }, []);
  const on = !!cred;
  // turning it off is allowed even where it could no longer be turned on
  const disabled = busy || (!on && why !== null);

  const toggle = async () => {
    setProblem(null);
    if (on) { setLockCredential(null); return; }
    setBusy(true);
    try {
      setLockCredential(await enroll());
    } catch (e) {
      setProblem(failureWords(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="lock-setting" style={{ fontFamily: SANS, fontSize: 14 }}>
      <label className="flex items-center gap-2" style={{ cursor: disabled ? "default" : "pointer", color: disabled && !on ? C.dim : C.text }}>
        <input type="checkbox" data-testid="lock-toggle" checked={on} disabled={disabled}
          onChange={() => void toggle()} style={{ width: 16, height: 16, flexShrink: 0 }} />
        Lock with Face ID / fingerprint
        {busy && <Loader2 size={12} className="animate-spin" />}
      </label>
      <div style={{ fontSize: 12, color: C.dim, lineHeight: 1.6, marginTop: 4, paddingLeft: 24 }}>
        locks the app when it opens and after 5 minutes in the background. Guards against someone who picks up
        your unlocked phone from the desk; not against the server that serves this page.
        The key stays on this device.
      </div>
      {why && !on && (
        <div data-testid="lock-unavailable" style={{ fontSize: 12, color: C.amber, marginTop: 4, paddingLeft: 24 }}>
          unavailable: {why}
        </div>
      )}
      {problem && (
        <div role="alert" style={{ fontSize: 12, color: C.amber, marginTop: 4, paddingLeft: 24 }}>{problem}</div>
      )}
    </div>
  );
}
