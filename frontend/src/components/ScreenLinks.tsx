// The links on the laptop's screen, whole and one tap to copy. The terminal
// breaks a long link over several lines, and the screen is redrawn every few
// seconds: on a phone a finger could not select one (it took everything).
import { C, MONO } from "../theme";
import { CopyButton } from "./ChatMarkdown";

const URL_AT = /https?:\/\/[^\s"'<>│]+/g;

/** The links on a terminal screen, each joined again where the terminal broke it:
 *  a link that runs to the screen's right edge goes on in the next line's first word. */
export function screenLinks(screen: string): string[] {
  const lines = screen.split("\n").map((l) => l.trimEnd());
  const width = Math.max(0, ...lines.map((l) => l.length));
  const found: string[] = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(URL_AT)) {
      let url = m[0];
      let at = i;
      // runs to the edge: the link goes on below, after the line's indent
      while (m.index + m[0].length === line.length && lines[at].length >= width - 1 && at + 1 < lines.length) {
        const more = /^\s*([^\s"'<>│]+)/.exec(lines[at + 1]);
        if (!more || /^https?:\/\//.test(more[1])) break;
        url += more[1];
        at += 1;
        if (more[0].length < lines[at].length) break;   // the link ended on that line
      }
      url = url.replace(/[.,;:!?)\]}]+$/, "");
      if (url.length > 10 && !found.includes(url)) found.push(url);
    }
  });
  return found;
}

export default function ScreenLinks({ screen }: { screen: string }) {
  const links = screenLinks(screen);
  if (!links.length) return null;
  return (
    <div data-testid="screen-links" style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 }}>
      {links.slice(-3).map((url) => (
        <div key={url} data-testid="screen-link" className="flex items-center gap-1"
          style={{ border: `1px solid ${C.line}`, borderRadius: 8, padding: "2px 2px 2px 10px", minWidth: 0 }}>
          <a href={url} target="_blank" rel="noopener noreferrer" title={url}
            style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              fontFamily: MONO, fontSize: 12.5, color: C.text }}>{url}</a>
          <CopyButton text={url} testId="screen-link-copy" />
        </div>
      ))}
    </div>
  );
}
