// Home for someone set up (AXOR Design Kit, "Home"): their own work, the work
// shared with them, what waits on them and the team's knowledge — each block
// read from what the screens already read, nothing new asked of the plane.
// Private by construction: My work is this person's own machines' sessions;
// Shared work is pair sessions they opened or were let into and their own jobs
// on the team's runners. A teammate's session is never listed here.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeftRight, ArrowRight, Check, ChevronRight, Code, Database, FlaskConical, HeartPulse, Layers, Lock, Network, Play, Plus, Puzzle, ShieldCheck, SquareTerminal, Users, Workflow } from "lucide-react";
import { isCodingNode, isUnclaimedNode } from "@axor/client";
import { api, type MachineJob, type RemoteSession } from "../api";
import { useRemote } from "../remoteStore";
import { useNeedsYou } from "../needsYou";
import { useIncidentCount } from "./Evidence";
import { useHasTeam } from "../team";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, SANS, btnPrimary } from "../theme";
import { Pill, type Tone } from "../components/Look";
import { useMachinePick } from "../components/MachinePicker";
import { skillsSummary, usePendingSkills } from "../components/SkillsOff";
import VisibilityBadge from "../components/VisibilityBadge";
import type { Visibility } from "../visibility";

const card: React.CSSProperties = {
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, padding: "18px 20px",
};

export default function HomeConnected({ coding, production = !coding }: { coding: boolean; production?: boolean }) {
  // as the design kit draws the three modes: each its own Home
  const both = coding && production;
  const [title, sub] = both ? ["Home · Both", "Development and production"]
    : coding ? ["Home · Coding", "Development workspace"] : ["Overview · Production", "Production agents and operations"];
  return (
    <div data-testid="home-connected" style={{ maxWidth: 1200, margin: "0 auto", fontFamily: SANS }}>
      <div className="flex items-start" style={{ gap: 16, marginBottom: 20, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h1 style={{ fontSize: 28, lineHeight: "34px", fontWeight: 650, margin: 0, color: C.text }}>{title}</h1>
          <div style={{ fontSize: 15, color: C.mut, marginTop: 4 }}>{sub}</div>
        </div>
        {coding ? (
          <button data-testid="home-new-session" className="kit-page-action" onClick={() => navigate("sessions/new")}
            style={btnPrimary()}>
            <Plus size={16} aria-hidden="true" /> New session
          </button>
        ) : (
          <button data-testid="home-new-agent" className="kit-page-action" onClick={() => navigate("connect")}
            style={btnPrimary()}>
            <Plus size={16} aria-hidden="true" /> New agent
          </button>
        )}
      </div>
      {both ? (
        <div className="flex flex-col" style={{ gap: 20 }}>
          <div className="home-pair">
            <MyWork compact />
            <MyAgents compact />
          </div>
          <div className="home-pair">
            <SharedWork coding />
            <HandoffsCard />
          </div>
          {/* the ways to shared work, as on coding's Home; Governance is on the menu */}
          <TeamRunners />
          <NeedsInput />
          <TeamKnowledge />
        </div>
      ) : coding ? (
        <div className="home-grid">
          <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
            <MyWork />
            <SharedWork coding />
            <TeamRunners />
          </div>
          <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
            <ReadyToPair />
            <NeedsInput />
            <TeamKnowledge />
          </div>
        </div>
      ) : (
        <div className="flex flex-col" style={{ gap: 20 }}>
          <ProductionStats />
          <div className="home-grid">
            <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
              <MyAgents />
              <SharedWork coding={false} />
            </div>
            <div className="flex flex-col" style={{ gap: 20, minWidth: 0 }}>
              <NeedsInput />
              <HandoffsCard />
              <TeamKnowledge coding={false} />
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center" style={{ gap: 8, marginTop: 24, fontSize: 13, color: C.mut }}>
        <Lock size={14} aria-hidden="true" /> {coding ? "Personal sessions stay private · " : ""}workspace policy applies to all agents
      </div>
    </div>
  );
}

/** Your own production agents (never the product's examples) and whether each
 *  reported lately: what Production's Home counts and lists. */
function useOwnAgents() {
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, retry: false });
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, staleTime: 30_000, retry: false });
  // what Fleet lists as production agents: no coding session (one whose profile never
  // came is told by its id), no tree run's agent, no laptop helper
  const own = (nodes.data ?? []).filter((n) => !n.example && !n.example_hidden && !isCodingNode(n)
    && !isUnclaimedNode(n) && !n.node_id.startsWith("skill-try.") && !n.node_id.startsWith("recipe-draft."));
  const row = (id: string) => fleet.data?.nodes.find((r) => r.node_id === id);
  // the one at work, then the one heard from last: a test agent made once and
  // left is not listed above the one that ran a minute ago
  const last = (n: (typeof own)[number]) => Math.max(Date.parse(row(n.node_id)?.last_ts ?? "") || 0,
    Date.parse(n.reported?.updated_ts ?? "") || 0) + (row(n.node_id)?.active_run ? 1e15 : 0);
  own.sort((x, y) => last(y) - last(x));
  const online = (n: (typeof own)[number]) => !!row(n.node_id)?.active_run
    || (!!n.reported?.updated_ts && Date.now() - Date.parse(n.reported.updated_ts) < 10 * 60_000);
  return { loaded: nodes.data !== undefined, own, row, online: own.filter(online).length };
}

