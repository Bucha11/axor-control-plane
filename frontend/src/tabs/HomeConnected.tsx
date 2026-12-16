// Home for someone set up (AXOR Design Kit, "Home"): their own work, the work
// shared with them, what waits on them and the team's knowledge — each block
// read from what the screens already read, nothing new asked of the plane.
// Private by construction: My work is this person's own machines' sessions;
// Shared work is pair sessions they opened or were let into and their own jobs
// on the team's runners. A teammate's session is never listed here.
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, ChevronRight, Code, Database, Lock, Network, Play, Plus, Puzzle, SquareTerminal, Users, Workflow } from "lucide-react";
import { api, type MachineJob, type RemoteSession } from "../api";
import { useRemote } from "../remoteStore";
import { useNeedsYou } from "../needsYou";
import { useHasTeam } from "../team";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, SANS, btnPrimary } from "../theme";
import { Pill, type Tone } from "../components/Look";
import VisibilityBadge from "../components/VisibilityBadge";
import type { Visibility } from "../visibility";

const card: React.CSSProperties = {
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "18px 20px",
};

export default function HomeConnected({ coding, production = !coding }: { coding: boolean; production?: boolean }) {
  return (
    <div data-testid="home-connected" style={{ maxWidth: 1200, margin: "0 auto", fontFamily: SANS }}>
      <div className="flex items-start" style={{ gap: 16, marginBottom: 24, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ fontSize: 28, lineHeight: "34px", fontWeight: 650, margin: 0, color: C.text }}>Home</h1>
          <div style={{ fontSize: 15, color: C.mut, marginTop: 4 }}>Your work and shared work, in one place.</div>
        </div>
        {coding && (
          <button data-testid="home-new-session" className="kit-page-action" onClick={() => navigate("sessions/new")}
            style={btnPrimary()}>
            <Plus size={16} aria-hidden="true" /> New session
          </button>
        )}
      </div>
      <div className="home-grid">
        <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
          {coding && <MyWork />}
          {production && <MyAgents />}
          <SharedWork coding={coding} />
        </div>
        <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
          {coding && <ReadyToPair />}
          <NeedsInput />
          {coding && <TeamKnowledge />}
        </div>
      </div>
      <div className="flex items-center" style={{ gap: 8, marginTop: 24, fontSize: 13, color: C.mut }}>
        <Lock size={14} aria-hidden="true" /> {coding ? "Personal sessions stay private · " : ""}workspace policy applies to all agents
      </div>
    </div>
  );
}

function Block({ title, note, testid, children }: { title: string; note: string; testid: string; children: React.ReactNode }) {
  return (
    <section data-testid={testid} style={card}>
      <h2 style={{ fontSize: 21, lineHeight: "28px", fontWeight: 650, margin: 0, color: C.text }}>{title}</h2>
      <div style={{ fontSize: 13, color: C.mut, margin: "2px 0 10px" }}>{note}</div>
      {children}
    </section>
  );
}

function Row({ icon, title, sub, right, onClick, testid }: {
  icon: React.ReactNode; title: string; sub: string; right?: React.ReactNode; onClick?: () => void; testid?: string;
}) {
  return (
    <button data-testid={testid} onClick={onClick} disabled={!onClick} className="kit-row" style={{
      width: "100%", textAlign: "left", background: "none", border: "none",
      borderTop: `1px solid var(--axor-divider)`, padding: "12px 0", minHeight: 56, cursor: onClick ? "pointer" : "default",
      fontFamily: SANS, color: C.text }}>
      <span aria-hidden="true" className="kit-row-icon" style={{ width: 40, height: 40, borderRadius: 10, display: "flex",
        alignItems: "center", justifyContent: "center", background: "var(--axor-selection)", color: "var(--axor-primary)" }}>
        {icon}
      </span>
      <span className="kit-row-text">
        <span style={{ display: "block", fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis",
          whiteSpace: "nowrap" }}>{title}</span>
        <span style={{ display: "block", fontSize: 13, color: C.mut, overflow: "hidden", textOverflow: "ellipsis",
          whiteSpace: "nowrap" }}>{sub}</span>
      </span>
      {/* the status: at the right on a desk, under the line on a phone (as drawn) */}
      {right && <span className="kit-row-right">{right}</span>}
      {onClick && <ChevronRight size={18} aria-hidden="true" className="kit-row-go" style={{ color: C.dim }} />}
    </button>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ borderTop: `1px solid var(--axor-divider)`, padding: "14px 0 2px", fontSize: 13, color: C.mut }}>{children}</div>;
}

