import { Loader2 } from "lucide-react";

/** The spinner a button wears while what it asked for is on its way. */
export default function Busy({ on, size = 12 }: { on: boolean; size?: number }) {
  return on ? <Loader2 data-testid="busy" size={size} className="animate-spin" aria-label="working" /> : null;
}
