// A new swarm, given its work (plans U0, U5): what to build, in which
// repository, the check each change must pass, who works on it, on whose
// computers and for how many tokens. One agent leads: it cuts the work and
// starts the others, each in a lane signed here, and another reviews the whole
// (axor-wrap's agents/lead_run). Keys on the computer that holds the repository signs it as
// a program of the swarm's own (program/<name>, main only by your PR). Nothing
// here is authority: that computer shows it in its own words first. No factory
// and no issue is needed.
//
// #/govern/swarm/build, or /build/<program> to start one again. The spec of a
// running swarm is changed in SwarmEdit.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { lanes as L } from "@axor/client";
import { api, type AgentTemplate } from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { rowLine, rowsCard } from "../components/Look";
import { Computers } from "../components/Computers";
import { Composed, LanesEditor, type Draft } from "../components/Lanes";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";
import { BackLink } from "./ProgramLive";

export const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const input: React.CSSProperties = { width: "100%", maxWidth: "100%", boxSizing: "border-box", background: C.panel, color: C.text,
  border: `1px solid ${C.line}`, borderRadius: 10, padding: "10px 12px", minHeight: 44, fontFamily: SANS, fontSize: 16 };
// what is typed is code (a name, a path, a command): no keyboard capitalises or corrects it
export const RAW = { autoCapitalize: "none", autoCorrect: "off", autoComplete: "off", spellCheck: false } as const;

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label style={{ display: "block", marginTop: 16 }}>
      <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 6 }}>{label}</span>
      {children}
      {hint && <span style={{ overflowWrap: "anywhere", display: "block", fontSize: 13, color: C.mut, marginTop: 5, lineHeight: 1.45 }}>{hint}</span>}
    </label>
  );
}

/** A swarm's name from what it builds: its first words, one no swarm here has. */
export function nameFrom(feature: string, taken: string[]): string {
  const words = feature.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim().split(" ")
    .filter((w) => w && !["a", "an", "the", "of", "to", "in", "and", "for", "with", "that", "is"].includes(w));
  const base = words.slice(0, 3).join("-").slice(0, 40).replace(/-+$/, "") || (feature.trim() ? "swarm" : "");
  if (!base) return "";
  for (let n = 1; ; n++) { const name = n > 1 ? `${base}-${n}` : base; if (!taken.includes(name)) return name; }
}

const CHECKS = "axor-swarm-checks";        // folder -> the check last given for it, on this device
function rememberedCheck(path: string): string {
  try { return String((JSON.parse(localStorage.getItem(CHECKS) ?? "{}") as Record<string, string>)[path] ?? ""); } catch { return ""; }
}
export function rememberCheck(path: string, check: string): void {
  try { localStorage.setItem(CHECKS, JSON.stringify({ ...JSON.parse(localStorage.getItem(CHECKS) ?? "{}"), [path]: check })); } catch { /* not kept */ }
}

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const area: React.CSSProperties = { ...input, width: "100%", resize: "vertical" };
/** ``machine``: whose folder it is, where the list said so. */
export type Work = { feature: string; repo: string; checkout: string; check: string; machine: string };
export const NO_WORK: Work = { feature: "", repo: "", checkout: "", check: "", machine: "" };

// the CLIs a computer runs a swarm's agents on (axor-wrap RUNTIMES)
export const RUNS: [string, string][] = [["claude-code", "Claude Code"], ["codex", "Codex"]];
type Crew = Record<string, { on: boolean; model: string }>;

const AGENTS = 8, EACH = 500_000;        // agents at once, and tokens for each of them, when nothing else is said

/** The lanes that come of what is ticked. */
function lanesOf(crew: Crew, lead: string, reviewer: string, agents: number, tokens: number, near: string[]): Draft {
  const of = (r: string) => L.agent(r, crew[r].on ? crew[r].model : "");
  return L.usual({ writers: RUNS.map(([r]) => r).filter((r) => crew[r].on).map(of), lead: of(lead), reviewer: of(reviewer || lead), agents, tokens, near });
}