/** Pending handoffs: production's failures waiting on a developer's fix. */
const OPEN_HANDOFF = new Set(["open", "fixing", "fix_proposed", "reopened"]);
function useOpenHandoffs() {
  const q = useQuery({ queryKey: ["handoffs"], queryFn: api.handoffs, retry: false, refetchInterval: 30_000 });
  return { loaded: q.data !== undefined, list: (q.data?.handoffs ?? []).filter((h) => OPEN_HANDOFF.has(h.status)) };
}

/** Production's figures, as drawn: agents online, what needs you, incidents, handoffs. */
function ProductionStats() {
  const agents = useOwnAgents();
  const needs = useNeedsYou();
  const incidents = useIncidentCount();
  const handoffs = useOpenHandoffs();
  const tile = (testid: string, icon: React.ReactNode, n: number, words: string, go: string) => (
    <button data-testid={testid} onClick={() => navigate(go)} style={{ ...card, padding: "14px 16px", display: "flex",
      alignItems: "center", gap: 12, cursor: "pointer", textAlign: "left", fontFamily: SANS, color: C.text, minWidth: 0 }}>
      <span aria-hidden="true" style={{ display: "flex", flex: "none" }}>{icon}</span>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 24, fontWeight: 700, lineHeight: 1.1 }}>{n}</span>
        <span style={{ display: "block", fontSize: 13, color: C.mut }}>{words}</span>
      </span>
    </button>
  );
  return (
    <div className="home-stats" data-testid="home-stats">
      {tile("stat-online", <span style={{ width: 14, height: 14, borderRadius: 999, background: C.green }} />,
        agents.online, "Agents online", "govern")}
      {tile("stat-attention", <AlertTriangle size={22} style={{ color: C.amber }} />, needs.total, "Needs attention", "inbox")}
      {tile("stat-incidents", <ShieldCheck size={22} style={{ color: C.mut }} />, incidents, "Active incidents", "evidence")}
      {tile("stat-handoffs", <ArrowLeftRight size={22} style={{ color: C.mut }} />, handoffs.list.length, "Pending handoffs", "inbox")}
    </div>
  );
}

