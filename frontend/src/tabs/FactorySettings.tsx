// Everything the owner of a repository chooses of its factory (axor-wrap's
// agents/factory_settings says what each does and reads them strictly). What
// most people change is on top; the rest is folded by subject. A change is
// signed once on the laptop, which says it in its own words first. Work
// handed over from the person's own tools (outside) and the tools a lead may
// hand work to (engines) are two groups of the same settings
// (docs/outside-tools-v0.1.md §4, §11), sent only once they are set.
import { useState } from "react";
import { api, type FactoryEngines, type FactoryMode, type FactoryOutside, type FactorySettings as S, type FactoryWay, type OutsideFrom, type OutsideGo, type OutsideWay } from "../api";
import { LEVELS } from "../toolWords";
import { C, MONO, btnPrimary, btnSecondary } from "../theme";
import { rowLine, rowsCard } from "../components/Look";
import { Check, Field, RAW, Where, input, rememberCheck, type Work } from "./SwarmBuild";
import { FACTORY } from "./SwarmLive";

/** The signed document a repository's factory lives in. */
export const swarmOf = (repo: string) => (FACTORY + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 56);
/** A repository's factory settings, sent to be signed on its computer: the one
 *  way they change (the Factory's form, and Settings → Your tools' "Other tool"). */
export function askToSign(work: Pick<Work, "repo" | "checkout" | "check">, settings: S): Promise<{ id: string; swarm: string }> {
  const repo = work.repo.trim(), swarm = swarmOf(repo);
  rememberCheck(work.checkout.trim(), work.check.trim());
  return api.swarmAsk(swarm, { kind: "factory", on: true, repo, checkout: work.checkout.trim(), check: work.check.trim(), settings })
    .then((r) => ({ id: r.id, swarm }));
}
export const ENGINE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export const DEFAULTS: S = {
  label: "axor:ready", who: [], mode: "auto", ways: ["single", "tree", "swarm"], agents: 0,
  agent: { runtime: "claude-code", model: "" }, others: [], reviewer: { runtime: "claude-code", model: "" }, planner: { model: "" },
  approve: "never", base: "", draft: false, ci: true, comments: true, checkpoints: "ask",
  at_once: 2, rounds: 4, tokens_issue: 5_000_000, tokens_day: 0, hours: null, notes: "",
};
export const WAYS: [FactoryMode, string, string][] = [
  ["auto", "It decides", "An agent reads the issue and the code first and picks one of the ways below."],
  ["single", "One agent", "Typos and small, clear changes. The cheapest."],
  ["tree", "Tree", "One agent plans, builds, reviews its own change and mends it."],
  ["swarm", "Swarm", "One agent leads: it cuts the work, starts others, here or on a colleague's computer you added, and tells them what it learns. Another reviews the whole. It needs a ceiling of tokens. For big issues, or where a mistake is dear."]];
const LEAST = 100_000;        // tokens a swarm is signed (axor-wrap's factory_settings.LEAST)
const ALL: FactoryWay[] = ["single", "tree", "swarm"];
export const OUTSIDE: FactoryOutside = {
  from: [], ways: ["single", "tree"], go: { single: "never", tree: "never", swarm: "always", engine: "always" },
  at_once: 2, tokens_item: 0, deliver: ["branch"], level: "contained" };
const FROM: [OutsideFrom, string][] = [["orca", "Orca"], ["bb", "bb"], ["t3code", "T3 Code"], ["paseo", "Paseo"], ["vibekanban", "Vibe Kanban"],
  ["symphony", "Symphony"], ["gastown", "Gas Town"], ["claudesquad", "Claude Squad"], ["gnomish", "Gnomish"], ["cli", "A terminal"], ["mcp", "Agents, through MCP"], ["acp", "ACP apps"]];
