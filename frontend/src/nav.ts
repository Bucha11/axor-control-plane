// The app's sections (AXOR Design Kit: Home · Inbox · Sessions · Fleet ·
// Governance, Settings apart) over the routes the app always had. No address
// changed: a section is a group of route heads, and its tabs are those heads.
// `for`: which journeys see it; "show everything" (menuAll) shows them all.
import { House, Inbox, Network, ShieldCheck, SquareTerminal, type LucideIcon } from "lucide-react";

export type Journey = "coding" | "production" | "both";
const ALL: Journey[] = ["coding", "production", "both"];
const CODING: Journey[] = ["coding", "both"];
const PRODUCTION: Journey[] = ["production", "both"];

// `own`: the journey's own view — "show everything" does not show it to the other journey
export interface NavTab { key: string; label: string; hint: string; for: Journey[]; own?: boolean }
export interface NavSection {
  key: string; label: string; hint: string; Icon: LucideIcon; for: Journey[];
  /** the section's own pages, in order; the first is where the section opens */
  tabs: NavTab[];
  /** route heads that belong here without a tab of their own */
  also?: string[];
}

export const SECTIONS: NavSection[] = [
  { key: "home", label: "Home", Icon: House, for: ALL,
    hint: "Your work and the work shared with you, in one place.",
    // Skills is a page of its own, opened from Home's Team knowledge, with a way back
    tabs: [{ key: "home", label: "Home", hint: "", for: ALL }], also: ["skills"] },
  { key: "inbox", label: "Inbox", Icon: Inbox, for: ALL,
    hint: "Everything waiting on your decision: sessions, agents' messages, pair requests, incidents, keys.",
    tabs: [{ key: "inbox", label: "Inbox", hint: "", for: ALL }], also: ["ask", "handoffs"] },
  { key: "sessions", label: "Sessions", Icon: SquareTerminal, for: CODING,
    hint: "Claude Code, Codex and Qwen Code sessions in the terminals on your machines: watch, answer, stop, start new ones.",
    tabs: [
      { key: "sessions", label: "Sessions", hint: "Your machines' sessions", for: CODING },
      { key: "swarms", label: "Swarms", hint: "Several agents on one task, and who does what", for: CODING, own: true },
      { key: "factory", label: "Factory", hint: "GitHub issues in, checked pull requests out", for: CODING, own: true },
      { key: "pair", label: "Pair sessions", hint: "Two people on one agent", for: CODING, own: true },
      { key: "tools", label: "Tools", hint: "Orca, bb, T3 Code, Gnomish and Legion on your computers", for: CODING, own: true },
    ] },
  { key: "fleet", label: "Fleet", Icon: Network, for: PRODUCTION,
    hint: "Every agent and session, live: what each did, what was refused — pause, stop or cap one.",
    tabs: [{ key: "govern", label: "Agents", hint: "Every agent and session, live", for: PRODUCTION }],
    also: ["control", "trees"] },
  { key: "governance", label: "Governance", Icon: ShieldCheck, for: ALL,
    hint: "Policies, memory and what Axor caught.",
    tabs: [
      { key: "policy", label: "Policy", hint: "What agents may read, send and run", for: ALL },
      { key: "evidence", label: "Incidents", hint: "What Axor stopped or caught", for: ALL },
      { key: "skill-evals", label: "Skill evals", hint: "Which skills help, and what they cost", for: CODING },
      { key: "memory", label: "Team memory", hint: "What agents remember for the team", for: CODING, own: true },
      { key: "explain", label: "Replay", hint: "Find a step and where it came from", for: PRODUCTION },
      { key: "prevent", label: "Safe to ship?", hint: "Check a policy change before it ships", for: PRODUCTION },
      { key: "chaos", label: "Chaos tests", hint: "Break a tool on purpose, see what the agent says", for: PRODUCTION },
      { key: "sentinel", label: "Data across sessions", hint: "Data moving across sessions", for: PRODUCTION, own: true },
      { key: "health", label: "Context health", hint: "Agents' context, and repairing it", for: ALL },
    ],
    also: ["catch"] },
];

/** The section a route head belongs to; "" for pages outside them (Settings, Connect…). */
export function sectionOf(head: string): string {
  return SECTIONS.find((s) => s.tabs.some((t) => t.key === head) || s.also?.includes(head))?.key ?? "";
}

/** What a person's menu shows: their journey's sections and tabs, or all of
 *  them with no journey or "show everything". */
export function visibleSections(journey: Journey | null, all: boolean): NavSection[] {
  const shown = (f: Journey[]) => all || !journey || f.includes(journey);
  const own = (t: NavTab) => !t.own || !journey || t.for.includes(journey);
  return SECTIONS.filter((s) => shown(s.for))
    .map((s) => ({ ...s, tabs: s.tabs.filter((t) => shown(t.for) && own(t)) }))
    .filter((s) => s.tabs.length > 0);
}