/** The ticks a draft came of, or null when its lanes were changed by hand. */
function ticksOf(d: Draft): { crew: Crew; lead: string; reviewer: string } | null {
  const of = (t?: AgentTemplate) => t?.runtime ?? "", lead = of(d.templates[d.lead]);
  const crew = Object.fromEntries(RUNS.map(([r]) => [r, { on: r in d.lanes, model: d.templates[d.lanes[r]?.template]?.model ?? "" }]));
  if (!crew[lead]?.on) return null;
  const reads = of(d.templates[d.lanes[d.review]?.template]), reviewer = reads === lead ? "" : reads;
  if (reviewer && !crew[reviewer]) return null;
  const near = Object.values(d.lanes)[0].hosts.filter((h) => h !== L.SELF);
  const same = JSON.stringify(L.specOf(lanesOf(crew, lead, reviewer, d.agents, d.run_tokens, near))) === JSON.stringify(L.specOf({ ...d, rest: {} }));
  return same ? { crew, lead, reviewer } : null;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** What the plane or the computer would refuse in a Start, or null. */
export function workProblem(w: Work): string | null {
  if (!w.feature.trim()) return "say what to build";
  if (!w.repo.trim() && !w.checkout.trim()) return "pick the repository";
  if (!REPO.test(w.repo.trim())) return "the repository is owner/name";
  if (!w.checkout.trim()) return "where the repository is on your computer";
  if (!w.check.trim()) return "give the check each change must pass, e.g. pytest -q";
  if (w.feature.length > 14_000) return "an agent that leads reads 14000 characters of the task: put the rest in a file of the repository";
  return null;
}

/** ``from``: a program to start again, its task filled in. */
export function SwarmBuild({ from }: { from?: string }) {
  const [ownName, setName] = useState<string | null>(from ?? null);      // null: made from what it builds
  const [work, setWork] = useState<Work>(NO_WORK);
  const [hidden, setHidden] = useState("");             // checks its agents never see, a command a line
  const [picked, setCrew] = useState<Crew | null>(null);                 // null: what the computer has
  const [leads, setLeads] = useState("");
  const [reviewer, setReviewer] = useState("");         // "": the one that leads
  const [most, setMost] = useState("");                 // agents at once; "": the usual
  const [spend, setSpend] = useState("");               // tokens in all; "": the usual for as many agents
  const [own, setOwn] = useState<Draft | null>(null);   // lanes changed by hand; null: those that come of the ticks
  const [near, setNear] = useState<string[] | null>(null);               // the other computers ticked; null: it has none
  const [sent, setSent] = useState<{ id: string; name: string } | null>(null);     // the name it was sent with
  const [error, setError] = useState("");

  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines ?? [];
  const mine = machines.filter((m) => m.yours);
  const here = mine.find((m) => m.machine_id === work.machine && m.repos?.some((r) => r.path === work.checkout));
  const has = (r: string) => !here || here.agents.includes(r);
  const first = RUNS.map(([r]) => r).find(has) ?? "claude-code";
  const crew: Crew = picked ?? Object.fromEntries(RUNS.map(([r]) => [r, { on: r === first, model: "" }]));
  const on = RUNS.map(([r]) => r).filter((r) => crew[r].on);
  const lead = on.includes(leads) ? leads : on[0];

  useEffect(() => {
    if (!from) return;
    Promise.all([api.program(from), api.machines(), api.swarmDocuments(from).catch(() => null)]).then(([v, m, d]) => {
      if (!v.program) return;
      const label = v.program.repo.toLowerCase();
      const at = m.machines.filter((x) => x.yours).flatMap((x) => (x.repos ?? []).map((r) => ({ ...r, machine: x.machine_id })))
        .find((r) => r.label.toLowerCase() === label);
      setWork({ feature: v.program.feature, repo: v.program.repo, checkout: at?.path ?? "", machine: at?.machine ?? "",
        check: at ? rememberedCheck(at.path) || at.factory?.check || "" : "" });
      const body = d?.spec?.doc.body;
      if (!L.isComposed(body)) return;
      // a computer that was removed since is in no lane any more
      const was = L.draftOf(body), named = [...new Set(Object.values(was.lanes).flatMap((l) => l.hosts))].filter((h) => h !== L.SELF);
      const there = named.filter((h) => at?.neighbours?.some((n) => n.name === h)), now = L.hostsNow(was, named, there), ticks = ticksOf(now);
      setNear(there);
      if (!ticks) return setOwn(now);
      setCrew(ticks.crew); setLeads(ticks.lead); setReviewer(ticks.reviewer);
      setMost(String(now.agents)); setSpend(L.sayTokens(now.run_tokens));
    }, (e: Error) => setError(errorWords(e.message)));
  }, [from]);

  const taken = useQuery({ queryKey: ["swarms"], queryFn: api.swarms, retry: false }).data?.swarms;
  // made only against the names that are taken: another swarm must not get this work
  const name = ownName ?? (taken ? nameFrom(work.feature, taken) : "");
  const agents = most ? Number(most) : AGENTS, tokens = spend ? L.readTokens(spend) : EACH * (agents || AGENTS);
  const lanes = own ?? (lead ? lanesOf(crew, lead, reviewer, agents, tokens, near ?? []) : null);
  const lacks = lanes && [lanes.lead, ...Object.values(lanes.lanes).filter((l) => l.hosts.includes(L.SELF)).map((l) => l.template)]
    .map((k) => lanes.templates[k]?.runtime ?? "").find((r) => !!r && !has(r));
  const problem = workProblem(work)
    ?? (!lanes ? "tick who works on it" : L.lanesProblem(lanes))
    ?? (lacks ? `${RUNS.find(([r]) => r === lacks)?.[1] ?? lacks} is not on ${here!.host}` : null)
    ?? (!name ? "give it a name, under More" : !NAME.test(name) ? "its name is lowercase letters, digits, . _ -" : null);
  // nothing is said before anything is written
  const said = ownName === null && JSON.stringify(work) === JSON.stringify(NO_WORK) ? null : problem;
  // what is ticked is in the lanes: a computer that went is in none of them
  const tick = (names: string[] | null) => { if (own) setOwn(L.hostsNow(own, near ?? [], names ?? [])); setNear(names); };
  const start = () => {
    if (problem || !lanes) return;
    setError("");
    rememberCheck(work.checkout.trim(), work.check.trim());
    const checks = lines(hidden);
    api.swarmAsk(name, { kind: "launch", spec: L.specOf(lanes),
      checkout: work.checkout.trim(), check: work.check.trim(),
      program: { feature: work.feature.trim(), repo: work.repo.trim(), workstreams: { work: ["**"] }, after: {},
        checks: checks.length ? { work: checks } : {}, asks: {} } })
      .then((r) => setSent({ id: r.id, name }), (e: Error) => setError(errorWords(e.message)));
  };

  if (sent) {
    return <Page title="New swarm"><Sent swarm={sent.name} id={sent.id} machine={here?.machine_id} program
      words="Your computer shows what it will run, in its own words. Say yes, and it signs and starts."
      open="Open the work" to={`govern/program/${encodeURIComponent(sent.name)}`} /></Page>;
  }
  return (
    <Page title="New swarm" words="One agent leads: it cuts the work, starts the others and answers them. Which agents, where and for how many tokens is what you say here. Another reviews the whole, and you get a pull request.">
      <div data-testid="swarm-build-work">
        {from && <p style={{ margin: "14px 0 0", fontSize: 14, color: C.mut, lineHeight: 1.5 }}>
          It goes on from what is in, with the task as it reads now. Hidden checks are not copied: add them again under More.</p>}
        <Field label="What to build">
          <textarea data-testid="swarm-build-feature" style={{ ...area, resize: "none" }} value={work.feature}
            rows={Math.min(12, Math.max(4, work.feature.split("\n").reduce((n, l) => n + 1 + Math.floor(l.length / 42), 0)))}
            onChange={(e) => setWork({ ...work, feature: e.target.value })}
            placeholder="Say it as you would to a colleague: what changes, what must stay, what counts as done." />
        </Field>
        <Where work={work} onChange={(next) => { if (next.checkout !== undefined) tick(null); setWork((w) => ({ ...w, ...next })); }} />
        <Check testId="swarm-build-check" work={work} onChange={(check) => setWork((w) => ({ ...w, check }))} />

        {!own && <><Group title="Who works on it" note={on.length > 1 ? "The lead gives each piece to one of them. If it matters which, give each its files under Change the lanes." : undefined}>
          {RUNS.map(([r, title], i) => (
            <div key={r} data-testid={`swarm-build-runs-${r}`} style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", borderTop: i ? rowLine : "none", opacity: has(r) || crew[r].on ? 1 : 0.55 }}>
              <label style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, minWidth: 0, minHeight: 44, cursor: "pointer", fontSize: 15 }}>
                <input type="checkbox" data-testid={`swarm-build-on-${r}`} checked={crew[r].on} disabled={!has(r) && !crew[r].on}
                  onChange={(e) => setCrew({ ...crew, [r]: { ...crew[r], on: e.target.checked } })} style={{ width: 18, height: 18, accentColor: C.steel }} />
                <span>{title}{!has(r) && <span style={{ display: "block", fontSize: 13, color: C.mut }}>not on {here!.host}</span>}</span></label>
              {crew[r].on && <input {...RAW} aria-label={`${title}: model`} style={{ ...input, flex: 1, minWidth: 0 }} value={crew[r].model} placeholder="its usual model"
                onChange={(e) => setCrew({ ...crew, [r]: { ...crew[r], model: e.target.value.trim() } })} />}
            </div>))}
        </Group>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "0 8px" }}>
          {on.length > 1 && <Field label="Who leads"><select data-testid="swarm-build-lead" style={input} value={lead} onChange={(e) => setLeads(e.target.value)}>
            {on.map((r) => <option key={r} value={r}>{RUNS.find(([x]) => x === r)![1]}</option>)}</select></Field>}
          <Field label="Who reviews the whole"><select data-testid="swarm-build-reviewer" style={input} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
            <option value="">{on.length > 1 ? "As the lead" : "The same"}</option>
            {RUNS.map(([r, title]) => <option key={r} value={r} disabled={!has(r)}>{title}</option>)}</select></Field>
          <Field label="Agents at once"><input {...RAW} data-testid="swarm-build-most" inputMode="numeric" style={input} value={most} placeholder={String(AGENTS)}
            onChange={(e) => setMost(e.target.value.trim())} /></Field>
          <Field label="Tokens in all"><input {...RAW} data-testid="swarm-build-tokens" style={input} value={spend} placeholder={L.sayTokens(EACH * (agents || AGENTS))}
            onChange={(e) => setSpend(e.target.value)} /></Field>
        </div></>}

        <Computers key={`${work.machine} ${work.checkout}`} repo={work.repo} here={here} ticked={near} onTick={tick} />

        {lanes && <Group plain title="Lanes" note={own ? undefined : "The lead puts each piece in a lane. The lane says who does it, where and how much it may take: the lead cannot change that."}>
          {own ? <LanesEditor d={own} onChange={setOwn} near={near ?? []} /> : <Composed c={L.viewOf({ ...lanes, agents: agents || 0, run_tokens: tokens || 0 })} />}
          <button type="button" data-testid="swarm-build-lanes" style={btnSecondary({ marginTop: 10 })} disabled={!own && !!L.lanesProblem(lanes)} onClick={() => setOwn(own ? null : lanes)}>
            {own ? "Back to the usual lanes" : "Change the lanes"}</button></Group>}

        <details data-testid="swarm-build-more" style={{ marginTop: 22 }}>
          <summary style={{ cursor: "pointer", fontSize: 15, fontWeight: 600, padding: "8px 0" }}>More</summary>
          <Field label="Name" hint="The branch is program/ and this name.">
            <input {...RAW} data-testid="swarm-build-name" style={input} value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))} placeholder="made from what it builds" /></Field>
          <Field label="Hidden checks" hint="Its agents never see them. One command a line.">
            <textarea {...RAW} data-testid="swarm-build-hidden" value={hidden} rows={Math.max(2, lines(hidden).length)}
              onChange={(e) => setHidden(e.target.value)} style={{ ...area, fontFamily: MONO, fontSize: 14 }} /></Field>
        </details>
      </div>
      <div style={{ marginTop: 24 }}>
        <p data-testid="swarm-build-problem" style={{ fontSize: 14, color: said ? C.amber : C.mut, margin: "0 0 10px", lineHeight: 1.45 }}>
          {said ?? "Your computer shows it to you once more before it signs."}</p>
        <button data-testid="swarm-build-start" className="kit-page-action" style={btnPrimary()} disabled={!!problem} onClick={start}>
          Start on {here?.host || "my computer"}</button></div>
      {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </Page>
  );
}

