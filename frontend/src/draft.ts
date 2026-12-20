// What is typed into a chat and not sent yet: kept in this browser until it is
// sent, so leaving the chat, a reload or the phone closing the app loses none
// of it. Never sent to the plane: a session's messages are encrypted end to
// end. Signing out takes the drafts with it (signOut.ts).
import { useState } from "react";

const KEY = "axor-drafts";
const MAX = 50;   // chats; the ones typed into longest ago go first

function drafts(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, string>;
  } catch { /* no storage, or not ours */ }
  return {};
}

function save(chat: string, text: string): void {
  const { [chat]: _, ...rest } = drafts();
  const kept = Object.entries(text ? { ...rest, [chat]: text } : rest).slice(-MAX);
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* no storage */ }
}

export function forgetDrafts(): void {
  try { localStorage.removeItem(KEY); } catch { /* no storage */ }
}

/** The text of a chat's box, as `useState` gives it. */
export function useDraft(chat: string): [string, (text: string) => void] {
  const [at, setAt] = useState(() => ({ chat, text: drafts()[chat] ?? "" }));
  const text = at.chat === chat ? at.text : drafts()[chat] ?? "";
  return [text, (next) => { save(chat, next); setAt({ chat, text: next }); }];
}
