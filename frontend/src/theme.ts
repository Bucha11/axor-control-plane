// Shared palette and typography from the mockups — one system, all screens.
export const C = {
  bg: "#0F1115", panel: "#171A21", panel2: "#13161C", line: "#262B36",
  text: "#E8EAF0", mut: "#A3A9B7", dim: "#8B92A1",
  red: "#F2706A", amber: "#F5B44A", yellow: "#E5C454", green: "#4CC38A",
  steel: "#9DB4FF", violet: "#B4A5F5",
  /** the one accent: the primary action's ring, the active tab, the send button */
  accent: "#7C9CFF",
} as const;

/** Words: Inter (bundled, @fontsource-variable/inter — no font host, so an
 * offline install has it too). Commands, paths, diffs and ids keep MONO. */
export const SANS = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Type scale: nothing a person reads is smaller than `meta`. */
export const T = { meta: 12.5, small: 13.5, body: 14.5, card: 15.5, title: 24, page: 28 } as const;

/** How things move: out fast, settle slow — a swipe let go, a card that leaves. */
export const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";

/** The screen's one main action: filled, light. */
export const btnPrimary = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: C.text, border: "none", borderRadius: 12, color: C.bg,
  fontFamily: SANS, fontSize: 15, fontWeight: 600, padding: "10px 18px", minHeight: 44, cursor: "pointer",
  ...extra,
});

/** A second action beside the main one: outlined. */
export const btnSecondary = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: "transparent", border: "1px solid #343A47", borderRadius: 12, color: C.text,
  fontFamily: SANS, fontSize: 15, fontWeight: 500, padding: "10px 18px", minHeight: 44, cursor: "pointer",
  ...extra,
});

export const btn = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "flex", alignItems: "center", gap: 6, background: "none",
  border: "1px solid #343A47", borderRadius: 10, color: C.text,
  fontFamily: SANS, fontSize: 14, padding: "8px 14px", cursor: "pointer",
  ...extra,
});

// The audit stream's four-colour taxonomy (spec §8):
//   🔴 red    — fabricated / unrecorded (a denial, a claim with no backing)
//   🟠 orange — policy / memory (a governance fact, a context excision)
//   🟡 yellow — omission / substitution (a fault: a tool result altered or dropped)
//   🟢 green  — consistent (everything that reconciles)
export const sevColor = (verdict: string | null | undefined, kind?: string): string => {
  if (verdict === "deny" || kind === "denial") return C.red;
  if (kind === "fact" || kind === "context_excision") return C.amber;
  if (kind === "fault_injected") return C.yellow;
  return C.green;
};