/** Rows under a name, as a Field's. */
export function Group({ title, note, plain, children }: { title: string; note?: React.ReactNode; plain?: boolean; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={title} style={{ marginTop: 16 }}>
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 6 }}>{title}</div>
      <div style={plain ? undefined : rowsCard}>{children}</div>
      {note && <div style={{ fontSize: 13, color: C.mut, marginTop: 5, lineHeight: 1.45 }}>{note}</div>}
    </div>
  );
}

/** Which repository, on which computer: picked among those your computers
 *  serve, which fills both names; or typed. */
export function Where({ work, onChange }: { work: Work; onChange: (next: Partial<Work>) => void }) {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const [typed, setTyped] = useState(false);
  const found = (machines.data?.machines ?? []).filter((m) => m.online && m.yours)
    .flatMap((m) => (m.repos ?? []).filter((r) => REPO.test(r.label)).map((r) => ({ ...r, host: m.host, machine: m.machine_id })));
  const many = new Set(found.map((r) => r.host)).size > 1;
  const key = (r: { machine: string; path: string }) => `${r.machine}\n${r.path}`;
  const pick = (value: string) => {
    const r = found.find((x) => key(x) === value);
    if (r) onChange({ repo: r.label, checkout: r.path, machine: r.machine,
      check: rememberedCheck(r.path) || r.checks?.[0]?.run || "" });
  };
  const at = found.find((r) => r.path === work.checkout && (!work.machine || r.machine === work.machine));
  if (machines.isLoading) {
    return <Field label="Repository"><select style={input} disabled><option>Asking your computer…</option></select></Field>;
  }
  if (found.length && !typed) {
    return (
      <Field label="Repository" hint={work.checkout || undefined}>
        <select data-testid="swarm-build-pick" aria-label="repository" style={input} value={at ? key(at) : ""}
          onChange={(e) => e.target.value === "\0" ? setTyped(true) : pick(e.target.value)}>
          <option value="" disabled>Pick one of your computer's</option>
          {found.map((r) => <option key={key(r)} value={key(r)}>{r.label}{many ? ` · ${r.host}` : ""}</option>)}
          <option value={"\0"}>Another folder…</option>
        </select>
      </Field>
    );
  }
  return <>
    <Field label="Repository on GitHub"><input {...RAW} data-testid="swarm-build-repo" style={input} value={work.repo}
      onChange={(e) => onChange({ repo: e.target.value, machine: "" })} placeholder="acme/app" /></Field>
    <Field label="Its folder on your computer"><input {...RAW} data-testid="swarm-build-checkout" style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.checkout}
      onChange={(e) => onChange({ checkout: e.target.value, machine: "" })} placeholder="/home/you/app" /></Field>
    {found.length > 0 && <button style={btnSecondary({ marginTop: 10 })} onClick={() => setTyped(false)}>Pick from a list</button>}
  </>;
}

