// What the identity service sends the browser back with, finished here:
// - ?axor_login=<code>      a GitHub / Google sign-in → traded for a session
//                           (guest work is then claimed by GuestSession)
// - ?axor_login_error=<why> that sign-in failed → said so, in this app's words
//                           (the address is anyone's to write: QA-235)
// - ?axor_verify=<token>    the link from the verification e-mail
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useApp } from "../store";
import { IdentityError, loginErrorWords, oauthExchange, takeAuthReturn, verifyEmail } from "../identity";
import { track } from "../funnel";
import { renewSession } from "../api";
import { C, btn, SANS } from "../theme";


function why(e: unknown, fallback: string): string {
  return e instanceof IdentityError ? e.message : fallback;
}

export default function AuthReturn() {
  const setSession = useApp((s) => s.setSession);
  const qc = useQueryClient();
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const back = takeAuthReturn();
    if (!back) return;
    // never the text as it came in the address: fixed words (QA-235)
    if (back.error) setNote({ text: loginErrorWords(back.error), ok: false });
    if (back.verify) {
      verifyEmail(back.verify)
        .then((r) => {
          setNote({ text: `${r.email} is confirmed`, ok: true });
          // the access token says whether the address is confirmed (alert mail
          // is gated on it): fetch one that knows
          if (useApp.getState().refreshToken) void renewSession();
          void qc.invalidateQueries({ queryKey: ["identity-me"] });
        })
        .catch((e) => setNote({ text: why(e, "could not confirm the address"), ok: false }));
    }
    if (back.code) {
      oauthExchange(back.code, back.org)
        .then((s) => {
          setSession(s.access_token, s.refresh_token, s.user.email);
          if (s.created) track("signup_completed", "oauth");
          void qc.invalidateQueries();
        })
        .catch((e) => setNote({ text: why(e, "sign-in failed"), ok: false }));
    }
  }, [setSession, qc]);

  return (
    <>
      {note && (
        <div role="alert" data-testid="auth-note" style={{
          position: "fixed", top: 12, left: "50%", transform: "translateX(-50%)", zIndex: 60,
          background: C.panel, border: `1px solid ${note.ok ? C.green : C.red}`, padding: "8px 14px",
          fontFamily: SANS, fontSize: 13, color: note.ok ? C.green : C.red,
          display: "flex", gap: 12, alignItems: "center",
        }}>
          {note.text}
          <button onClick={() => setNote(null)} style={btn({ color: C.mut, fontSize: 12, padding: "2px 8px" })}>
            dismiss
          </button>
        </div>
      )}
    </>
  );
}
