// The factory's board: where every issue it leads is, what came back to its
// agent and why, what waits for a person, what it took. The laptop posts it
// every minute (axor-wrap's agents/factory, the plane's routers/factory_api);
// pausing and stopping need no signature, for they never go past what was
// signed; approving a plan and trying again do. #/factory, and #/factory/<board>/<issue> for one issue.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type FactoryBoard, type FactoryEvent, type FactoryIssue, type FactoryNode, type FactoryPast, type FactorySettings, type SwarmAsk } from "../api";
import { errorWords } from "../refusal";
import { navigate } from "../router";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { SignOnLaptop } from "../components/SignOnLaptop";
import { BackLink } from "./ProgramLive";
import { NO_WORK, rememberCheck, type Work } from "./SwarmBuild";
import { FACTORY } from "./SwarmLive";
import { FactorySettingsForm, WAYS } from "./FactorySettings";

const swarmOf = (repo: string) => (FACTORY + repo.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 56);
const small = { padding: "6px 12px", minHeight: 36, fontSize: 14 };
const STAGE: Record<FactoryIssue["stage"], [Tone, string]> = {
  deciding: ["blue", "being read"], working: ["blue", "working"], plan: ["amber", "plan to approve"], asks: ["amber", "asks you"],
  stuck: ["red", "needs you"], pr: ["green", "PR open"] };
const YOU = ["plan", "asks", "stuck"];
/** Work that came back to its agent. */
const BACK: Record<string, string> = { review: "The reviewer sent it back", returned: "The check sent it back", checks: "The last checks sent it back", ci: "CI on GitHub was red" };
const EVENTS: Record<string, string> = { taken: "Taken", decided: "Decided", round: "Started", pr: "Pull request opened", asks: "Asked you", plan: "Showed its plan",
  stuck: "Needs you", word: "You answered", stopped: "Stopped", again: "Started again", merged: "Merged", closed: "Closed", dropped: "Dropped", reads: "Another agent reviews", ...BACK };
const VERDICT: Record<string, [Tone, string]> = { reached: ["green", "reached"], context_lag: ["green", "reached"], misread: ["red", "misread the task"],
  belief_gap: ["amber", "thought it was done"], not_yet: ["gray", "not yet"], off_course: ["red", "off course"], refused: ["gray", "refused"] };

const NODE: Record<FactoryNode["state"], [Tone, string]> = { running: ["blue", "working"], checking: ["blue", "being checked"], merged: ["green", "merged"],
  refused: ["amber", "did not go in"], failed: ["red", "failed"], stopped: ["gray", "stopped"], empty: ["gray", "changed nothing"], asks: ["amber", "asks"] };
const KIND: Record<FactoryNode["kind"], string> = { root: "leads the whole", parent: "leads a part", leaf: "", neighbour: "on another computer" };

const way = (i: { way: string }) => WAYS.find(([m]) => m === i.way)?.[1] ?? i.way;
export const amount = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
const lasted = (s: number) => s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 129600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
const since = (at: number, to = Date.now() / 1000) => lasted(Math.max(0, to - at));
const middle = (of: number[]) => { const x = [...of].sort((a, b) => a - b), n = x.length; return n % 2 ? x[(n - 1) / 2] : (x[n / 2 - 1] + x[n / 2]) / 2; };
const each = (of: number[]) => String(Math.round(of.reduce((a, b) => a + b, 0) / of.length * 10) / 10);

