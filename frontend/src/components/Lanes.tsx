// The lanes of a swarm that an agent leads: whom it may start, on whose
// computer, how many at once and for how many tokens. The lead names a lane for
// each piece and has no say in what the lane is. The numbers come from
// @axor/client's lanes, which counts as axor-core's kernel/composition.py does.
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { lanes as L } from "@axor/client";
import type { AgentTemplate, ComposedView } from "../api";
import { C, MONO, SANS, btnSecondary } from "../theme";
import { Pill, rowLine, rowsCard } from "./Look";

export type Draft = L.Draft;
export const RUNTIME: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };
export const hostWords = (h: string) => h === L.SELF ? "the lead's computer" : h;

const RAW = { autoCapitalize: "none", autoCorrect: "off", autoComplete: "off", spellCheck: false } as const;
const box: React.CSSProperties = { width: "100%", minWidth: 0, boxSizing: "border-box", background: C.panel, color: C.text,
  border: `1px solid ${C.line}`, borderRadius: 10, padding: "9px 11px", minHeight: 42, fontFamily: SANS, fontSize: 16 };
const mut: React.CSSProperties = { fontSize: 13, color: C.mut, lineHeight: 1.45 };
const cols = (min: number): React.CSSProperties => ({ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 10 });
const chip = (on: boolean): React.CSSProperties => ({ border: `1px solid ${on ? C.steel : C.line}`, background: on ? C.steel : "transparent",
  color: on ? "#fff" : C.text, borderRadius: 999, padding: "7px 13px", minHeight: 36, fontSize: 14, cursor: "pointer", fontFamily: SANS });
const list = (s: string) => [...new Set(s.split(/[\s,]+/).filter(Boolean))];

/** Each lane with what it runs, how many of it work, its tokens and its
 *  computers; and what the lead asked for last, with the answer it got. */
export function Composed({ c, live }: { c: ComposedView; live?: boolean }) {
  const refused = (c.decided ?? []).filter((x) => x.kind === "SPAWN_REFUSED").slice().reverse();
  const at = c.live !== undefined;
  return (
    <div data-testid="lanes">
      <p data-testid="lanes-all" style={{ ...mut, margin: "0 4px 8px" }}>
        {at ? `${live === false ? 0 : c.live} of ${c.agents} agents at once` : `Up to ${c.agents} agents at once`}, the lead counted
        {" · "}{at ? `${c.starts ?? 0} of ${c.spawns_total} starts` : `${c.spawns_total} starts in all`}
        {" · "}{at ? `${L.sayTokens(c.used ?? 0)} of ` : ""}{L.sayTokens(c.run_tokens)} tokens</p>
      <div className="rows-card" style={rowsCard}>
        {c.lanes.map((l, i) => {
          const now = live === false ? 0 : l.live ?? 0, full = now >= l.cap, spent = (l.used ?? 0) >= l.tokens;
          return (
            <div key={l.name} data-testid={`lane-${l.name}`} style={{ borderTop: i ? rowLine : "none", padding: "11px 16px" }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 14.5, overflowWrap: "anywhere" }}><b>{l.name}</b>{" "}
                  <span style={mut}>{[RUNTIME[l.runs] ?? l.runs, l.model, l.reads ? "only reads" : l.into.length ? `starts others in ${l.into.join(", ")}` : ""].filter(Boolean).join(" · ")}</span></span>
                {l.held ? <Pill tone="amber">held</Pill> : at && spent ? <Pill tone="amber">no tokens left</Pill> : at && full ? <Pill tone="blue">full</Pill> : null}</div>
              <div style={{ ...mut, marginTop: 3, overflowWrap: "anywhere" }}>
                {at ? `${now} of ${l.cap} at work` : `up to ${l.cap} at once`} · {at ? `${L.sayTokens(l.used ?? 0)} of ` : ""}{L.sayTokens(l.tokens)} tokens
                {" · "}{l.hosts.map(hostWords).join(", then ")}
                {l.paths.join() !== "**" && !l.reads && <> · <span style={{ fontFamily: MONO, fontSize: 12 }}>{l.paths.join(", ")}</span></>}</div>
            </div>);
        })}
      </div>
      {refused.length > 0 && <details data-testid="lanes-refused" style={{ ...mut, marginTop: 8 }}>
        <summary style={{ cursor: "pointer", padding: "4px" }}>What the lead asked for and did not get ({refused.length})</summary>
        <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>{refused.map((x, i) => <li key={i} style={{ overflowWrap: "anywhere" }}>{x.who ? `${x.who}, ` : ""}{x.lane}: {x.why}</li>)}</ul></details>}
    </div>
  );
}

