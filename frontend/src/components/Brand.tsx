// The mark beside the name, in the header and the sidebar. The files live
// under /brand/: a path that starts with /axor is proxied to axor-proxy.
import { C, SANS } from "../theme";

export function Brand({ suffixClass }: { suffixClass?: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <img src="/brand/icon-dark.svg" alt="" data-testid="brand-mark"
        style={{ height: 22, width: 22, display: "block" }} />
      <span style={{ fontFamily: SANS, fontWeight: 700, letterSpacing: "0.08em" }}>AXOR<span className={suffixClass}
        style={{ color: C.dim, fontWeight: 500, letterSpacing: "0.04em" }}> CONTROL PLANE</span></span>
    </span>
  );
}
