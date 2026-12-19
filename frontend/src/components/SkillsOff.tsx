// Skills turned off for the team. The plane keeps the list; every developer's
// axor sidecar fetches it and refuses the agent's use of those skills — the
// Skill call, and any read or command under the skill's folder. It cannot
// delete the folder: the skill's name and description stay in the agent's
// context until someone removes it, and that is said where the switch is.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Machine, type MachineRepo, TeamSkill } from "../api";
import { C, MONO, btn, SANS } from "../theme";
import { useCanAdmin, useHasScope } from "../team";
import { saved, signAfterSave, unsignedWords } from "../policySign";

export function useSkillsOff() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["coding-skills"], queryFn: api.codingSkills, refetchInterval: 15000 });
  const set = useMutation({
    mutationFn: ({ name, off }: { name: string; off: boolean }) => api.setSkillOff(name, off),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["coding-skills"] }),
  });
  // which skills are on for the team is part of the signed policy: signed in
  // the same press when this browser can
  const admin = useCanAdmin();
  const team = useMutation({
    mutationFn: async ({ name, on }: { name: string; on: boolean }) => {
      await api.setSkillTeam(name, on);
      return { signed: await signAfterSave(admin) };
    },
    onSettled: (_d, e) => {
      if (!saved(e)) return;
      void qc.invalidateQueries({ queryKey: ["coding-skills"] });
      void qc.invalidateQueries({ queryKey: ["coding-rules"] });
    },
  });
  const unsigned = team.data && !team.data.signed ? unsignedWords(admin) : null;
  const off = new Set((q.data?.off ?? []).map((s) => s.skill));
  return { off, attempts: q.data?.attempts ?? {}, list: q.data?.off ?? [], set,
           error: (set.error ?? team.error) as Error | null, shared: q.data?.team ?? [], loaded: !!q.data, team, unsigned };
}

// the plane's rule for a skill's name (coding_api._NAME): checked here before
// sending, since a "/" in it never reaches the route at all (QA-026)
export const SKILL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Shared skills waiting for someone's decision: never turned on, or a newer
 * upload than the version on — Home says how many. The product's example
 * waits for nobody: it is never turned on for a team (QA-216). */
export function usePendingSkills(): number {
  const q = useQuery({ queryKey: ["coding-skills"], queryFn: api.codingSkills, refetchInterval: 30000, retry: false });
  const off = new Set((q.data?.off ?? []).map((o) => o.skill));
  return (q.data?.team ?? []).filter((t) => !off.has(t.name) && !t.example
    && (!t.live || t.live.version !== t.latest.version)).length;
}

/** How many skills there are, as Home and the Skills page both say it: the
 * team's shared ones (not the product's example), and those on the laptop —
 * its accounts' own folders and the picked repository's, each name once. */
export function skillsSummary(shared: TeamSkill[], machine?: Machine, repo?: MachineRepo): string {
  const team = shared.filter((t) => !t.example).length;
  const laptop = new Set([...(machine?.accounts ?? []).flatMap((a) => a.skills ?? []), ...(repo?.skills ?? [])]).size;
  return machine ? `${laptop || "none"} on ${machine.host || "your laptop"} · ${team || "none"} shared`
    : `${team || "none"} shared with the team`;
}

