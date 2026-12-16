// Who sees this work: a word with an icon, never a colour alone.
import { Lock, Server, Users } from "lucide-react";
import { VISIBILITY, type Visibility } from "../visibility";
import { C, SANS } from "../theme";

const ICON = { private: Lock, collaborative: Users, shared: Server } as const;

export default function VisibilityBadge({ v }: { v: Visibility }) {
  const Icon = ICON[v];
  return (
    <span data-testid={`visibility-${v}`} title={VISIBILITY[v].hint} style={{ display: "inline-flex", alignItems: "center",
      gap: 4, flex: "none", fontFamily: SANS, fontSize: 12, color: C.mut, border: `1px solid ${C.line}`,
      borderRadius: 999, padding: "1px 8px", whiteSpace: "nowrap" }}>
      <Icon size={12} aria-hidden="true" /> {VISIBILITY[v].label}
    </span>
  );
}
