// Setting up a laptop: the one thing a person does in a terminal, once.
// `axor-wrap connect` saves the plane and the key, adds the agents' hooks and
// starts `axor-wrap daemon` in the background — sessions, trees, checks and
// skills then all run from the console. Everywhere a page has no laptop to
// run on, it shows this block, not a command per feature.
import { useState } from "react";
import { create } from "zustand";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn, SANS } from "../theme";
import { useOneAtATime } from "../oneAtATime";
import { ByHand, MachineCommand } from "./MachineCommand";

export const PLANE_URL = typeof window === "undefined" ? "" : window.location.origin;
export const INSTALL = "uv tool install 'axor-wrap[plane]'";
// installs uv when it is missing, then axor-wrap, then connects (site/install.sh)
export const INSTALL_SH = "https://useaxor.net/install.sh";
// the same for Windows itself, in PowerShell (site/install.ps1)
export const INSTALL_PS1 = "https://useaxor.net/install.ps1";

const keyOr = (key: string | null) => key ?? "<create the key below>";

export type Os = "macos" | "linux" | "windows";

/** install + connect in one line, the key in it when the plane asks for one.
 * Windows: PowerShell runs the script as a script block, so no execution
 * policy stands in the way and its arguments pass as they do to sh. */
export function setupCommand(key: string | null, needsKey: boolean, os: Os = "macos"): string {
  const args = `${PLANE_URL}${needsKey ? ` ${keyOr(key)}` : ""}`;
  return os === "windows"
    ? `& ([scriptblock]::Create((irm ${INSTALL_PS1}))) ${args}`
    : `curl -LsSf ${INSTALL_SH} | sh -s -- ${args}`;
}

/** the same, step by step — for whoever would rather not pipe a script to sh */
export function setupSteps(key: string | null, needsKey: boolean): string {
  return `${INSTALL}\naxor-wrap connect ${PLANE_URL}${needsKey ? ` --key ${keyOr(key)}` : ""}`;
}

function detectOs(): Os {
  if (typeof navigator === "undefined") return "macos";
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const ua = `${navigator.userAgent} ${uaData?.platform ?? ""}`;
  if (/Windows|Win32|Win64/i.test(ua)) return "windows";
  if (/Mac/i.test(ua)) return "macos";
  return "linux";
}

const WHERE: Record<Os, { label: string; text: React.ReactNode }> = {
  macos: { label: "macOS", text: "Open Terminal (⌘ Space, type Terminal, Return), paste, press Return." },
  linux: { label: "Linux", text: "Open a terminal, paste, press Return." },
  windows: { label: "Windows", text: <>Open PowerShell (Windows key, type PowerShell, Enter), paste, press
    Enter. Agents you run in WSL? Use the Linux line inside Ubuntu.</> },
};

// the system the setup lines are for: one choice for the whole page, the
// browser's own until the person picks another
const useOs = create<{ os: Os; setOs: (os: Os) => void }>((set) => ({
  os: detectOs(), setOs: (os) => set({ os }),
}));

/** The system picked for the setup lines (WhereToPaste switches it). */
export function useSetupOs(): Os {
  return useOs((s) => s.os);
}

/** Where the command goes: this computer's system, picked from the browser, switchable. */
export function WhereToPaste({ testId }: { testId: string }) {
  const os = useOs((s) => s.os);
  const setOs = useOs((s) => s.setOs);
  return (
    <div data-testid={testId} style={{ ...small, marginBottom: 6 }}>
      <div className="flex gap-2" style={{ marginBottom: 2 }}>
        {(Object.keys(WHERE) as Os[]).map((o) => (
          <button key={o} data-testid={`${testId}-${o}`} onClick={() => setOs(o)} style={{ ...small,
            background: "none", border: "none", padding: 0, cursor: "pointer",
            color: os === o ? C.text : C.steel, textDecoration: os === o ? "underline" : "none" }}>
            {WHERE[o].label}
          </button>
        ))}
      </div>
      <div data-testid={`${testId}-text`}>{WHERE[os].text}</div>
    </div>
  );
}

/** The two commands the one line runs, folded away. */
export function SetupSteps({ testId, cmd }: { testId: string; cmd: string }) {
  return (
    <ByHand testId={testId} summary="or step by step">
      <MachineCommand testId={`${testId}-cmd`} cmd={cmd} connectHint={false} shown={shortened(cmd)} />
    </ByHand>
  );
}

/** The command as shown: a word 40 characters or longer (a key) shortened
 * to its ends — copied whole. */
export function shortened(cmd: string): string {
  return cmd.replace(/\S{40,}/g, (w) => `${w.slice(0, 16)}…${w.slice(-6)}`);
}

const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 };

/** "No laptop of yours yet": the setup block, with the key one click away. */
export default function SetupCommand({ testId }: { testId: string }) {
  const [key, setKey] = useState<string | null>(null);
  const token = useApp((s) => s.apiToken);
  const email = useApp((s) => s.identityEmail);
  const auth = useQuery({ queryKey: ["auth-status"], queryFn: api.authStatus, staleTime: 60_000 });
  const needsKey = auth.data?.auth_enabled !== false;
  const signedIn = !!email || (!!token && !isGuestToken(token));
  const mint = useMutation({ mutationFn: () => api.createMyKey(), onSuccess: (k) => setKey(k.secret) });
  const mintOnce = useOneAtATime(mint);
  const os = useSetupOs();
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
      <WhereToPaste testId={`${testId}-where`} />
      <MachineCommand testId={`${testId}-cmd`} cmd={setupCommand(key, needsKey, os)} connectHint={false}
        shown={shortened(setupCommand(key, needsKey, os))} />
      {needsKey && !key && (
        <button data-testid={`${testId}-key`} onClick={() => mintOnce()} disabled={mint.isPending}
          style={btn({ color: C.steel, borderColor: C.steel, fontSize: 12, padding: "3px 10px", marginTop: 6 })}>
          {mint.isPending ? "…" : "create the key"}
        </button>
      )}
      {key && <div style={{ ...small, color: C.amber, marginTop: 4 }}>the key is shown once — copy it now</div>}
      {mint.isError && <div style={{ ...small, color: C.red }}>{(mint.error as Error).message}</div>}
      <SetupSteps testId={`${testId}-steps`} cmd={setupSteps(key, needsKey)} />
    </div>
  );
}
