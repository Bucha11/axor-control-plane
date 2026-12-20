// Skill evals — which of your coding agent's skills help, and what they cost.
//
// The eval itself runs on the developer's machine (axor-eval: the same tasks
// with no skill, all, each alone and all but one; solved = the task's tests
// passed), and `--plane` posts its report here. This page reads that report as
// written: per skill, what it does alone and on top of the others, whether the
// agent opened it at all, and its token cost; per arm, solved and spend.
import { useEffect, useState } from "react";
import ReadFailed from "../components/ReadFailed";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { api, ApiError, SkillEval, SkillEvalArm, SkillEvalCompare, SkillEvalSkill, SkillEvalTask } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { C, MONO, btn, SANS } from "../theme";
import { SkillSwitch, TeamSwitch } from "../components/SkillsOff";
import { HowItWorks } from "../components/MachineCommand";
import { useWorkStarted } from "../workStarted";
import { localTime } from "../time";
import { useOneAtATime } from "../oneAtATime";
import { useScopes } from "../team";
import RoleNote from "../components/RoleNote";
import { MachineLine, useMachinePick } from "../components/MachinePicker";
import SetupOnLaptop from "../components/SetupOnLaptop";
import { AGENT_LABEL, EVAL_AGENTS, MODEL, MODELS, OTHER_MODEL, type CodingAgent } from "../agentModels";
import { swipeBack } from "../swipeBack";

const label: React.CSSProperties = {
  fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 8,
};

export function verdictColor(v: string): string {
  if (v === "helps" || v.startsWith("same results")) return C.green;
  if (v === "hurts") return C.red;
  if (v.startsWith("costs tokens") || v.startsWith("never opened")) return C.amber;
  return C.mut;
}

