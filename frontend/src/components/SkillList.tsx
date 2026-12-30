// Skills, where an agent finds them: first the laptop's own — each account's
// skills folder (~/.claude/skills, a second account's, Codex's), which every
// repository's sessions get — then the picked repository's .claude/skills,
// then the team's that are on neither. Each skill says where it is — on for
// the team or shared and waiting, turned off for the team — with the buttons
// that apply to it; turning one off goes by its name, wherever it is. Check
// and Try it are jobs the laptop runs (skill_check, skill_try); Turn on for the
// team from the laptop is two steps the page takes in one: the laptop shares
// it (skill_share), then the page turns that upload on — unless its check
// found something dangerous, which is asked first.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type MachineJob, type SkillJobKind, type SkillJobSpec, type SkillReport, type TeamSkill } from "../api";
import { useHasScope } from "../team";
import { C, MONO, btn, SANS } from "../theme";
import { localTime } from "../time";
import { useOneAtATime } from "../oneAtATime";
import { AGENT_LABEL, type CodingAgent } from "../agentModels";
import { CheckLine, SKILL_NAME, skillsSummary, useSkillsOff } from "./SkillsOff";
import { DryRun } from "./DryRun";
import { MachineLine, useMachinePick } from "./MachinePicker";
import SetupOnLaptop from "./SetupOnLaptop";
import RoleNote from "./RoleNote";
import Busy from "./Busy";
import { machineWords } from "../refusal";

const ACTIVE = new Set(["queued", "running"]);
const KINDS: SkillJobKind[] = ["skill_check", "skill_try", "skill_share"];

const small: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 };
const link: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 12, color: C.steel,
};
const heading: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 4 };
const panel: React.CSSProperties = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 };
const action = (color: string = C.text): React.CSSProperties =>
  btn({ fontSize: 13, padding: "4px 10px", color, borderColor: color === C.text ? C.line : color });

// laptop: in the picked repository; homes: the accounts whose own skills folder has it
interface Row { name: string; laptop: boolean; homes: string[]; team?: TeamSkill; off?: { ts: string; by: string } }

const newer = (t?: TeamSkill) => !!t?.live && t.live.version !== t.latest.version;
// waiting for someone's decision: shared and never turned on, or a newer upload
const waiting = (r: Row) => !!r.team && !r.team.example && !r.off && (!r.team.live || newer(r.team));