/** On a skill a team member shared: on for the team, or a newer upload. */
export function TeamSwitch({ name }: { name: string }) {
  const { shared, team, off, set, unsigned } = useSkillsOff();
  const [sure, setSure] = useState(false);
  // a viewer decides no skill: the panel says who can (QA-213)
  const mayDecide = useHasScope()("operate");
  const s = shared.find((t) => t.name === name);
  if (!s || off.has(name)) return null;
  if (s.example) {
    // the product's example: turning it on would hand it to every developer's
    // agent — the plane refuses it, and the page does not offer it (QA-005)
    return (
      <span data-testid={`team-example-${name}`} style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
        example · share your own to turn one on for the team
      </span>
    );
  }
  const danger = s.latest.check?.summary.danger ?? 0;
  const newer = s.live && s.live.version !== s.latest.version;
  if (!mayDecide) {
    return (
      <span data-testid={`team-state-${name}`} style={{ fontFamily: SANS, fontSize: 13, color: s.live ? C.green : C.dim }}>
        {s.live ? "on for the team" : "not on"}
      </span>
    );
  }
  if (s.live && !newer) {
    return (
      <span data-testid={`team-is-on-${name}`} style={{ fontFamily: SANS, fontSize: 13, color: C.green }}>
        on for the team ·{" "}
        <button onClick={() => team.mutate({ name, on: false })} disabled={team.isPending} style={link}>
          {team.isPending ? "taking off…" : "take off the team"}</button>
        {unsigned && <span style={{ color: C.amber }}> · {unsigned}</span>}
        {team.error && <span style={{ color: C.red }}> · {(team.error as Error).message}</span>}
      </span>
    );
  }
  // rejecting it turns it off for the team: no agent may use it, and it no
  // longer waits for a decision
  const reject = (
    <button data-testid={`team-reject-${name}`} onClick={() => set.mutate({ name, off: true })}
      disabled={set.isPending} style={btn({ color: danger ? C.red : C.mut, borderColor: danger ? C.red : C.line,
                                            fontSize: 12, padding: "3px 10px" })}>
      reject
    </button>
  );
  if (danger && !sure) {
    // a skill the check found dangerous is not one click from every machine
    return (
      <span className="flex items-center gap-2">
        {reject}
        <button data-testid={`team-on-${name}`} onClick={() => setSure(true)}
          style={btn({ color: C.mut, fontSize: 12, padding: "3px 10px" })}>turn on anyway…</button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2 flex-wrap">
      {danger > 0 && (
        <span data-testid={`team-confirm-${name}`} style={{ fontFamily: SANS, fontSize: 12, color: C.red }}>
          {danger} dangerous in its files — every developer's agent gets them
        </span>
      )}
      {!danger && !s.live && reject}
      <button data-testid={danger ? `team-on-confirm-${name}` : `team-on-${name}`}
        onClick={() => team.mutate({ name, on: true }, { onSuccess: () => setSure(false) })}
        disabled={team.isPending} style={btn({ color: danger ? C.red : C.green, borderColor: danger ? C.red : C.green,
                                                fontSize: 12, padding: "3px 10px" })}>
        {danger ? "turn it on for the team" : newer ? "turn the new version on for the team" : "turn on for the team"}
      </button>
      {danger > 0 && <button onClick={() => setSure(false)} style={link}>cancel</button>}
    </span>
  );
}

export function CheckLine({ s }: { s: TeamSkill }) {
  const c = s.latest.check;
  if (!c) {
    return <span style={{ color: C.dim }}>not read on this plane (its axor-wrap has no skill check)</span>;
  }
  const { danger, warn } = c.summary;
  if (!danger && !warn) return <span style={{ color: C.green }}>nothing risky in its files</span>;
  return (
    <span style={{ color: danger ? C.red : C.amber }}>
      {danger ? `${danger} dangerous` : ""}{danger && warn ? " · " : ""}{warn ? `${warn} to look at` : ""}
      {" — "}{c.findings.filter((f) => f.severity !== "info").slice(0, 2).map((f) => f.what).join("; ")}
    </span>
  );
}

const link: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel,
};

/** The switch on one skill. */
export function SkillSwitch({ name }: { name: string }) {
  const { off, attempts, set, shared } = useSkillsOff();
  const mayDecide = useHasScope()("operate");
  const isOff = off.has(name);
  // on for the team, the way out is "take off the team" beside it
  if (!isOff && shared.some((t) => t.name === name && t.live)) return null;
  if (!isOff && !mayDecide) return null;
  if (!isOff) {
    return (
      <button data-testid={`skill-off-${name}`} onClick={() => set.mutate({ name, off: true })}
        disabled={set.isPending} style={btn({ color: C.mut, fontSize: 12, padding: "3px 10px" })}>
        turn off for the team
      </button>
    );
  }
  return (
    <span data-testid={`skill-is-off-${name}`} style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
      turned off for the team{attempts[name] ? ` · ${attempts[name]} refused` : ""}
      {mayDecide && <>{" "}·{" "}<button onClick={() => set.mutate({ name, off: false })} disabled={set.isPending} style={link}>
        {set.isPending ? "turning on…" : "turn back on"}</button></>}
    </span>
  );
}
