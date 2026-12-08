// Setting up is done in a terminal on a computer: nobody copies an install
// command or a key from a phone. On a wide screen this is the setup block (or
// the walkthrough the page passes in); on a phone, or the console installed as
// an app, one line and a button that sends the Connect page to the computer.
import { useState } from "react";
import { C, MONO, btn, SANS } from "../theme";
import { useNarrow } from "../useNarrow";
import { isStandalone } from "../pwa";
import SetupCommand from "./SetupCommand";

/** A phone, or the console installed as an app: no terminal at hand. */
export function useOnPhone(): boolean {
  return useNarrow() || isStandalone();
}

/** The Connect page for this side, as a link to open on the computer. */
export function connectLink(side: "coding" | "production"): string {
  return `${window.location.origin}/#/connect?for=${side}`;
}

export default function SetupOnLaptop({ for: side, testId = "setup-on-laptop", children }: {
  for: "coding" | "production";
  testId?: string;
  // what a wide screen shows instead of the laptop's setup block
  children?: React.ReactNode;
}) {
  const phone = useOnPhone();
  const [copied, setCopied] = useState(false);
  if (!phone) return children ? <>{children}</> : <SetupCommand testId={testId} />;
  const url = connectLink(side);
  const send = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Axor — connect", url });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;   // closed the share sheet
      }
    }
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopied(true);
  };
  return (
    <div data-testid={`${testId}-phone`} style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <div style={{ marginBottom: 8 }}>
        {side === "coding"
          ? "Connect your laptop — open this page on your computer"
          : "Set this up from your computer — open this page there"}
      </div>
      <button data-testid="send-to-computer" onClick={() => void send()}
        style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13.5, padding: "7px 14px" })}>
        Send the link to my computer
      </button>
      {copied && <div style={{ fontSize: 12, color: C.green, marginTop: 6 }}>link copied</div>}
    </div>
  );
}
