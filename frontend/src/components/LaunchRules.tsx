// One line under a launch button (New session, New tree run): the rules the
// agent will run under, without going to Policy — what the team's policy
// refuses, whether an operator signed it, and for a tree where its nodes work.
// A tap opens Policy.
import { useQuery } from "@tanstack/react-query";
import { api, type CodingRules } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, SANS } from "../theme";

// a rule in two words, the ones a developer worries about first
const SHORT: [string, string][] = [
  ["secrets", "secrets"], ["sends_out", "sending out"], ["destructive", "force-push"],
  ["download_and_run", "download-and-run"], ["writes_outside", "writing outside the repo"],
  ["privilege", "root"], ["persistence", "persistence"], ["skill_scripts", "risky skill scripts"],
  ["agent_config", "editing its own guard"],
];
const SHOWN = 3;

/** "refuses secrets, sending out, force-push…" from the team's rules. */
export function rulesWords(r: CodingRules): string {
  // with no team policy saved, everything is refused by default (Policy says so)
  const under = r.set ? "under your team's rules" : "no team policy yet, the defaults";
  if (r.mode === "observe") return `${under}: observe only — records, refuses nothing`;
  const ids = (r.catalog ?? []).map((c) => c.id).filter((id) => !r.allow.includes(id));
  const order = SHORT.map(([id]) => id);
  const refused = ids.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
    .map((id) => SHORT.find(([k]) => k === id)?.[1] ?? r.catalog!.find((c) => c.id === id)!.what);
  if (!refused.length) return `${under}: refuses nothing`;
  return `${under}: refuses ${refused.slice(0, SHOWN).join(", ")}${refused.length > SHOWN ? "…" : ""}`;
}

export function signedWords(s: CodingRules["signed"]): string {
  return s?.current ? "signed" : s?.seq ? "not signed (changed since)" : "not signed";
}

export default function LaunchRules({ testId, tree }: {
  testId: string;
  // a tree run: whether the laptop gives each attempt its own worktree
  tree?: { worktrees: boolean };
}) {
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const q = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules, enabled: !guest });
  if (!q.data) return null;
  const parts = [rulesWords(q.data), signedWords(q.data.signed),
    ...(tree ? [tree.worktrees ? "each attempt in its own worktree" : "all nodes in one folder"] : [])];
  return (
    <button data-testid={testId} onClick={() => navigate("policy")} title="open Policy"
      style={{ display: "block", background: "none", border: "none", padding: 0, marginTop: 8, cursor: "pointer",
        textAlign: "left", fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6, overflowWrap: "anywhere" }}>
      {parts.join(" · ")} <span style={{ color: C.steel }}>→</span>
    </button>
  );
}
