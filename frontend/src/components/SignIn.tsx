// Signing in is a screen of its own (#/signin), not a form inside Settings:
// nothing in Settings applies until someone is signed in. On a phone (or in
// the installed app), signed out, it is the whole app: the header's sign-in,
// the "this tab is signed out" banner, every panel's "you are signed out" and
// the bottom bar said the same thing four times, and "tab" means nothing in
// an installed app.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, guestRetryAfter, guestStartFailure, sessionSettled, startGuest, tabSignedOut } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, SANS } from "../theme";
import { IdentityLogin, TokenFold } from "../tabs/Settings";
import AuthReturn from "./AuthReturn";
import { Brand } from "./Brand";

/** The plane needs a sign-in and nobody is signed in here (no guest either). */
export function useSignedOut(): boolean {
  const apiToken = useApp((s) => s.apiToken);
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (apiToken) { setOut(false); return; }
    let alive = true;
    void sessionSettled().then(() => {
      // a refused guest waits for its turn on the app's own screens
      if (alive) setOut(tabSignedOut() && !guestRetryAfter());
    });
    return () => { alive = false; };
  }, [apiToken]);
  return out && !apiToken;
}

/** Open the sign-in screen, coming back here (or to `next`) after;
 *  `signup`: open on creating a workspace. */
export function goSignIn(next?: string, signup = false): void {
  const here = next ?? window.location.hash.replace(/^#\/?/, "");
  navigate("signin", { next: here.startsWith("signin") ? undefined : here, mode: signup ? "signup" : undefined });
}

// `next`: where to go once signed in (#/signin?next=…), a new workspace too;
// `onSignedUp`: a new workspace was made, with nowhere to go back to
export default function SignIn({ next, signup = false, onSignedUp }: {
  next?: string; signup?: boolean; onSignedUp?: (next?: string) => void;
}) {
  const sessionEnded = useApp((s) => s.sessionEnded);
  const email = useApp((s) => s.identityEmail);
  const apiToken = useApp((s) => s.apiToken);
  const guest = !email && isGuestToken(apiToken);
  // signed in (here, or already): on to where the person was going. Only on
  // #/signin: a phone shows this screen on any route, and leaves it by itself
  const onRoute = window.location.hash.startsWith("#/signin");
  // a new workspace: the app says so and takes it on (to Connect, or back to
  // Pricing when that is where the person was buying a plan)
  const [madeWorkspace, setMadeWorkspace] = useState(false);
  useEffect(() => {
    // read now, not at render: a sign-up has already gone on
    if (email && !madeWorkspace && window.location.hash.startsWith("#/signin")) navigate(next || "home");
  }, [email, next, madeWorkspace]);
  return (
    <div data-testid="sign-in-screen" style={{ minHeight: "100vh", background: C.bg, color: C.text,
      fontFamily: "Inter, system-ui, sans-serif",
      padding: "calc(48px + var(--axor-safe-top, env(safe-area-inset-top))) 20px calc(28px + env(safe-area-inset-bottom))" }}>
      <main style={{ maxWidth: 420, margin: "0 auto" }}>
        <div style={{ fontFamily: SANS, fontSize: 16, fontWeight: 700, marginBottom: 32 }}><Brand /></div>
        {sessionEnded && (
          <div data-testid="session-ended" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 16 }}>
            {typeof sessionEnded === "string" ? sessionEnded : "your session ended — sign in again"}
          </div>
        )}
        {guest && (
          <div data-testid="sign-in-guest" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 16 }}>
            You are working as a guest: nothing is kept after the session ends. Sign up free —
            your runs, agents and incidents move into the new workspace.
          </div>
        )}
        <AuthReturn />
        <IdentityLogin initialMode={signup ? "signup" : "login"}
          onSignedUp={() => { setMadeWorkspace(true); onSignedUp?.(next); }} />
        <TokenFold />
        <GuestWay onIn={() => { if (onRoute) navigate(next || "home"); }} />
        {onRoute && (
          <button onClick={() => navigate(next || "home")} style={{ background: "none", border: "none",
            padding: 0, marginTop: 24, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
            ← back
          </button>
        )}
      </main>
    </div>
  );
}

/** Look around first: where the plane keeps guest sessions, the sign-in is
 *  never the only door — an installed app whose saved sign-in did not come
 *  back, or a visitor who signed out, can still go in as a guest. */
function GuestWay({ onIn }: { onIn: () => void }) {
  const apiToken = useApp((s) => s.apiToken);
  const email = useApp((s) => s.identityEmail);
  const status = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (email || apiToken || !status.data?.guest_sessions) return null;
  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${C.line}`, textAlign: "center" }}>
      <button type="button" data-testid="continue-as-guest" disabled={busy}
        onClick={() => {
          setBusy(true); setNote(null);
          void startGuest().then((ok) => {
            setBusy(false);
            if (ok) { onIn(); return; }
            const wait = guestRetryAfter();
            setNote(wait ? `too many new visitors from your network right now — try again in about ${wait < 60 ? `${wait} s` : "a minute"}`
              : `a guest session could not start${guestStartFailure() ? ` (${guestStartFailure()})` : ""} — try again, sign in, or create a workspace`);
          });
        }}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
                 fontFamily: SANS, fontSize: 13 }}>
        {busy ? "starting a guest session…" : "continue as a guest →"}
      </button>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
        look around with example agents; sign up later to keep what you did
      </div>
      {note && <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 8 }}>{note}</div>}
    </div>
  );
}