export function Factory({ board, issue }: { board?: string; issue?: string }) {
  const q = useQuery({ queryKey: ["factory"], queryFn: api.factoryBoards, refetchInterval: 10_000 });
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 15_000 });
  const boards = (q.data?.boards ?? []).filter((b) => !b.off || b.issues.length);
  // turned on a moment ago: its first board comes within a minute
  const fresh = (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => (m.repos ?? [])
    .flatMap((r) => r.factory && !boards.some((b) => b.repo.toLowerCase() === r.factory!.repo.toLowerCase()) ? [r.factory.repo] : []));
  const [form, setForm] = useState<{ work: Work; settings: Partial<FactorySettings>; fixed: boolean } | null>(null);
  const [sent, setSent] = useState<{ id: string; swarm: string; on: boolean } | null>(null);
  const [error, setError] = useState("");
  const sign = (repo: string, body: SwarmAsk) => {
    setError("");
    api.swarmAsk(swarmOf(repo), body).then((r) => { setForm(null); setSent({ id: r.id, swarm: swarmOf(repo), on: body.kind === "factory" && body.on }); },
      (e: Error) => setError(errorWords(e.message)));
  };
  const checkoutOf = (b: FactoryBoard) => (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => m.repos ?? [])
    .find((r) => r.factory?.repo.toLowerCase() === b.repo.toLowerCase())?.path ?? "";
  const one = board && issue ? boards.find((b) => b.id === board)?.issues.find((i) => i.issue === Number(issue)) : undefined;
  if (board && issue) {
    const b = boards.find((x) => x.id === board);
    return <div style={{ maxWidth: 760, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <BackLink onClick={() => navigate("factory")}>Factory</BackLink>
      {b && one ? <IssuePage b={b} i={one} /> : <p style={{ color: C.mut }}>{q.isLoading ? "Loading…" : "It is finished, or no longer worked on."}</p>}
    </div>;
  }
  const all = boards.flatMap((b) => b.issues.map((i) => ({ b, i })));
  const groups: [string, string, typeof all][] = [
    ["you", "Waiting for you", all.filter(({ i }) => YOU.includes(i.stage))],
    ["work", "In work", all.filter(({ i }) => i.stage === "working" || i.stage === "deciding")],
    ["pr", "Pull requests", all.filter(({ i }) => i.stage === "pr")]];
  const week = Date.now() / 1000 - 7 * 86400, past = boards.flatMap((b) => b.past.map((p) => ({ b, p }))).sort((x, y) => y.p.ended - x.p.ended);
  const returned = all.reduce((n, { i }) => n + i.back, 0);
  const none = q.isSuccess && machines.isSuccess && !boards.length && !fresh.length;
  return (
    <div data-testid="factory" style={{ maxWidth: 1180, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", flex: 1 }}>Factory</h1>
        {!none && !form && !sent && <button data-testid="factory-add" style={btnSecondary(small)} onClick={() => setForm({ work: NO_WORK, settings: {}, fixed: false })}>Add a repository</button>}
      </div>
      {none && <p style={{ margin: "4px 0 0", fontSize: 14, color: C.mut, lineHeight: 1.5 }}>Label a GitHub issue, and it is led to a pull request ready to merge.</p>}

      {sent && <div data-testid="factory-sent" style={{ ...rowsCard, padding: 16, marginTop: 16, maxWidth: 720 }}>
        <p style={{ margin: "0 0 10px", fontSize: 15 }}>{sent.on ? "One signature, and it works so from now on:" : "One signature turns it off:"}</p>
        <SignOnLaptop key={sent.id} swarm={sent.swarm} request={sent.id} />
        <button style={btnSecondary({ marginTop: 14 })} onClick={() => { setSent(null); void machines.refetch(); void q.refetch(); }}>Done</button></div>}
      {(form || none) && !sent && <div style={{ maxWidth: 720 }}>
        <FactorySettingsForm key={form?.work.repo ?? "new"} start={form?.work ?? NO_WORK} settings={form?.settings ?? {}} fixed={form?.fixed ?? false}
          onCancel={form ? () => setForm(null) : undefined}
          onSave={(w, settings) => { rememberCheck(w.checkout.trim(), w.check.trim());
            sign(w.repo.trim(), { kind: "factory", on: true, repo: w.repo.trim(), checkout: w.checkout.trim(), check: w.check.trim(), settings }); }} /></div>}
      {error && <p style={{ color: C.red, fontSize: 14 }}>{error}</p>}

      {!form && boards.length > 0 && <>
        <div data-testid="factory-numbers" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(98px, 1fr))", gap: 8, margin: "16px 0 4px" }}>
          <Number_ n={groups[0][2].length} words="wait for you" tone={groups[0][2].length ? C.red : undefined} />
          <Number_ n={groups[1][2].length} words="in work" />
          <Number_ n={returned} words="came back to agents" />
          <Number_ n={groups[2][2].length} words="open PRs" />
          <Number_ n={past.filter(({ p }) => p.result === "merged" && p.ended > week).length} words="merged in 7 days" />
          <Number_ n={amount(boards.reduce((n, b) => n + b.today, 0))} words="tokens today" />
        </div>
        {all.length === 0 && <p style={{ fontSize: 15, color: C.mut, margin: "18px 0" }}>Nothing is in work. Put <code style={{ fontFamily: MONO }}>{boards[0].settings.label ?? "axor:ready"}</code> on an issue.</p>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 330px), 1fr))", gap: "0 18px", alignItems: "start" }}>
          {groups.filter(([, , list]) => list.length).map(([key, title, list]) => (
            <section key={key} data-testid={`factory-${key}`}>
              <SectionHead style={{ marginTop: 18 }}>{title} · {list.length}</SectionHead>
              <div style={{ display: "grid", gap: 8 }}>{list.map(({ b, i }) => <Card key={`${b.id}${i.issue}`} b={b} i={i} repo={boards.length > 1} />)}</div>
            </section>))}
        </div>

        <SectionHead style={{ marginTop: 26 }}>Repositories</SectionHead>
        <div className="rows-card" style={rowsCard} data-testid="factory-repos">
          {boards.map((b, n) => <Repo key={b.id} b={b} first={!n}
            onSettings={() => { setSent(null); setForm({ work: { ...NO_WORK, repo: b.repo, checkout: checkoutOf(b), check: b.check }, settings: b.settings, fixed: !!checkoutOf(b) }); }}
            onOff={() => sign(b.repo, { kind: "factory", on: false, repo: b.repo })} />)}
        </div>
      </>}
      {!form && fresh.map((r) => <p key={r} style={{ fontSize: 14, color: C.mut, margin: "14px 4px 0" }}>{r}: turned on, its first look at GitHub comes within a minute.</p>)}

      {!form && past.length > 0 && <details data-testid="factory-past" style={{ marginTop: 22 }}>
        <summary style={{ cursor: "pointer", fontSize: 15, fontWeight: 600, padding: "8px 0" }}>Finished · {past.length}</summary>
        <Compared past={past.map(({ p }) => p)} />
        <div className="rows-card" style={rowsCard}>
          {past.slice(0, 60).map(({ b, p }, n) => (
            <div key={`${b.id}${p.issue}${p.ended}`} style={{ display: "flex", gap: 10, alignItems: "center", padding: "11px 16px", borderTop: n ? rowLine : "none" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.title}</span>
                <span style={{ display: "block", fontSize: 13, color: C.mut, marginTop: 2 }}>
                  {p.pr ? <a href={p.pr} target="_blank" rel="noreferrer" style={{ color: C.steel }}>#{p.issue}</a> : `#${p.issue}`} · {way(p)} · {p.did?.worked ? `${lasted(p.did.worked)} of work` : since(p.at, p.ended)} · {amount(p.tokens)} tokens{(p.did?.agents ?? 0) > 1 ? ` · ${p.did!.agents} agents` : ""}{p.back ? ` · came back ${p.back}×` : ""}{p.did?.fixes ? ` · mended ${p.did.fixes}× after its PR` : ""}{p.did?.theirs ? " · others' commits too" : ""}</span></span>
              <Pill tone={p.result === "merged" ? "green" : "gray"}>{p.result}</Pill>
            </div>))}
        </div></details>}
    </div>
  );
}

/** The ways to work side by side, over what is finished. Which got which issues was a choice, so it does not say which is better. */
function Compared({ past }: { past: FactoryPast[] }) {
  const rows = WAYS.map(([m, name]) => ({ m, name, of: past.filter((p) => p.way === m && p.did?.agents) })).filter((r) => r.of.length);
  if (!rows.length) return null;
  const cell = { padding: "7px 12px", textAlign: "right" as const, whiteSpace: "nowrap" as const, borderTop: rowLine };
  return <>
    <div className="rows-card" style={{ ...rowsCard, overflowX: "auto" }}>
      <table data-testid="factory-ways" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5, fontVariantNumeric: "tabular-nums" }}>
        <thead><tr style={{ color: C.mut }}>{["Way", "Merged", "Tokens", "Work", "Agents", "Came back", "Asked you", "Mended after PR"].map((h, n) =>
          <th key={h} style={{ ...cell, borderTop: "none", fontWeight: 500, textAlign: n ? "right" : "left" }}>{h}</th>)}</tr></thead>
        <tbody>{rows.map(({ m, name, of }) => <tr key={m} data-testid={`factory-ways-${m}`}>
          <td style={{ ...cell, textAlign: "left", fontWeight: 600 }}>{name}</td>
          <td style={cell}>{of.filter((p) => p.result === "merged").length} of {of.length}</td>
          <td style={cell}>{amount(Math.round(middle(of.map((p) => p.tokens))))}</td>
          <td style={cell}>{lasted(middle(of.map((p) => p.did?.worked ?? 0)))}</td>
          <td style={cell}>{each(of.map((p) => p.did?.agents ?? 0))}</td>
          <td style={cell}>{each(of.map((p) => p.back))}</td>
          <td style={cell}>{each(of.map((p) => p.did?.asked ?? 0))}</td>
          <td style={cell}>{each(of.map((p) => p.did?.fixes ?? 0))}</td></tr>)}</tbody>
      </table></div>
    <p style={{ fontSize: 13, color: C.mut, margin: "8px 4px 14px", lineHeight: 1.5 }}>Tokens and work: the middle issue. The rest: on average. Each way got other issues, so this does not say which is better.</p>
  </>;
}

