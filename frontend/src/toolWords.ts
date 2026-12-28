// The person's own tools in words (docs/outside-tools-v0.1.md): their names,
// what holds where their agents run (§7), and where work came from. Shared by
// Tools, the Factory's board and its settings, and Sessions ("via Orca").
import type { ToolLevel } from "./api";
import type { Tone } from "./components/Look";

export const TOOL_WORDS: Record<string, string> = { orca: "Orca", bb: "bb", t3code: "T3 Code",
  paseo: "Paseo", vibekanban: "Vibe Kanban", symphony: "Symphony", gastown: "Gas Town", claudesquad: "Claude Squad", gnomish: "Gnomish", legion: "Legion" };
export const toolWords = (name: string) => TOOL_WORDS[name] ?? name;
/** What of Axor is connected to a tool. */
export const PARTS: Record<string, string> = { entry: "hands work to Axor", guard: "guard", engine: "engine" };

/** What holds, the strongest first, with a pill's tone. */
export const LEVELS: [ToolLevel, Tone, string, string][] = [
  ["per_call", "green", "every call checked", "Every call goes through your rules."],
  ["per_call_in_box", "green", "calls checked in its box", "Your rules run inside its container; what they record there is not trusted."],
  ["contained", "blue", "in its box", "Its own container and network list; the result is checked."],
  ["result", "amber", "only the result checked", "Nothing during the work; the result is checked."],
  ["none", "red", "not guarded", "Axor does not see its agents, and does not take their work."]];
export const levelWords = (l: ToolLevel) => LEVELS.find(([x]) => x === l)?.[2] ?? l;
export const levelTone = (l: ToolLevel): Tone => LEVELS.find(([x]) => x === l)?.[1] ?? "gray";
export const levelRank = (l: ToolLevel) => LEVELS.length - 1 - Math.max(0, LEVELS.findIndex(([x]) => x === l));

/** Who handed the work over (factory settings outside.from). */
const FROM: Record<string, string> = { ...TOOL_WORDS, cli: "the terminal", mcp: "an agent", acp: "an ACP app" };
export const fromWords = (from?: string) => `from ${from ? FROM[from] ?? from : "your tools"}`;