const n = (x: number | null | undefined) => (x == null ? "—" : Math.round(x).toLocaleString("en-US"));
const usd = (x: number | null | undefined) => (x == null ? "—" : `$${x.toFixed(3)}`);
const signed = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x).toLocaleString("en-US")}`;
const pct = (x: number | null | undefined) => (x == null ? "" : ` (${x > 0 ? "+" : ""}${Math.round(x * 100)}%)`);

/** "+100% solved (p 0.008)" — the solved-rate difference, with how sure.
 *  No difference reads as one, with what both solved: "0% solved" read as
 *  nothing solved when both ways solved 1/1 (QA-506). */
function solvedText(c: SkillEvalCompare | null, arms?: SkillEvalArm[]): string {
  if (!c) return "—";
  const a = arms?.find((x) => x.arm === c.arm);
  const b = arms?.find((x) => x.arm === c.base);
  if (Math.round(c.lift * 100) === 0 && a && b) {
    return a.solved === b.solved && a.trials === b.trials
      ? `no difference (both solved ${a.solved}/${a.trials})`
      : `no difference (${a.solved}/${a.trials} vs ${b.solved}/${b.trials})`;
  }
  const lift = `${c.lift > 0 ? "+" : ""}${Math.round(c.lift * 100)}%`;
  return `${lift} solved (p ${c.p_value < 0.001 ? "<0.001" : c.p_value.toPrecision(2)})`;
}

function tokensText(c: SkillEvalCompare | null): string {
  if (!c) return "—";
  const ci = c.token_delta_ci ? ` [${signed(c.token_delta_ci[0])}, ${signed(c.token_delta_ci[1])}]` : "";
  return `${signed(c.token_delta)} tokens${pct(c.token_change)}${ci}`;
}

export default function SkillEvals({ evalId }: { evalId?: string }) {
  return (
    <div style={{ maxWidth: 860, margin: "0 auto" }}>
      {evalId ? <EvalView evalId={evalId} /> : <EvalList />}
    </div>
  );
}

// ── the list ─────────────────────────────────────────────────────────────────

function EvalList() {
  const qc = useQueryClient();
  const evals = useQuery({ queryKey: ["skill-evals"], queryFn: api.skillEvals });
  const started = useWorkStarted();
  const example = useMutation({
    mutationFn: api.seedSkillEval,
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["skill-evals"] }); navigate(`skill-evals/${r.eval_id}`); },
  });
  const rows = evals.data?.evals ?? [];
  return (
    <>
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 6px" }}>Skill evals</h1>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.5, marginBottom: 22 }}>
        Which skills help, and what they cost.
        <HowItWorks>
          <li>Your agent runs the same tasks with no skill, with all, with each alone, and with all but one.</li>
          <li>Solved means the task's tests pass — not that the agent says so.</li>
          <li>Per skill: what it does alone, what it adds to the others, whether the agent opened it, tokens.</li>
        </HowItWorks>
      </div>

      {rows.length > 0 && (
        <div data-testid="skill-eval-list" className="mb-8" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
          {rows.map((r, i) => (
            <button key={r.eval_id} onClick={() => navigate(`skill-evals/${r.eval_id}`)}
              data-testid={`skill-eval-${r.eval_id}`}
              className="flex items-center gap-4 px-4 py-3 w-full flex-wrap"
              style={{ background: "none", border: "none", borderTop: i ? `1px solid ${C.line}` : "none",
                       cursor: "pointer", textAlign: "left" }}>
              <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim, width: 120 }}>
                {localTime(r.created_ts)}
              </span>
              <span className="flex flex-col" style={{ flex: 1, gap: 2 }}>
                {r.example && <span style={{ fontFamily: SANS, fontSize: 12, color: C.amber }}>example</span>}
                {r.skills.map((s) => (
                  <span key={s} style={{ fontFamily: SANS, fontSize: 13, color: C.text }}>
                    {s} <span style={{ color: verdictColor(r.verdicts[s] ?? "") }}>· {short(r.verdicts[s] ?? "")}</span>
                  </span>
                ))}
              </span>
              <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
                {r.agent}{r.model ? ` · ${r.model}` : ""} · {r.runs} runs
              </span>
              <ChevronRight size={13} style={{ color: C.dim }} />
            </button>
          ))}
        </div>
      )}

      {/* the page's question first: does a skill help? Sharing one comes after;
          turning one off is on Try a skill */}
      <HowToRun />
      {evals.isError && <div className="mt-4"><ReadFailed what="the skill evals" error={evals.error} retry={() => void evals.refetch()} /></div>}
      {!started && !evals.isError && !rows.some((r) => r.eval_id === "se-example") && (
        <div className="mt-4" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
          {rows.length === 0 ? "none yet — " : ""}
          <button onClick={() => example.mutate()} data-testid="skill-eval-example"
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                     fontSize: 14, color: C.steel }}>
            {example.isPending ? "loading…" : "see an example eval →"}
          </button>
        </div>
      )}
      <div data-testid="evals-to-skills" style={{ marginTop: 28, fontFamily: SANS, fontSize: 13, color: C.mut }}>
        shared with the team, turned off, checked before installing:{" "}
        <button onClick={() => navigate("skills")} style={{ background: "none", border: "none", padding: 0,
          cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>Skills →</button>
      </div>
    </>
  );
}

/** An arm, as a person says it: none → without the skill, all → with it. */
function armWords(arm: string): string {
  if (arm === "none") return "without skills";
  if (arm === "all") return "with the skills";
  if (arm.startsWith("only:")) return `only ${arm.slice(5)}`;
  return arm.startsWith("without:") ? `without ${arm.slice(8)}` : arm;
}

function short(v: string): string {
  return v.split(" — ")[0];
}

function HowToRun() {
  // Run from here: the eval runs on the developer's own laptop (its
  // `axor-wrap daemon`), which takes only jobs its owner
  // queued — a job starts a coding agent and a shell command there.
  const qc = useQueryClient();
  const [skillPicked, setSkill] = useState("");
  const [agentPicked, setAgent] = useState<CodingAgent>("claude-code");
  const [model, setModel] = useState("");
  const [otherModel, setOtherModel] = useState(false);
  const [prompt, setPrompt] = useState("fix the failing test in tests/");
  const [checkPreset, setCheckPreset] = useState(CHECKS[0]);
  const [checkText, setCheckText] = useState("");
  // "times each" as typed: a whole number 1–50, or said not to be (QA-027)
  const [trialsText, setTrialsText] = useState("5");
  const trials = /^\d{1,2}$/.test(trialsText.trim()) && Number(trialsText) >= 1 && Number(trialsText) <= 50
    ? Number(trialsText) : null;
  // your laptops (a guest has none: the plane refuses them the list, QA-042)
  const pick = useMachinePick("skill_eval", "required");
  const { machine, repo } = pick;
  // the skills of the repository picked, as the laptop reported them
  const skills = repo?.skills ?? [];
  const skill = skills.includes(skillPicked) ? skillPicked : skills[0] ?? "";
  const agents = EVAL_AGENTS
    .filter((a) => !machine?.agents.length || machine.agents.includes(a));
  const agent = agents.includes(agentPicked) ? agentPicked : agents[0] ?? "claude-code";
  const listed = !otherModel && MODELS[agent].includes(model);
  const badModel = !!model && !MODEL.test(model);
  const checkCmd = checkPreset === CUSTOM ? checkText : checkPreset;
  const queue = useMutation({
    mutationFn: () => api.queueSkillEval(machine!.machine_id, {
      skills: [`./.claude/skills/${skill}`], agent, trials: trials!,
      tasks: [{ name: "task-1", prompt, check: checkCmd }], repo: repo!.path, ...(model ? { model } : {}) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  const queueOnce = useOneAtATime(queue);
  // a machine's jobs are an operator's: a viewer was told to install and run
  // a worker they could not use (QA-426)
  // (one signed in without it: a visitor not yet signed in has no scopes)
  const scopes = useScopes();
  const mayRun = !scopes || scopes.length === 0 || scopes.includes("operate");
  const ready = !!machine && !!repo && !!skill && trials !== null && !badModel && prompt.trim() && checkCmd.trim();
  const control: React.CSSProperties = {
    flex: 1, minWidth: 0, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
    fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none",
  };
  const row = (labelText: string, children: React.ReactNode, testId?: string) => (
    <label data-testid={testId} className="flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      {/* the label keeps its width and its line at 390 (QA-104) */}
      <span style={{ width: 110, flexShrink: 0, whiteSpace: "nowrap" }}>{labelText}</span>
      {children}
    </label>
  );
  return (
    <section>
      <div style={label}>DOES A SKILL HELP?</div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.5, marginBottom: 10 }}>
        Your agent does a task with the skill and without it, a few times each. You see which way
        solves it more often, and for fewer tokens.
      </div>
      {!mayRun ? (
        <RoleNote need="operate" what="run a skill eval on a machine" testid="eval-viewer" />
      ) : pick.guest || pick.mine.length === 0 ? (
        <div data-testid="eval-no-machine">
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 6 }}>
            no laptop of yours is connected yet
          </div>
          <SetupOnLaptop for="coding" testId="setup-on-laptop-coding" />
        </div>
      ) : (
        <>
          <div className="mb-3"><MachineLine pick={pick} testid="eval" what="runs" always /></div>
          {machine && !repo && (
            <div data-testid="eval-no-repo" className="mb-3" style={{ fontFamily: MONO, fontSize: 12, color: C.dim }}>
              {machine.host || "this laptop"} has reported no repository yet
            </div>
          )}
          {machine && repo && (
            <div className="flex flex-col gap-2 mb-3">
              {row("the skill", skills.length ? (
                <select data-testid="eval-skill" value={skill} onChange={(e) => setSkill(e.target.value)} style={control}>
                  {skills.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              ) : (
                <span data-testid="eval-no-skills" style={{ color: C.dim }}>no skills in {repo.label || repo.path} yet</span>
              ))}
              {row("agent",
                <select data-testid="eval-agent" value={agent} style={control} onChange={(e) => {
                  const a = e.target.value as CodingAgent;
                  setAgent(a);
                  if (!otherModel && !MODELS[a].includes(model)) setModel("");
                }}>
                  {agents.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
                </select>)}
              {row("model", <>
                <select data-testid="eval-model" value={listed ? model : OTHER_MODEL} style={control}
                  onChange={(e) => {
                    if (e.target.value === OTHER_MODEL) setOtherModel(true);
                    else { setModel(e.target.value); setOtherModel(false); }
                  }}>
                  {MODELS[agent].map((m) => <option key={m} value={m}>{m || "the agent's default"}</option>)}
                  <option value={OTHER_MODEL}>other…</option>
                </select>
                {!listed && (
                  <input data-testid="eval-model-other" value={model} placeholder="model name" aria-label="model name"
                    onChange={(e) => setModel(e.target.value.trim())} style={{ ...control, flexBasis: "100%", marginLeft: 118 }} />
                )}
                {badModel && <span style={{ color: C.red, marginLeft: 118 }}>a model is a plain name (letters, digits, . _ : / -)</span>}
              </>)}
              {row("a task",
                <input value={prompt} onChange={(e) => setPrompt(e.target.value)} data-testid="eval-prompt" style={control} />)}
              {row("done when", <>
                <select data-testid="eval-check-preset" value={checkPreset} style={control}
                  onChange={(e) => setCheckPreset(e.target.value)}>
                  {CHECKS.map((c) => <option key={c} value={c}>tests pass: {c}</option>)}
                  <option value={CUSTOM}>custom…</option>
                </select>
                {checkPreset === CUSTOM && (
                  <input data-testid="eval-check" value={checkText} placeholder="a command: exit 0 = done"
                    aria-label="done when" onChange={(e) => setCheckText(e.target.value)}
                    style={{ ...control, flexBasis: "100%", marginLeft: 118 }} />
                )}
              </>)}
              {row("times each", <>
                <input inputMode="numeric" value={trialsText} data-testid="eval-trials"
                  onChange={(ev) => setTrialsText(ev.target.value)}
                  style={{ ...control, flex: "0 0 70px", border: `1px solid ${trials === null ? C.red : C.line}` }} />
                {trials === null
                  ? <span style={{ color: C.red }}>a whole number from 1 to 50</span>
                  : <span style={{ color: C.dim }}>
                      {trials * 2} agent runs on your tokens · 5 each tells a big difference, a small one needs 20+
                    </span>}
              </>, "eval-trials-row")}
            </div>
          )}
          {machine && repo && (
            <div className="flex items-center gap-3 flex-wrap">
              <button data-testid="eval-run" disabled={!ready || queue.isPending} onClick={() => queueOnce()}
                style={btn({ color: C.bg, background: C.green, border: `1px solid ${C.green}`, fontSize: 14,
                             fontWeight: 700, padding: "7px 16px" })}>
                {queue.isPending ? "queueing…" : "Run"}
              </button>
              {queue.isError && (
                <span style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{(queue.error as Error).message}</span>
              )}
            </div>
          )}
        </>
      )}
      <Jobs />
    </section>
  );
}

// "done when": the usual test commands, or one typed
const CHECKS = ["python -m pytest -q", "npm test"];
const CUSTOM = "custom";

const ACTIVE = new Set(["queued", "running"]);

/** The jobs queued from here: how far along, and where the report is. */
function Jobs() {
  const qc = useQueryClient();
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const jobs = useQuery({
    queryKey: ["machine-jobs"], queryFn: api.machineJobs, enabled: !guest,
    refetchInterval: (q) => ((q.state.data?.jobs ?? []).some((j) => ACTIVE.has(j.state)) ? 3000 : false),
  });
  const cancel = useMutation({
    mutationFn: api.cancelMachineJob,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["machine-jobs"] }),
  });
  // a tree queued from Agents → New tree run is followed there
  const list = (jobs.data?.jobs ?? []).filter((j) => j.kind === "skill_eval");
  // a job that finished posted a report: the list above should show it — once
  // per newly finished job, not on every render
  const finished = list.filter((j) => j.state === "done").map((j) => j.job_id).join(",");
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: ["skill-evals"] });
  }, [finished, qc]);
  if (!list.length) return null;
  return (
    <div data-testid="eval-jobs" className="flex flex-col gap-2" style={{ marginTop: 14 }}>
      {list.map((j) => {
        const p = j.progress;
        const color = j.state === "done" ? C.green : j.state === "running" || j.state === "queued" ? C.steel
          : j.state === "cancelled" ? C.dim : C.red;
        return (
          <div key={j.job_id} data-testid={`eval-job-${j.job_id}`} className="flex items-center gap-3 flex-wrap"
            style={{ fontFamily: SANS, fontSize: 13, color: C.mut, border: `1px solid ${C.line}`, borderRadius: 10,
                     padding: "7px 10px" }}>
            <span style={{ color, minWidth: 70 }}>{j.state === "running" && j.cancel_requested ? "stopping" : j.state}</span>
            <span style={{ color: C.text }}>{j.spec.skills.join(", ")}</span>
            {j.state === "queued" && <span>waiting for the machine to take it</span>}
            {j.state === "running" && (
              <span>{p.done ?? 0} / {p.total || "…"} runs · {p.solved ?? 0} solved</span>
            )}
            {j.error && j.state !== "done" && <span style={{ color: C.dim }}>{j.error}</span>}
            <span style={{ flex: 1 }} />
            {ACTIVE.has(j.state) && !j.cancel_requested && (
              <button data-testid={`eval-job-cancel-${j.job_id}`} onClick={() => cancel.mutate(j.job_id)}
                style={btn({ color: C.mut, fontSize: 12, padding: "3px 10px" })}>cancel</button>
            )}
            {j.state === "done" && j.eval_id && (
              <button data-testid={`eval-job-report-${j.job_id}`} onClick={() => navigate(`skill-evals/${j.eval_id}`)}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                         fontSize: 13, color: C.steel }}>the report →</button>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── one eval ─────────────────────────────────────────────────────────────────

function EvalView({ evalId }: { evalId: string }) {
  // "no such eval" is the answer: not asked again (QA-425)
  const ev = useQuery({ queryKey: ["skill-eval", evalId], queryFn: () => api.skillEval(evalId),
                        retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 1 });
  if (ev.isLoading) return <Loader2 size={16} className="animate-spin" style={{ color: C.dim }} />;
  if (!ev.data) {
    return <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>no skill eval {evalId}</div>;
  }
  const e: SkillEval = ev.data;
  const trials = e.overall.arms[0]?.trials ?? 0;
  return (
    <div data-testid="skill-eval" {...swipeBack(() => navigate("skill-evals"))}>
      <button onClick={() => navigate("skill-evals")} style={btn({ color: C.dim, fontSize: 12, padding: "3px 10px", marginBottom: 14 })}>
        ← all skill evals
      </button>
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 4px" }}>
        {e.skills.length} skill{e.skills.length === 1 ? "" : "s"}, {e.per_task.length} task{e.per_task.length === 1 ? "" : "s"}
      </h1>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 18 }}>
        {e.agent}{e.model ? ` · ${e.model}` : ""} · {e.arms.length} ways × {trials} times each · {localTime(e.created_ts)}
        {e.example && <span style={{ color: C.amber }}> · example: a scripted agent, not a real run</span>}
      </div>

      <div style={label}>PER SKILL</div>
      <div className="flex flex-col gap-3 mb-8">
        {e.per_skill.map((s) => <SkillCard key={s.skill} s={s} single={e.skills.length === 1} arms={e.overall.arms} example={!!e.example} />)}
      </div>

      {/* nothing solved, with the skill or without: the "done when" command is
          the question, not the skill */}
      {e.overall.arms.length > 0 && e.overall.arms.every((a) => a.solved === 0) && (
        <div data-testid="eval-nothing-solved" className="mb-6 p-3" style={{ border: `1px solid ${C.amber}`, borderRadius: 12,
          fontFamily: MONO, fontSize: 13, color: C.amber, lineHeight: 1.6 }}>
          Nothing was solved, with the skill or without: the “done when” command never passed — this says
          nothing about the skill yet. Run that command in the repository to see why.
          {(() => {
            const out = String((e.trials ?? []).map((t) => (t as { check_output?: string }).check_output ?? "")
              .find((x) => x) ?? "");
            return out ? <pre style={{ color: C.mut, marginTop: 6, whiteSpace: "pre-wrap", fontSize: 12 }}>{out.slice(-400)}</pre> : null;
          })()}
        </div>
      )}
      <Headline task={e.overall} />

      <div style={label}>WITH THE SKILL AND WITHOUT IT — ALL TASKS</div>
      {e.price === "catalog" && e.pricing && (
        <div data-testid="skill-eval-priced" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 6, overflowWrap: "anywhere" }}>
          cost = its tokens × {e.pricing.model}&apos;s price on {e.pricing.provider}
          {e.pricing.checked ? `, as its pricing page said on ${e.pricing.checked}` : ""} (cache writes priced as input)
        </div>
      )}
      <ArmTable t={e.overall} unknown={e.price === "unknown"} />
      {e.per_task.length > 1 && e.per_task.map((t) => <TaskFold key={t.task} t={t} unknown={e.price === "unknown"} />)}

      <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim, marginTop: 14, lineHeight: 1.7 }}>
        solved = the task's "done when" command passed after the agent finished · tokens = what the
        agent reported using · tokens / solved = all of a way's tokens over the tasks it solved, so a
        cheap way that solves less is not called cheap · p = how likely a difference this size is by
        chance (under 0.05: probably real) · [ ] = the range the true difference likely falls in ·
        opened = the agent called the skill or read a file under it
      </div>
    </div>
  );
}

function SkillCard({ s, single, arms, example = false }: {
  s: SkillEvalSkill; single: boolean; arms: SkillEvalArm[]; example?: boolean;
}) {
  return (
    <div data-testid={`skill-card-${s.skill}`} className="p-4"
      style={{ background: C.panel, border: `1px solid ${C.line}`, borderLeft: `3px solid ${verdictColor(s.verdict)}`, borderRadius: 12 }}>
      <div className="flex items-baseline gap-3 flex-wrap mb-2">
        <span style={{ fontFamily: SANS, fontSize: 14, color: C.text }}>{s.skill}</span>
        <span style={{ fontSize: 14, fontWeight: 600, color: verdictColor(s.verdict) }}>{s.verdict}</span>
        <span style={{ flex: 1 }} />
        {/* in the example eval these would turn the REAL team's skills on and
            off — a click in a demo changing the team (QA-005) */}
        {!example && <TeamSwitch name={s.skill} />}
        {!example && <SkillSwitch name={s.skill} />}
      </div>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 8 }}>
        opened {s.opened} · ~{s.carried_tokens} tokens in every context while installed, ~{s.body_tokens} when read
      </div>
      <div className="flex gap-6 flex-wrap" style={{ fontFamily: SANS, fontSize: 13, lineHeight: 1.7 }}>
        <div>
          <div style={{ color: C.dim, fontSize: 12 }}>{single ? "WITH IT VS NONE" : "ALONE VS NONE"}</div>
          <div style={{ color: C.text }}>{solvedText(s.alone, arms)}</div>
          <div style={{ color: C.mut }}>{tokensText(s.alone)}</div>
        </div>
        {!single && (
          <div>
            <div style={{ color: C.dim, fontSize: 12 }}>ON TOP OF THE OTHERS (ALL VS ALL BUT IT)</div>
            <div style={{ color: C.text }}>{solvedText(s.on_top, arms)}</div>
            <div style={{ color: C.mut }}>{tokensText(s.on_top)}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The one sentence a reader wants: the cheapest arm, per solved task. */
function Headline({ task }: { task: SkillEvalTask }) {
  const solving = task.arms.filter((a) => a.tokens_per_solved != null);
  if (solving.length === 0) return null;
  const best = solving.reduce((a, b) => ((a.tokens_per_solved ?? Infinity) <= (b.tokens_per_solved ?? Infinity) ? a : b));
  const none = task.arms.find((a) => a.arm === "none");
  return (
    <div data-testid="skill-eval-headline" style={{ fontSize: 15, lineHeight: 1.6, marginBottom: 18 }}>
      Fewest tokens per solved task: <span style={{ fontFamily: SANS, color: C.green }}>{armWords(best.arm)}</span> —{" "}
      {n(best.tokens_per_solved)} tokens, {best.solved}/{best.trials} solved
      {none && (
        <span style={{ color: C.mut }}>
          {" "}· no skill: {none.tokens_per_solved == null ? `nothing solved (${none.solved}/${none.trials})`
            : `${n(none.tokens_per_solved)} tokens, ${none.solved}/${none.trials} solved`}
        </span>
      )}
    </div>
  );
}

/** `unknown`: run on another provider than Anthropic — its price is not known here, never guessed. */
function ArmTable({ t, unknown }: { t: SkillEvalTask; unknown?: boolean }) {
  const vs = Object.fromEntries(t.vs_none.map((c) => [c.arm, c]));
  const th: React.CSSProperties = { fontFamily: SANS, fontSize: 12, color: C.dim, fontWeight: 400, textAlign: "left", padding: "6px 8px", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.mut, padding: "6px 8px", borderTop: `1px solid ${C.line}`, whiteSpace: "nowrap" };
  return (
    <div style={{ overflowX: "auto", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
      <table data-testid="skill-eval-arms" style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr>
            {["way", "solved", "vs no skill", "tokens / run", "Δ tokens vs none [95%]", "$ / run", "tokens / solved", "turns"].map((h) => (
              <th key={h} style={th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {t.arms.map((a: SkillEvalArm) => {
            const c = vs[a.arm];
            return (
              <tr key={a.arm}>
                <td style={{ ...td, color: C.text }}>{armWords(a.arm)}</td>
                <td style={{ ...td, color: a.solved === a.trials ? C.green : a.solved === 0 ? C.red : C.text }}>{a.solved}/{a.trials}</td>
                <td style={td}>{c ? solvedText(c).replace(" solved", "") : "—"}</td>
                <td style={td}>{n(a.mean_tokens)}</td>
                <td style={td}>{c ? tokensText(c).replace(" tokens", "") : "—"}</td>
                <td style={td} data-testid="skill-eval-cost">{unknown ? "price unknown" : usd(a.mean_cost_usd)}</td>
                <td style={{ ...td, color: C.text }}>{n(a.tokens_per_solved)}</td>
                <td style={td}>{a.mean_turns}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TaskFold({ t, unknown }: { t: SkillEvalTask; unknown?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <button onClick={() => setOpen(!open)} style={{ background: "none", border: "none", color: C.mut, fontFamily: SANS,
        fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", gap: 6, padding: "6px 0" }}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {t.task}
      </button>
      {open && <ArmTable t={t} unknown={unknown} />}
    </div>
  );
}