const AGENT: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", "qwen-code": "Qwen Code" };

/** A status pill with the kit's mark before the word: a dot running, ▷ ready, ✓ completed. */
function StatusPill({ tone, label }: { tone: Tone; label: string }) {
  const mark = label === "Running" ? <span style={{ width: 7, height: 7, borderRadius: 999, background: "currentColor" }} />
    : label === "Ready" ? <Play size={11} /> : label === "Completed" ? <Check size={12} /> : null;
  return <Pill tone={tone} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
    {mark && <span aria-hidden="true" style={{ display: "inline-flex" }}>{mark}</span>}{label}</Pill>;
}

const SESSION_STATUS: Record<RemoteSession["status"], [string, Tone]> = {
  working: ["Running", "green"], asks: ["Needs you", "amber"], permission: ["Needs you", "amber"],
  done: ["Ready", "blue"], ended: ["Ended", "gray"], unknown: ["Unknown", "gray"],
};

/** This person's own sessions on their machines: the running ones first. */
function MyWork() {
  const loaded = useRemote((s) => s.hosts);
  const failed = useRemote((s) => s.hostsError) != null;
  const hosts = loaded ?? [];
  const order: RemoteSession["status"][] = ["asks", "permission", "working", "done", "unknown", "ended"];
  const rows = hosts.flatMap((h) => h.sessions.map((s) => ({ h, s })))
    .sort((a, b) => order.indexOf(a.s.status) - order.indexOf(b.s.status) || b.s.updated.localeCompare(a.s.updated))
    .slice(0, 5);
  return (
    <Block title="My work" note="Your coding sessions." testid="home-my-work">
      {loaded == null && !failed && <Empty>Loading your sessions…</Empty>}
      {(loaded != null || failed) && rows.length === 0 && <Empty>No sessions yet — start one with New session, or run claude or codex on a paired machine.</Empty>}
      {rows.map(({ h, s }) => {
        const [label, tone] = SESSION_STATUS[s.status] ?? ["Unknown", "gray"];
        return (
          <Row key={`${h.machine_id}/${s.id}`} testid="home-my-session" icon={<SquareTerminal size={18} />}
            title={s.topic || s.title} sub={`${AGENT[s.agent] ?? s.agent} · ${h.host}`}
            right={<><VisibilityBadge v="private" /><StatusPill tone={tone} label={label} /></>}
            onClick={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)} />
        );
      })}
    </Block>
  );
}

const JOB_STATUS: Record<MachineJob["state"], [string, Tone]> = {
  queued: ["Queued", "gray"], running: ["Running", "green"], done: ["Completed", "blue"],
  failed: ["Failed", "red"], cancelled: ["Stopped", "gray"], lost: ["Lost", "red"],
};

/** Pair sessions this person opened or was let into, and their own jobs on the
 *  team's runners. */
