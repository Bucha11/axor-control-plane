// The mark beside the name, in the header and the sidebar. The files live
// under /brand/: a path that starts with /axor is proxied to axor-proxy.
import { C } from "../theme";

export function Brand({ suffixClass }: { suffixClass?: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <img src="/brand/icon-dark.svg" alt="" data-testid="brand-mark"
        style={{ height: 22, width: 22, display: "block" }} />
      <span>AXOR<span className={suffixClass} style={{ color: C.steel }}> CONTROL PLANE</span></span>
    </span>
  );
}
