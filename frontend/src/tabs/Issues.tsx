// GitHub issues as work: which of your computer's repositories take them, and
// turning it on. One signature turns it on; every issue labelled axor:ready
// then asks for a signature of its own (axor-wrap's agents/issues_here).
// #/govern/swarm/issues.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type SwarmAsk } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { useBack } from "../backLink";
import { navigate } from "../router";
import { BackLink } from "./ProgramLive";
import { EMPTY, Field, NO_WORK, RAW, Where, input, rememberCheck, toSpec, type Work } from "./SwarmBuild";

/** The swarms that only carry this request: not work, so not in the list. */
export const ISSUES = "issues-";
const swarmOf = (repo: string) => (ISSUES + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 64);

export function Issues() {
  const back = useBack();
  const q = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000 });
  const [work, setWork] = useState<Work>(NO_WORK);
  const [agent, setAgent] = useState("claude-code");
  const [sent, setSent] = useState<{ id: string; swarm: string; on: boolean } | null>(null);
  const [error, setError] = useState("");
  const taken = (q.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => (m.repos ?? []).filter((r) => r.issues));
  const ask = (repo: string, body: SwarmAsk) => {
    setError("");
    api.swarmAsk(swarmOf(repo), body).then((r) => setSent({ id: r.id, swarm: swarmOf(repo), on: body.kind === "issues" && body.on }),
      (e: Error) => setError(errorWords(e.message)));
  };
  const on = () => {
    const spec = toSpec(EMPTY), codex = agent === "codex";
    rememberCheck(work.checkout.trim(), work.check.trim());
    ask(work.repo.trim(), { kind: "issues", on: true, repo: work.repo.trim(), checkout: work.checkout.trim(), check: work.check.trim(),
      spec: { ...spec, variants: { default: codex ? { runtime: "codex", provider: "openai" } : { runtime: "claude-code", provider: "anthropic" } } } });
  };
  const missing = !work.repo.trim() || !work.checkout.trim() ? "pick the repository" : !work.check.trim() ? "give the check each change must pass" : null;
  return (
    <div data-testid="issues" style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <BackLink onClick={() => navigate(back.to)}>{back.label}</BackLink>
      <h1 style={{ margin: "0 0 4px", fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>GitHub issues</h1>
      <p style={{ margin: 0, fontSize: 14, color: C.mut, lineHeight: 1.5 }}>
        Label an issue <code style={{ fontFamily: MONO }}>axor:ready</code> and it comes to your phone. Sign it, and one agent writes the change,
        another reviews it, and you get a pull request. Up to five issues at a time.</p>
      {taken.length > 0 && <>
        <SectionHead style={{ marginTop: 22 }}>Taking issues</SectionHead>
        <div className="rows-card" style={rowsCard} data-testid="issues-taken">
          {taken.map((r, i) => (
            <div key={r.path} style={{ display: "flex", gap: 10, alignItems: "center", borderTop: i ? rowLine : "none", padding: "12px 16px" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{r.label}</span>
                <span style={{ display: "block", fontSize: 13, color: r.issues!.error ? C.red : C.mut, marginTop: 2, overflowWrap: "anywhere" }}>
                  {r.issues!.error || r.issues!.check}</span>
              </span>
              {r.issues!.error && <Pill tone="red">not working</Pill>}
              <button style={btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 })} data-testid="issues-off"
                onClick={() => ask(r.label, { kind: "issues", on: false, repo: r.label })}>Turn off</button>
            </div>
          ))}
        </div>
      </>}
      {sent ? (
        <div data-testid="issues-sent" style={{ ...rowsCard, padding: 16, marginTop: 18 }}>
          <p style={{ margin: "0 0 10px", fontSize: 15 }}>{sent.on ? "One signature turns it on:" : "One signature turns it off:"}</p>
          <SignOnLaptop key={sent.id} swarm={sent.swarm} request={sent.id} />
          <button style={btnSecondary({ marginTop: 14 })} onClick={() => { setSent(null); setWork(NO_WORK); void q.refetch(); }}>Done</button>
        </div>
      ) : <>
        {taken.length > 0 && <SectionHead style={{ marginTop: 26 }}>Another repository</SectionHead>}
        <Where work={work} onChange={(next) => setWork((w) => ({ ...w, ...next }))} />
        <Field label="The check each change must pass" hint="Runs on your computer without a network.">
          <input {...RAW} data-testid="issues-check" style={{ ...input, fontFamily: MONO, fontSize: 15 }} value={work.check}
            onChange={(e) => setWork({ ...work, check: e.target.value })} placeholder="pytest -q" />
        </Field>
        <Field label="Who works on them">
          <select aria-label="agent" style={input} value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="claude-code">Claude Code</option><option value="codex">Codex</option>
          </select>
        </Field>
        <div style={{ marginTop: 22 }}>
          {missing && <p style={{ fontSize: 14, color: C.mut, margin: "0 0 10px" }}>{missing}</p>}
          <button data-testid="issues-on" className="kit-page-action" style={btnPrimary()} disabled={!!missing} onClick={on}>Take its issues</button>
        </div>
      </>}
      {error && <p style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </div>
  );
}
