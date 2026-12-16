// The mark beside the name, in the header and the sidebar. The files live
// under /brand/: a path that starts with /axor is proxied to axor-proxy.
import { C, SANS } from "../theme";

export function Brand({ suffixClass }: { suffixClass?: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      {/* public/brand/icon-dark.svg drawn here, its light half in the text
          colour, so the mark reads on either theme */}
      <svg viewBox="0 0 128 128" aria-hidden="true" data-testid="brand-mark"
        style={{ height: 22, width: 22, display: "block" }}>
        <g transform="translate(0 11)">
          <path style={{ fill: C.text }} d="M 4,100 L 61.4,7 Q 64,2.8 66.6,7 L 124,100 H 97.5 Q 95.6,100 94.6,98.3 L 66.3,51.8 Q 64,48 61.7,51.8 L 33.4,98.3 Q 32.4,100 30.5,100 Z" />
          <path fill="#00B5A5" d="M 45,94.6 L 60.6,69 Q 64,63.5 67.4,69 L 83,94.6 Q 86.2,100 79.9,100 H 48.1 Q 41.8,100 45,94.6 Z" />
        </g>
      </svg>
      <span style={{ fontFamily: SANS, fontWeight: 700, letterSpacing: "0.08em" }}>AXOR<span className={suffixClass}
        style={{ color: C.dim, fontWeight: 500, letterSpacing: "0.04em" }}> CONTROL PLANE</span></span>
    </span>
  );
}
