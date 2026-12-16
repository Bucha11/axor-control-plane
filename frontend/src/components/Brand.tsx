// The mark beside the name, in the header and the sidebar. The files live
// under /brand/: a path that starts with /axor is proxied to axor-proxy.
import { C, SANS } from "../theme";

export function Brand({ suffixClass }: { suffixClass?: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      {/* the app icon's A (public/favicon.svg): its shaded side in the text
          colour, so the mark reads on either theme */}
      <svg viewBox="240 300 774 646" aria-hidden="true" data-testid="brand-mark"
        style={{ height: 20, width: 24, display: "block" }}>
        <path style={{ fill: C.text }} d="M627 300 L240 946 H419 L627 548 Z" />
        <path style={{ fill: "var(--axor-mark)" }} d="M627 300 L1014 946 H835 L627 548 Z" />
      </svg>
      <span style={{ fontFamily: SANS, fontWeight: 700, letterSpacing: "0.08em" }}>AXOR<span className={suffixClass}
        style={{ color: C.dim, fontWeight: 500, letterSpacing: "0.04em" }}> CONTROL PLANE</span></span>
    </span>
  );
}
