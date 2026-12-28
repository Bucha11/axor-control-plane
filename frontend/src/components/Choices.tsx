// Who works in a swarm, on whose computers and for how much: the same choices
// for one swarm (New swarm) and for those to come (its settings). They make the
// lanes its lead starts agents in; the lanes themselves can be changed too.
import { useMemo, useState } from "react";
import { lanes as L } from "@axor/client";
import type { AgentTemplate, CompositionBody, Machine } from "../api";
import { C, btnSecondary } from "../theme";
import { Field, Group, RAW, RUNS, input } from "../tabs/SwarmBuild";
import { Computers } from "./Computers";
import { Composed, LanesEditor, type Draft } from "./Lanes";
import { rowLine } from "./Look";

type Crew = Record<string, { on: boolean; model: string }>;
export interface Choice {
  crew: Crew | null;            // null: what the computer has
  leads: string;
  reviewer: string;             // "": the one that leads
  most: string;                 // agents at once; "": the usual
  spend: string;                // tokens in all; "": the usual for as many agents
  own: Draft | null;            // lanes changed by hand; null: those that come of the ticks
  hosts: string[];              // the other computers ``own`` was made with
}
const USUAL: Choice = { crew: null, leads: "", reviewer: "", most: "", spend: "", own: null, hosts: [] };
const AGENTS = 8, EACH = 500_000;        // agents at once, and tokens for each of them, when nothing else is said

/** The lanes that come of what is ticked. */
function lanesOf(crew: Crew, lead: string, reviewer: string, agents: number, tokens: number, near: string[]): Draft {
  const of = (r: string) => L.agent(r, crew[r].on ? crew[r].model : "");
  return L.usual({ writers: RUNS.map(([r]) => r).filter((r) => crew[r].on).map(of), lead: of(lead), reviewer: of(reviewer || lead), agents, tokens, near });
}

/** The ticks a draft came of, or null when its lanes were changed by hand. */
function ticksOf(d: Draft): { crew: Crew; leads: string; reviewer: string } | null {
  const of = (t?: AgentTemplate) => t?.runtime ?? "", leads = of(d.templates[d.lead]);
  const crew = Object.fromEntries(RUNS.map(([r]) => [r, { on: r in d.lanes, model: d.templates[d.lanes[r]?.template]?.model ?? "" }]));
  if (!crew[leads]?.on) return null;
  const reads = of(d.templates[d.lanes[d.review]?.template]), reviewer = reads === leads ? "" : reads;
  if (reviewer && !crew[reviewer]) return null;
  const near = d.lanes[leads].hosts.filter((h) => h !== L.SELF);
  return L.sameSpec(L.specOf(lanesOf(crew, leads, reviewer, d.agents, d.run_tokens, near)), L.specOf({ ...d, rest: {} })) ? { crew, leads, reviewer } : null;
}

/** The choices a spec came of. ``there``: the other computers there are now;
 *  one that was removed since is in no lane any more. */
export function choiceOf(body: CompositionBody, there: string[]): { choice: Choice; near: string[] | null } {
  const was = L.draftOf(body), named = [...new Set(Object.values(was.lanes).flatMap((l) => l.hosts))].filter((h) => h !== L.SELF);
  const hosts = named.filter((h) => there.includes(h)), now = L.hostsNow(was, named, hosts), ticks = ticksOf(now);
  return { near: there.length ? hosts : null,
    choice: ticks ? { ...USUAL, ...ticks, most: String(now.agents), spend: L.sayTokens(now.run_tokens) } : { ...USUAL, own: now, hosts } };
}

/** ``kept``: the settings it starts with. ``fixed``: they are of this
 *  repository, and so are the computers in them. */
export function useChoices(kept: CompositionBody | undefined, fixed: boolean, here: Machine | undefined, repo: string) {
  const there = (here?.repos?.find((r) => r.label.toLowerCase() === repo.toLowerCase())?.neighbours ?? []).map((n) => n.name).join(" ");
  const start = useMemo(() => {
    const got = kept ? choiceOf(kept, there.split(" ").filter(Boolean)) : { choice: USUAL, near: null };
    return fixed ? got : { ...got, near: null };
  }, [kept, fixed, there]);
  const [picked, setChoice] = useState<Choice | null>(null);             // null: as the settings say
  const [ticked, setNear] = useState<string[] | null>(null);             // the other computers; null: not chosen here
  const choice = picked ?? start.choice, near = ticked ?? start.near;

  const has = (r: string) => !here || here.agents.includes(r);
  const first = RUNS.map(([r]) => r).find(has) ?? "claude-code";
  const crew: Crew = choice.crew ?? Object.fromEntries(RUNS.map(([r]) => [r, { on: r === first, model: "" }]));
  const on = RUNS.map(([r]) => r).filter((r) => crew[r].on);
  const lead = on.includes(choice.leads) ? choice.leads : on[0];
  const agents = choice.most ? Number(choice.most) : AGENTS, tokens = choice.spend ? L.readTokens(choice.spend) : EACH * (agents || AGENTS);
  // what is ticked is in the lanes: a computer that went is in none of them
  const own = choice.own && L.hostsNow(choice.own, choice.hosts, near ?? []);
  const lanes = own ?? (lead ? lanesOf(crew, lead, choice.reviewer, agents, tokens, near ?? []) : null);
  const lacks = lanes && [lanes.lead, ...Object.values(lanes.lanes).filter((l) => l.hosts.includes(L.SELF)).map((l) => l.template)]
    .map((k) => lanes.templates[k]?.runtime ?? "").find((r) => !!r && !has(r));
  const problem = (!lanes ? "tick who works on it" : L.lanesProblem(lanes))
    ?? (lacks ? `${RUNS.find(([r]) => r === lacks)?.[1] ?? lacks} is not on ${here!.host}` : null);
  return { choice, setChoice, near, setNear, changed: picked !== null, has, crew, on, lead, agents, tokens, own, lanes, problem, here, repo };
}