/** A value typed freely and read when it makes sense: half a word is no zero. */
function Typed<T>({ value, say, read, onChange, ...rest }: { value: T; say: (v: T) => string; read: (s: string) => T; onChange: (v: T) => void }
  & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(say(value)), [was, setWas] = useState(value);
  if (!Object.is(was, value)) { setWas(value); if (!Object.is(read(text), value)) setText(say(value)); }
  return <input {...RAW} {...rest} style={{ ...box, ...rest.style }} value={text} onChange={(e) => { setText(e.target.value); const v = read(e.target.value); setWas(v); onChange(v); }} />;
}
const whole = (s: string) => /^\s*\d+\s*%?\s*$/.test(s) ? parseInt(s, 10) : NaN;
const num = (n: number) => Number.isFinite(n) ? String(n) : "";

function Part({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <label style={{ display: "block", minWidth: 0 }}><span style={{ display: "block", fontSize: 13, color: C.mut, marginBottom: 4 }}>{label}</span>{children}
    {hint && <span style={{ ...mut, display: "block", marginTop: 3, color: C.text }}>{hint}</span>}</label>;
}

/** What an agent runs; a template of another make than the two stays as it is. */
function Runs({ name, what, onChange }: { name: string; what: AgentTemplate | undefined; onChange: (t: AgentTemplate) => void }) {
  const runtime = what?.runtime ?? "";
  return (
    <div style={cols(150)}>
      <select aria-label={`${name}: agent`} style={box} value={runtime} onChange={(e) => onChange(L.agent(e.target.value))}>
        {!(runtime in RUNTIME) && <option value={runtime}>{runtime || "Pick one"}</option>}
        {Object.entries(RUNTIME).map(([r, title]) => <option key={r} value={r}>{title}</option>)}</select>
      <input {...RAW} aria-label={`${name}: model`} style={box} value={what?.model ?? ""} placeholder="its usual model"
        onChange={(e) => { const { model: _m, ...rest } = what ?? L.agent("claude-code"), model = e.target.value.trim(); onChange(model ? { ...rest, model } : rest); }} />
    </div>
  );
}

/** A lane's name, taken when it is left: on the way it may be another lane's. */
function Name({ name, taken, onChange }: { name: string; taken: string[]; onChange: (to: string) => void }) {
  const [text, setText] = useState(name);
  const done = () => { const to = text.trim().toLowerCase().replace(/\s+/g, "-"); if (to && to !== name && !taken.includes(to)) onChange(to); else setText(name); };
  return <input {...RAW} aria-label="lane name" style={{ ...box, fontWeight: 600 }} value={text} onChange={(e) => setText(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />;
}

/** ``near``: colleagues' computers a lane may be given. ``signed``: the
 *  templates in force, whose meaning stays. */
export function LanesEditor({ d, onChange, near, signed = {} }: { d: Draft; onChange: (d: Draft) => void; near: string[]; signed?: Record<string, AgentTemplate> }) {
  const names = Object.keys(d.lanes), sum = Object.values(d.lanes).reduce((n, l) => n + (l.tokens || 0), 0);
  const set = (k: string, l: Partial<L.Lane>) => onChange({ ...d, lanes: { ...d.lanes, [k]: { ...d.lanes[k], ...l } } });
  const into = (k: string, spawn_into: string[]) => set(k, { spawn_into, max_depth: L.depthOf(d, spawn_into) });
  const does = (k: string, what: string) => {
    const next = { ...d, review: what === "reads" ? k : d.review === k ? "" : d.review };
    const others = names.filter((x) => x !== k && x !== next.review && !d.lanes[x].spawn_into.length);
    const spawn_into = what === "leads" ? others : [];
    onChange({ ...next, lanes: { ...d.lanes, [k]: { ...d.lanes[k], spawn_into, max_depth: L.depthOf(d, spawn_into) } } });
  };
  const add = () => {
    let n = 1; while (names.includes(`lane-${n}`)) n++;
    const lane: L.Lane = { template: d.lead, share: 25, min: 1, tokens: Math.max(0, Math.min(15, 100 - sum)), paths: ["**"], hosts: [L.SELF], spawn_into: [], max_depth: 0, pool: "" };
    onChange({ ...d, lanes: { ...d.lanes, [`lane-${n}`]: lane } });
  };
  return (
    <div data-testid="lanes-edit" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12 }}>
      <div style={{ ...rowsCard, padding: 14, display: "grid", gap: 10 }}>
        <b style={{ fontSize: 15 }}>The whole</b>
        <div style={cols(130)}>
          <Part label="Agents at once"><Typed data-testid="lanes-agents" inputMode="numeric" value={d.agents} say={num} read={whole} onChange={(agents) => onChange({ ...d, agents })} /></Part>
          <Part label="Tokens in all"><Typed data-testid="lanes-tokens" value={d.run_tokens} say={(n) => Number.isFinite(n) ? L.sayTokens(n) : ""} read={L.readTokens} onChange={(run_tokens) => onChange({ ...d, run_tokens })} /></Part>
          <Part label="Starts in all"><Typed inputMode="numeric" value={d.spawns_total} say={(n) => n === "auto" ? "" : num(n)} read={(s): number | "auto" => s.trim() ? whole(s) : "auto"}
            placeholder={Number.isFinite(d.agents) ? String(Math.max(12, 6 * d.agents)) : ""} onChange={(spawns_total) => onChange({ ...d, spawns_total })} /></Part>
        </div>
        <Part label="The lead"><Runs name="the lead" what={d.templates[d.lead]} onChange={(t) => onChange(L.runs(d, "", t, signed))} /></Part>
        <span style={mut}>The lead has {Math.max(0, 100 - sum)}% of the tokens for itself: what the lanes leave.</span>
      </div>
      {names.map((k) => {
        const l = d.lanes[k], cap = L.capOf(l, d.agents), role = k === d.review ? "reads" : l.spawn_into.length ? "leads" : "writes";
        const hosts = [L.SELF, ...new Set([...near, ...l.hosts.filter((h) => h !== L.SELF)])];
        return (
          <div key={k} data-testid={`lanes-edit-${k}`} style={{ ...rowsCard, padding: 14, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <Name name={k} taken={names} onChange={(to) => onChange(L.renamed(d, k, to))} />
              {names.length > 1 && <button aria-label={`Remove lane ${k}`} style={btnSecondary({ padding: "8px 10px" })} onClick={() => onChange(L.without(d, k))}><X size={15} /></button>}</div>
            <Runs name={k} what={d.templates[l.template]} onChange={(t) => onChange(L.runs(d, k, t, signed))} />
            <Part label="Its agents"><select aria-label={`${k}: its agents`} style={box} value={role} onChange={(e) => does(k, e.target.value)}>
              <option value="writes">write the code</option><option value="reads">only read; one of them reviews the whole</option><option value="leads">lead a part and start others</option></select></Part>
            {role === "leads" && <div role="group" aria-label={`${k}: starts others in`}><div style={{ ...mut, marginBottom: 5 }}>They start others in</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{names.filter((x) => x !== k).map((x) => { const on = l.spawn_into.includes(x); return (
                <button key={x} type="button" aria-pressed={on} style={chip(on)} disabled={on && l.spawn_into.length === 1}
                  onClick={() => into(k, on ? l.spawn_into.filter((y) => y !== x) : [...l.spawn_into, x])}>{x}</button>); })}</div></div>}
            <div style={cols(110)}>
              <Part label="Share of agents, %" hint={Number.isFinite(cap) ? <span data-testid={`lanes-cap-${k}`}>{cap ? `up to ${cap} at once` : "nobody"}</span> : undefined}>
                <Typed aria-label={`${k}: share of agents`} inputMode="numeric" value={l.share} say={num} read={whole} onChange={(share) => set(k, { share })} /></Part>
              <Part label="At least"><Typed aria-label={`${k}: at least`} inputMode="numeric" value={l.min} say={num} read={(s) => s.trim() ? whole(s) : 0} onChange={(min) => set(k, { min })} /></Part>
              <Part label="Share of tokens, %" hint={Number.isFinite(L.tokensOf(l, d.run_tokens)) ? L.sayTokens(L.tokensOf(l, d.run_tokens)) : undefined}>
                <Typed aria-label={`${k}: share of tokens`} inputMode="numeric" value={l.tokens} say={num} read={whole} onChange={(tokens) => set(k, { tokens })} /></Part>
            </div>
            <div role="group" aria-label={`${k}: computers`}><div style={{ ...mut, marginBottom: 5 }}>Computers, the first with room takes the next agent</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{hosts.map((h) => { const n = l.hosts.indexOf(h); return (
                <button key={h} type="button" aria-pressed={n >= 0} style={chip(n >= 0)} onClick={() => set(k, { hosts: n >= 0 ? l.hosts.filter((x) => x !== h) : [...l.hosts, h] })}>
                  {n >= 0 && l.hosts.length > 1 ? `${n + 1}. ` : ""}{hostWords(h)}</button>); })}</div></div>
            {role !== "reads" && <Part label="Files they may change"><Typed aria-label={`${k}: files`} style={{ fontFamily: MONO, fontSize: 14 }} value={l.paths} say={(p) => p.join(", ")} read={list}
              onChange={(paths) => set(k, { paths })} /></Part>}
            {names.length > 1 && <Part label="Lends its free places to lanes with the same word here"><input {...RAW} aria-label={`${k}: pool`} style={box} value={l.pool} placeholder="none"
              onChange={(e) => set(k, { pool: e.target.value.trim().toLowerCase() })} /></Part>}
          </div>);
      })}
      <div><button type="button" data-testid="lanes-add" style={btnSecondary()} onClick={add}><Plus size={14} /> Another lane</button></div>
      <div style={{ ...rowsCard, padding: 14, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 10 }}>
        <b style={{ fontSize: 15 }}>Files that are only one lane's</b>
        <span style={mut}>Whatever the lead says, a piece with such files goes to that lane or does not start.</span>
        {d.assign.map((a, i) => { const put = (next: Partial<typeof a>) => onChange({ ...d, assign: d.assign.map((x, j) => j === i ? { ...x, ...next } : x) }); return (
          <div key={i} data-testid={`lanes-rule-${i}`} style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Typed aria-label="files" style={{ fontFamily: MONO, fontSize: 14, flex: 2 }} value={a.paths} say={(p) => p.join(", ")} read={list} placeholder="migrations/**" onChange={(paths) => put({ paths })} />
            <select aria-label="lane" style={{ ...box, flex: 1 }} value={a.lane} onChange={(e) => put({ lane: e.target.value })}>
              {names.filter((k) => k === a.lane || (k !== d.review && !d.lanes[k].spawn_into.length)).map((k) => <option key={k}>{k}</option>)}</select>
            <button type="button" aria-label="Remove the rule" style={btnSecondary({ padding: "8px 10px" })} onClick={() => onChange({ ...d, assign: d.assign.filter((_, j) => j !== i) })}><X size={15} /></button></div>); })}
        <div><button type="button" data-testid="lanes-add-rule" style={btnSecondary()} disabled={!names.some((k) => k !== d.review && !d.lanes[k].spawn_into.length)}
          onClick={() => onChange({ ...d, assign: [...d.assign, { paths: [], lane: names.find((k) => k !== d.review && !d.lanes[k].spawn_into.length)! }] })}><Plus size={14} /> A rule</button></div>
      </div>
    </div>
  );
}
