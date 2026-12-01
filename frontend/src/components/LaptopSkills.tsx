// The skills in the repositories on your laptop, as its `axor-wrap daemon`
// reports them, each one a button away from being read, tried or shared: the
// page queues the job (`skill_check`, `skill_try`, `skill_share`) and shows
// what the laptop answered. The same commands by hand stay folded away.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type MachineJob, type SkillJobKind, type SkillJobSpec, type SkillReport } from "../api";
import { isGuestToken, useApp } from "../store";
import { useHasScope } from "../team";
import { C, MONO, btn } from "../theme";
import { useOneAtATime } from "../oneAtATime";
import { ByHand, MachineCommand } from "./MachineCommand";
import { MachinePicker, useMachinePick } from "./MachinePicker";
import RoleNote from "./RoleNote";

const ACTIVE = new Set(["queued", "running"]);
const KINDS: { kind: SkillJobKind; label: string }[] = [
  { kind: "skill_check", label: "Check" },
  { kind: "skill_try", label: "Try it" },
  { kind: "skill_share", label: "Share with the team" },
];
const DONE_WORDS: Record<SkillJobKind, string> = {
  skill_check: "checked",
  skill_try: "tried — the run is under dry runs below",
  skill_share: "shared — turn it on for the team above",
};

const small: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, color: C.dim, lineHeight: 1.6 };

