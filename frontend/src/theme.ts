// Shared palette and typography from the mockups — one system, all screens.
// The palette is the design tokens (src/tokens.css): each value is a CSS
// variable, so whatever is styled with `C.*` follows <html data-theme>.
export const C = {
  bg: "var(--axor-canvas)", panel: "var(--axor-surface)", panel2: "var(--axor-surface-subtle)",
  line: "var(--axor-border)",
  text: "var(--axor-ink)", mut: "var(--axor-muted)", dim: "var(--axor-subtle)",
  red: "var(--axor-danger)", amber: "var(--axor-warning)", yellow: "var(--axor-sev-omission)",
  green: "var(--axor-success)", steel: "var(--axor-info)", violet: "var(--axor-violet)",
  /** the one accent: the primary action's ring, the active tab, the send button */
  accent: "var(--axor-accent)",
} as const;

/** Words: Inter (bundled, @fontsource-variable/inter — no font host, so an
 * offline install has it too). Commands, paths, diffs and ids keep MONO. */
export const SANS = "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
export const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Type scale: nothing a person reads is smaller than `meta`. */
export const T = { meta: 13, small: 13, body: 14, card: 14, title: 18, page: 28 } as const;

/** How things move: out fast, settle slow — a swipe let go, a card that leaves. */
export const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";

/** A button's border: a step stronger than a card's line. */
const BORDER_STRONG = "var(--axor-border-strong)";
/** A main button's height: 40 px at a desk, 44 px under a finger (utilities.css). */
const TARGET = "var(--axor-button-height)";

/** The screen's one main action: filled with the primary colour. */
export const btnPrimary = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: "var(--axor-primary)", border: "none", borderRadius: 8, color: "var(--axor-on-primary)",
  fontFamily: SANS, fontSize: 15, fontWeight: 600, padding: "10px 18px", minHeight: TARGET, cursor: "pointer",
  ...extra,
});

/** A second action beside the main one: outlined. */
export const btnSecondary = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
  background: "transparent", border: `1px solid ${BORDER_STRONG}`, borderRadius: 8, color: C.text,
  fontFamily: SANS, fontSize: 15, fontWeight: 500, padding: "10px 18px", minHeight: TARGET, cursor: "pointer",
  ...extra,
});

export const btn = (extra: React.CSSProperties = {}): React.CSSProperties => ({
  display: "flex", alignItems: "center", gap: 6, background: "none",
  border: `1px solid ${BORDER_STRONG}`, borderRadius: 8, color: C.text,
  fontFamily: SANS, fontSize: 14, padding: "8px 14px", cursor: "pointer",
  ...extra,
});

// The audit stream's four-colour taxonomy (spec §8):
//   🔴 red    — fabricated / unrecorded (a denial, a claim with no backing)
//   🟠 orange — policy / memory (a governance fact, a context excision)
//   🟡 yellow — omission / substitution (a fault: a tool result altered or dropped)
//   🟢 green  — consistent (everything that reconciles)
export const sevColor = (verdict: string | null | undefined, kind?: string): string => {
  if (verdict === "deny" || kind === "denial") return "var(--axor-sev-fabricated)";
  if (kind === "fact" || kind === "context_excision") return "var(--axor-sev-policy)";
  if (kind === "fault_injected") return "var(--axor-sev-omission)";
  return "var(--axor-sev-consistent)";
};