const OUT_WAYS: [OutsideWay, string][] = [["single", "One agent"], ["tree", "Tree"], ["swarm", "Swarm"], ["engine", "An engine"]];
const GOES: [OutsideGo, string][] = [["never", "no go needed"], ["big", "a go when big"], ["always", "a go always"]];
const HARNESS = ["claude-code", "codex", "pi"] as const;
const DATASET = /^[A-Za-z0-9_.-]{1,96}\/[A-Za-z0-9_.-]{1,96}$/;
/** §11.3: said before Legion can be turned on. */
export const LEGION_WORDS = "Legion runs on API keys, not your subscription. The task and the repository's files go to your Hugging Face dataset. It has no licence, and it changes without warning.";
type Command = { name: string; command: string };
const commandsOf = (e: FactoryEngines): Command[] => Object.entries(e).flatMap(([name, v]) =>
  name !== "gnomish" && name !== "legion" && v?.command !== undefined ? [{ name, command: v.command }] : []);
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Millions as a person types them: 1.5 is 1 500 000; empty is no ceiling. */
const millions = (n: number) => n ? String(n / 1e6) : "";
const tokens = (s: string) => { const n = Math.round(parseFloat(s.replace(",", ".")) * 1e6); return Number.isFinite(n) && n > 0 ? n : 0; };

function Choice<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: [T, string, string][]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} style={rowsCard}>
      {options.map(([v, title, words], i) => (
        <label key={v} style={{ display: "flex", gap: 12, padding: "12px 16px", borderTop: i ? rowLine : "none", cursor: "pointer" }}>
          <input type="radio" name={name} data-testid={`factory-${name}-${v}`} checked={value === v} onChange={() => onChange(v)} style={{ marginTop: 3, accentColor: C.steel }} />
          <span><span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{title}</span>
            {words && <span style={{ display: "block", fontSize: 13, color: C.mut, lineHeight: 1.45 }}>{words}</span>}</span>
        </label>))}
    </div>
  );
}

function Tick({ label, hint, on, onChange, testId }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <label style={{ display: "flex", gap: 12, padding: "10px 0", cursor: "pointer" }}>
      <input type="checkbox" data-testid={testId} checked={on} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, marginTop: 1, accentColor: C.steel }} />
      <span style={{ fontSize: 15 }}>{label}{hint && <span style={{ display: "block", fontSize: 13, color: C.mut, lineHeight: 1.45 }}>{hint}</span>}</span>
    </label>
  );
}

function Section({ title, now, children, testId }: { title: string; now: string; children: React.ReactNode; testId: string }) {
  return (
    <details data-testid={testId} style={{ borderTop: rowLine, padding: "4px 0" }}>
      <summary style={{ cursor: "pointer", padding: "12px 0", fontSize: 15 }}>
        <span style={{ fontWeight: 600 }}>{title}</span> <span style={{ color: C.mut, fontSize: 13 }}>{now}</span></summary>
      <div style={{ paddingBottom: 14 }}>{children}</div>
    </details>
  );
}

const two: React.CSSProperties = { display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8 };

function Agent({ label, hint, value, onChange }: { label: string; hint?: string; value: S["agent"]; onChange: (v: S["agent"]) => void }) {
  return (
    <Field label={label} hint={hint}>
      <span style={two}>
        <select aria-label={`${label}: agent`} style={input} value={value.runtime} onChange={(e) => onChange({ runtime: e.target.value, model: "" })}>
          <option value="claude-code">Claude Code</option><option value="codex">Codex</option>
        </select>
        <input {...RAW} aria-label={`${label}: model`} style={input} value={value.model} placeholder="its usual model"
          onChange={(e) => onChange({ ...value, model: e.target.value.trim() })} />
      </span>
    </Field>
  );
}

function Count({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <Field label={label}>
      <select aria-label={label} style={input} value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </Field>
  );
}