function Number_({ n, words, tone }: { n: number | string; words: string; tone?: string }) {
  return <div style={{ ...rowsCard, padding: "10px 14px" }}><div style={{ fontSize: 22, fontWeight: 700, color: tone ?? C.text }}>{n}</div>
    <div style={{ fontSize: 12.5, color: C.mut, lineHeight: 1.3 }}>{words}</div></div>;
}

const line = (e: FactoryEvent) => e.why.split("\n").find((x) => x.trim()) ?? "";

function Card({ b, i, repo }: { b: FactoryBoard; i: FactoryIssue; repo: boolean }) {
  const [tone, word] = STAGE[i.stage] ?? ["gray", i.stage];
  const back = [...i.log].reverse().find((e) => e.what in BACK), waits = YOU.includes(i.stage);
  return (
    <button data-testid={`factory-issue-${i.issue}`} onClick={() => navigate(`factory/${b.id}/${i.issue}`)}
      style={{ ...rowsCard, display: "block", width: "100%", textAlign: "left", padding: "13px 16px", cursor: "pointer", fontFamily: SANS, color: C.text }}>
      <span style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.35, overflowWrap: "anywhere" }}>{i.title}</span>
        <Pill tone={i.ci === "red" ? "red" : tone}>{i.stage === "pr" && i.ci ? `CI ${i.ci}` : word}</Pill></span>
      <span style={{ display: "block", fontSize: 13, color: C.mut, marginTop: 5 }}>
        {repo ? `${b.repo} ` : ""}#{i.issue} · {way(i)}{i.round > 1 ? ` · round ${i.round}` : ""} · {since(i.at)} · {amount(i.tokens)} tokens</span>
      <Gates i={i} />
      {waits ? <span style={{ display: "block", fontSize: 14, marginTop: 8, lineHeight: 1.45, overflowWrap: "anywhere" }}>{i.why.slice(0, 220)}</span>
        : back && <span data-testid={`factory-back-${i.issue}`} style={{ display: "block", fontSize: 13.5, color: C.amber, marginTop: 8, lineHeight: 1.45, overflowWrap: "anywhere" }}>
          {i.back > 1 ? `Came back ${i.back} times. ` : ""}{BACK[back.what]}: <span style={{ color: C.text }}>{line(back).slice(0, 160)}</span></span>}
    </button>
  );
}

