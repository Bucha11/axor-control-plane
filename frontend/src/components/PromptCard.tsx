// What a session's pane asks its person now — Claude Code's permission menu, its
// question, its plan to approve; Codex's approval — as a card at the bottom of
// the chat: the title, what it is about (the whole command, wrapped), one
// button per option. The laptop reads the dialog off the pane's screen and
// sends it sealed (`prompt`, axor-wrap host); a tap goes back as a sealed
// `answer`, which the laptop types only while the pane still shows that very
// dialog. An option that leads to typing ("No, and tell Claude what to do
// differently", "Type something") opens a text field first. Once answered the
// card says the choice quietly. A dialog it cannot finish is finished on the
// laptop's screen, which has the keys (`onScreen` opens it).
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { RemoteInnerCommand, RemotePrompt, RemotePromptOption } from "../api";
import { answers, onRemoteFrame, type SentCommand, usePrompt } from "../remoteStore";
import { C, MONO, btn, SANS } from "../theme";
import { machineWords } from "../refusal";

type Send = (machineId: string, cmd: RemoteInnerCommand, quiet?: boolean, patient?: boolean) => Promise<SentCommand | false>;

const KIND: Record<RemotePrompt["kind"], string> = {
  permission: "asks for permission", question: "asks you", plan: "plan to approve",
};

/** "Yes" is the safe default (primary); a "No" is drawn as the refusal it is. */
function tone(p: RemotePrompt, o: RemotePromptOption): "primary" | "danger" | "plain" {
  if (p.kind === "question" || p.multi) return "plain";
  if (/^no\b/i.test(o.label)) return "danger";
  return o === p.options.find((x) => /^yes\b/i.test(x.label)) ? "primary" : "plain";
}

function optionStyle(t: "primary" | "danger" | "plain", busy: boolean): React.CSSProperties {
  const color = t === "primary" ? C.text : t === "danger" ? C.red : C.text;
  return btn({
    width: "100%", justifyContent: "flex-start", textAlign: "left", padding: "9px 11px", fontSize: 14,
    color, lineHeight: 1.35, whiteSpace: "normal", overflowWrap: "anywhere", opacity: busy ? 0.5 : 1,
    borderColor: t === "primary" ? C.steel : t === "danger" ? "color-mix(in srgb, var(--axor-danger) 50%, transparent)" : C.line,
    background: t === "primary" ? "color-mix(in srgb, var(--axor-info) 16%, transparent)" : "none",
  });
}

