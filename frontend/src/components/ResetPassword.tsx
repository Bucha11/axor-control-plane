// The page a reset e-mail's link opens (#/reset): a new password, then on to
// sign in. A page, like the sign-in screen, not a dialog over whatever screen
// read the link — that one went when the screen was drawn again.
import { useState } from "react";
import { dropResetLink, heldResetLink, IdentityError, resetPassword } from "../identity";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, SANS, btn } from "../theme";
import { INPUT_STYLE, LINK } from "../tabs/Settings";
import { Brand } from "./Brand";

const HEAD = { fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" } as const;

export default function ResetPassword() {
  const [link] = useState(heldResetLink);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const signedIn = useApp((s) => !!s.identityEmail);

  // signed out by the reset (every session is): on to sign in, then back
  const onward = () => navigate(signedIn ? (link?.back || "home") : "signin",
    signedIn ? undefined : { next: link?.back || undefined });

  async function save() {
    if (!link || password.length < 8 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await resetPassword(link.token, password);
      dropResetLink();
      setDone(true);
    } catch (e) {
      setError(e instanceof IdentityError ? e.message : "could not change the password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="reset-screen" style={{ minHeight: "100vh", background: C.bg, color: C.text,
      fontFamily: "Inter, system-ui, sans-serif",
      padding: "calc(48px + var(--axor-safe-top, env(safe-area-inset-top))) 20px calc(28px + env(safe-area-inset-bottom))" }}>
      <main style={{ maxWidth: 420, margin: "0 auto", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontFamily: SANS, fontSize: 16, fontWeight: 700, marginBottom: 24 }}><Brand /></div>
        {done ? (
          <>
            <div style={HEAD}>PASSWORD CHANGED</div>
            <div data-testid="reset-done" style={{ fontFamily: SANS, fontSize: 13, color: C.green, lineHeight: 1.6 }}>
              password changed — every other session was signed out; log in with the new one
            </div>
            <button type="button" onClick={onward} style={{ ...LINK, alignSelf: "flex-start", marginTop: 8 }}>
              log in →
            </button>
          </>
        ) : !link ? (
          <>
            <div style={HEAD}>CHOOSE A NEW PASSWORD</div>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
              This page needs the link from the reset e-mail — open it again, or ask for a new one.
            </div>
            <button type="button" onClick={() => navigate("signin")} style={{ ...LINK, alignSelf: "flex-start", marginTop: 8 }}>
              to sign in →
            </button>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void save(); }}
            style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={HEAD}>CHOOSE A NEW PASSWORD</div>
            <input type="password" autoComplete="new-password" aria-label="new password" autoFocus
              placeholder="new password (8+ characters)" value={password}
              onChange={(e) => setPassword(e.target.value)} style={INPUT_STYLE} />
            {error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{error}</div>}
            <button type="submit" disabled={password.length < 8 || busy}
              style={{ ...btn({ color: C.bg, borderColor: C.steel, fontSize: 13, padding: "6px 14px", whiteSpace: "nowrap" }),
                       background: C.steel, fontWeight: 700, width: "100%", marginTop: 4, justifyContent: "center",
                       textAlign: "center", opacity: password.length < 8 || busy ? 0.55 : 1 }}>
              set password{busy ? "…" : ""}
            </button>
            <button type="button" onClick={() => { dropResetLink(); onward(); }}
              style={{ ...LINK, alignSelf: "center", marginTop: 8 }}>
              cancel
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