export default function SkillList() {
  const qc = useQueryClient();
  const pick = useMachinePick("skill_check", "required");
  const { machine, repo, mine, guest } = pick;
  const { list: offList, attempts, shared, loaded, set, team, error, unsigned } = useSkillsOff();
  const may = useHasScope()("operate");
  const agents = (Object.keys(AGENT_LABEL) as CodingAgent[])
    .filter((a) => !machine?.agents.length || machine.agents.includes(a));
  const [picked, setPicked] = useState<CodingAgent>("claude-code");
  const agent = agents.includes(picked) ? picked : agents[0] ?? "claude-code";
  // a skill whose check found something dangerous, asked before it goes on
  const [confirm, setConfirm] = useState<string | null>(null);
  // the share jobs to turn on for the team once the laptop has shared them
  const [thenOn, setThenOn] = useState<string[]>([]);

  const jobs = useQuery({
    queryKey: ["machine-jobs"], queryFn: api.machineJobs, enabled: !guest,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });
  const queue = useMutation({
    mutationFn: ({ kind, skill }: { kind: SkillJobKind; skill: string; on?: boolean }) => {
      const spec: SkillJobSpec = { repo: repo!.path, skill, ...(kind === "skill_try" ? { agent } : {}) };
      return api.queueSkillJob(machine!.machine_id, kind, spec);
    },
    onSuccess: (job, { on }) => {
      if (on) setThenOn((ids) => [...ids, job.job_id]);
      void qc.invalidateQueries({ queryKey: ["machine-jobs"] });
    },
  });
  const queueOnce = useOneAtATime(queue);
  const mineJobs = (jobs.data?.jobs ?? []).filter((j) => (KINDS as string[]).includes(j.kind));
  const finished = mineJobs.filter((j) => j.state === "done").map((j) => j.job_id).join(",");
  useEffect(() => {
    // a share that finished is in the team's list; a try that finished is a dry run
    if (!finished) return;
    void qc.invalidateQueries({ queryKey: ["coding-skills"] });
    void qc.invalidateQueries({ queryKey: ["nodes"] });
  }, [finished, qc]);
  useEffect(() => {
    // shared: on for the team now — or asked first, when its check found danger
    const ended = mineJobs.filter((j) => thenOn.includes(j.job_id) && !ACTIVE.has(j.state));
    if (!ended.length) return;
    setThenOn((ids) => ids.filter((id) => !ended.some((j) => j.job_id === id)));
    for (const j of ended) {
      if (j.state !== "done") continue;
      const r = j.progress.result;
      const name = r?.name ?? (j.spec as unknown as SkillJobSpec).skill;
      if (r?.check?.summary?.danger) setConfirm(name);
      else team.mutate({ name, on: true });
    }
  }, [mineJobs, thenOn, team]);

  const rows = new Map<string, Row>();
  const row = (name: string) => rows.get(name) ?? rows.set(name, { name, laptop: false, homes: [] }).get(name)!;
  // the machine's accounts, each by the name its owner gave it, and the skills in its own folder
  const homes = (machine?.accounts ?? []).map((a) => ({
    id: a.id, skills: a.skills ?? [],
    label: `${AGENT_LABEL[a.agent as CodingAgent] ?? a.agent} · ${machine?.account_settings?.accounts?.[a.id]?.name || a.name}`,
  }));
  for (const h of homes) for (const s of h.skills) row(s).homes.push(h.label);
  if (machine && repo) for (const s of repo.skills) row(s).laptop = true;
  for (const t of shared) row(t.name).team = t;
  for (const o of offList) row(o.skill).off = o;
  const order = (list: Row[]) => list.sort((a, b) =>
    Number(waiting(b)) - Number(waiting(a)) || a.name.localeCompare(b.name));
  const all = [...rows.values()];
  // each skill once: under the first account that has it, else in the repository, else the team's
  const ofHome = (label: string) => order(all.filter((r) => r.homes[0] === label));
  const inRepo = order(all.filter((r) => !r.homes.length && r.laptop));
  const teams = order(all.filter((r) => !r.homes.length && !r.laptop));
  const where = repo ? repo.label || repo.path.split("/").pop() || repo.path : "";

  const turnOn = (r: Row) => {
    if (r.laptop && machine?.jobs?.includes("skill_share")) {
      setConfirm(null);
      queueOnce({ kind: "skill_share", skill: r.name, on: true });
    } else if ((r.team?.latest.check?.summary.danger ?? 0) > 0 && confirm !== r.name) {
      setConfirm(r.name);
    } else {
      team.mutate({ name: r.name, on: true }, { onSuccess: () => setConfirm(null) });
    }
  };

  const rowOf = (r: Row, i: number) => (
    <SkillRow key={r.name} r={r} first={i === 0} where={where} may={may}
      attempts={attempts[r.name] ?? 0} runs={(kind) => !!machine?.jobs?.includes(kind)}
      jobs={mineJobs.filter((j) => (j.spec as unknown as SkillJobSpec).repo === repo?.path
        && (j.spec as unknown as SkillJobSpec).skill === r.name)}
      busy={queue.isPending || set.isPending || team.isPending}
      confirm={confirm === r.name} sharing={mineJobs.some((j) => thenOn.includes(j.job_id)
        && (j.spec as unknown as SkillJobSpec).skill === r.name)}
      onJob={(kind) => queueOnce({ kind, skill: r.name })}
      onOn={() => turnOn(r)}
      onSure={() => team.mutate({ name: r.name, on: true }, { onSuccess: () => setConfirm(null) })}
      onCancel={() => setConfirm(null)}
      onOff={(off) => set.mutate({ name: r.name, off })} />
  );
  const field: React.CSSProperties = { background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 10, color: C.text,
    fontFamily: MONO, fontSize: 13, padding: "5px 8px", maxWidth: "100%", minWidth: 0 };
  const repos = pick.repos;
  const host = machine ? machine.host || "this laptop" : "";

  return (
    <section data-testid="skill-list" className="mb-8">
      {loaded && !pick.loading && (
        <div data-testid="skills-summary" className="mb-4" style={{ fontSize: 14, color: C.text, fontWeight: 600 }}>
          {skillsSummary(shared, machine, repo)}
        </div>
      )}
      {!may && <div className="mb-3"><RoleNote need="operate" testid="skills-viewer"
        what="turn a skill on or off for the team, or run one on a laptop" /></div>}
      {may && pick.loading && (
        <div className="mb-3 flex items-center gap-2" data-testid="skills-machines-loading"
          style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
          <Busy on /> looking for your laptops…
        </div>
      )}
      {may && !pick.loading && (guest || mine.length === 0
        ? <div className="mb-4"><SetupOnLaptop for="coding" testId="setup-on-laptop-coding" /></div>
        : <div className="mb-3"><MachineLine pick={pick} testid="skills" what="skills" noRepo /></div>)}

      {machine && homes.length > 0 && (
        <div data-testid="skills-home" className="mb-5">
          <div style={heading}>ON {host.toUpperCase()} · IN EVERY REPOSITORY</div>
          <div style={{ ...small, fontSize: 13, color: C.mut, marginBottom: 8 }}>
            each account&apos;s own skills folder — its agent gets them wherever it works
          </div>
          <div style={panel}>
            {homes.map((h, k) => {
              const list = ofHome(h.label);
              return (
                <div key={h.id} data-testid={`skills-account-${h.id}`} style={{ borderTop: k ? `1px solid ${C.line}` : "none" }}>
                  <div className="px-3 pt-2 flex items-baseline gap-2 flex-wrap" style={{ fontSize: 14, color: C.text, fontWeight: 600 }}>
                    {h.label}
                    {h.skills.length === 0 && <span style={{ ...small, fontWeight: 400 }}>no skills of its own</span>}
                  </div>
                  {list.map(rowOf)}
                  {list.length === 0 && h.skills.length > 0 && (
                    <div className="px-3 pb-2" style={small}>{h.skills.join(", ")} — listed above</div>
                  )}
                  {h.skills.length === 0 && <div className="pb-2" />}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {machine && (
        <div data-testid="skills-project" className="mb-5">
          <div className="flex items-center gap-2 flex-wrap" style={{ ...heading, marginBottom: 8 }}>
            IN A REPOSITORY
            {repos.length > 1 ? (
              <select data-testid="skills-repo" aria-label="repository" value={repo?.path ?? ""} style={{ ...field, letterSpacing: 0 }}
                onChange={(e) => pick.pickRepo(e.target.value)}>
                {repos.map((r) => <option key={r.path} value={r.path}>{r.label || r.path}</option>)}
              </select>
            ) : repo && <span style={{ color: C.mut, letterSpacing: 0 }}>{where}</span>}
            {repo && agents.length > 1 && <span className="flex items-center gap-2" style={{ letterSpacing: 0 }}>
              · try with
              <select data-testid="skills-agent" aria-label="agent" value={agent}
                onChange={(e) => setPicked(e.target.value as CodingAgent)} style={field}>
                {agents.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
              </select>
            </span>}
          </div>
          {!repo && (
            <div data-testid="skills-no-repo" style={small}>{host} has reported no repository yet</div>
          )}
          {repo && repo.skills.length === 0 && (
            <div data-testid="skills-none-here" style={{ ...small, fontSize: 13, color: C.mut }}>
              no skills in {where} yet
            </div>
          )}
          {inRepo.length > 0 && <div style={panel}>{inRepo.map(rowOf)}</div>}
        </div>
      )}

      {teams.length > 0 && (
        <div data-testid="skills-team">
          {machine && <div style={heading}>THE TEAM&apos;S</div>}
          <div style={panel}>{teams.map(rowOf)}</div>
        </div>
      )}
      {(queue.error || error) && (
        <div data-testid="skills-error" style={{ ...small, color: C.red, marginTop: 6 }}>
          {((queue.error ?? error) as Error).message}
        </div>
      )}
      {unsigned && !error && (
        <div data-testid="skills-unsigned" style={{ ...small, color: C.amber, marginTop: 6 }}>{unsigned}</div>
      )}
      {may && <OffByName />}
    </section>
  );
}

function SkillRow({ r, first, where, may, attempts, runs, jobs, busy, confirm, sharing,
                    onJob, onOn, onSure, onCancel, onOff }: {
  r: Row; first: boolean; where: string; may: boolean; attempts: number;
  runs: (kind: SkillJobKind) => boolean; jobs: MachineJob[]; busy: boolean; confirm: boolean; sharing: boolean;
  onJob: (kind: SkillJobKind) => void; onOn: () => void; onSure: () => void; onCancel: () => void;
  onOff: (off: boolean) => void;
}) {
  const [md, setMd] = useState(false);
  const t = r.team;
  const live = !!t?.live;
  const danger = t?.latest.check?.summary.danger ?? 0;
  const states: { text: string; color: string }[] = [
    // listed under its first account: the others that have it too
    ...r.homes.slice(1).map((h) => ({ text: `also in ${h}`, color: C.mut })),
    ...(r.laptop ? [{ text: `on your laptop (${where})`, color: C.mut }] : []),
    ...(t?.example ? [{ text: "example · share your own to turn one on", color: C.amber }]
      : t && !r.off ? [live ? { text: `on for the team${newer(t) ? " · a newer upload waits" : ""}`, color: C.green }
                            : { text: "shared, not on", color: C.amber }] : []),
    ...(r.off ? [{ text: `turned off for the team${attempts ? ` · ${attempts} refused` : ""}`, color: C.amber }] : []),
  ];
  const decide = may && !r.off && !t?.example;
  const fromLaptop = r.laptop && runs("skill_share");
  return (
    <div data-testid={`skill-row-${r.name}`} className="px-3 py-3" style={{ borderTop: first ? "none" : `1px solid ${C.line}` }}>
      <div className="flex items-baseline gap-2 flex-wrap">
        <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>{r.name}</span>
        <span data-testid={`skill-where-${r.name}`} style={{ ...small, fontSize: 13 }}>
          {states.map((s, i) => <span key={s.text}>{i ? " · " : ""}<span style={{ color: s.color }}>{s.text}</span></span>)}
        </span>
      </div>
      {t && (
        <div style={{ ...small, marginTop: 2, overflowWrap: "anywhere" }}>
          {t.description && <span style={{ color: C.mut }}>{t.description} · </span>}
          {t.live ? `on since ${localTime(t.live.ts)}${t.live.by ? ` by ${t.live.by}` : ""}`
            : `shared ${localTime(t.latest.ts)}${t.latest.by ? ` by ${t.latest.by}` : ""}`}
          {" · "}<CheckLine s={t} />{" · "}
          <button onClick={() => setMd(!md)} style={link}>{md ? "hide SKILL.md" : "read SKILL.md"}</button>
        </div>
      )}
      {md && t && (
        <pre data-testid={`skill-md-${r.name}`} style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 10,
          padding: "10px 12px", margin: "8px 0 0", fontFamily: MONO, fontSize: 13, color: C.text,
          whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.55 }}>{t.skill_md}</pre>
      )}
      {may && (
        <div className="flex gap-2 flex-wrap" style={{ marginTop: 8 }}>
          {r.laptop && runs("skill_check") && (
            <button data-testid={`skill-check-${r.name}`} disabled={busy} onClick={() => onJob("skill_check")}
              style={action()}>Check</button>
          )}
          {r.laptop && runs("skill_try") && (
            <button data-testid={`skill-try-${r.name}`} disabled={busy} onClick={() => onJob("skill_try")}
              style={action()}>Try it</button>
          )}
          {decide && !live && (fromLaptop || t) && (
            <button data-testid={`skill-on-${r.name}`} disabled={busy || sharing} onClick={onOn}
              style={action(danger && !fromLaptop ? C.red : C.green)}>
              {sharing ? "sharing…" : "Turn on for the team"}
            </button>
          )}
          {decide && live && (newer(t) || fromLaptop) && (
            <button data-testid={`skill-update-${r.name}`} disabled={busy || sharing} onClick={onOn}
              style={action(C.steel)}>{sharing ? "sharing…" : "Update"}</button>
          )}
          {may && !r.off && (
            <button data-testid={`skill-off-${r.name}`} disabled={busy} onClick={() => onOff(true)}
              style={action(C.mut)}>Turn off for the team</button>
          )}
          {may && r.off && (
            <button data-testid={`skill-back-on-${r.name}`} disabled={busy} onClick={() => onOff(false)}
              style={action()}>Turn back on</button>
          )}
        </div>
      )}
      {confirm && (
        <div data-testid={`skill-confirm-${r.name}`} className="flex items-center gap-2 flex-wrap"
          style={{ ...small, color: C.red, marginTop: 6 }}>
          {danger || "something"} dangerous in its files — every developer's agent gets them
          <button data-testid={`skill-on-anyway-${r.name}`} disabled={busy} onClick={onSure}
            style={action(C.red)}>Turn it on anyway</button>
          <button onClick={onCancel} style={link}>cancel</button>
        </div>
      )}
      {KINDS.map((kind) => {
        const last = jobs.find((j) => j.kind === kind);   // newest first
        return last ? <JobLine key={kind} job={last} /> : null;
      })}
    </div>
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
  const [calls, setCalls] = useState(false);
  const kind = job.kind as SkillJobKind;
  const r = job.progress.result;
  const found = checkWords(kind === "skill_check" ? (r as SkillReport | undefined) : r?.check);
  const words = kind === "skill_check" ? found?.line ?? "checked"
    : kind === "skill_share" ? "shared with the team"
    : r?.answer ? `the agent said: ${r.answer.slice(0, 300)}` : "tried";
  const color = job.state === "done" ? (found?.bad ? C.amber : C.green)
    : ACTIVE.has(job.state) ? C.steel : job.state === "cancelled" ? C.dim : C.red;
  const what = { skill_check: "check", skill_try: "try", skill_share: "share" }[kind];
  const more = job.state !== "done" ? []
    : [...(kind !== "skill_check" && found ? [`its files: ${found.line}`] : []), ...(found?.lines ?? [])];
  return (
    <div data-testid={`skill-job-${job.job_id}`} style={{ ...small, color: C.mut, marginTop: 6, overflowWrap: "anywhere" }}>
      <span style={{ color }}>{what}: </span>
      {job.state === "queued" ? "waiting for the laptop to take it"
        : job.state === "running" ? "running…"
        : job.state === "done" ? words
        : job.state === "cancelled" ? "cancelled"
        : job.state === "lost" ? "the laptop stopped answering"
        : `failed${job.error ? ` — ${machineWords(job.error)}` : ""}`}
      {job.state === "done" && kind === "skill_try" && r?.node_id && (
        <>{" · "}<button data-testid={`skill-job-calls-${job.job_id}`} onClick={() => setCalls(!calls)} style={link}>
          {calls ? "hide its calls" : "see each call"}</button></>
      )}
      {more.length > 0 && (
        <ul style={{ margin: "2px 0 0", paddingLeft: 16 }}>
          {more.slice(0, 8).map((d, i) => <li key={i}>{d}</li>)}
        </ul>
      )}
      {calls && r?.node_id && <div style={{ marginLeft: -40 }}><DryRun nodeId={r.node_id} /></div>}
    </div>
  );
}

/** A skill that is in no list here — a developer's own, found in an incident —
 * turned off for the team by its name. */
function OffByName() {
  const { set } = useSkillsOff();
  const [name, setName] = useState("");
  const n = name.trim();
  const bad = !!n && !SKILL_NAME.test(n);
  const add = () => {
    if (n && !bad) set.mutate({ name: n, off: true }, { onSuccess: () => setName("") });
  };
  return (
    <div data-testid="skills-off-by-name" className="flex gap-2 items-center flex-wrap" style={{ marginTop: 10 }}>
      <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder="turn off by name ⏎" aria-label="skill to turn off"
        style={{ width: 250, maxWidth: "100%", background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4,
                 color: C.text, fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none" }} />
      {n && (
        <button onClick={add} disabled={bad || set.isPending}
          style={btn({ color: bad ? C.dim : C.text, fontSize: 13, padding: "5px 10px" })}>turn off</button>
      )}
      {bad ? <span style={{ ...small, color: C.red }}>a skill name is a plain id (letters, digits, - _ . :), at most 64</span>
        : set.error && <span style={{ ...small, color: C.red }}>{(set.error as Error).message}</span>}
    </div>
  );
}