function SharedWork({ coding }: { coding: boolean }) {
  const email = useApp((s) => s.identityEmail);
  const pairs = useQuery({ queryKey: ["pairs"], queryFn: api.pairs, enabled: coding, retry: false });
  const jobs = useQuery({ queryKey: ["machine-jobs"], queryFn: api.machineJobs, retry: false });
  const mine = (jobs.data?.jobs ?? [])
    .filter((j) => !email || j.created_by.toLowerCase() === email.toLowerCase()).slice(0, 4);
  const shared: { key: string; v: Visibility; row: React.ReactNode }[] = [
    ...(pairs.data?.pairs ?? []).filter((p) => !p.example).map((p) => ({ key: `pair-${p.token}`, v: "collaborative" as const,
      row: <Row key={p.token} testid="home-shared-pair" icon={<Users size={18} />}
        title={p.title || p.node_id} sub={`Pair session${p.developer ? ` · ${p.developer}` : ""}${p.agent ? ` · ${AGENT[p.agent] ?? p.agent}` : ""}`}
        right={<VisibilityBadge v="collaborative" />} onClick={() => navigate(`pair/${p.token}`)} /> })),
    ...mine.map((j) => {
      const [label, tone] = JOB_STATUS[j.state];
      const tree = j.progress.tree_run;
      return { key: `job-${j.job_id}`, v: "shared" as const,
        row: <Row key={j.job_id} testid="home-shared-job" icon={<Workflow size={18} />}
          title={j.progress.current || (tree ? "Tree run" : j.kind === "skill_eval" ? "Skill eval" : j.kind)}
          sub={`Team runner · ${j.machine_id}`} right={<><VisibilityBadge v="shared" /><StatusPill tone={tone} label={label} /></>}
          onClick={tree ? () => navigate(`govern/tree/${encodeURIComponent(tree)}`)
            : j.eval_id ? () => navigate(`skill-evals/${encodeURIComponent(j.eval_id!)}`) : undefined} /> };
    }),
  ];
  return (
    <Block title="Shared work" note={coding ? "Pair sessions you are in, and your runs on the team's runners."
      : "Your runs on the team's runners."} testid="home-shared-work">
      {shared.length === 0 && <Empty>Nothing shared with you yet.</Empty>}
      {shared.map((x) => <div key={x.key}>{x.row}</div>)}
    </Block>
  );
}

/** Production: the workspace's own agents (never the product's examples), what
 *  each does now — the coding side's My work. */
function MyAgents() {
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, retry: false });
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, staleTime: 30_000, retry: false });
  const own = (nodes.data ?? []).filter((n) => !n.example && !n.example_hidden && n.profile?.kind !== "coding").slice(0, 5);
  const row = (id: string) => fleet.data?.nodes.find((r) => r.node_id === id);
  return (
    <Block title="Your agents" note="Production agents reporting to this workspace." testid="home-my-agents">
      {nodes.data && own.length === 0 && <Empty>None of your agents reports here yet.</Empty>}
      {own.map((n) => {
        const r = row(n.node_id);
        const held = n.desired?.state.stopped ? "Stopped" : n.desired?.state.paused ? "Paused" : null;
        return (
          <Row key={n.node_id} testid="home-agent" icon={<Network size={18} />} title={n.profile?.title || n.node_id}
            sub={`${n.profile?.agent || "Agent"}${r ? ` · ${r.calls} call${r.calls === 1 ? "" : "s"} today` : ""}`}
            right={held ? <StatusPill tone="amber" label={held} />
              : r?.active_run ? <StatusPill tone="green" label="Running" /> : <StatusPill tone="gray" label="Idle" />}
            onClick={() => navigate("govern")} />
        );
      })}
    </Block>
  );
}

/** The way into pairing, in a team: someone else to work with one's agent. */
function ReadyToPair() {
  if (!useHasTeam(false)) return null;
  return (
    <section data-testid="home-ready-to-pair" style={{ ...card, background: "var(--axor-primary)", border: "none",
      color: "var(--axor-on-primary)" }}>
      <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 8, display: "flex", alignItems: "center",
        justifyContent: "center", background: "color-mix(in srgb, var(--axor-on-primary) 14%, transparent)" }}>
        <Code size={20} />
      </span>
      <h2 style={{ fontSize: 21, lineHeight: "28px", fontWeight: 650, margin: "14px 0 2px" }}>Ready to pair?</h2>
      <div style={{ fontSize: 14, opacity: 0.88 }}>Invite a teammate to work with your agent.</div>
      <button data-testid="home-start-pair" onClick={() => navigate("pair")} style={{ marginTop: 14, minHeight: 40,
        padding: "0 16px", borderRadius: 8, border: "none", cursor: "pointer", fontFamily: SANS, fontSize: 14,
        fontWeight: 600, background: "var(--axor-selection)", color: "var(--axor-primary)" }}>Start pair session</button>
    </section>
  );
}