/** Production handoffs waiting on a developer: the first three, and the way to them. */
function HandoffsCard() {
  const h = useOpenHandoffs();
  return (
    <Block title="Handoffs" note={h.loaded ? `${h.list.length} in progress` : "Production failures handed to a developer."}
      testid="home-handoffs">
      {h.loaded && h.list.length === 0 && <Empty>Nothing handed off.</Empty>}
      {h.list.slice(0, 3).map((x) => (
        <Row key={x.id} testid="home-handoff" icon={<ArrowLeftRight size={18} />} title={x.title || x.id}
          sub={x.taken_by ? `taken by ${x.taken_by}` : "waiting for a developer"}
          right={<StatusPill tone={x.status === "open" || x.status === "reopened" ? "amber" : "blue"}
            label={x.status === "fix_proposed" ? "Review" : x.status === "open" || x.status === "reopened" ? "Pending" : "Fixing"} />}
          onClick={() => navigate(`handoffs/${encodeURIComponent(x.id)}`)} />
      ))}
    </Block>
  );
}

/** The team's runners you may run work on: how many, how many online — what
 *  every member sees (the machines list), not only an admin. */
function TeamRunners() {
  const q = useQuery({ queryKey: ["machines"], queryFn: api.machines, retry: false });
  if (!q.data) return null;
  const all = q.data.machines.filter((m) => m.team);
  const team = all.filter((m) => m.usable);
  const up = team.filter((m) => m.online).length;
  return (
    <SmallCard testid="home-team-runners" icon={<Layers size={20} />} title="Team runners"
      sub={team.length ? `${up} of ${team.length} available`
        : all.length ? `${all.length} — not open to you; an admin decides` : "None set up yet"} go="settings?tab=runners" />
  );
}

/** Pair sessions open now (yours or you were let into; never the example). */
function SmallCard({ testid, icon, title, sub, go }: { testid: string; icon: React.ReactNode; title: string; sub: string; go: string }) {
  return (
    <button data-testid={testid} onClick={() => navigate(go)} className="flex items-center" style={{ ...card, gap: 12,
      cursor: "pointer", textAlign: "left", fontFamily: SANS, color: C.text, width: "100%", minWidth: 0 }}>
      <span aria-hidden="true" style={{ color: "var(--axor-primary)", display: "flex", flex: "none" }}>{icon}</span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 17, fontWeight: 650 }}>{title}</span>
        <span style={{ display: "block", fontSize: 13, color: C.mut }}>{sub}</span>
      </span>
      <ChevronRight size={18} aria-hidden="true" style={{ color: C.dim, flex: "none" }} />
    </button>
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
function MyWork({ compact = false }: { compact?: boolean }) {
  const loaded = useRemote((s) => s.hosts);
  const failed = useRemote((s) => s.hostsError) != null;
  const hosts = loaded ?? [];
  const order: RemoteSession["status"][] = ["asks", "permission", "working", "done", "unknown", "ended"];
  const rows = hosts.flatMap((h) => h.sessions.map((s) => ({ h, s })))
    .sort((a, b) => order.indexOf(a.s.status) - order.indexOf(b.s.status) || b.s.updated.localeCompare(a.s.updated))
    .slice(0, compact ? 3 : 5);
  const active = hosts.flatMap((h) => h.sessions).filter((s) => s.status !== "ended" && s.status !== "done").length;
  // runs you queued on your own machines: yours, not shared work
  const jobs = useMyJobs();
  const ownJobs = jobs.own.slice(0, compact ? 2 : 3);
  return (
    <Block title={compact ? "Development" : "My work"} testid="home-my-work"
      note={loaded == null ? "Your coding sessions." : `${active} active session${active === 1 ? "" : "s"}`}>
      {loaded == null && !failed && <Empty>Loading your sessions…</Empty>}
      {(loaded != null || failed) && rows.length === 0 && ownJobs.length === 0 && <Empty>No sessions yet — start one with New session, or run claude or codex on a paired machine.</Empty>}
      {rows.map(({ h, s }) => {
        const [label, tone] = SESSION_STATUS[s.status] ?? ["Unknown", "gray"];
        return (
          <Row key={`${h.machine_id}/${s.id}`} testid="home-my-session" icon={<SquareTerminal size={18} />}
            title={s.topic || s.title} sub={`${AGENT[s.agent] ?? s.agent} · ${h.host}`}
            right={<><VisibilityBadge v="private" /><StatusPill tone={tone} label={label} /></>}
            onClick={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)} />
        );
      })}
      {ownJobs.map((j) => <JobRow key={j.job_id} j={j} where={jobs.host(j.machine_id)} v="private" testid="home-my-job" />)}
    </Block>
  );
}