/** The check: one of those its computer found for the folder, or typed.
 *  finds: left empty, that computer finds it itself and sees it pass first. */
export function Check({ work, onChange, testId, finds }: { work: Work; onChange: (check: string) => void; testId: string; finds?: boolean }) {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const [typed, setTyped] = useState(false);
  const found = (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => m.repos ?? [])
    .find((r) => r.path === work.checkout.trim())?.checks ?? [];
  const label = "The check each change must pass";
  if ((found.length || finds) && !typed) {
    const own = !!work.check && !found.some((c) => c.run === work.check);
    const short = (run: string) => run.includes(" -m pytest") ? "pytest" : run.length > 40 ? `${run.slice(0, 39)}…` : run;
    return (
      <Field label={label} hint={work.check || (finds ? "In any language: it reads the build files, the docs and the CI, tries, and takes only a command it saw pass. A few minutes, once." : undefined)}>
        <select data-testid={testId} aria-label={label} style={input} value={work.check}
          onChange={(e) => { if (e.target.value === "\0") setTyped(true); else onChange(e.target.value); }}>
          {finds ? <option value="">Your computer finds it</option> : !work.check && <option value="" disabled>Pick one</option>}
          {own && <option value={work.check}>{short(work.check)} · in use</option>}
          {found.map((c) => <option key={c.run} value={c.run}>{short(c.run)}{c.note ? ` · ${c.note}` : ""}</option>)}
          <option value={"\0"}>Another command…</option>
        </select>
      </Field>
    );
  }
  return (
    <Field label={label} hint="Runs on a clean copy without a network. What gets the dependencies stands before ::">
      <input {...RAW} data-testid={testId} style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.check}
        onChange={(e) => onChange(e.target.value)} placeholder="npm ci :: npm test" />
    </Field>
  );
}