export function FactorySettingsForm({ start, settings, fixed, onSave, onCancel }: {
  start: Work; settings: Partial<S>; fixed: boolean; onSave: (work: Work, s: S) => void; onCancel?: () => void }) {
  const [work, setWork] = useState<Work>(start);
  const known = ALL.filter((w) => settings.ways?.includes(w));             // one that is gone cannot be signed
  // the way is the agent's to pick (or the issue's label's): no other is kept from before
  const [s, setS] = useState<S>({ ...DEFAULTS, ...settings, mode: "auto", ways: known.length ? known : DEFAULTS.ways });
  const set = (next: Partial<S>) => setS((was) => ({ ...was, ...next }));
  const [who, setWho] = useState(s.who.join(", "));
  const [caps, setCaps] = useState({ issue: millions(s.tokens_issue), day: millions(s.tokens_day) });
  // from your tools, and to them: as they were signed, else the defaults
  const [out, setOut] = useState<FactoryOutside>({ ...OUTSIDE, ...settings.outside, go: { ...OUTSIDE.go, ...settings.outside?.go } });
  const setO = (next: Partial<FactoryOutside>) => setOut((was) => ({ ...was, ...next }));
  const [itemCap, setItemCap] = useState(millions(out.tokens_item));
  const was = settings.engines ?? {};
  const [gnomish, setGnomish] = useState(!!was.gnomish?.on);
  const [legion, setLegion] = useState({ on: false, harness: "claude-code" as (typeof HARNESS)[number], model: "", inference: "", dataset: "", ...was.legion });
  const [commands, setCommands] = useState<Command[]>(commandsOf(was));
  const engines = (): FactoryEngines => ({
    ...(gnomish || was.gnomish ? { gnomish: { on: gnomish } } : {}),
    ...(legion.on || was.legion ? { legion } : {}),
    ...Object.fromEntries(commands.map((c) => [c.name, { on: true, command: c.command.trim() }])) });
  const full = (): S => {
    const e = engines();
    return { ...s, ...(out.from.length || settings.outside ? { outside: out } : {}), ...(Object.keys(e).length || settings.engines ? { engines: e } : {}) };
  };
  const names = commands.map((c) => c.name);
  const auto = s.mode === "auto", other = s.agent.runtime === "codex" ? "claude-code" : "codex";
  const missing = !work.repo.trim() || !work.checkout.trim() ? "pick the repository"
    : s.tokens_issue < LEAST && (s.mode === "swarm" || (auto && s.ways.includes("swarm"))) ? "a swarm needs a ceiling: tokens an issue, 0.1 million or more, under Limits"
    : !s.label.trim() ? "name the label" : s.hours && (!s.hours.days.length || s.hours.from === s.hours.to) ? "the hours hold no time"
    : out.from.length && !out.ways.length ? "choose a way for work from your tools"
    : out.from.length && !out.deliver.length ? "choose how their work comes back"
    : legion.on && !DATASET.test(legion.dataset.trim()) ? "name Legion's dataset: you/name"
    : commands.some((c, i) => !ENGINE_NAME.test(c.name) || ["gnomish", "legion"].includes(c.name) || names.indexOf(c.name) !== i) ? "give each command a short name: a-z, 0-9, - and _"
    : commands.some((c) => !c.command.trim()) ? "say each engine's command" : null;
  const tick = <T extends string>(list: T[], v: T, on: boolean, order: T[]) => order.filter((x) => x === v ? on : list.includes(x));
  return (
    <div data-testid="factory-settings">
      {fixed ? <p style={{ fontSize: 15, fontWeight: 600, margin: "14px 0 0" }}>{work.repo}</p>
        : <Where work={work} onChange={(next) => setWork((w) => ({ ...w, ...next, ...("check" in next ? { check: "" } : {}) }))} />}
      <Check finds testId="factory-check" work={work} onChange={(check) => setWork((w) => ({ ...w, check }))} />
      {/* no choice here: an agent reads each issue and picks its way; the issue's own label says it instead */}
      <p data-testid="factory-mode-words" style={{ fontSize: 13, color: C.mut, lineHeight: 1.6, margin: "14px 0 18px" }}>
        Label an issue <code style={{ fontFamily: MONO }}>{s.label || "…"}</code> and an agent picks how to work on it.
        To say it yourself, add <code style={{ fontFamily: MONO }}>axor:single</code>, <code style={{ fontFamily: MONO }}>axor:tree</code> or{" "}
        <code style={{ fontFamily: MONO }}>axor:swarm</code>.</p>

      <Section testId="factory-sec-agents" title="Agents" now={`${s.agent.runtime}${s.agent.model ? ` ${s.agent.model}` : ""} writes, ${s.reviewer.runtime}${s.reviewer.model ? ` ${s.reviewer.model}` : ""} reviews`}>
        <Agent label="Writes" value={s.agent} onChange={(agent) => set({ agent, ...(agent.runtime === other ? { others: [] } : {}) })} />
        <Tick testId="factory-other" label={`${other === "codex" ? "Codex" : "Claude Code"} too, in a swarm`} hint="Each a lane of its own: the lead says which piece goes to which." on={!!s.others?.length}
          onChange={(on) => set({ others: on ? [{ runtime: other, model: "" }] : [] })} />
        {!!s.others?.length && <input {...RAW} aria-label="the other: model" style={input} value={s.others[0].model} placeholder="its usual model"
          onChange={(e) => set({ others: [{ runtime: other, model: e.target.value.trim() }] })} />}
        <Agent label="Reviews in a swarm" hint="Another make sees other mistakes." value={s.reviewer} onChange={(reviewer) => set({ reviewer })} />
        <Field label="Reads the issue, decides, and leads a swarm" hint="The model of the writing agent's CLI.">
          <input {...RAW} aria-label="planner model" style={input} value={s.planner.model} placeholder="its usual model" onChange={(e) => set({ planner: { model: e.target.value.trim() } })} /></Field>
        <Field label="What every agent here is told" hint="House rules: where tests live, what not to touch.">
          <textarea data-testid="factory-notes" style={{ ...input, minHeight: 80, fontFamily: "inherit" }} maxLength={2000} value={s.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      </Section>

      <Section testId="factory-sec-limits" title="Limits" now={`${s.at_once} issues at once, ${s.agents ? `up to ${s.agents}` : "as many as fit"} agents in a swarm, ${s.rounds} rounds${s.tokens_issue ? `, ${millions(s.tokens_issue)}M tokens an issue` : ""}${s.tokens_day ? `, ${millions(s.tokens_day)}M a day` : ""}`}>
        <div style={two}>
          <Count label="Issues at once" value={s.at_once} min={1} max={5} onChange={(at_once) => set({ at_once })} />
          <Count label="Agents in a swarm (0: as many as fit the computer)" value={s.agents} min={0} max={64} onChange={(agents) => set({ agents })} />
          <Count label="Rounds by itself" value={s.rounds} min={1} max={10} onChange={(rounds) => set({ rounds })} />
          <Field label="Tokens an issue, millions"><input {...RAW} inputMode="decimal" data-testid="factory-tokens-issue" style={input} value={caps.issue} placeholder="no ceiling"
            onChange={(e) => { setCaps({ ...caps, issue: e.target.value }); set({ tokens_issue: tokens(e.target.value) }); }} /></Field>
          <Field label="Tokens a day, millions"><input {...RAW} inputMode="decimal" data-testid="factory-tokens-day" style={input} value={caps.day} placeholder="no ceiling"
            onChange={(e) => { setCaps({ ...caps, day: e.target.value }); set({ tokens_day: tokens(e.target.value) }); }} /></Field>
        </div>
        <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, margin: "10px 0 0" }}>Each agent is a session of its own on your computer: a few hundred megabytes of memory. Tokens are counted without cache reads. Over an issue's ceiling it stops and asks you; over the day's, no new work begins. Codex keeps no count here.</p>
      </Section>

      <Section testId="factory-sec-you" title="When it asks you" now={{ never: "only when it cannot go on", big: "before a swarm", always: "before every issue" }[s.approve]}>
        <Choice name="approve" value={s.approve} onChange={(approve) => set({ approve })} options={[
          ["never", "Only when it cannot go on", "It writes its plan to the issue and starts."],
          ["big", "Before a swarm", "It waits for @axor go on the plan."],
          ["always", "Before every issue", "It waits for @axor go on every plan."]]} />
      </Section>

      {auto && <Section testId="factory-sec-ways" title="What it may choose" now={s.ways.join(", ")}>
        {ALL.map((w) => (
          <Tick key={w} testId={`factory-way-${w}`} label={WAYS.find(([m]) => m === w)![1]} on={s.ways.includes(w)}
            onChange={(on) => { const ways = ALL.filter((x) => x === w ? on : s.ways.includes(x)); if (ways.length) set({ ways }); }} />))}
      </Section>}

      <Section testId="factory-sec-checks" title="Checks along the way" now={{ ask: "code and agents", look: "code only", off: "none" }[s.checkpoints]}>
        <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, margin: "0 0 10px" }}>Checkpoints are planned as the work begins and checked by code as it goes. Their questions no agent sees. Codex makes no copy of its session: a Codex agent is asked in its own session once its piece is done, and its next attempt starts a new one.</p>
        <Choice name="checkpoints" value={s.checkpoints} onChange={(checkpoints) => set({ checkpoints })} options={[
          ["ask", "The code, and what the agents have in mind", "Copies of the agents are asked the checkpoint's questions: of one agent once, in a swarm every agent at work at each checkpoint and each piece when it is done. A wrong answer to a confirmed question sends the piece again; to another, its lead is told. Catches a misread task early; what asking took is on the work's page."],
          ["look", "The code only", "Costs no tokens."],
          ["off", "None", "Only the check at the end."]]} />
      </Section>

      <Section testId="factory-sec-pr" title="Pull requests" now={`${s.draft ? "drafts " : ""}to ${s.base || "the default branch"}`}>
        <Field label="Branch they go to"><input {...RAW} data-testid="factory-base" style={input} value={s.base} placeholder="the default branch" onChange={(e) => set({ base: e.target.value.trim() })} /></Field>
        <Tick label="Open them as drafts" on={s.draft} onChange={(draft) => set({ draft })} />
        <Tick label="A red CI goes back to the agent" on={s.ci} onChange={(ci) => set({ ci })} />
        <Tick label="So do reviews and @axor comments on the pull request" on={s.comments} onChange={(comments) => set({ comments })} />
      </Section>

      <Section testId="factory-sec-start" title="Who and when" now={`${s.who.length ? s.who.join(", ") : "whoever may label"}; ${s.hours ? `${s.hours.from}:00 to ${s.hours.to}:00` : "any time"}`}>
        <Field label="The label that is the go"><input {...RAW} data-testid="factory-label" style={input} value={s.label} onChange={(e) => set({ label: e.target.value })} /></Field>
        <Field label="Whose label counts" hint="GitHub logins. Empty: anyone who may label an issue there.">
          <input {...RAW} data-testid="factory-who" style={input} value={who} placeholder="ada, bob"
            onChange={(e) => { setWho(e.target.value); set({ who: e.target.value.split(/[\s,]+/).map((x) => x.replace(/^@/, "")).filter(Boolean) }); }} /></Field>
        <Tick label="New work only at some hours" hint="By your computer's clock. What runs goes on." on={!!s.hours}
          onChange={(on) => set({ hours: on ? { from: 9, to: 19, days: [0, 1, 2, 3, 4] } : null })} />
        {s.hours && <>
          <div style={two}>
            <Count label="From" value={s.hours.from} min={0} max={23} onChange={(from) => set({ hours: { ...s.hours!, from } })} />
            <Count label="To" value={s.hours.to} min={1} max={24} onChange={(to) => set({ hours: { ...s.hours!, to } })} /></div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
            {DAYS.map((d, i) => { const on = s.hours!.days.includes(i); return (
              <button key={d} type="button" aria-pressed={on} onClick={() => set({ hours: { ...s.hours!, days: on ? s.hours!.days.filter((x) => x !== i) : [...s.hours!.days, i].sort() } })}
                style={{ padding: "7px 12px", borderRadius: 999, fontSize: 14, cursor: "pointer", border: `1px solid ${on ? C.steel : C.line}`,
                  background: on ? C.steel : "none", color: on ? "#fff" : C.text }}>{d}</button>); })}</div></>}
      </Section>

      <Section testId="factory-sec-outside" title="From your tools" now={out.from.length ? `${out.from.map((f) => FROM.find(([x]) => x === f)?.[1] ?? f).join(", ")}; ${LEVELS.find(([l]) => l === out.level)?.[2]}` : "none"}>
        <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, margin: "0 0 4px" }}>Orca, bb, T3 Code, Paseo or another of your tools hand work to this factory. What they send is outside text until you give the go.</p>
        <div style={two}>{FROM.map(([f, words]) => (
          <Tick key={f} testId={`factory-from-${f}`} label={words} on={out.from.includes(f)}
            onChange={(on) => { const from = tick(out.from, f, on, FROM.map(([x]) => x));
                setO(from.includes("gnomish") ? { from } : { from, deliver: out.deliver.filter((d) => d !== "into") }); }} />))}</div>
        {out.from.length > 0 && <>
          <p style={{ fontSize: 14, fontWeight: 600, margin: "12px 0 0" }}>Ways they may ask for</p>
          {OUT_WAYS.map(([w, words]) => (
            <div key={w} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8, alignItems: "center" }}>
              <Tick testId={`factory-out-way-${w}`} label={words} on={out.ways.includes(w)}
                onChange={(on) => setO({ ways: tick(out.ways, w, on, OUT_WAYS.map(([x]) => x)) })} />
              <select aria-label={`${words}: go`} data-testid={`factory-out-go-${w}`} style={input} value={out.go[w]} disabled={!out.ways.includes(w)}
                onChange={(e) => setO({ go: { ...out.go, [w]: e.target.value as OutsideGo } })}>
                {GOES.map(([g, gw]) => <option key={g} value={g}>{gw}</option>)}</select>
            </div>))}
          <div style={two}>
            <Count label="At once" value={out.at_once} min={1} max={5} onChange={(at_once) => setO({ at_once })} />
            <Field label="Tokens an item, millions"><input {...RAW} inputMode="decimal" data-testid="factory-tokens-item" style={input} value={itemCap} placeholder="as an issue"
              onChange={(e) => { setItemCap(e.target.value); setO({ tokens_item: tokens(e.target.value) }); }} /></Field>
          </div>
          <p style={{ fontSize: 14, fontWeight: 600, margin: "12px 0 0" }}>Their work comes back as</p>
          <div style={two}>{([["branch", "A branch here"], ["pr", "A pull request"], ["into", "Into Gnomish's stage"]] as const)
            .filter(([d]) => d !== "into" || out.from.includes("gnomish")).map(([d, words]) => (
            <Tick key={d} testId={`factory-deliver-${d}`} label={words} on={out.deliver.includes(d)}
              onChange={(on) => setO({ deliver: tick(out.deliver, d, on, ["branch", "pr", "into"]) })} />))}</div>
        </>}
        <Field label="Least guard their work may run under" hint={LEVELS.find(([l]) => l === out.level)?.[3]}>
          <select data-testid="factory-out-level" style={input} value={out.level} onChange={(e) => setO({ level: e.target.value as FactoryOutside["level"] })}>
            {LEVELS.filter(([l]) => l !== "none").map(([l, , words]) => <option key={l} value={l}>{words}</option>)}</select></Field>
      </Section>

      <Section testId="factory-sec-engines" title="Engines" now={[gnomish && "Gnomish", legion.on && "Legion", ...names].filter(Boolean).join(", ") || "none"}>
        <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, margin: "0 0 4px" }}>A lead may give a piece to one of these. Axor's check takes or refuses what comes back.</p>
        <Tick testId="factory-engine-gnomish" label="Gnomish" hint="Runs in its own container." on={gnomish} onChange={setGnomish} />
        <div data-testid="factory-legion" style={{ borderTop: rowLine, marginTop: 6, paddingTop: 6 }}>
          <p data-testid="factory-legion-words" style={{ fontSize: 13, color: C.amber, lineHeight: 1.5, margin: "8px 0 0" }}>{LEGION_WORDS}</p>
          <Tick testId="factory-engine-legion" label="Legion" hint="I read this." on={legion.on} onChange={(on) => setLegion({ ...legion, on })} />
          {legion.on && <div style={two}>
            <Field label="Harness"><select data-testid="factory-legion-harness" style={input} value={legion.harness}
              onChange={(e) => setLegion({ ...legion, harness: e.target.value as (typeof HARNESS)[number] })}>
              {HARNESS.map((h) => <option key={h} value={h}>{h}</option>)}</select></Field>
            <Field label="Model"><input {...RAW} data-testid="factory-legion-model" style={input} value={legion.model} onChange={(e) => setLegion({ ...legion, model: e.target.value.trim() })} /></Field>
            <Field label="Inference"><input {...RAW} data-testid="factory-legion-inference" style={input} value={legion.inference} onChange={(e) => setLegion({ ...legion, inference: e.target.value.trim() })} /></Field>
            <Field label="Dataset" hint="A private one of yours."><input {...RAW} data-testid="factory-legion-dataset" style={input} value={legion.dataset} placeholder="you/axor-tasks"
              onChange={(e) => setLegion({ ...legion, dataset: e.target.value.trim() })} /></Field>
          </div>}
        </div>
        <div style={{ borderTop: rowLine, marginTop: 6, paddingTop: 6 }}>
          <p style={{ fontSize: 14, fontWeight: 600, margin: "8px 0 0" }}>Commands</p>
          <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.5, margin: "2px 0 0" }}>Run in the piece's worktree with AXOR_TASK; exit 0 when done.</p>
          {commands.map((c, i) => (
            <div key={i} data-testid={`factory-command-${i}`} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr) auto", gap: 8, marginTop: 8, alignItems: "center" }}>
              <input {...RAW} aria-label="engine name" data-testid={`factory-command-name-${i}`} style={input} value={c.name} placeholder="name"
                onChange={(e) => setCommands(commands.map((x, k) => k === i ? { ...x, name: e.target.value.trim().toLowerCase() } : x))} />
              <input {...RAW} aria-label="engine command" data-testid={`factory-command-run-${i}`} style={{ ...input, fontFamily: MONO }} value={c.command} placeholder="./my-agent"
                onChange={(e) => setCommands(commands.map((x, k) => k === i ? { ...x, command: e.target.value } : x))} />
              <button type="button" aria-label={`remove ${c.name || "this command"}`} style={btnSecondary({ padding: "6px 12px", minHeight: 36 })}
                onClick={() => setCommands(commands.filter((_, k) => k !== i))}>Remove</button>
            </div>))}
          <button type="button" data-testid="factory-command-add" style={btnSecondary({ marginTop: 10, padding: "6px 12px", minHeight: 36, fontSize: 14 })}
            onClick={() => setCommands([...commands, { name: "", command: "" }])}>Add a command</button>
        </div>
      </Section>

      <div style={{ borderTop: rowLine, paddingTop: 16 }}>
        <p style={{ fontSize: 14, color: missing ? C.amber : C.mut, margin: "0 0 10px" }}>{missing ?? "Your computer says it in its own words, and you sign once."}</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button data-testid="factory-on" style={btnPrimary()} disabled={!!missing} onClick={() => onSave(work, full())}>{fixed ? "Save" : "Turn it on"}</button>
          {onCancel && <button style={btnSecondary()} onClick={onCancel}>Cancel</button>}</div>
      </div>
    </div>
  );
}