/** The first things waiting on this person, with the way to all of them. */
function NeedsInput() {
  const needs = useNeedsYou();
  const d = needs.inbox;
  const rows: { key: string; title: string; sub: string; go: string }[] = [
    ...needs.sessions.map((w) => ({ key: `s-${w.machineId}-${w.session.id}`, title: w.session.topic || w.session.title,
      sub: `${AGENT[w.session.agent] ?? w.session.agent} · asks you`,
      go: `sessions/${encodeURIComponent(w.machineId)}/${encodeURIComponent(w.session.id)}` })),
    ...(d?.asks ?? []).map((a) => ({ key: `a-${a.id}`, title: "Permission request", sub: `${a.title} · ${a.rule_what || a.rule}`, go: `ask/${a.id}` })),
    ...(d?.handoffs ?? []).map((h) => ({ key: `h-${h.id}`, title: "Production handoff", sub: h.title, go: `handoffs/${encodeURIComponent(h.id)}` })),
    ...(d?.pair_requests ?? []).map((p) => ({ key: `p-${p.id}`, title: "Pair request", sub: `${p.by} · ${p.title ?? p.node_id}`, go: "inbox" })),
    ...(d?.held_messages ?? []).map((m) => ({ key: `m-${m.id}`, title: "Held message", sub: `${m.from_title} → ${m.title}`, go: "inbox" })),
    ...(d?.trees ?? []).map((t) => ({ key: `t-${t.job_id}-${t.wait}`, title: t.waits === "plan" ? "A plan to approve" : "A tree asks you",
      sub: t.task, go: "inbox" })),
  ];
  if (rows.length === 0) return null;
  return (
    <Block title="Needs your input" note={`${rows.length} waiting on you.`} testid="home-needs-input">
      {rows.slice(0, 3).map((r) => (
        <Row key={r.key} testid="home-needs-row" icon={<ArrowRight size={18} />} title={r.title} sub={r.sub}
          onClick={() => navigate(r.go)} />
      ))}
      <button data-testid="home-open-inbox" onClick={() => navigate("inbox")} className="flex items-center" style={{
        gap: 6, background: "none", border: "none", padding: "12px 0 0", cursor: "pointer", fontFamily: SANS,
        fontSize: 14, fontWeight: 600, color: "var(--axor-primary)" }}>
        Open inbox <ArrowRight size={14} aria-hidden="true" />
      </button>
    </Block>
  );
}

/** The team's skills and memory: how many, and the way to them. */
function TeamKnowledge() {
  const skills = useQuery({ queryKey: ["coding-skills"], queryFn: api.codingSkills, retry: false });
  const memory = useQuery({ queryKey: ["memory"], queryFn: api.memory, retry: false });
  const nSkills = skills.data?.team?.length;
  const nRepos = memory.data?.repos.length;
  return (
    <Block title="Team knowledge" note="What every agent of the team works with." testid="home-team-knowledge">
      <Row icon={<Puzzle size={18} />} title="Shared skills"
        sub={nSkills === undefined ? "The team's skills" : `${nSkills} shared skill${nSkills === 1 ? "" : "s"}`}
        onClick={() => navigate("skills")} />
      <Row icon={<Database size={18} />} title="Team memory"
        sub={nRepos === undefined ? "What agents remember" : `${nRepos} repositor${nRepos === 1 ? "y" : "ies"}`}
        onClick={() => navigate("memory")} />
    </Block>
  );
}
