// A command the plane refused for want of an operator key: for an owner or
// admin, this browser's key is made right here and the command sent — on a
// new workspace pause, stop and cap otherwise sent people to Settings, or (the
// pair pane) said nothing at all (QA-501). On a phone no key is offered: its
// pairing with the laptop is the path (pairedControl.ts), said in one line.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api";
import * as opKey from "../opKey";
import { useCanAdmin } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import { useOnPhone } from "./SetupOnLaptop";
import { PAIR_HINT } from "../pairedControl";

/** Whether a refusal is the one this offers to fix. */
export function needsKey(e: unknown): boolean {
  return e instanceof ApiError && e.code === "operator_key_needed";
}

export default function MakeKeyAndSend({ what, send, label }: { what: string; send: () => void; label?: string }) {
  const admin = useCanAdmin();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // on a phone the path is its pairing with the laptop, not a key kept in it
  const phone = useOnPhone();
  if (phone) {
    return <span data-testid="pair-hint" style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut }}> {PAIR_HINT}</span>;
  }
  if (!admin) return null;
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const device = navigator.platform || "browser";
      try {
        await api.registerOperatorKey(device);
      } catch (e) {
        // this key is the workspace's already — revoked, so refused: a new one
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        await opKey.create(true);
        await api.registerOperatorKey(device);
      }
      for (const k of ["operators", "op-key-local", "operator-keys"]) void qc.invalidateQueries({ queryKey: [k] });
      send();
    } catch (e) {
      setErr(`could not make the key — ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span style={{ fontFamily: SANS, fontSize: 12.5 }}>
      <button data-testid="make-key-send" disabled={busy} onClick={() => void go()}
        style={btn({ color: C.text, borderColor: C.steel, fontSize: 12.5, padding: "2px 10px", marginTop: 4 })}>
        {busy ? "making the key…" : label ?? `make this browser's operator key and send ${what}`}
      </button>
      {err && <span data-testid="make-key-error" style={{ color: C.red, marginLeft: 6 }}>{err}</span>}
    </span>
  );
}