export default function PromptCard({ machineId, session, canAnswer, send, onScreen }: {
  machineId: string; session: string; canAnswer: boolean; send: Send;
  /** opens the laptop's screen; absent when it is already shown */
  onScreen?: () => void;
}) {
  const prompt = usePrompt(machineId, session);
  // the answer given here: shown quietly once the dialog is gone
  const [answered, setAnswered] = useState<{ id: string; words: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const [text, setText] = useState("");
  const sent = useRef<{ cmd: SentCommand; words: string; id: string } | null>(null);

  // another dialog (or another session): start over
  const pid = prompt?.id;
  useEffect(() => { setBusy(null); setError(null); setTyping(null); setText(""); }, [pid, session]);
  useEffect(() => { setAnswered(null); }, [session]);

  // the laptop's result for the answer sent from here
  useEffect(() => onRemoteFrame((m, frame) => {
    const s = sent.current;
    if (m !== machineId || frame.type !== "result" || !s || !answers(frame, s.cmd)) return;
    sent.current = null;
    setBusy(null);
    if (frame.ok) setAnswered({ id: s.id, words: s.words });
    else setError(machineWords(frame.error ?? ""));
  }), [machineId]);

  if (!prompt) {
    return answered ? (
      <div data-testid="prompt-answered" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, padding: "6px 2px" }}>
        answered: {answered.words}
      </div>
    ) : null;
  }

  const pick = async (o: Pick<RemotePromptOption, "key" | "label" | "text">, withText?: string) => {
    if (!canAnswer || busy) return;
    setError(null);
    setBusy(o.key);
    const t = withText?.trim();
    const words = t ? `${o.label} — “${t}”` : o.label;
    const r = await send(machineId, { type: "answer", session, prompt_id: prompt.id, choice: o.key,
      ...(t ? { text: t } : {}) }, true, true);
    if (!r) { setBusy(null); setError("could not reach the machine"); return; }
    sent.current = { cmd: r, words, id: prompt.id };
    if (o.text) { setTyping(null); setText(""); }
  };

  // a question of many choices takes a tap per tick: never done here
  const done = !prompt.multi && answered?.id === prompt.id;
  return (
    <div data-testid="prompt-card" role="group" aria-label={prompt.title || KIND[prompt.kind]}
      style={{ border: `1px solid ${prompt.kind === "permission" ? "color-mix(in srgb, var(--axor-danger) 45%, transparent)" : "color-mix(in srgb, var(--axor-warning) 45%, transparent)"}`,
        borderRadius: 12, background: C.panel, padding: 10, marginTop: 8 }}>
      <div style={{ fontFamily: SANS, fontSize: 12, color: prompt.kind === "permission" ? C.red : C.amber,
        letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 4 }}>
        {KIND[prompt.kind]}{prompt.tool ? ` · ${prompt.tool}` : ""}
      </div>
      {prompt.title && (
        <div data-testid="prompt-title" style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700,
          overflowWrap: "anywhere", marginBottom: 6 }}>{prompt.title}</div>
      )}
      {prompt.detail && (
        <pre data-testid="prompt-detail" className="axor-scroll"
          style={{ fontFamily: MONO, fontSize: 14, color: C.text, background: C.bg, border: `1px solid ${C.line}`,
            borderRadius: 10, padding: 8, margin: "0 0 8px", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
            maxHeight: "40vh", overflowY: "auto" }}>{prompt.detail}</pre>
      )}
      {prompt.multi && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 6 }}>
          {prompt.submit ? "each tap ticks or unticks one; Submit sends them"
            : onScreen ? "each tap ticks or unticks one; finish on the laptop's screen (Tab, Enter) "
            : "each tap ticks or unticks one; finish with the keys below (Tab, Enter)"}
          {!prompt.submit && onScreen && (
            <button type="button" data-testid="prompt-open-screen" onClick={onScreen}
              style={btn({ padding: "2px 8px" })}>Open the screen</button>
          )}
        </div>
      )}
      <div className="flex flex-col" style={{ gap: 6 }}>
        {prompt.options.map((o) => {
          const t = tone(prompt, o);
          return (
            <div key={o.key}>
              <button data-testid="prompt-option" disabled={!canAnswer || !!busy || done}
                aria-pressed={o.checked}
                onClick={() => (o.text ? setTyping(typing === o.key ? null : o.key) : void pick(o))}
                style={optionStyle(t, !canAnswer || (!!busy && busy !== o.key) || done)}>
                {busy === o.key && <Loader2 size={13} className="animate-spin" style={{ flexShrink: 0 }} />}
                {o.checked !== undefined && <span aria-hidden style={{ flexShrink: 0 }}>{o.checked ? "☑" : "☐"}</span>}
                <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <span>{o.label}</span>
                  {o.more && <span style={{ fontSize: 13, color: C.mut, marginTop: 2 }}>{o.more}</span>}
                </span>
              </button>
              {typing === o.key && (
                <div className="flex items-end" style={{ gap: 6, marginTop: 6 }}>
                  <textarea data-testid="prompt-text" value={text} autoFocus rows={2} maxLength={4000}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={prompt.kind === "question" ? "your answer" : "what to do instead"}
                    style={{ flex: 1, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
                      fontFamily: SANS, fontSize: 14, padding: "7px 9px", resize: "vertical", minWidth: 0 }} />
                  <button data-testid="prompt-text-send" disabled={!!busy} onClick={() => void pick(o, text)}
                    style={btn({ color: C.text, borderColor: C.steel, padding: "8px 12px" })}>Send</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {prompt.multi && prompt.submit && (
        <button data-testid="prompt-submit" disabled={!canAnswer || !!busy}
          onClick={() => void pick({ key: "submit", label: "Submit" })}
          style={{ ...optionStyle("primary", !canAnswer || (!!busy && busy !== "submit")), justifyContent: "center", marginTop: 8 }}>
          {busy === "submit" && <Loader2 size={13} className="animate-spin" style={{ flexShrink: 0 }} />}
          Submit
        </button>
      )}
      {!canAnswer && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>
          this device may watch, not answer
        </div>
      )}
      {error && (
        <div role="alert" data-testid="prompt-error" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>
          {error}
        </div>
      )}
      {done && (
        <div data-testid="prompt-answered" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 6 }}>
          answered: {answered?.words}
        </div>
      )}
    </div>
  );
}