/** The checkpoints of each part, reached or not. */
function Gates({ i, full }: { i: FactoryIssue; full?: boolean }) {
  if (!i.gates.length || (i.stage === "pr" && !full)) return null;
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", marginTop: 8 }}>
      {i.gates.map((p) => {
        const reached = new Set(p.said.filter((x) => x.verdict === "reached" || x.verdict === "context_lag").map((x) => x.gate));
        return (
          <span key={p.part} title={p.gates.map((g) => `${g}: ${reached.has(g) ? "reached" : "not yet"}`).join("\n")} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12.5, color: C.mut }}>
            {i.gates.length > 1 ? `${p.part} ` : ""}{p.gates.map((g) => <span key={g} style={{ width: 22, height: 5, borderRadius: 3, background: reached.has(g) ? C.green : C.line }} />)}
            {reached.size}/{p.gates.length}</span>);
      })}
    </span>
  );
}

function useAsk(b: FactoryBoard) {
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const run = (p: Promise<unknown>) => { setError(""); p.then(() => qc.invalidateQueries({ queryKey: ["factory"] }), (e: Error) => setError(errorWords(e.message))); };
  return { error, pause: (on: boolean) => run(api.factoryPause(b.id, on)), stop: (n: number) => run(api.factoryAsk(b.id, n, "stop")),
    prune: (n: number, node: string) => run(api.factoryAsk(b.id, n, "prune", node)) };
}