/** What was asked, to be signed on ``machine`` (any of one's own, when it is not known). */
export function Sent({ swarm, id, machine, words, open, to, program }: {
  swarm: string; id: string; machine?: string; words: string; open: string; to: string; program?: boolean }) {
  return (
    <div data-testid="swarm-build-sent" style={{ ...rowsCard, padding: 16, marginTop: 18 }}>
      <p style={{ margin: "0 0 6px", fontSize: 17, fontWeight: 600 }}>One signature to go</p>
      <p style={{ margin: "0 0 14px", color: C.mut, fontSize: 14, lineHeight: 1.5 }}>{words}</p>
      <SignOnLaptop key={id} swarm={swarm} request={id} machine={machine} />
      <button style={btnSecondary({ marginTop: 14 })} data-testid={program ? "swarm-build-open-program" : "swarm-build-open-swarm"} onClick={() => navigate(to)}>{open}</button>
    </div>
  );
}

export function Page({ title, words, back, children }: { title: string; words?: string; back?: { label: string; to: string }; children: React.ReactNode }) {
  const usual = useBack(), to = back ?? usual;
  return (
    <div data-testid="swarm-build" style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <BackLink onClick={() => navigate(to.to)}>{to.label}</BackLink>
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>{title}</h1>
      {words && <p style={{ margin: 0, fontSize: 14, color: C.mut, lineHeight: 1.5 }}>{words}</p>}
      {children}
    </div>
  );
}