/** ``at``: whose computers these are, a new one starts them anew; null: no
 *  repository, and so no other computers. */
export function Choices({ k, at }: { k: ReturnType<typeof useChoices>; at: string | null }) {
  const { choice: c, crew, on, own, lanes, has, here, agents, tokens } = k;
  const set = (next: Partial<Choice>) => k.setChoice({ ...c, ...next });
  return <>
    {!own && <><Group title="Who works on it" note={on.length > 1 ? "The lead gives each piece to one of them. If it matters which, give each its files under Change the lanes." : undefined}>
      {RUNS.map(([r, title], i) => (
        <div key={r} data-testid={`swarm-build-runs-${r}`} style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 14px", borderTop: i ? rowLine : "none", opacity: has(r) || crew[r].on ? 1 : 0.55 }}>
          <label style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, minWidth: 0, minHeight: 44, cursor: "pointer", fontSize: 15 }}>
            <input type="checkbox" data-testid={`swarm-build-on-${r}`} checked={crew[r].on} disabled={!has(r) && !crew[r].on}
              onChange={(e) => set({ crew: { ...crew, [r]: { ...crew[r], on: e.target.checked } } })} style={{ width: 18, height: 18, accentColor: C.steel }} />
            <span>{title}{!has(r) && <span style={{ display: "block", fontSize: 13, color: C.mut }}>not on {here!.host}</span>}</span></label>
          {crew[r].on && <input {...RAW} aria-label={`${title}: model`} style={{ ...input, flex: 1, minWidth: 0 }} value={crew[r].model} placeholder="its usual model"
            onChange={(e) => set({ crew: { ...crew, [r]: { ...crew[r], model: e.target.value.trim() } } })} />}
        </div>))}
    </Group>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "0 8px" }}>
      {on.length > 1 && <Field label="Who leads"><select data-testid="swarm-build-lead" style={input} value={k.lead} onChange={(e) => set({ leads: e.target.value })}>
        {on.map((r) => <option key={r} value={r}>{RUNS.find(([x]) => x === r)![1]}</option>)}</select></Field>}
      <Field label="Who reviews the whole"><select data-testid="swarm-build-reviewer" style={input} value={c.reviewer} onChange={(e) => set({ reviewer: e.target.value })}>
        <option value="">{on.length > 1 ? "As the lead" : "The same"}</option>
        {RUNS.map(([r, title]) => <option key={r} value={r} disabled={!has(r)}>{title}</option>)}</select></Field>
      <Field label="Agents at once"><input {...RAW} data-testid="swarm-build-most" inputMode="numeric" style={input} value={c.most} placeholder={String(AGENTS)}
        onChange={(e) => set({ most: e.target.value.trim() })} /></Field>
      <Field label="Tokens in all"><input {...RAW} data-testid="swarm-build-tokens" style={input} value={c.spend} placeholder={L.sayTokens(EACH * (agents || AGENTS))}
        onChange={(e) => set({ spend: e.target.value })} /></Field>
    </div></>}

    {at !== null && <Computers key={at} repo={k.repo} here={here} ticked={k.near} onTick={k.setNear} />}

    {lanes && <Group plain title="Lanes" note={own ? undefined : "The lead puts each piece in a lane. The lane says who does it, where and how much it may take: the lead cannot change that."}>
      {own ? <LanesEditor d={own} onChange={(d) => set({ own: d, hosts: k.near ?? [] })} near={k.near ?? []} /> : <Composed c={L.viewOf({ ...lanes, agents: agents || 0, run_tokens: tokens || 0 })} />}
      <button type="button" data-testid="swarm-build-lanes" style={btnSecondary({ marginTop: 10 })} disabled={!own && !!L.lanesProblem(lanes)}
        onClick={() => set({ own: own ? null : lanes, hosts: k.near ?? [] })}>{own ? "Back to the usual lanes" : "Change the lanes"}</button></Group>}
  </>;
}
