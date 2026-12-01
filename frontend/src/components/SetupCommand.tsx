// Setting up a laptop: the one thing a person does in a terminal, once.
// `axor-wrap connect` saves the plane and the key, adds the agents' hooks and
// starts `axor-wrap daemon` in the background — sessions, trees, checks and
// skills then all run from the console. Everywhere a page has no laptop to
// run on, it shows this block, not a command per feature.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { navigate } from "../router";
import { useOperatorKeys } from "../signedConnect";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn } from "../theme";
import { useOneAtATime } from "../oneAtATime";
import { MachineCommand } from "./MachineCommand";

export const PLANE_URL = typeof window === "undefined" ? "" : window.location.origin;
export const INSTALL = "uv tool install 'axor-wrap[plane]'";

/** install + connect, the key in it when the plane asks for one */
export function setupCommand(key: string | null, needsKey: boolean, flags: string): string {
  return `${INSTALL}\naxor-wrap connect ${PLANE_URL}${needsKey ? ` --key ${key ?? "<create the key below>"}` : ""}${flags}`;
}

/** The command as shown on a phone: a key 40 characters or longer (an
 * operator key's "who#id=hex") shortened to its ends — copied whole. */
export function shortened(cmd: string): string {
  return cmd.replace(/\S{40,}/g, (w) => `${w.slice(0, 16)}…${w.slice(-6)}`);
}

const small: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, color: C.dim, lineHeight: 1.6 };

/** "No laptop of yours yet": the setup block, with the key one click away. */
export default function SetupCommand({ testId }: { testId: string }) {
  const [key, setKey] = useState<string | null>(null);
  const flags = useOperatorKeys().flags;
  const token = useApp((s) => s.apiToken);
  const email = useApp((s) => s.identityEmail);
  const auth = useQuery({ queryKey: ["auth-status"], queryFn: api.authStatus, staleTime: 60_000 });
  const needsKey = auth.data?.auth_enabled !== false;
  const signedIn = !!email || (!!token && !isGuestToken(token));
  const mint = useMutation({ mutationFn: () => api.createMyKey(), onSuccess: (k) => setKey(k.secret) });
  const mintOnce = useOneAtATime(mint);
  if (needsKey && !signedIn) {
    return (
      <div data-testid={testId} style={small}>
        sign in, then set up your laptop once:{" "}
        <button onClick={() => navigate("connect", { for: "coding" })} style={{ ...small, background: "none",
          border: "none", padding: 0, cursor: "pointer", color: C.steel }}>Connect → coding agents</button>
      </div>
    );
  }
  return (
    <div data-testid={testId}>
      <div style={{ ...small, marginBottom: 6 }}>
        set up your laptop once — in a terminal there, then everything runs from here:
      </div>
      <MachineCommand testId={`${testId}-cmd`} cmd={setupCommand(key, needsKey, flags)} connectHint={false}
        shown={shortened(setupCommand(key, needsKey, flags))} />
      {needsKey && !key && (
        <button data-testid={`${testId}-key`} onClick={() => mintOnce()} disabled={mint.isPending}
          style={btn({ color: C.steel, borderColor: C.steel, fontSize: 10.5, padding: "3px 10px", marginTop: 6 })}>
          {mint.isPending ? "…" : "create the key"}
        </button>
      )}
      {key && <div style={{ ...small, color: C.amber, marginTop: 4 }}>the key is shown once — copy it now</div>}
      {mint.isError && <div style={{ ...small, color: C.red }}>{(mint.error as Error).message}</div>}
    </div>
  );
}
