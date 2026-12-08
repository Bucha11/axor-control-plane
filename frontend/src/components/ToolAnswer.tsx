import { useState } from "react";
import { C, MONO, SANS } from "../theme";

// A tool's answer as the laptop shipped it (payload.preview: its first 16 KB;
// payload.preview_of: the whole answer's size in bytes when that was cut).
// The start shows; "show all" opens the rest in a box that scrolls and wraps,
// so a long answer never widens the page on a phone. JSON reads pretty-printed.

const LINES = 6;
const CHARS = 600;

function pretty(text: string): string {
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return text;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return text;   // cut mid-JSON, or not JSON at all
  }
}

const kb = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

export default function ToolAnswer({ text, of, style }: { text: string; of?: unknown; style?: React.CSSProperties }) {
  const [open, setOpen] = useState(false);
  const shown = pretty(text);
  const head = shown.split("\n").slice(0, LINES).join("\n").slice(0, CHARS);
  const long = head.length < shown.length;
  const sent = new TextEncoder().encode(text).length;
  const cut = typeof of === "number" && of > sent;
  return (
    <div data-testid="tool-answer" style={{ fontFamily: MONO, fontSize: 12.5, color: C.text, marginTop: 8, background: C.panel2,
      borderRadius: 4, padding: "6px 8px", minWidth: 0, ...style }}>
      <div data-testid="tool-answer-text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere",
        ...(open ? { maxHeight: "60vh", overflowY: "auto" } : {}) }}>
        {open || !long ? shown : `${head}…`}
      </div>
      {(long || cut) && (
        <div style={{ marginTop: 4, fontSize: 12, color: C.dim }}>
          {long && (
            <button onClick={() => setOpen(!open)} aria-expanded={open} data-testid="tool-answer-toggle"
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                fontSize: 12, color: C.steel }}>
              {open ? "show less" : "show all"}
            </button>
          )}
          {long && cut && " · "}
          {cut && (
            <span data-testid="tool-answer-cut">
              the first {kb(sent)} of {kb(of as number)} — the rest stayed on the laptop
            </span>
          )}
        </div>
      )}
    </div>
  );
}
