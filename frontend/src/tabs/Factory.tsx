// The factory: label a GitHub issue, and it is led to a pull request ready to
// merge. For each repository the owner says once, signed, how its issues are
// worked on: by default an agent reads it and decides between one agent, a tree
// (plan, build, review, mend) and a swarm; a label on an issue says it instead.
// The laptop does the rest by itself (axor-wrap's agents/factory): CI and
// comments go back to the agent, its questions go to the issue. #/factory.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type FactoryMode, type SwarmAsk } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { Field, NO_WORK, RAW, Where, input, rememberCheck, type Work } from "./SwarmBuild";
import { FACTORY, WorkRows, useWork } from "./SwarmLive";

const swarmOf = (repo: string) => (FACTORY + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 56);
const MODES: [FactoryMode, string, string][] = [
  ["auto", "It decides", "An agent reads the issue and the code first, and picks one of these. A big one is split into parts."],
  ["single", "One agent", "Typos and small, clear changes. The cheapest."],
  ["tree", "Tree", "One agent plans, builds, reviews its own change and mends it."],
  ["swarm", "Swarm", "One agent writes, another reviews, back and forth. The most careful, and it costs the most."]];

export function Factory() {
  const q = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000 });
  const listed = useWork(true).rows;
  const [work, setWork] = useState<Work>(NO_WORK);
  const [mode, setMode] = useState<FactoryMode>("auto");
  const [agent, setAgent] = useState("claude-code"), [model, setModel] = useState("");
  const [sent, setSent] = useState<{ id: string; swarm: string; on: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const made = (q.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => (m.repos ?? []).flatMap((r) => r.factory ? [{ path: r.path, ...r.factory }] : []));
  const now = new Map(made.flatMap((r) => r.open.map((x) => [x.program, x] as const)));
  const rows = listed.map((r) => {
    const stage = now.get(r.id)?.stage;
    return stage === "asks" ? { ...r, state: ["amber", "asks you"] as typeof r.state }
      : stage === "stuck" ? { ...r, state: ["red", "needs you"] as typeof r.state } : r;
  });
  const ask = (repo: string, body: SwarmAsk) => {
    setError("");
    api.swarmAsk(swarmOf(repo), body).then((r) => setSent({ id: r.id, swarm: swarmOf(repo), on: body.kind === "factory" && body.on }),
      (e: Error) => setError(errorWords(e.message)));
  };
  const on = () => {
    rememberCheck(work.checkout.trim(), work.check.trim());
    ask(work.repo.trim(), { kind: "factory", on: true, repo: work.repo.trim(), checkout: work.checkout.trim(), check: work.check.trim(), mode,
      agent: { runtime: agent, provider: agent === "codex" ? "openai" : "anthropic", ...(model.trim() ? { model: model.trim() } : {}) } });
  };
  const change = (r: (typeof made)[number]) => {
    setWork({ ...NO_WORK, repo: r.repo, checkout: r.path, check: r.check });
    setMode(MODES.some(([m]) => m === r.mode) ? r.mode as FactoryMode : "auto"); setAdding(true); setSent(null);
  };
  const missing = !work.repo.trim() || !work.checkout.trim() ? "pick the repository" : !work.check.trim() ? "give the check each change must pass" : null;
  const code = (x: string) => <code style={{ fontFamily: MONO, whiteSpace: "nowrap" }}>{x}</code>;
  const small = { padding: "6px 12px", minHeight: 36, fontSize: 14 };
  return (
    <div data-testid="factory" style={{ maxWidth: 720, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>Factory</h1>
      <p style={{ margin: 0, fontSize: 14, color: C.mut, lineHeight: 1.5 }}>Label an issue, and it is led to a pull request ready to merge. A red CI or your comment sends it back; an agent's question comes to the issue.</p>
      {rows.length > 0 && <><SectionHead style={{ marginTop: 22 }}>Issues</SectionHead><WorkRows rows={rows} /></>}
      {made.length > 0 && <>
        <SectionHead style={{ marginTop: 22 }} right={!adding && !sent ? <button data-testid="factory-add" style={btnSecondary(small)}
          onClick={() => { setWork(NO_WORK); setAdding(true); }}>Add</button> : undefined}>Repositories</SectionHead>
        <div className="rows-card" style={rowsCard} data-testid="factory-repos">
          {made.map((r, i) => (
            <div key={r.path} style={{ borderTop: i ? rowLine : "none", padding: "12px 16px" }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{r.repo}</span>
                <Pill tone={r.error ? "red" : "green"}>{r.error ? "not working" : MODES.find(([m]) => m === r.mode)?.[1] ?? r.mode}</Pill>
              </div>
              <div style={{ fontSize: 13, color: r.error ? C.red : C.mut, marginTop: 4, overflowWrap: "anywhere", lineHeight: 1.45 }}>
                {r.error || r.check}{r.open.length > 0 && <><br />Now: {r.open.map((x) => `#${x.issue}${x.stage === "deciding" ? " (being read)" : ""}`).join(", ")}</>}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button style={btnSecondary(small)} data-testid="factory-change" onClick={() => change(r)}>Change</button>
                <button style={btnSecondary(small)} data-testid="factory-off" onClick={() => ask(r.repo, { kind: "factory", on: false, repo: r.repo })}>Turn off</button>
              </div>
            </div>
          ))}
        </div>
      </>}
      {sent ? (
        <div data-testid="factory-sent" style={{ ...rowsCard, padding: 16, marginTop: 18 }}>
          <p style={{ margin: "0 0 10px", fontSize: 15 }}>{sent.on ? "One signature turns it on:" : "One signature turns it off:"}</p>
          <SignOnLaptop key={sent.id} swarm={sent.swarm} request={sent.id} />
          <button style={btnSecondary({ marginTop: 14 })} onClick={() => { setSent(null); setAdding(false); setWork(NO_WORK); void q.refetch(); }}>Done</button>
        </div>
      ) : (adding || (q.isSuccess && !made.length)) && <>
        <Where work={work} onChange={(next) => setWork((w) => ({ ...w, ...next }))} />
        <Field label="The check each change must pass" hint="Runs on your computer without a network.">
          <input {...RAW} data-testid="factory-check" style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.check}
            onChange={(e) => setWork({ ...work, check: e.target.value })} placeholder="pytest -q" />
        </Field>
        <fieldset style={{ border: "none", padding: 0, margin: "18px 0 0" }}>
          <legend style={{ fontSize: 14, fontWeight: 600, padding: 0, marginBottom: 6 }}>How an issue is worked on</legend>
          <div style={rowsCard}>
            {MODES.map(([m, title, words], i) => (
              <label key={m} style={{ display: "flex", gap: 12, padding: "12px 16px", borderTop: i ? rowLine : "none", cursor: "pointer" }}>
                <input type="radio" name="mode" data-testid={`factory-mode-${m}`} checked={mode === m} onChange={() => setMode(m)} style={{ marginTop: 3, accentColor: C.steel }} />
                <span><span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{title}</span>
                  <span style={{ display: "block", fontSize: 13, color: C.mut, lineHeight: 1.45 }}>{words}</span></span>
              </label>
            ))}
          </div>
          <p style={{ fontSize: 13, color: C.mut, lineHeight: 1.6, margin: "8px 0 0" }}>
            {code("axor:ready")} works this way. {code("axor:single")}, {code("axor:tree")} or {code("axor:swarm")} says otherwise for that issue.</p>
        </fieldset>
        <Field label="Agent">
          <span style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8 }}>
            <select aria-label="agent" style={input} value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="claude-code">Claude Code</option><option value="codex">Codex</option>
            </select>
            <input {...RAW} aria-label="model" style={input} value={model} onChange={(e) => setModel(e.target.value)} placeholder="its usual model" />
          </span>
        </Field>
        <div style={{ marginTop: 22 }}>
          {missing && <p style={{ fontSize: 14, color: C.mut, margin: "0 0 10px" }}>{missing}</p>}
          <button data-testid="factory-on" className="kit-page-action" style={btnPrimary()} disabled={!!missing} onClick={on}>Turn it on</button>
        </div>
      </>}
      {error && <p style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </div>
  );
}
