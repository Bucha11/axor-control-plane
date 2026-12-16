// An agent's reply as it was meant to read: Claude Code and Codex answer in
// Markdown, and the chat showed "**Sources**" with its stars. The common part
// only — headings, lists, code blocks, bold, italics, inline code, links —
// built as React elements (never HTML from the text).
import { Fragment, type ReactNode } from "react";
import { C, MONO } from "../theme";

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\s][^*\n]*?\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > at) out.push(text.slice(at, i));
    const k = `${key}-${n++}`;
    const t = m[0];
    if (m[1]) {
      out.push(<code key={k} style={{ fontFamily: MONO, fontSize: "0.88em", background: "var(--axor-surface-subtle)",
        borderRadius: 5, padding: "1px 5px", overflowWrap: "anywhere" }}>{t.slice(1, -1)}</code>);
    } else if (m[2] || m[3]) {
      out.push(<strong key={k} style={{ fontWeight: 650 }}>{inline(t.slice(2, -2), k)}</strong>);
    } else if (m[4]) {
      out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    } else {
      const label = t.slice(1, t.indexOf("]("));
      out.push(<a key={k} href={m[6]} target="_blank" rel="noreferrer noopener"
        style={{ color: C.steel }}>{label}</a>);
    }
    at = i + t.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

const BULLET = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s*```/;

/** The reply's Markdown as React elements. */
export default function ChatMarkdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const k = `p${blocks.length}`;
    blocks.push(<p key={k} style={{ margin: 0 }}>{para.map((l, i) => (
      <Fragment key={i}>{i > 0 && <br />}{inline(l, `${k}-${i}`)}</Fragment>))}</p>);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      blocks.push(<pre key={`c${blocks.length}`} style={{ margin: 0, fontFamily: MONO, fontSize: 13,
        background: "var(--axor-surface-subtle)", border: "1px solid var(--axor-border)", borderRadius: 10, padding: "8px 10px",
        overflowX: "auto", whiteSpace: "pre", minWidth: 0, maxWidth: "100%" }}>{code.join("\n")}</pre>);
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      flush();
      blocks.push(<div key={`h${blocks.length}`} style={{ fontWeight: 650, fontSize: h[1].length <= 2 ? 16.5 : 15 }}>
        {inline(h[2], `h${blocks.length}`)}</div>);
      continue;
    }
    const b = BULLET.exec(line);
    if (b) {
      flush();
      const items: { depth: number; mark: string; text: string }[] = [];
      for (; i < lines.length; i++) {
        const m = BULLET.exec(lines[i]);
        if (!m) { i--; break; }
        items.push({ depth: Math.min(Math.floor(m[1].length / 2), 3), mark: /\d/.test(m[2]) ? m[2] : "•", text: m[3] });
      }
      const k = `l${blocks.length}`;
      blocks.push(<div key={k} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {items.map((it, j) => (
          <div key={j} style={{ display: "flex", gap: 7, paddingLeft: it.depth * 16 }}>
            <span style={{ flex: "none", color: C.mut, minWidth: it.mark === "•" ? 8 : 16 }}>{it.mark}</span>
            <span style={{ minWidth: 0 }}>{inline(it.text, `${k}-${j}`)}</span>
          </div>))}
      </div>);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    para.push(line);
  }
  flush();
  // minWidth 0: a code block's long line scrolls in its box, and does not
  // widen the reply past the screen; a long path in a sentence wraps
  return <div style={{ display: "flex", flexDirection: "column", gap: 10, whiteSpace: "normal",
    minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>{blocks}</div>;
}
