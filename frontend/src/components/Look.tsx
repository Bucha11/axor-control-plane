// The small shared pieces of the drawn screens (design canvas, "Style" board):
// the agent's avatar, a status pill, a section header with a note on the right,
// a card that holds rows, and "N agents online" for the phone's top bar.
import { Network } from "lucide-react";
import type { RemoteAgent } from "../api";
import { useRemote } from "../remoteStore";
import { C, SANS } from "../theme";

type AvatarKind = RemoteAgent | "tree" | "runner" | "production" | string;

const AVATAR: Record<string, { bg: string; fg: string; letters: string }> = {
  "claude-code": { bg: "#3A2A1F", fg: "#F4B48A", letters: "Cc" },
  codex: { bg: "#2A2340", fg: "#C4B5FD", letters: "Cx" },
  "qwen-code": { bg: "#1D3340", fg: "#8BD3F0", letters: "Qw" },
  production: { bg: "#1B3A2E", fg: "#7EE2B0", letters: "Pr" },
};

/** The agent's mark: Cc / Cx / Qw on its colour; a tree of agents gets the tree icon. */
export function AgentAvatar({ agent, size = 34, letters }: {
  agent: AvatarKind | null | undefined; size?: number; letters?: string;
}) {
  const key = (agent ?? "").toLowerCase().replace(/\s+/g, "-");
  const a = AVATAR[key] ?? AVATAR[Object.keys(AVATAR).find((k) => key.startsWith(k)) ?? ""];
  const tree = key === "tree";
  return (
    <span aria-hidden="true" data-testid="agent-avatar" style={{
      width: size, height: size, flex: "none", borderRadius: Math.round(size * 0.3), display: "inline-flex",
      alignItems: "center", justifyContent: "center", fontFamily: SANS, fontSize: size * 0.37, fontWeight: 600,
      background: a?.bg ?? "#262B36", color: a?.fg ?? "#C9CDD6",
    }}>
      {tree ? <Network size={size * 0.47} /> : letters ?? a?.letters ?? (agent ? agent.slice(0, 2).replace(/^./, (c) => c.toUpperCase()) : "·")}
    </span>
  );
}

export type Tone = "amber" | "red" | "green" | "gray" | "blue";
const TONE: Record<Tone, { color: string; background: string }> = {
  amber: { color: "#F5B44A", background: "rgba(245,180,74,.12)" },
  red: { color: "#F2706A", background: "rgba(242,112,106,.12)" },
  green: { color: "#4CC38A", background: "rgba(76,195,138,.12)" },
  gray: { color: "#A3A9B7", background: "#20242D" },
  blue: { color: "#9DB4FF", background: "rgba(124,156,255,.12)" },
};

export function Pill({ tone, children, testId, style }: {
  tone: Tone; children: React.ReactNode; testId?: string; style?: React.CSSProperties;
}) {
  return (
    <span data-testid={testId} style={{ flex: "none", fontFamily: SANS, fontSize: 12, fontWeight: 600,
      padding: "4px 9px", borderRadius: 999, whiteSpace: "nowrap", lineHeight: 1.2, ...TONE[tone], ...style }}>
      {children}
    </span>
  );
}

/** "WAITING FOR YOU" … with a quiet note on the right ("online", "nobody is waiting"). */
export function SectionHead({ children, right, rightColor, testId, style }: {
  children: React.ReactNode; right?: React.ReactNode; rightColor?: string; testId?: string; style?: React.CSSProperties;
}) {
  return (
    <div data-testid={testId} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
      fontFamily: SANS, fontSize: 12, fontWeight: 600, color: C.dim, letterSpacing: "0.06em",
      textTransform: "uppercase", padding: "6px 4px 0", margin: "14px 0 10px", ...style }}>
      <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>{children}</span>
      {right != null && (
        <span style={{ display: "flex", alignItems: "center", gap: 6, textTransform: "none", letterSpacing: 0,
          fontWeight: 500, fontSize: 12.5, color: rightColor ?? C.dim, whiteSpace: "nowrap" }}>{right}</span>
      )}
    </div>
  );
}

export function Dot({ color, size = 8 }: { color: string; size?: number }) {
  return <span aria-hidden="true" style={{ width: size, height: size, borderRadius: "50%", flex: "none", background: color }} />;
}

/** A card that holds rows split by a thin line. */
export const rowsCard: React.CSSProperties = {
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, overflow: "hidden",
};
export const rowLine = "1px solid #20242D";

/** How many agents run now on your machines: the phone's top bar says it. */
export function useAgentsOnline(): number {
  const hosts = useRemote((s) => s.hosts);
  return (hosts ?? []).filter((h) => h.online)
    .reduce((n, h) => n + h.sessions.filter((s) => s.status !== "ended" && s.status !== "unknown").length, 0);
}

export function AgentsOnline() {
  const n = useAgentsOnline();
  if (!n) return null;
  return (
    <span data-testid="agents-online" style={{ display: "inline-flex", alignItems: "center", gap: 6,
      fontFamily: SANS, fontSize: 12.5, color: C.mut, whiteSpace: "nowrap" }}>
      <Dot color={C.green} size={7} />{n} {n === 1 ? "agent" : "agents"} online
    </span>
  );
}
