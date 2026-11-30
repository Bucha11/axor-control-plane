// Signing in is a screen of its own (#/signin), not a form inside Settings:
// nothing in Settings applies until someone is signed in. On a phone (or in
// the installed app), signed out, it is the whole app: the header's sign-in,
// the "this tab is signed out" banner, every panel's "you are signed out" and
// the bottom bar said the same thing four times, and "tab" means nothing in
// an installed app.
import { useEffect, useState } from "react";
import { guestRetryAfter, sessionSettled, tabSignedOut } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO } from "../theme";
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
      padding: "calc(48px + env(safe-area-inset-top)) 20px calc(28px + env(safe-area-inset-bottom))" }}>
      <main style={{ maxWidth: 420, margin: "0 auto" }}>
        <div style={{ fontFamily: MONO, fontSize: 16, fontWeight: 700, marginBottom: 32 }}><Brand /></div>
        {typeof sessionEnded === "string" && (
          <div style={{ fontFamily: MONO, fontSize: 11.5, color: C.amber, marginBottom: 16 }}>{sessionEnded}</div>
        )}
        {guest && (
          <div data-testid="sign-in-guest" style={{ fontFamily: MONO, fontSize: 11.5, color: C.mut, lineHeight: 1.6, marginBottom: 16 }}>
            You are working as a guest: nothing is kept after the session ends. Sign up free —
            your runs, agents and incidents move into the new workspace.
          </div>
        )}
        <AuthReturn />
        <IdentityLogin initialMode={signup ? "signup" : "login"}
          onSignedUp={() => { setMadeWorkspace(true); onSignedUp?.(next); }} />
        <TokenFold />
        {onRoute && (
          <button onClick={() => navigate(next || "home")} style={{ background: "none", border: "none",
            padding: 0, marginTop: 24, cursor: "pointer", color: C.steel, fontFamily: MONO, fontSize: 11.5 }}>
            ← back
          </button>
        )}
      </main>
    </div>
  );
}