const DAY_MS = 24 * 3600_000;
const JOB_STATUS: Record<MachineJob["state"], [string, Tone]> = {
  queued: ["Queued", "gray"], running: ["Running", "green"], done: ["Completed", "blue"],
  failed: ["Failed", "red"], cancelled: ["Stopped", "gray"], lost: ["Lost", "red"],
};

/** This person's own runs, split by where they ran: on a team runner (shared
 *  work) or on one of their own machines (their own work). A runner and a
 *  laptop have ids alike ("h-" + a hash): the machines list says which is which. */
function useMyJobs() {
  const email = useApp((s) => s.identityEmail);
  const jobs = useQuery({ queryKey: ["machine-jobs"], queryFn: api.machineJobs, retry: false });
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, retry: false });
  const byId = new Map((machines.data?.machines ?? []).map((m) => [m.machine_id, m]));
  // runs still going, and those that ended in the last day: a phone has no other
  // way to a tree run's result (its page shows what it changed)
  const mine = (jobs.data?.jobs ?? []).filter((j) => (j.state === "queued" || j.state === "running"
      || (!!j.progress.tree_run && Date.now() - Date.parse(j.updated_ts) < DAY_MS))
    && (!email || j.created_by.toLowerCase() === email.toLowerCase()));
  // until the machines are known, a run is neither: never called the team's by guess
  const known = machines.data ? mine : [];
  return {
    team: known.filter((j) => byId.get(j.machine_id)?.team === true),
    own: known.filter((j) => byId.get(j.machine_id)?.team !== true),
    host: (id: string) => byId.get(id)?.host || id,
  };
}

function JobRow({ j, where, v, testid }: { j: MachineJob; where: string; v: Visibility; testid: string }) {
  const [label, tone] = JOB_STATUS[j.state];
  const tree = j.progress.tree_run;
  return (
    <Row testid={testid} icon={<Workflow size={18} />}
      title={j.progress.current || (tree ? "Tree run" : j.kind === "skill_eval" ? "Skill eval" : j.kind)}
      sub={`${v === "shared" ? "Team runner" : "Your machine"} · ${where}`}
      right={<><VisibilityBadge v={v} /><StatusPill tone={tone} label={label} /></>}
      onClick={tree ? () => navigate(`govern/tree/${encodeURIComponent(tree)}`)
        : j.eval_id ? () => navigate(`skill-evals/${encodeURIComponent(j.eval_id!)}`) : undefined} />
  );
}

/** Pair sessions this person opened or was let into, and their own jobs on the
 *  team's runners. */
function SharedWork({ coding }: { coding: boolean }) {
  const pairs = useQuery({ queryKey: ["pairs"], queryFn: api.pairs, enabled: coding, retry: false });
  const jobs = useMyJobs();
  const mine = jobs.team.slice(0, 4);
  const shared: { key: string; v: Visibility; row: React.ReactNode }[] = [
    ...(pairs.data?.pairs ?? []).filter((p) => !p.example).map((p) => ({ key: `pair-${p.token}`, v: "collaborative" as const,
      row: <Row key={p.token} testid="home-shared-pair" icon={<Users size={18} />}
        title={p.title || p.node_id} sub={`Pair session${p.developer ? ` · ${p.developer}` : ""}${p.agent ? ` · ${AGENT[p.agent] ?? p.agent}` : ""}`}
        right={<VisibilityBadge v="collaborative" />} onClick={() => navigate(`pair/${p.token}`)} /> })),
    ...mine.map((j) => ({ key: `job-${j.job_id}`, v: "shared" as const,
      row: <JobRow key={j.job_id} j={j} where={jobs.host(j.machine_id)} v="shared" testid="home-shared-job" /> })),
  ];
  return (
    <Block title="Shared work" note={coding ? "Pair sessions you are in, and your runs on the team's runners."
      : "Your runs on the team's runners."} testid="home-shared-work">
      {shared.length === 0 && <Empty>Nothing shared with you yet.</Empty>}
      {shared.map((x) => <div key={x.key}>{x.row}</div>)}
      {/* pairing is shared work: its way in is here, not a card of its own */}
      {coding && (
        <button data-testid="home-pair-coding" onClick={() => navigate("pair")} style={{ background: "none", border: "none",
          padding: 0, marginTop: 10, cursor: "pointer", fontFamily: SANS, fontSize: 14, color: C.steel }}>
          Pair coding: work with a teammate on one agent →</button>
      )}
    </Block>
  );
}