export default function LaptopSkills() {
  const qc = useQueryClient();
  const pick = useMachinePick("skill_check", "required");
  const { machine, repo } = pick;
  const mayRun = useHasScope()("operate");
  const [agent, setAgent] = useState<"claude-code" | "codex">("claude-code");
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const jobs = useQuery({
    queryKey: ["machine-jobs"], queryFn: api.machineJobs, enabled: !guest,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });
  const queue = useMutation({
    mutationFn: ({ kind, skill }: { kind: SkillJobKind; skill: string }) => {
      const spec: SkillJobSpec = { repo: repo!.path, skill, ...(kind === "skill_try" ? { agent } : {}) };
      return api.queueSkillJob(machine!.machine_id, kind, spec);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  const queueOnce = useOneAtATime(queue);
  const mine = (jobs.data?.jobs ?? []).filter((j) => KINDS.some((k) => k.kind === j.kind));
  // a share that finished is in the team's list; a try that finished is a dry run
  const finished = mine.filter((j) => j.state === "done").map((j) => j.job_id).join(",");
  useEffect(() => {
    if (!finished) return;
    void qc.invalidateQueries({ queryKey: ["coding-skills"] });
    void qc.invalidateQueries({ queryKey: ["nodes"] });
  }, [finished, qc]);

  return (
    <section data-testid="laptop-skills" className="mb-8">
      <div style={{ fontFamily: MONO, fontSize: 10.5, color: C.dim, letterSpacing: "0.1em", marginBottom: 8 }}>
        ON YOUR LAPTOP
      </div>
      <div style={{ fontSize: 13.5, color: C.mut, lineHeight: 1.5, marginBottom: 10 }}>
        The skills in your repositories. Check reads one; Try it runs an agent with it once, on a
        throwaway copy; Share puts it here for the team to turn on.
      </div>
      {!mayRun ? <RoleNote need="operate" what="run a skill on a laptop" testid="laptop-skills-viewer" /> : (
        <>
          <MachinePicker pick={pick} testid="laptop-skills" />
          {machine && repo && (
            <>
              <div className="flex gap-2 flex-wrap items-center" style={{ ...small, margin: "10px 0 6px" }}>
                try it with
                {(["claude-code", "codex"] as const).map((a) => (
                  <button key={a} onClick={() => setAgent(a)} aria-pressed={agent === a}
                    data-testid={`laptop-skills-agent-${a}`}
                    style={btn({ fontSize: 10.5, padding: "2px 10px", color: agent === a ? C.text : C.dim,
                                 borderColor: agent === a ? C.steel : C.line })}>
                    {a === "codex" ? "Codex" : "Claude Code"}
                  </button>
                ))}
              </div>
              {repo.skills.length === 0 ? (
                <div data-testid="laptop-skills-none" style={small}>no skills in {repo.label || repo.path}</div>
              ) : (
                <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 8 }}>
                  {repo.skills.map((skill, i) => {
                    const here = mine.filter((j) => (j.spec as unknown as SkillJobSpec).repo === repo.path
                      && (j.spec as unknown as SkillJobSpec).skill === skill);
                    return (
                      <div key={skill} data-testid={`laptop-skill-${skill}`} className="px-3 py-2"
                        style={{ borderTop: i ? `1px solid ${C.line}` : "none" }}>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span style={{ fontFamily: MONO, fontSize: 12.5, color: C.text, flex: "1 1 120px",
                                         overflowWrap: "anywhere" }}>{skill}</span>
                          {KINDS.map(({ kind, label }) => {
                            const runs = !!machine.jobs?.includes(kind);
                            return (
                              <button key={kind} data-testid={`laptop-skill-${kind}-${skill}`}
                                disabled={!runs || queue.isPending} onClick={() => queueOnce({ kind, skill })}
                                title={runs ? undefined : "update axor-wrap on the laptop"}
                                style={btn({ fontSize: 10.5, padding: "3px 10px", opacity: runs ? 1 : 0.5,
                                             color: kind === "skill_share" ? C.steel : C.text })}>
                                {label}
                              </button>
                            );
                          })}
                        </div>
                        {KINDS.map(({ kind }) => {
                          const last = here.find((j) => j.kind === kind);   // newest first
                          return last ? <JobLine key={kind} job={last} /> : null;
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
              {queue.isError && (
                <div style={{ ...small, color: C.red, marginTop: 6 }}>{(queue.error as Error).message}</div>
              )}
            </>
          )}
        </>
      )}
      <ByHand testId="laptop-skills-by-hand">
        <div style={{ ...small, marginBottom: 6 }}>in the repository, on a laptop without the background service:</div>
        <MachineCommand testId="laptop-skills-cmd" cmd={[
          "axor-wrap skill check ./.claude/skills/my-skill",
          `axor-wrap skill try ./.claude/skills/my-skill${agent === "codex" ? " --agent codex" : ""}`,
          "axor-wrap skill share ./.claude/skills/my-skill",
        ].join("\n")} />
      </ByHand>
    </section>
  );
}

/** What a skill check found, in one line and its findings. */
function checkWords(r: SkillReport | undefined): { line: string; bad: boolean; lines: string[] } | null {
  if (!r?.summary) return null;
  const { danger, warn } = r.summary;
  const lines = (r.findings ?? []).filter((f) => f.severity !== "info").map((f) => `${f.what} — ${f.where}`);
  if (!danger && !warn) return { line: "nothing risky in its files", bad: false, lines };
  return { line: [danger ? `${danger} dangerous` : "", warn ? `${warn} to look at` : ""].filter(Boolean).join(" · "),
           bad: true, lines };
}

/** One job of a skill: waiting, running, or what the laptop answered. */
function JobLine({ job }: { job: MachineJob }) {
  const kind = job.kind as SkillJobKind;
  const r = job.progress.result;
  const found = checkWords(kind === "skill_check" ? (r as SkillReport | undefined) : r?.check);
  const words = !r ? DONE_WORDS[kind]
    : kind === "skill_check" ? found?.line ?? DONE_WORDS[kind]
    : kind === "skill_share" ? `shared as ${r.name ?? "it"}${r.version != null ? ` v${r.version}` : ""}${
        r.live_version != null && r.live_version === r.version ? " — on for the team" : " — turn it on for the team above"}`
    : DONE_WORDS[kind];
  const color = job.state === "done" ? (found?.bad ? C.amber : C.green)
    : ACTIVE.has(job.state) ? C.steel : job.state === "cancelled" ? C.dim : C.red;
  const what = { skill_check: "check", skill_try: "try", skill_share: "share" }[kind];
  const more = job.state !== "done" ? []
    : [...(kind === "skill_try" && r?.answer ? [`the agent said: ${r.answer.slice(0, 300)}`] : []),
       ...(kind !== "skill_check" && found ? [`its files: ${found.line}`] : []),
       ...(found?.lines ?? [])];
  return (
    <div data-testid={`laptop-skill-job-${job.job_id}`} style={{ ...small, color: C.mut, marginTop: 4,
      overflowWrap: "anywhere" }}>
      <span style={{ color }}>{what}: </span>
      {job.state === "queued" ? "waiting for the laptop to take it"
        : job.state === "running" ? "running…"
        : job.state === "done" ? words
        : job.state === "cancelled" ? "cancelled"
        : job.state === "lost" ? "the laptop stopped answering"
        : `failed${job.error ? ` — ${job.error}` : ""}`}
      {more.length > 0 && (
        <ul style={{ margin: "2px 0 0", paddingLeft: 16 }}>
          {more.slice(0, 8).map((d, i) => <li key={i}>{d}</li>)}
        </ul>
      )}
    </div>
  );
}
