// An agent's reply as it was meant to read: Claude Code and Codex answer in
// Markdown, and the chat showed "**Sources**" with its stars. The common part
// only — headings, lists, quotes, code blocks, tables, bold, italics, inline code, links —
// built as React elements (never HTML from the text).
import { Fragment, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { C, MONO, SANS } from "../theme";

/** Puts `text` on the clipboard; says so for a moment. */
export function CopyButton({ text, label = "Copy", testId }: { text: string; label?: string; testId: string }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setDone(true);
      window.setTimeout(() => setDone(false), 1500);
    });
  };
  return (
    <button type="button" data-testid={testId} onClick={copy} aria-label={label} title={label}
      style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: "none",
        padding: "4px 6px", cursor: "pointer", color: done ? C.green : C.dim, fontFamily: SANS, fontSize: 12 }}>
      {done ? <Check size={14} /> : <Copy size={14} />}{done ? "Copied" : label}
    </button>
  );
}

/** A file's path as a reply names it in `code`: `src/app.ts`, `out/report.pdf:12`
 *  (the line dropped). Not a URL, a command or a bare word. */
export function filePath(code: string): string | null {
  const t = code.trim().replace(/:\d+(?::\d+)?$/, "");
  if (!/^[\w.~@+\/\\:-]+$/.test(t) || /^[a-z]+:\/\//i.test(t) || t.endsWith("/")) return null;
  // a file has a kind (".pdf") at its end; a bare name only a common one, not `host.notify`
  const kind = /[^\/\\.]\.([A-Za-z0-9]{1,8})$/.exec(t)?.[1].toLowerCase();
  if (!kind) return null;
  return /[\/\\]/.test(t) || KINDS.has(kind) ? t : null;
}

const KINDS = new Set(("md txt pdf json ts tsx js jsx py go rs java kt rb php c h cpp cs swift sh ps1 sql "
  + "html css scss svg png jpg jpeg gif webp csv tsv xlsx xls docx doc pptx zip gz tar log yml yaml toml ini xml")
  .split(" "));

type FileLink = (path: string) => ReactNode;

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(\*[^*\s][^*\n]*?\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))/g;

function inline(text: string, key: string, file?: FileLink): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > at) out.push(text.slice(at, i));
    const k = `${key}-${n++}`;
    const t = m[0];
    if (m[1]) {
      const path = file ? filePath(t.slice(1, -1)) : null;
      out.push(<code key={k} style={{ fontFamily: MONO, fontSize: "0.88em", background: "var(--axor-surface-subtle)",
        borderRadius: 5, padding: "1px 5px", overflowWrap: "anywhere" }}>{t.slice(1, -1)}</code>);
      if (path && file) out.push(<Fragment key={`${k}-f`}>{file(path)}</Fragment>);
    } else if (m[2] || m[3]) {
      out.push(<strong key={k} style={{ fontWeight: 650 }}>{inline(t.slice(2, -2), k, file)}</strong>);
    } else if (m[4]) {
      out.push(<em key={k}>{inline(t.slice(1, -1), k, file)}</em>);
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
// a quote: an email or a message to send on, shown without its ">" and copied whole
const QUOTE = /^\s*>\s?/;
// a table: a row of cells between pipes, then its rule (|---|:---:|)
const ROW = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** The reply's Markdown as React elements. A code block can be copied; a
 *  file's path in `code` gets what `file` makes of it (a download). */
export default function ChatMarkdown({ text, file }: { text: string; file?: FileLink }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const k = `p${blocks.length}`;
    blocks.push(<p key={k} style={{ margin: 0 }}>{para.map((l, i) => (
      <Fragment key={i}>{i > 0 && <br />}{inline(l, `${k}-${i}`, file)}</Fragment>))}</p>);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      blocks.push(<div key={`c${blocks.length}`} style={{ position: "relative", minWidth: 0, maxWidth: "100%" }}>
        <pre data-testid="chat-code" style={{ margin: 0, fontFamily: MONO, fontSize: 13,
          background: "var(--axor-surface-subtle)", border: "1px solid var(--axor-border)", borderRadius: 10, padding: "8px 10px",
          paddingRight: 40, overflowX: "auto", whiteSpace: "pre", minWidth: 0, maxWidth: "100%" }}>{code.join("\n")}</pre>
        <div style={{ position: "absolute", top: 2, right: 2, background: "var(--axor-surface-subtle)", borderRadius: 8 }}>
          <CopyButton text={code.join("\n")} label="" testId="chat-code-copy" />
        </div>
      </div>);
      continue;
    }
    if (ROW.test(line) && i + 1 < lines.length && RULE.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      const k = `t${blocks.length}`;
      const cell = { border: "1px solid var(--axor-border)", padding: "6px 8px", textAlign: "left" as const,
        verticalAlign: "top" as const, maxWidth: 280, overflowWrap: "normal" as const };
      // a column of sentences gets room to read; the table scrolls sideways for it
      const wide = head.map((h, j) => Math.max(h.length, ...rows.map((r) => (r[j] ?? "").length)) > 30);
      // wider than the screen, it scrolls sideways in its own box; a cell wraps its words
      blocks.push(<div key={k} data-testid="chat-table" style={{ overflowX: "auto", maxWidth: "100%", minWidth: 0 }}>
        <table style={{ borderCollapse: "collapse", fontSize: 14, lineHeight: 1.4 }}>
          <thead><tr>{head.map((c, j) => (
            <th key={j} style={{ ...cell, ...(wide[j] ? { minWidth: 200 } : { whiteSpace: "nowrap" as const }), fontWeight: 650, background: "var(--axor-surface-subtle)" }}>{inline(c, `${k}-h${j}`, file)}</th>))}</tr></thead>
          <tbody>{rows.map((r, ri) => (
            <tr key={ri}>{head.map((_, j) => (
              <td key={j} style={{ ...cell, ...(wide[j] ? { minWidth: 200 } : { whiteSpace: "nowrap" as const }) }}>{inline(r[j] ?? "", `${k}-${ri}-${j}`, file)}</td>))}</tr>))}</tbody>
        </table>
      </div>);
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) quoted.push(lines[i].replace(QUOTE, ""));
      i--;
      const said = quoted.join("\n");
      blocks.push(<div key={`q${blocks.length}`} data-testid="chat-quote" style={{ position: "relative", minWidth: 0,
        borderLeft: "3px solid var(--axor-border)", padding: "2px 34px 2px 12px", color: C.mut }}>
        <ChatMarkdown text={said} file={file} />
        <div style={{ position: "absolute", top: -4, right: 0 }}>
          <CopyButton text={said.replace(/\*\*(.+?)\*\*/g, "$1")} label="" testId="chat-quote-copy" />
        </div>
      </div>);
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      flush();
      blocks.push(<div key={`h${blocks.length}`} style={{ fontWeight: 650, fontSize: h[1].length <= 2 ? 16.5 : 15 }}>
        {inline(h[2], `h${blocks.length}`, file)}</div>);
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
            <span style={{ minWidth: 0 }}>{inline(it.text, `${k}-${j}`, file)}</span>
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