/** Production: the workspace's own agents (never the product's examples), what
 *  each does now — the coding side's My work. */
function MyAgents({ compact = false }: { compact?: boolean }) {
  const a = useOwnAgents();
  return (
    <Block title={compact ? "Production" : "Agent fleet"} testid="home-my-agents"
      note={a.loaded ? `${a.online} agent${a.online === 1 ? "" : "s"} online` : "Production agents reporting to this workspace."}>
      {a.loaded && a.own.length === 0 && <Empty>None of your agents reports here yet.</Empty>}
      {a.own.slice(0, compact ? 3 : 5).map((n) => {
        const r = a.row(n.node_id);
        const held = n.desired?.state.stopped ? "Stopped" : n.desired?.state.paused ? "Paused" : null;
        return (
          <Row key={n.node_id} testid="home-agent" icon={<Network size={18} />} title={n.profile?.title || n.node_id}
            sub={`${n.profile?.agent || "Agent"}${r ? ` · ${r.calls} call${r.calls === 1 ? "" : "s"} today${r.failed ? ` · ${r.failed} failed` : ""}` : ""}`}
            right={held ? <StatusPill tone="amber" label={held} />
              : r?.active_run ? <StatusPill tone="green" label="Running" /> : <StatusPill tone="gray" label="Idle" />}
            onClick={() => navigate(`govern/${encodeURIComponent(n.node_id)}`)} />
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

/** The team's skills and memory: how many, and the way to them. Skills says
 *  the same numbers as its page, and what waits to be turned on. */
function TeamKnowledge({ coding = true }: { coding?: boolean }) {
  const skills = useQuery({ queryKey: ["coding-skills"], queryFn: api.codingSkills, retry: false });
  const memory = useQuery({ queryKey: ["memory"], queryFn: api.memory, retry: false });
  const { machine, repo, loading } = useMachinePick("skill_check", "required");
  const pending = usePendingSkills();
  const nRepos = memory.data?.repos.length;
  return (
    <Block title="Team harness" note="What every agent of the team works with." testid="home-team-knowledge">
      {coding && <>
      <Row icon={<Puzzle size={18} />} title="Skills" testid="home-skills"
        sub={skills.data && !loading ? skillsSummary(skills.data.team ?? [], machine, repo) : "The team's and your laptop's"}
        right={pending > 0 ? <StatusPill tone="amber" label={`${pending} to turn on`} /> : undefined}
        onClick={() => navigate("skills")} />
      <Row icon={<FlaskConical size={18} />} title="Skill evals" testid="home-skill-evals"
        sub="Which skills help, and what they cost" onClick={() => navigate("skill-evals")} />
      <Row icon={<Database size={18} />} title="Team memory" testid="home-memory"
        sub={nRepos === undefined ? "What agents remember" : `${nRepos} repositor${nRepos === 1 ? "y" : "ies"}`}
        onClick={() => navigate("memory")} />
      </>}
      <Row icon={<HeartPulse size={18} />} title="Context health" testid="home-health"
        sub="Agents' context, and repairing it" onClick={() => navigate("health")} />
    </Block>
  );
}