/** Who the lead started: each with what it may use and took, and a stop for it and all below it. */
function Tree({ b, i, onStop }: { b: FactoryBoard; i: FactoryIssue; onStop: (node: string) => void }) {
  const nodes = i.tree ?? [], asked = b.asked.filter((x) => x.issue === i.issue);
  const rows = (of: string, deep: number): { n: FactoryNode; deep: number }[] => nodes.filter((n) => n.parent === of && n.id !== of)
    .flatMap((n) => [{ n, deep }, ...(deep < 4 ? rows(n.id, deep + 1) : [])]);
  return (
    <div className="rows-card" data-testid="factory-tree" style={rowsCard}>
      {rows("", 0).map(({ n, deep }, k) => {
        const [tone, word] = NODE[n.state] ?? ["gray", n.state], runs = n.state === "running" || n.state === "checking";
        const ends = asked.some((x) => x.act === "stop" || x.node === n.id);
        return (
          <div key={n.id} data-testid={`factory-node-${n.id}`} style={{ borderTop: k ? rowLine : "none", padding: "11px 16px", paddingLeft: 16 + deep * 20 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14.5, overflowWrap: "anywhere" }}><b>{n.kind === "root" ? "The lead" : n.name}</b>
                {KIND[n.kind] && <span style={{ color: C.mut, fontSize: 13 }}> {KIND[n.kind]}</span>}</span>
              <Pill tone={tone}>{word}</Pill>
              {runs && n.kind !== "root" && i.stage === "working" && <button data-testid={`factory-prune-${n.id}`} aria-label={`Stop ${n.name}`} style={btnSecondary(small)} disabled={ends}
                onClick={() => onStop(n.id)}>{ends ? "Stopping" : "Stop"}</button>}</div>
            <div style={{ fontSize: 13, color: C.mut, lineHeight: 1.45, marginTop: 3, overflowWrap: "anywhere" }}>
              {n.kind !== "root" && <>{n.does}<br /><span style={{ fontFamily: MONO, fontSize: 12 }}>{n.paths.join(", ")}</span> · </>}
              {n.kind !== "leaf" && n.kind !== "neighbour" ? `up to ${n.agents} agents, ${n.starts} starts · ` : ""}{since(n.at, n.ended || undefined)} · {amount(n.used)}{n.tokens ? ` of ${amount(n.tokens)}` : ""} tokens</div>
            {n.why && !runs && n.state !== "merged" && <div style={{ fontSize: 13.5, marginTop: 4, lineHeight: 1.45, overflowWrap: "anywhere" }}>{n.why}</div>}
          </div>);
      })}
    </div>
  );
}

