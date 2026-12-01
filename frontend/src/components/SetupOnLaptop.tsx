// "No laptop of yours yet", said where a page has nothing to run on. On a
// computer: the setup block (install + connect, copied whole). On a phone no
// command is shown — nobody copies those from a phone: one line, and a way to
// send this page to the computer.
import { useState } from "react";
import { C, MONO, btn } from "../theme";
import { useNarrow } from "../useNarrow";
import SetupCommand from "./SetupCommand";

export default function SetupOnLaptop({ for: what }: { for: "coding" }) {
  const narrow = useNarrow();
  const [sent, setSent] = useState(false);
  if (!narrow) return <SetupCommand testId={`setup-on-laptop-${what}`} />;
  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) await navigator.share({ title: "Connect your laptop to Axor", url });
      else await navigator.clipboard?.writeText(url);
      setSent(true);
    } catch { /* the share sheet was closed */ }
  };
  return (
    <div data-testid={`setup-on-laptop-${what}`} className="flex items-center gap-2 flex-wrap"
      style={{ fontFamily: MONO, fontSize: 11.5, color: C.mut, lineHeight: 1.6 }}>
      Connect your laptop — open this page on your computer
      <button data-testid={`setup-on-laptop-${what}-share`} onClick={() => void share()}
        style={btn({ color: C.steel, borderColor: C.steel, fontSize: 11, padding: "4px 10px" })}>
        {sent ? "sent" : "Send the link to my computer"}
      </button>
    </div>
  );
}