function IssuePage({ b, i }: { b: FactoryBoard; i: FactoryIssue }) {
  const { stop, prune, error } = useAsk(b);
  const [go, setGo] = useState<{ id: string; stage: string; signed?: boolean } | null>(null);
  const [refused, setRefused] = useState("");
  const waits = i.stage === "stuck" || i.stage === "plan", going = go?.stage === i.stage ? go : null;
  const askGo = () => { setRefused("");
    api.swarmAsk(swarmOf(b.repo), { kind: "go", repo: b.repo, issue: i.issue })
      .then((r) => setGo({ id: r.id, stage: i.stage }), (e: Error) => setRefused(errorWords(e.message))); };
  const [tone, word] = STAGE[i.stage] ?? ["gray", i.stage];
  const asked = b.asked.find((x) => x.issue === i.issue && x.act !== "prune")?.act, github = `https://github.com/${b.repo}/issues/${i.issue}`;
  const link = btnSecondary({ ...small, textDecoration: "none" });
  return (
    <div data-testid="factory-issue">
      <h1 style={{ margin: "0 0 10px", fontSize: 24, lineHeight: 1.25, fontWeight: 700, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{i.title}</h1>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}><Pill tone={tone} testId="factory-stage">{word}</Pill>
        <span style={{ fontSize: 14, color: C.mut }}>{b.repo} #{i.issue} · {way(i)}{i.agents ? `, ${i.agents} ${i.tree ? "agents" : "pieces"} in work` : ""} · round {i.round} · {since(i.at)} · {amount(i.tokens)} tokens</span></div>
      {i.why && <div style={{ ...rowsCard, padding: 16, marginTop: 14, fontSize: 15, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{i.why}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }}>
        {i.pr && <a href={i.pr} target="_blank" rel="noreferrer" style={btnPrimary({ ...small, textDecoration: "none" })}>Open the pull request</a>}
        <a href={github} target="_blank" rel="noreferrer" style={YOU.includes(i.stage) ? btnPrimary({ ...small, textDecoration: "none" }) : link}>{YOU.includes(i.stage) ? "Answer on the issue" : "The issue"}</a>
        {waits && !going && <button data-testid="factory-again" style={btnSecondary(small)} onClick={askGo}>{i.stage === "plan" ? "Go" : "Try again"}</button>}
        {(i.stage === "working" || i.stage === "deciding") && <button data-testid="factory-stop" style={btnSecondary(small)} disabled={!!asked} onClick={() => stop(i.issue)}>Stop</button>}
        {i.round > 0 && <button style={btnSecondary(small)} onClick={() => navigate(`govern/program/${encodeURIComponent(i.program)}`)}>Its agents</button>}
      </div>
      {asked && <p style={{ fontSize: 14, color: C.mut }}>Asked. Your computer hears it within a minute.</p>}
      {waits && going && <div data-testid="factory-go" style={{ ...rowsCard, padding: 16, marginTop: 14 }}>
        {going.signed ? <p style={{ margin: 0, fontSize: 15 }}>Signed. {b.held ? `It goes on when it may work again: ${b.held}.` : "It goes on within a minute."}</p>
          : <><p style={{ margin: "0 0 10px", fontSize: 15 }}>{i.stage === "plan" ? "One signature approves this plan:" : "One signature, and it goes on:"}</p>
            <SignOnLaptop key={going.id} swarm={swarmOf(b.repo)} request={going.id} onDone={(signed) => setGo(signed ? { ...going, signed } : null)} /></>}
      </div>}
      {(error || refused) && <p style={{ fontSize: 14, color: C.red }}>{error || refused}</p>}
      {i.gates.length > 0 && <><SectionHead style={{ marginTop: 22 }}>Checkpoints</SectionHead>
        <div style={{ ...rowsCard, padding: "4px 16px 14px" }} data-testid="factory-gates"><Gates i={i} full />
          {i.gates.flatMap((p) => p.said.map((x) => ({ ...x, part: p.part }))).sort((x, y) => x.at - y.at).map((x, n) => (
            <div key={n} style={{ display: "flex", gap: 10, alignItems: "baseline", marginTop: 10, fontSize: 14 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}><b>{i.gates.length > 1 ? `${x.part}: ` : ""}{x.gate}</b> <span style={{ color: C.mut, fontSize: 13 }}>{x.saw.slice(0, 200)}</span></span>
              <Pill tone={(VERDICT[x.verdict] ?? ["gray"])[0]}>{(VERDICT[x.verdict] ?? ["", x.verdict])[1]}</Pill></div>))}
        </div></>}
      {!!i.tree?.length && <><SectionHead style={{ marginTop: 22 }}>Who works on it</SectionHead><Tree b={b} i={i} onStop={(node) => prune(i.issue, node)} /></>}
      <SectionHead style={{ marginTop: 22 }}>What happened</SectionHead>
      <ol data-testid="factory-log" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {[...i.log].reverse().map((e, n) => (
          <li key={n} style={{ display: "grid", gridTemplateColumns: "62px minmax(0, 1fr)", gap: 10, padding: "9px 0", borderTop: n ? rowLine : "none", fontSize: 14 }}>
            <span style={{ color: C.mut, fontSize: 13 }}>{new Date(e.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
            <span><span style={{ fontWeight: 600, color: e.what in BACK ? C.amber : C.text }}>{e.what === "round" ? e.why.replace(/^r/, "R") : EVENTS[e.what] ?? e.what}</span>
              {e.why && e.what !== "round" && <span style={{ display: "block", color: C.mut, fontSize: 13.5, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{e.why}</span>}</span></li>))}
      </ol>
    </div>
  );
}

function Repo({ b, first, onSettings, onOff }: { b: FactoryBoard; first: boolean; onSettings: () => void; onOff: () => void }) {
  const { pause, error } = useAsk(b);
  const [tone, word]: [Tone, string] = b.quiet ? ["red", `no word for ${since(Date.now() / 1000 - b.ago)}`] : b.off ? ["gray", "turning off"] : b.paused ? ["amber", "paused"]
    : b.error ? ["red", "trouble"] : b.held ? ["amber", "holds"] : ["green", "on"];
  const s = b.settings;
  return (
    <div style={{ borderTop: first ? "none" : rowLine, padding: "13px 16px" }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{b.repo}</span><Pill tone={tone}>{word}</Pill></div>
      <div style={{ fontSize: 13, color: C.mut, marginTop: 4, lineHeight: 1.5, overflowWrap: "anywhere" }}>
        {WAYS.find(([m]) => m === s.mode)?.[1]} · {s.at_once} at once · today {amount(b.today)}{s.tokens_day ? ` of ${amount(s.tokens_day)}` : ""} tokens
        {b.check && <><br />Checked by <span data-testid="factory-checked" style={{ fontFamily: MONO, fontSize: 12.5 }}>{b.check}</span></>}
        {b.held && b.held !== "paused" ? <><br />No new work: {b.held}</> : null}
        {b.error && <span style={{ display: "block", color: C.red }}>{b.error}</span>}{error && <span style={{ display: "block", color: C.red }}>{error}</span>}</div>
      {b.sources.length > 0 && <details data-testid="factory-sources" style={{ marginTop: 6, fontSize: 13 }}>
        <summary style={{ cursor: "pointer", color: C.amber }}>Misled agents: {b.sources.map((x) => x.id.replace(/^\w+:/, "")).slice(0, 3).join(", ")}</summary>
        {b.sources.map((x) => <p key={x.id} style={{ margin: "6px 0 0", color: C.mut, overflowWrap: "anywhere" }}><b style={{ color: C.text }}>{x.id.replace(/^\w+:/, "")}</b>{x.level === "FLAGGED" ? " (more than once)" : ""}: {x.why}</p>)}</details>}
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        {!b.off && <button data-testid="factory-pause" style={btnSecondary(small)} onClick={() => pause(!b.paused)}>{b.paused ? "Go on" : "Pause"}</button>}
        <button data-testid="factory-change" style={btnSecondary(small)} onClick={onSettings}>Settings</button>
        {!b.off && <button data-testid="factory-off" style={btnSecondary(small)} onClick={onOff}>Turn off</button>}</div>
    </div>
  );
}
