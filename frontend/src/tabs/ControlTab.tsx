// Control: a tree that is quiet when healthy (main-tabs mockup, ControlTab).
// Wired to /v1/plane/nodes; divergence between desired and reported is rendered, not hidden.
import FleetSummary from "../components/FleetSummary";
import RecentActivity from "../components/RecentActivity";
import { SwarmRows, SwarmShowAgain } from "./Swarm";
import { askConfirm, askPrompt } from "../components/Ask";
import { refusalWords } from "../refusal";
import { useCanAdmin, useHasScope, useHasTeam, useMay, useMine } from "../team";
import RoleNote from "../components/RoleNote";
import { isValidElement, useEffect, useRef, useState } from "react";
import { ONE_COLUMN, useMedia, useNarrow } from "../useNarrow";
import ReadFailed from "../components/ReadFailed";
import Busy from "../components/Busy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, ChevronDown, ChevronRight, Circle, Gauge, GitBranch, Lock, Pause, Play, Square, Syringe } from "lucide-react";
import { ActivityEvent, api, ApiError, FleetRow, IncidentItem, NodeInfo, NodeRun, type LockReason, type TreeSummary } from "../api";
import { describeAck } from "./RunControl";
import Coverage from "../components/Coverage";
import TopologyGraph, { PeerCard } from "../components/TopologyGraph";
import { cameFrom, navigate } from "../router";
import { treeMembers, treeProgress, type TreeMember } from "../treeLabels";
import { isAdapter, isGuestToken, useApp } from "../store";
import { needWords, sessionNode, useNeedsYou } from "../needsYou";
import { useRemote } from "../remoteStore";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { UNIT_PRICE } from "../quote";
import { AgentAvatar, Dot, Pill, SectionHead, rowLine, rowsCard, type Tone } from "../components/Look";
import { costWords } from "../components/Residency";
import Coach from "../components/Coach";
import { incidentTitle, incidentWhat, useExamplesAsked } from "./Evidence";
import Tooltip from "../components/Tooltip";
import { isoDate, localTime, zoneOf } from "../time";
import { FLEET_EXAMPLE, codingExampleOnly, fleetExampleOnly, isCodingSession } from "../components/CodingOnboarding";
import { AlertMe, KeepAsTest, SignUpForYourAgent } from "../components/AccountAction";
import { NOT_A_TEST_BENCH, QUIET_MS, agentLabel, behindProxy, cannotCut, demoLeftAt, isDemoNode, isTestBench } from "../agentName";
import { useOneAtATime } from "../oneAtATime";
import { AGENT_WORDS, describeNode, detailWords, parseCodingNode, sessionState,
         type NodeLabel, type SessionState, type SessionTone } from "../nodeNames";
import MakeKeyAndSend, { needsKey } from "../components/MakeKeyAndSend";
import TreeBuilder from "../components/TreeBuilder";
import { useMachinePick, workerState } from "../components/MachinePicker";
import {
  BUDGET_CAP_RULE as CAP_RULE, budgetCapOf as capOf, budgetCapState, budgetCapTarget, currentBudgetCap,
  injectionState, isCodingNode, isUnclaimedNode, nextCommandVersion, nodePaused, nodeStopped, pauseState, replanState, resumeState,
  stopState,
} from "@axor/client";
import { commandViaPairing } from "../pairedControl";
import { swipeBack } from "../swipeBack";

const REFETCH_MS = 5000;

const LEVEL_COLOR: Record<string, string> = {
  FLAGGED: C.red, WATCH: C.amber, CLEAN: C.dim,
};

// What the node's OWN axor-sentinel found across sessions (ui-spec:416).
//
// This is the one axis in the product that survives between sessions: axor-core
// sees one session, axor-eval one scenario, axor-probe one battery, and this
// plane one node's posture. Sentinel is what watches a resource across all of
// them, which is what catches an exfiltration staged over dozens of
// individually normal sessions.
//
// It runs on the NODE and must — enforcement stays local, the plane never
// enters the decision path (ui-spec 12.0). The plane renders what the node
// posted, and renders the FACTS beside each verdict: a reputation number on its
// own is an accusation, and the predicate that fired is what an operator acts
// on.
function ReputationCard({ nodeId }: { nodeId: string }) {
  const rep = useQuery({
    queryKey: ["reputation", nodeId],
    queryFn: () => api.reputation(nodeId),
    refetchInterval: REFETCH_MS,
  });
  const snapshot = rep.data?.reputation ?? null;

  // A failed read is not "no sentinel": say which it is.
  if (rep.isError) {
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
                    padding: "10px 14px", marginTop: 8, fontFamily: SANS, fontSize: 13,
                    color: C.red, lineHeight: 1.7 }}>
        cannot read reputation for {nodeId}: {(rep.error as Error).message}
      </div>
    );
  }
  if (rep.isPending) return null;

  // No sentinel reporting for this node. Said plainly and NOT drawn as clean:
  // "nobody watches this node across sessions" and "somebody watches and found
  // nothing" are opposite facts.
  if (snapshot === null) {
    return (
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
                    padding: "10px 14px", marginTop: 8, fontFamily: SANS, fontSize: 13,
                    color: C.dim, lineHeight: 1.7 }}>
        No cross-session reputation for <span style={{ color: C.mut }}>{nodeId}</span> —
        no axor-sentinel is reporting here. That is an absence of evidence, not a
        clean record, so nothing on this node is coloured for it.
      </div>
    );
  }

  const ranked = Object.entries(snapshot.resource_level)
    .filter(([, level]) => level !== "CLEAN")
    .sort(([, a], [, b]) => (a === "FLAGGED" ? -1 : 0) - (b === "FLAGGED" ? -1 : 0));
  const clean = Object.values(snapshot.resource_level).filter((l) => l === "CLEAN").length;

  return (
    <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, marginTop: 8 }}>
      <div className="flex items-center justify-between px-4 py-2.5"
           style={{ borderBottom: `1px solid ${C.line}` }}>
        <span style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          cross-session reputation · axor-sentinel · snapshot v{snapshot.version}
        </span>
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
          {ranked.length === 0 ? `${clean} resources, none flagged` : `${ranked.length} of ${clean + ranked.length} resources`}
        </span>
      </div>
      {ranked.length === 0 ? (
        <div className="px-4 py-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          A sentinel is watching this node and has flagged nothing. Unlike an
          absent snapshot, this one is a verdict.
        </div>
      ) : (
        ranked.map(([resource, level], i) => (
          <div key={resource} className="px-4 py-3"
               style={{ borderTop: i ? `1px solid ${C.line}` : "none" }}>
            <div className="flex items-center gap-3">
              <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, flex: 1 }}>
                {resource}
              </span>
              <span style={{ fontFamily: SANS, fontSize: 12, fontWeight: 700,
                             color: LEVEL_COLOR[level] ?? C.mut }}>
                {level}
              </span>
            </div>
            {/* Why. The predicates are declared and decidable (P1–P4), not a
                trained threshold, so they read as statements an operator can
                check. */}
            {(snapshot.verdict_facts[resource] ?? []).map((fact) => (
              <div key={fact} style={{ fontFamily: SANS, fontSize: 12, color: C.mut,
                                       paddingLeft: 12, marginTop: 4 }}>
                · {fact}
              </div>
            ))}
          </div>
        ))
      )}
      <div className="px-4 py-2.5" style={{ borderTop: `1px solid ${C.line}`,
                                            fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.7 }}>
        Computed by this node's own sentinel and posted out-dial — the plane does
        not run the cycle and never enters the decision path. Reputation raises
        caution; it denies nothing on its own.
      </div>
    </div>
  );
}


/** Why a node needs a look — its degradation level, what its sentinel flagged
 * across sessions, and whether its last health check drifted. The list used to
 * read only the level, so it said "all agents healthy" beside a flagged
 * resource and a drifting agent. Each reason links to where it is explained. */
function attention(n: NodeInfo): { label: string; color: string; route?: string }[] {
  const out: { label: string; color: string; route?: string }[] = [];
  const level = n.reported?.level ?? "NORMAL";
  const paused = nodePaused(n);
  const stopped = nodeStopped(n);
  // A paused node reports CAUTIOUS and a stopped one RESTRICTED: the level
  // mirrors the posture the operator set. Say the posture, not the mirror;
  // a level beyond it is still news and is shown.
  if (stopped) out.push({ label: "stopped", color: C.red });
  else if (paused) out.push({ label: "paused", color: C.amber });
  const mirrored = (paused && level === "CAUTIOUS") || (stopped && level === "RESTRICTED");
  if (level !== "NORMAL" && !mirrored) out.push({ label: level, color: C.amber });
  if (n.reputation && n.reputation.flagged > 0) {
    out.push({ label: `reputation · ${n.reputation.flagged} flagged`, color: C.red,
               route: `sentinel?node=${encodeURIComponent(n.node_id)}` });
  }
  if (n.probe?.verdict === "DRIFT_DETECTED") {
    out.push({ label: "health · drifted", color: C.amber,
               route: `health?node=${encodeURIComponent(n.node_id)}` });
  }
  return out;
}

// Spawn a REAL governed node (axor-core IntentLoop) on the proxy: it runs a
// governed session, uploads its trace, and stays live on the plane. Optionally
// switches the connection to adapter mode so Control shows the live node.
function SpawnGoverned({ switchToAdapter }: { switchToAdapter?: boolean }) {
  const qc = useQueryClient();
  const mayAdd = useHasScope()("operate");
  const connect = useApp((s) => s.connect);
  const [err, setErr] = useState<string | null>(null);
  const spawnTree = useMutation({
    mutationFn: () => api.spawnGovernedTree(),
    onSuccess: async () => {
      setErr(null);
      useApp.getState().setExamplesAsked(true);
      if (switchToAdapter) connect("adapter");
      await qc.invalidateQueries({ queryKey: ["nodes"] });
      await qc.invalidateQueries({ queryKey: ["topology"] });
    },
    onError: (e: Error) => setErr(e.message),
  });
  const spawnTreeOnce = useOneAtATime(spawnTree);
  const seedTree = useMutation({
    mutationFn: () => api.seedTreeRun(),
    onSuccess: async () => {
      setErr(null);
      useApp.getState().setExamplesAsked(true);
      if (switchToAdapter) connect("adapter");
      await qc.invalidateQueries({ queryKey: ["nodes"] });
      await qc.invalidateQueries({ queryKey: ["topology"] });
      // the cards' "last active" and the 24h totals read the run just seeded
      await qc.invalidateQueries({ queryKey: ["fleet"] });
    },
    onError: (e: Error) => setErr(e.message),
  });
  const spawn = useMutation({
    mutationFn: () => api.spawnGoverned(),
    onSuccess: async () => {
      setErr(null);
      useApp.getState().setExamplesAsked(true);
      if (switchToAdapter) connect("adapter");
      await qc.invalidateQueries({ queryKey: ["nodes"] });
      await qc.invalidateQueries({ queryKey: ["topology"] });
    },
    onError: (e: Error) => setErr(e.message),
  });
  const spawnOnce = useOneAtATime(spawn);
  // a viewer adds no agent: the plane refuses it (QA-152)
  if (!mayAdd) {
    return <div className="mt-3"><RoleNote need="operate" what="add agents or examples" testid="spawn-viewer" /></div>;
  }
  return (
    <div className="mt-3" data-tour="spawn">
      <div className="flex flex-wrap items-center gap-2">
      <Tooltip content="Starts a real axor-core governed agent (an IntentLoop) on the proxy and connects it to the plane — so you can watch a live node heartbeat and obey your interventions without wiring your own.">
        <button
          onClick={() => spawnOnce()}
          disabled={spawn.isPending}
          style={btn({ color: C.bg, background: C.green, border: `1px solid ${C.green}`, fontSize: 14, fontWeight: 700, padding: "8px 14px" })}
        >
          {spawn.isPending ? "starting…" : "Start a live example agent"}
        </button>
      </Tooltip>
      <Tooltip content="Runs a REAL 3-node governed tree (axor-core IntentLoops over the message bus): the scraper's web taint is carried up two delegation hops and the orchestrator's export is denied — containment, live.">
        <button
          onClick={() => spawnTreeOnce()}
          disabled={spawnTree.isPending}
          style={btn({ color: C.text, borderColor: C.steel, fontSize: 14, padding: "8px 14px" })}
        >
          {spawnTree.isPending ? "starting the tree…" : "Start a live example tree"}
        </button>
      </Tooltip>
      {/* The canned tree, which until now had no way in: the backend route
          existed and nothing called it, so the lateral hop and the undeclared
          foreign peer — edge kinds a live spawn does not produce — were
          reachable only from the test suite. It also needs no proxy. */}
      <Tooltip content="Loads the canned 4-node tree straight into the plane — no proxy needed. It carries what a live spawn does not: a lateral hop between siblings, and a send to an UNDECLARED foreign peer, denied at the boundary and drawn as an opaque node.">
        <button
          onClick={() => seedTree.mutate()}
          disabled={seedTree.isPending}
          style={btn({ color: C.mut, fontSize: 13, padding: "7px 12px" })}
        >
          {seedTree.isPending ? "loading…" : "or load an example tree (no proxy)"}
        </button>
      </Tooltip>
      </div>
      {err && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 8 }}>
          {err}
        </div>
      )}
      {seedTree.isSuccess && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 8 }}>
          example tree loaded — 4 agents and an outside peer they were stopped from reaching, on the map below.
        </div>
      )}
      {spawn.isSuccess && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 8 }}>
          governed node live until {localTime(spawn.data.leaves_at)} — it heartbeats to the plane; pause / stop /
          inject below reach it. It holds no operator keys of its own: it takes a command as the plane
          checked it, and does not check the signature again.
        </div>
      )}
    </div>
  );
}

/** One click to a fleet worth looking at: the canned tree on the map, a
 * sentinel snapshot on one node and a probe battery with a repair proposal on
 * another — built by those libraries, posted through the plane's own routes. */
export function ExampleFleet({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const unhide = useApp((s) => s.setFleetExampleHidden);
  const mayAdd = useHasScope()("operate");
  const seed = useMutation({
    mutationFn: api.seedFleet,
    onSuccess: () => {
      unhide(false);
      useApp.getState().setExamplesAsked(true);
      // "fleet" too: until it is read again the cards fell back to the seeding
      // time and the 24h totals to nothing, beside a feed of the run (QA-039)
      for (const key of ["nodes", "topology", "probe-report", "repair", "reputation", "fleet"]) {
        void qc.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  // a viewer loads nothing; SpawnGoverned beside it says who can (QA-152)
  if (!mayAdd) return null;
  return (
    <div className={compact ? "" : "mt-3"}>
      <button onClick={() => seed.mutate()} disabled={seed.isPending}
        style={btn({ color: C.green, borderColor: C.green, fontSize: 14, padding: "7px 14px" })}>
        {seed.isPending ? "loading…" : "Show an example"}
      </button>
      {!compact && (
        <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginLeft: 10 }}>
          4 agents · what sentinel saw across their sessions · a probe drift you can repair
        </span>
      )}
      {seed.isError && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {(seed.error as Error).message}
        </div>
      )}
    </div>
  );
}

export default function ControlTab({ focusNode, build = false, only }: {
  focusNode?: string; build?: boolean;
  /** one side only, whatever the menu: Sessions → Team shows the coding side,
   *  Agents beside Sessions the production side */
  only?: "coding" | "production";
}) {
  const { mode, testBench } = useApp((s) => s.connection);
  const fleet = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  // once the example fleet is on the plane, offering to load it again is noise
  const fleetLoaded = (fleet.data ?? []).some((n) => n.node_id === "tree-orch");
  // Live control of YOUR agents needs them on the plane: wrapped in code, or
  // behind the proxy in guard mode (which holds their tool calls, not the agent). That used to be a locked page with
  // nothing behind it; now the page is open, says so up front, and has an
  // example fleet to operate.
  const hasAgents = (fleet.data ?? []).length > 0;
  // the workspace's own agents have reported: the screens hide the examples
  const apiTokenNow = useApp((st) => st.apiToken);
  const wsQ = useQuery({ queryKey: ["workspace", apiTokenNow], queryFn: api.workspace, retry: false });
  const workStarted = Boolean(wsQ.data?.work_started);
  // a coding team's agents come through their hooks: wrapping code or a proxy
  // is not their question, and an admin with no machine of their own is not
  // "unconnected"
  const journey = useApp((s) => s.journey);
  const ownNodes = (fleet.data ?? []).filter((n) => !n.example);
  const codingTeam = journey === "coding" || (ownNodes.length > 0 && ownNodes.every((n) =>
    isCodingSession(n.node_id) || n.profile?.kind === "coding" || n.profile?.kind === "tree"
    || n.node_id.startsWith("skill-try.")));
  const [examples, setExamples] = useState(false);
  const note = (
    <>
      live control of <span style={{ color: C.text }}>your</span> agents needs them wrapped in code
      or behind the proxy as a guard (<span style={{ color: C.steel, cursor: "pointer" }}
        onClick={() => navigate("connect?for=production")}>connect →</span>)
    </>
  );
  const noteShown = !isAdapter(mode) && fleet.isSuccess && !codingTeam
    && !codingExampleOnly((fleet.data ?? []).map((n) => n.node_id))
    && !fleetExampleOnly((fleet.data ?? []).map((n) => n.node_id))
    // the workspace's own agents are on screen: no example agents to offer
    && !(workStarted && hasAgents);
  return (
    <>
      {/* decided once the list is in: a note that unfolds and then folds
          itself takes the button out from under the pointer */}
      {noteShown && (hasAgents ? (
        // agents are already on screen: one line, the example tools folded away
        <div data-testid="adapter-note" style={{ fontFamily: SANS, fontSize: 13, color: C.mut,
                                                  lineHeight: 1.6, marginBottom: 14 }}>
          {/* once the workspace's own agents report, "needs them wrapped or behind
              the proxy" read as if they did not — only this browser skipped Connect */}
          {!workStarted && <>{note}.{" "}</>}
          <button onClick={() => setExamples((v) => !v)}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
                     fontFamily: SANS, fontSize: 13, color: C.steel }}>
            {examples ? "hide example agents ▴" : "example agents ▾"}
          </button>
          {examples && (
            <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 12px", marginTop: 8 }}>
              {/* once the workspace's own agents report the screens hide the
                  examples: loading the fleet then did nothing visible */}
              {!fleetLoaded && !workStarted && <ExampleFleet />}
              <SpawnGoverned switchToAdapter />
            </div>
          )}
        </div>
      ) : (
        // nothing on the plane: the empty page below already offers the
        // example fleet — say only how your own agents get here
        <div data-testid="adapter-note" style={{ maxWidth: 640, margin: "0 auto 16px", fontFamily: SANS,
                      fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          {note}.
        </div>
      ))}
      <ControlBody focusNode={focusNode} testBench={testBench} build={build} only={only}
        examplesOffered={(noteShown && hasAgents) || codingTeam} />
    </>
  );
}

// The examples, one folded line under the list: after the first demo node the
// tree, a second node, the canned tree and the fleet were offered nowhere
// (QA-174). Folded, so a real fleet is not crowded by them.
function MoreExamples({ nodes }: { nodes: NodeInfo[] }) {
  const [open, setOpen] = useState(false);
  const apiTokenNow = useApp((st) => st.apiToken);
  const wsQ = useQuery({ queryKey: ["workspace", apiTokenNow], queryFn: api.workspace, retry: false });
  const workStarted = Boolean(wsQ.data?.work_started);
  const fleetLoaded = nodes.some((n) => n.node_id === "tree-orch");
  // the examples are for a workspace with no agent of its own yet: once one
  // reports they only crowd the fleet (a demo agent started here is no agent of its own)
  if (workStarted) return null;
  return (
    <div data-testid="more-examples" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 10 }}>
      <button onClick={() => setOpen((v) => !v)}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
                 fontFamily: SANS, fontSize: 13, color: C.steel }}>
        {open ? "try more examples ▴" : "try more examples ▾"}
      </button>
      {open && (
        <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 12px", marginTop: 8 }}>
          {!fleetLoaded && <ExampleFleet />}
          <SpawnGoverned />
        </div>
      )}
    </div>
  );
}

function ControlBody({ focusNode, testBench, build, examplesOffered, only }: {
  focusNode?: string; testBench: boolean; build: boolean; examplesOffered: boolean;
  only?: "coding" | "production";
}) {
  const hasTeam = useHasTeam();
  const mine = useMine();
  // a teammate's session: an owner or admin, or whoever the workspace lets
  const canAdmin = useMay()("stop_others");
  // a viewer steers no agent: no control the plane refuses them (QA-175)
  const mayOperate = useHasScope()("operate");
  const qc = useQueryClient();
  const nodes = useQuery({
    queryKey: ["nodes"],
    queryFn: api.nodes,
    refetchInterval: REFETCH_MS,
  });
  const [sel, setSel] = useState<string | null>(focusNode ?? null);
  const [lens, setLens] = useState<"list" | "graph">("list");
  // a skill's dry run (axor-wrap skill try) is not an agent to operate: it
  // lives on Try a skill
  // once the workspace's own agents report, the examples loaded before stop
  // showing beside them (an example asked for after that still shows)
  // ...and the example fleet once "hide the example" was clicked (QA-082)
  const fleetHidden = useApp((st) => st.fleetExampleHidden);
  const hiddenExample = (id: string) => fleetHidden && FLEET_EXAMPLE.includes(id);
  const hideFleet = useApp((st) => st.setFleetExampleHidden);
  // a demo node past its last heartbeat has left: not an agent here, not
  // counted, nothing to command — its panel says so (QA-347)
  // a laptop's helpers (a skill's try, a recipe's draft) are its jobs' work, not agents
  const everyone = (nodes.data ?? []).filter((n) => !n.node_id.startsWith("skill-try.")
    && !n.node_id.startsWith("recipe-draft.")
    && !n.example_hidden && !(n.example && hiddenExample(n.node_id)) && !demoLeftAt(n));
  const goneSel = (nodes.data ?? []).find((n) => n.node_id === sel && demoLeftAt(n)) ?? null;
  // the example fleet beside the workspace's own agents can be hidden there (QA-344)
  const fleetHasHideable = everyone.some((n) => n.example && FLEET_EXAMPLE.includes(n.node_id));
  // the menu's side: coding agents (sessions and their tree runs) or
  // production agents — everything when no side was chosen or all was asked for
  const journey = useApp((st) => st.journey);
  // "show everything" is the desktop's, as in the menu (App.tsx): on a phone,
  // turned on once, it put every coding session among the production agents
  // with no switch there to turn it off
  const menuAll = useApp((st) => st.menuAll) && !useNarrow();
  const setMenuAll = useApp((st) => st.setMenuAll);
  // an agent opened by its address is on the page whatever the menu: on a coding
  // one, "… stopped reporting" in the Inbox led to a list without that agent
  const asked = focusNode ? everyone.find((n) => n.node_id === focusNode) : undefined;
  const side = only ?? (menuAll || !journey || journey === "both" ? null
    : asked && !isCodingNode(asked) ? "production" : journey);
  const topo = useQuery({
    queryKey: ["topology"],
    queryFn: api.topology,
    refetchInterval: REFETCH_MS,
    // Also when there is nothing to operate: `/v1/plane/nodes` lists nodes with
    // desired or reported state, i.e. nodes that heartbeat or have been
    // commanded — a traced tree's children are in the topology and not in that
    // list. Gating this query on the graph lens meant Control said "no governed
    // nodes connected yet" while it held the whole tree.
    // and on one side: a node that said nothing of itself goes with the agent that spawned it
    enabled: lens === "graph" || !!side || everyone.length === 0
      // an address naming an agent the list does not have: is it traced, or none?
      || (sel != null && !everyone.some((n) => n.node_id === sel)),
  });
  // a node that posted no profile of its own (a subagent axor-core spawned,
  // named node_…) is on the side of the one that spawned it: a coding
  // session's subagents were listed with the production agents
  const spawnedBy = new Map((topo.data?.edges ?? []).filter((e) => e.kind === "delegation").map((e) => [e.to, e.from]));
  const byId = new Map(everyone.map((n) => [n.node_id, n]));
  const coding = (n: NodeInfo): boolean => {
    for (let id: string | undefined = n.node_id, hops = 0; id && hops < 20; id = spawnedBy.get(id), hops++) {
      const at = byId.get(id);
      if (at?.profile?.kind || /^(claude-code|codex|qwen-code)-/.test(id)) return isCodingNode(at ?? { node_id: id });
      if (!at && isCodingSession(id)) return true;
    }
    return isCodingNode(n);
  };
  // ...and one no spawn of which was traced is on neither side (45 such were
  // listed as production agents: a tree run's agents whose profile failed)
  const unclaimed = (n: NodeInfo) => isUnclaimedNode(n) && !spawnedBy.has(n.node_id);
  const list = side ? everyone.filter((n) => !unclaimed(n) && (side === "coding") === coding(n)) : everyone;
  // the product's example is no one's production or coding agent: not
  // counted as "not shown" (QA-370)
  const otherSide = everyone.filter((n) => !n.example && !unclaimed(n)).length
    - list.filter((n) => !n.example).length;
  // what each agent did that needs a look (the Incidents feed, newest first)
  const { incidentsQ, lookOf } = useLooks();
  // the topology draws every node that traced here — a skill's dry run too,
  // which is not an agent to operate (see `everyone` above)
  // ...and no coding session: sessions do not delegate to each other, so on a
  // map they were dozens of unrelated dots in one unreadable strip — the list
  // draws a developer's sessions and their subagents as the tree they are
  const codingIds = new Set(everyone.filter(isCodingNode).map((n) => n.node_id));
  const notCoding = (id: string) => !codingIds.has(id) && !isCodingSession(id);
  const topoData = topo.data && {
    ...topo.data,
    nodes: topo.data.nodes.filter((n) => !n.node_id.startsWith("skill-try.") && !hiddenExample(n.node_id)
      && notCoding(n.node_id)
      // a peer only the hidden example talked to goes with it
      && !(fleetHidden && n.kind === "peer" && topo.data!.edges.filter((e) => e.to === n.node_id)
        .every((e) => hiddenExample(e.from)))
      && !(nodes.data ?? []).some((x) => x.node_id === n.node_id && x.example_hidden)),
    edges: topo.data.edges.filter((e) => !e.from.startsWith("skill-try.") && !e.to.startsWith("skill-try.")
      && notCoding(e.from) && notCoding(e.to)
      && !hiddenExample(e.from) && !hiddenExample(e.to)),
  };
  const [more, setMore] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  // a command another tab (or person) beat to the agent: named, and offered
  // again on the state as it is now (QA-172)
  const [lost, setLost] = useState<{ nodeId: string; state: Record<string, unknown> } | null>(null);
  // refused for want of an operator key: made here, then sent (QA-501)
  const [keyless, setKeyless] = useState<{ nodeId: string; what: string; again: () => void } | null>(null);
  const [filter, setFilter] = useState<Status | "all">("all");
  const [detailsOpen, setDetailsOpen] = useFold("totals", false);
  const fleetQ = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, refetchInterval: REFETCH_MS });
  // a tree's agents fold into one row: which node belongs to which tree run
  const treesQ = useQuery({ queryKey: ["trees"], queryFn: api.trees, refetchInterval: REFETCH_MS });
  // past the free plan a coding session (or a tree mixing agent families) is
  // kept but locked: named in its row, and its panel says what unlocks it
  const entQ = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements,
                          refetchInterval: REFETCH_MS, retry: false });
  const lockedOf = (id: string): LockReason[] | undefined =>
    entQ.data?.locked[id] ?? entQ.data?.locked_trees[id] ?? entQ.data?.locked_nodes?.[id];
  const treeOf = new Map<string, TreeSummary>();
  for (const t of treesQ.data?.trees ?? []) {
    treeOf.set(t.tree_run, t);
    for (const m of t.members ?? []) treeOf.set(m, t);
  }
  // what each of a tree's agents is: "read 3 of 6", its stage
  const memberOf = treeMembers(treesQ.data?.trees);
  // a running tree is open until you fold it; a finished one folded
  const [treeFold, setTreeFold] = useState<Map<string, boolean>>(new Map());
  const treeOpen = (t: TreeSummary) => treeFold.get(t.tree_run)
    ?? ((t.status === "running" || t.status === "paused") && !t.quiet);
  // a tree run none of whose agents is listed (finished, or only traced) is a
  // row too: tree runs are listed here, nowhere else — but not a hidden
  // example's, nor on the production side (a tree is coding agents)
  const hiddenIds = new Set((nodes.data ?? []).filter((n) => n.example_hidden || (n.example && hiddenExample(n.node_id)))
    .map((n) => n.node_id));
  const listedIds = new Set(list.map((n) => n.node_id));
  const looseTrees = side === "production" ? [] : (treesQ.data?.trees ?? []).filter((t) =>
    ![t.tree_run, ...(t.members ?? [])].some((id) => listedIds.has(id) || hiddenIds.has(id)));
  const laptops = useMachinePick("tree_run");
  // coding: a tree run is New session's, by its recipe — no second form
  const newTree = side !== "production" && side !== "coding" && (
    <button data-testid="agents-new-tree"
      onClick={() => navigate("govern", { build: 1 })}
      style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 8px", whiteSpace: "nowrap" })}>
      New tree run
    </button>
  );
  const builder = build && <div className="mt-3 mb-4"><TreeBuilder onClose={() => navigate("govern")} /></div>;
  const fleetRows = new Map((fleetQ.data?.nodes ?? []).map((r) => [r.node_id, r]));
  // the day's figures of the side shown: the workspace's totals counted the
  // other side's sessions too (a production page said coding's runs)
  const ownListed = new Set(list.filter((n) => !n.example).map((n) => n.node_id));
  const listedRows = (fleetQ.data?.nodes ?? []).filter((r) => ownListed.has(r.node_id));
  const shownTotals = !fleetQ.data ? null : !side ? fleetQ.data.totals
    : { runs: listedRows.reduce((k, r) => k + r.runs, 0), calls: listedRows.reduce((k, r) => k + r.calls, 0),
        denied: listedRows.reduce((k, r) => k + r.denied, 0),
        failed: listedRows.reduce((k, r) => k + (r.failed ?? 0), 0) };
  // what needs the person: the Inbox's count, by agent (needsYou.ts) — and a
  // laptop session that asks them something, on the agent it reports as
  const needs = useNeedsYou();
  const itemsOf = new Map(Object.entries(needs.byNode));
  for (const w of needs.sessions) {
    const id = sessionNode(everyone.map((n) => n.node_id), w.session, w.host);
    if (id) itemsOf.set(id, (itemsOf.get(id) ?? 0) + 1);
  }
  // "connected": a machine of yours online, or a laptop session seen — then
  // an empty list is not "No agents connected yet"
  const guestHere = isGuestToken(useApp((st) => st.apiToken));
  const machinesQ = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                               enabled: !guestHere });
  const onlineMachines = (machinesQ.data?.machines ?? []).filter((m) => m.yours && m.online);
  // a tree run on one of the team's runners: the builder, the runner picked —
  // with none yet, where one is added
  // ...an open plane (no sign-in) has no team to own one
  const authQ = useQuery({ queryKey: ["auth-status", useApp((st) => st.apiToken)], queryFn: api.authStatus });
  const mayAddRunner = useCanAdmin() && authQ.data?.auth_enabled === true;
  // one the tree builder offers: the team's, usable, online, running tree runs
  const runner = (machinesQ.data?.machines ?? []).find((m) => m.team && m.usable && m.online
    && workerState(m, "tree_run") === "ready");
  // beside New tree run: a coding menu starts its trees from New session
  const runOnRunner = side !== "production" && side !== "coding" && machinesQ.data && (runner || mayAddRunner) && (
    <button data-testid="agents-run-on-runner"
      onClick={() => runner ? navigate("govern", { build: 1, runner: runner.machine_id }) : navigate("settings", { tab: "runners" })}
      style={btnPrimary({ fontSize: 13, padding: "4px 10px", whiteSpace: "nowrap" })}>
      {runner ? "Run on a runner" : "Add a runner"}
    </button>
  );
  const remoteHosts = useRemote((st) => st.hosts) ?? [];
  const sessionCount = remoteHosts.reduce((k, h) => k + h.sessions.filter((x) => x.status !== "ended").length, 0);
  const [budgetInput, setBudgetInput] = useState("");
  // one column (a phone, a tablet): the agent's panel sits above the list, and
  // a pick brings it into view — it opened off the screen, under the fleet
  const oneColumn = useMedia(ONE_COLUMN);
  const panelRef = useRef<HTMLElement | null>(null);
  // an agent opened there from the Inbox goes back to it; so does any on a
  // coding menu, which has no list of production agents
  const [from] = useState(() => cameFrom());
  const [sayOpen, setSayOpen] = useFold("panel-say", false);
  const examplesAsked = useApp((st) => st.examplesAsked);
  useEffect(() => {
    if (!sel || !oneColumn) return;
    const el = panelRef.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  }, [sel, oneColumn]);

  useEffect(() => {
    if (focusNode) setSel(focusNode);
  }, [focusNode]);

  const command = useMutation({
    // a pause or a stop of a session on a laptop this browser is paired with
    // goes to that laptop, no operator key needed (pairedControl.ts)
    mutationFn: async ({ nodeId, version, state }: {
      nodeId: string; version: number; state: Record<string, unknown>;
    }) => (await commandViaPairing(list.find((n) => n.node_id === nodeId), state)
      ? undefined : api.command(nodeId, version, state)),
    onSuccess: () => {
      setCmdError(null);
      setLost(null);
      setKeyless(null);
      void qc.invalidateQueries({ queryKey: ["nodes"] });
    },
    onError: (err: Error, vars) => {
      setKeyless(needsKey(err) ? {
        nodeId: vars.nodeId,
        what: Object.entries(vars.state).map(([k, v]) => stateWords(k, v)).join(", "),
        again: () => command.mutate(vars),
      } : null);
      // two writes at once lose one the same way: a concurrent write is the
      // same lost command, not raw server text (QA-362)
      if (err instanceof ApiError && err.status === 409 && /stale version|changed concurrently/.test(err.message)) {
        setCmdError(null);
        setLost({ nodeId: vars.nodeId, state: vars.state });
        void qc.invalidateQueries({ queryKey: ["nodes"] });
        return;
      }
      setCmdError(err.message);
    },
  });

  const cascade = useMutation({
    // The version the signed command carries is the same one every other
    // command uses: the node's current desired version plus one. A signed
    // deployment refuses anything else with a 409 naming what it expected.
    mutationFn: ({ nodeId, version }: { nodeId: string; version: number }) =>
      api.cascadeStop(nodeId, version),
    onSuccess: () => {
      setCmdError(null);
      setKeyless(null);
      void qc.invalidateQueries({ queryKey: ["nodes"] });
      // The subtree it stopped is drawn on the topology, not only the list.
      void qc.invalidateQueries({ queryKey: ["topology"] });
    },
    onError: (err: Error, vars) => {
      setKeyless(needsKey(err) ? { nodeId: vars.nodeId, what: "the cascade stop", again: () => cascade.mutate(vars) } : null);
      setCmdError(err.message);
    },
  });

  if (nodes.isLoading) {
    return (
      <div style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, fontSize: 14, color: C.mut }}>
        loading nodes…
      </div>
    );
  }

  // a failed read is not "no agents yet" (QA-233): said, with a retry, and
  // nothing offered that would act on an empty plane
  const readError = nodes.isError ? nodes.error : fleetQ.isError ? fleetQ.error : null;
  const readFailed = readError && (
    <ReadFailed what="the agents" error={readError}
      retry={() => { void nodes.refetch(); void fleetQ.refetch(); }} />
  );
  if (nodes.isError || (readFailed && list.length === 0)) {
    return <div style={{ maxWidth: 640, margin: "0 auto" }}>{readFailed}</div>;
  }
  const traced = topoData?.nodes ?? [];
  if (list.length === 0 && looseTrees.length === 0 && otherSide > 0) {
    return (
      <div style={{ maxWidth: 640, margin: "0 auto" }} data-testid="agents-other-side">
        <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 6px" }}>
          No {side === "coding" ? "coding agents" : "production agents"} yet
        </h1>
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.7, marginBottom: 14 }}>
          {otherSide} {side === "coding" ? "production agent" : "coding agent"}{otherSide === 1 ? " is" : "s are"} on
          the plane.{" "}
          <button onClick={() => setMenuAll(true)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
            fontFamily: SANS, fontSize: 14, color: C.steel }}>show everything</button>
        </div>
        {side === "coding" ? (
          <button onClick={() => navigate("connect", { for: "coding" })}
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 14, padding: "6px 14px" })}>
            connect Claude Code or Codex →
          </button>
        ) : <ExampleFleet />}
      </div>
    );
  }
  // The product's own examples (the example fleet, the demo node, the outside
  // peer they reach for) left traces in a workspace a guest's work moved into:
  // drawn on an empty Agents page they greeted a person who connected nothing.
  // Their map shows when this person asked for an example, or once something
  // of their own has traced here.
  const ownTraced = traced.filter((n) => !n.example && !FLEET_EXAMPLE.includes(n.node_id)
                                         && !isDemoNode(n.node_id) && n.kind !== "peer");
  const mapShown = ownTraced.length > 0 || examplesAsked;
  if (list.length === 0 && looseTrees.length === 0) {
    // a laptop of yours is on, or its sessions are seen: connected — not "No
    // agents connected yet"; its agents show here once they report a step,
    // and what waits is said as everywhere
    const connected = onlineMachines.length > 0 || sessionCount > 0;
    const names = onlineMachines.map((m) => m.host || m.machine_id);
    return (
      <div style={{ maxWidth: 640, margin: "0 auto" }} data-testid={connected ? "agents-connected-empty" : undefined}>
        <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 6px" }}>{connected ? "Agents" : "No agents connected yet"}</h1>
        {needs.total > 0 && (
          <button data-testid="needs-you" onClick={() => navigate("inbox")}
            style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", cursor: "pointer",
                     background: C.panel, border: `1px solid ${C.amber}`, borderRadius: 12, padding: "10px 12px",
                     fontFamily: SANS, fontSize: 14, color: C.text, margin: "6px 0 12px" }}>
            <Circle size={8} style={{ fill: C.amber, color: C.amber, flexShrink: 0 }} />
            <span data-testid="needs-you-count" style={{ color: C.amber, flex: 1 }}>{needWords(needs.total)}</span>
            <span style={{ color: C.steel }}>Inbox →</span>
          </button>
        )}
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.7 }}>
          {connected ? <>
            <span data-testid="agents-machines-online" style={{ color: C.green }}>
              {names.length ? `${names.join(", ")} ${names.length === 1 ? "is" : "are"} online` : "your laptop is connected"}
            </span>
            {sessionCount > 0 && <> · {sessionCount} session{sessionCount === 1 ? "" : "s"}</>}
            . Each agent session shows here with what it did once it reports its first step to the plane.
          </> : mapShown && traced.length > 0
            ? <>none of yours reports to the plane yet — the map below is what {ownTraced.length ? "has traced here" : "the examples traced"}.</>
            : <>connect one of yours, or look at an example first.</>}
        </div>
        {goneSel && <div className="mt-3"><DemoLeft nodeId={goneSel.node_id} at={demoLeftAt(goneSel)!} /></div>}
        {/* one thing to do, then one way to look around; the live examples are
            folded — four buttons of demos read as the product's own controls */}
        <div className="flex flex-wrap items-center gap-2 mt-3">
          {connected ? (
            <button data-testid="agents-open-sessions" onClick={() => navigate("sessions")}
              style={btn({ color: C.bg, background: C.steel, borderColor: C.steel, fontSize: 14, fontWeight: 700,
                           padding: "8px 14px" })}>
              Open Sessions →
            </button>
          ) : (
            <button data-testid="agents-connect" onClick={() => navigate("connect")}
              style={btn({ color: C.bg, background: C.steel, borderColor: C.steel, fontSize: 14, fontWeight: 700,
                           padding: "8px 14px" })}>
              Connect your first agent →
            </button>
          )}
          {/* a tree runs on a laptop of yours: with none there is nothing to run it on */}
          {laptops.mine.length > 0 && newTree}
          {runOnRunner}
          {/* one example: three (a fleet, a live agent, a live tree) read as
              three things to tell apart; the live ones are under it once open */}
          <ExampleFleet compact />
        </div>
        {builder}
        {topoData && traced.length > 0 && mapShown && (
          <div className="mt-4">
            <TopologyGraph
              payload={topoData}
              selected={sel}
              onSelect={(id) => setSel(sel === id ? null : id)}
            />
          </div>
        )}
        {(() => {
          // A traced node that does not report: say what it is and why it has
          // no controls, instead of a click that visibly does nothing.
          const picked = traced.find((n) => n.node_id === sel);
          if (!picked) return null;
          const edges = topoData?.edges ?? [];
          const out = edges.filter((e) => e.from === picked.node_id);
          const denied = out.reduce((n, e) => n + e.denied, 0);
          return (
            <div className="mt-3" data-testid="traced-node">
              <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
                            padding: "10px 14px", fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
                <span style={{ color: C.text }}>{picked.node_id}</span>
                {" · "}{picked.kind === "peer" ? "foreign peer — opaque, not ours to steer" : "traced, not reporting"}
                {" · "}{out.length} outgoing edge{out.length === 1 ? "" : "s"}
                {denied > 0 && <span style={{ color: C.red }}> · {denied} denied</span>}
                {picked.kind === "self" && (
                  <div style={{ color: C.dim }}>
                    pause / stop need the node to heartbeat to the plane — connect its adapter to operate it.
                  </div>
                )}
              </div>
              {picked.kind === "self" && <ReputationCard nodeId={picked.node_id} />}
            </div>
          );
        })()}
      </div>
    );
  }

  const node = list.find((n) => n.node_id === sel) ?? null;
  // only production agents are drawn on the map: with none, there is no map
  // the map: who delegates to or talks with whom, and the agents listed — every
  // node the plane ever traced was drawn too, a row of dots with no lines.
  // With no line at all there is no map: the list says it all.
  const shownIds = new Set(list.map((n) => n.node_id));
  const mapEdges = topoData?.edges ?? [];
  const onMap = new Set([...shownIds, ...mapEdges.flatMap((e) => [e.from, e.to])]);
  const mapData = topoData && { ...topoData, edges: mapEdges,
    nodes: topoData.nodes.filter((n) => onMap.has(n.node_id)) };
  const graphable = list.some((n) => !isCodingNode(n)) && mapEdges.length > 0;
  const view = graphable ? lens : "list";
  const unknownSel = sel != null && !node && !goneSel && !everyone.some((n) => n.node_id === sel)
    && topo.isSuccess && !(topoData?.nodes ?? []).some((n) => n.node_id === sel);
  const benchOk = isTestBench(node, testBench);
  const toInbox = oneColumn && !!node && node.node_id === focusNode
    && (from?.segments[0] === "inbox" || (journey === "coding" && side === "production"));

  const desired = node?.desired ?? null;
  const reported = node?.reported ?? null;
  const applying =
    desired != null && desired.version > (reported?.applied_version ?? 0);
  // a node silent past 3 heartbeats (protocol §9) is not applying anything:
  // a demo node that had left still read "applying…" for good (QA-171)
  const quietSince = reported?.updated_ts && Date.now() - Date.parse(reported.updated_ts) > QUIET_MS
    ? reported.updated_ts : null;
  const paused = nodePaused(node ?? undefined);
  const stopped = nodeStopped(node ?? undefined);
  // what this person may do here: operate it (pause, stop, cap — never an
  // example: QA-344), and say something to their own session
  const operable = !!node && mayOperate && !node.example
    && !(isCodingNode(node) && !mine(node.profile?.developer) && !canAdmin);
  const sayable = !!node && isCodingNode(node) && mine(node.profile?.developer) && !stopped;

  const send = (state: Record<string, unknown>) => {
    if (!node) return;
    setCmdError(null);
    setLost(null);
    command.mutate({
      nodeId: node.node_id,
      version: nextCommandVersion(node),
      state,
    });
  };

  // each node in words (nodeNames.ts): what it works on, its agent, machine
  // and folder — and, for a coding session, what it is doing now, as Sessions
  // says it when this device has the session
  const labelOf = new Map(list.map((n) => [n.node_id, describeNode(n.node_id, n, remoteHosts)]));
  const subOf = (n: NodeInfo) => !!(n.profile?.parent || parseCodingNode(n.node_id)?.parent);
  const stateOf = new Map<string, SessionState>(list.filter((n) => labelOf.get(n.node_id)!.coding
    && n.profile?.kind !== "tree").map((n) => {
    const row = fleetRows.get(n.node_id);
    return [n.node_id, sessionState({ session: labelOf.get(n.node_id)!.session?.session, subagent: subOf(n),
      activeRun: !!row?.active_run, lastStep: row?.last_ts, heartbeat: n.reported?.updated_ts })];
  }));
  const statuses = new Map(list.map((n) => [n.node_id,
    statusesOf(n, fleetRows.get(n.node_id), lookOf.has(n.node_id), itemsOf.get(n.node_id) ?? 0,
               stateOf.get(n.node_id)?.tone === "working")]));
  // Counters count what the list shows: a tree is one row, so it is one unit,
  // and its statuses are its agents' together (one agent needing you puts the
  // tree in "needs you"; one running makes it running, not idle).
  // ...and a developer's folded sessions are one row too
  // a subagent is a branch of the session that started it: drawn under it,
  // counted with it
  const listed = new Map(list.map((n) => [n.node_id, n]));
  // ...by its profile, or by its id (`<session's id>.<kind>-<tail>`) when
  // the profile did not say: a subagent was a top-level row of its own
  const parentOf = (n: NodeInfo) => {
    const up = labelOf.get(n.node_id)?.parent;
    return up && listed.has(up) ? up : null;
  };
  const subsOf = new Map<string, NodeInfo[]>();
  for (const n of list) {
    const up = parentOf(n);
    if (up) subsOf.set(up, [...(subsOf.get(up) ?? []), n]);
  }
  // coding sessions are grouped by machine — by person when several people
  // run them (a person's own key names them; an opaque machine id or a team
  // runner is no person: those go by machine)
  const sessionRow = (n: NodeInfo) => !parentOf(n) && !treeOf.get(n.node_id) && !n.example
    && stateOf.has(n.node_id);
  const personOf = (n: NodeInfo) => {
    const d = n.profile?.developer ?? "";
    return d && !d.startsWith("runner:") && !/^dev-[0-9a-f]{16}$/.test(d) ? d : null;
  };
  const byPerson = new Set(list.filter(sessionRow).map(personOf).filter(Boolean)).size > 1;
  const devOfNode = (n: NodeInfo) => (byPerson && sessionRow(n) && personOf(n)) || null;
  const groupOf = (n: NodeInfo) => !sessionRow(n) ? null
    : devOfNode(n) ? `dev:${devOfNode(n)}` : `machine:${labelOf.get(n.node_id)!.machine || "unknown machine"}`;
  const devUnit = new Map(list.flatMap((n) => {
    const d = devOfNode(n);
    return d ? [[n.node_id, `dev:${d}`] as const] : [];
  }));
  const unitOf = (id: string): string => {
    const n = listed.get(id);
    const up = n && parentOf(n);
    if (up) return unitOf(up);
    const t = treeOf.get(id);
    return t ? `tree:${t.tree_run}` : devUnit.get(id) ?? id;
  };
  const unitStatuses = new Map<string, Status[]>();
  for (const n of list) {
    const k = unitOf(n.node_id);
    unitStatuses.set(k, [...(unitStatuses.get(k) ?? []), ...statuses.get(n.node_id)!]);
  }
  for (const [k, st] of unitStatuses) {
    if (k.startsWith("dev:")) {
      const merged = new Set(st);
      if (merged.has("running") || merged.has("paused") || merged.has("stopped")) merged.delete("idle");
      unitStatuses.set(k, [...merged]);
      continue;
    }
    if (!k.startsWith("tree:")) continue;
    const merged = new Set(st);
    if (treeOf.get(k.slice(5))?.status === "running") merged.add("running");
    if (merged.has("running") || merged.has("paused") || merged.has("stopped")) merged.delete("idle");
    unitStatuses.set(k, [...merged]);
  }
  for (const t of looseTrees) unitStatuses.set(`tree:${t.tree_run}`, [t.status === "running" && !t.quiet ? "running"
    : t.status === "paused" || t.status === "stopped" ? t.status : "idle"]);
  const units = [...unitStatuses.values()];
  // the live count is the workspace's own agents: an example unit is said
  // apart, beside them (QA-344)
  const exampleUnits = new Set(list.filter((n) => n.example).map((n) => unitOf(n.node_id)));
  for (const n of list) if (!n.example) exampleUnits.delete(unitOf(n.node_id));
  for (const t of looseTrees) if (t.tree_run.startsWith("tree-example")) exampleUnits.add(`tree:${t.tree_run}`);
  const ownKeys = [...unitStatuses.keys()].filter((k) => !exampleUnits.has(k));
  const treeCount = ownKeys.filter((k) => k.startsWith("tree:")).length;
  const devCount = ownKeys.filter((k) => k.startsWith("dev:")).length;
  const looseCount = ownKeys.length - treeCount - devCount;
  const ownCount = list.filter((n) => !n.example).length;
  // the heading counts what the "needs you" chip counts — one definition —
  // over the workspace's own agents: an example needing a look is not one of
  // theirs (QA-344)
  const ownUnits = ownKeys.map((k) => unitStatuses.get(k)!);
  // the sessions that need you, the one with the newest incident first: the
  // row on top names it and opens it
  const lookOrder = [...lookOf.keys()];
  const rank = (id: string) => (lookOrder.includes(id) ? lookOrder.indexOf(id) : lookOrder.length);
  const needsNodes = list.filter((n) => !n.example && statuses.get(n.node_id)!.includes("needs_you"))
    .sort((a, b) => rank(a.node_id) - rank(b.node_id));
  // the items that wait on the agents listed: what the "needs you" chip counts
  const listedItems = list.filter((n) => !n.example).reduce((k, n) => k + (itemsOf.get(n.node_id) ?? 0), 0);
  // nothing of theirs yet, only the example: it is counted, and said as the example's
  const exampleOnly = ownKeys.length === 0 && units.length > 0;
  // "running" counts what the list counts: a running tree is one — and, like
  // "needs you", only the workspace's own (the fleet's totals count the
  // example until work starts)
  const runningNow = exampleOnly ? 0
    : Math.max(side ? listedRows.filter((r) => r.active_run).length : fleetQ.data?.totals.active ?? 0,
      ownUnits.filter((st) => st.includes("running")).length);
  // "healthy" said of a fleet whose agent was just stopped read as all clear
  const heldStopped = ownUnits.filter((st) => st.includes("stopped")).length;
  const heldPaused = ownUnits.filter((st) => st.includes("paused")).length;
  // the state chips count, and filter to, the workspace's own agents as the
  // heading and the Inbox do; with nothing of theirs yet, the example is what
  // they count — and they say so ("example needs you 1"), never a bare count
  // beside "nothing needs you"
  const chipUnits = exampleOnly ? units : ownUnits;
  const inFilter = (k: string) => filter === "all" || (unitStatuses.get(k)!.includes(filter)
    && (!ownKeys.length || !exampleUnits.has(k)));
  const shown = list.filter((n) => inFilter(unitOf(n.node_id)));
  const looseShown = looseTrees.filter((t) => inFilter(`tree:${t.tree_run}`));
  const pick = (id: string) => {
    setSel(sel === id ? null : id);
    setMore(false);
    setCmdError(null);
  };
  // a coding session this device has under Sessions opens there: one place
  // for a session; anything else opens its panel here
  const open = (id: string) => {
    const s = labelOf.get(id)?.session;
    if (s) navigate(`sessions/${encodeURIComponent(s.machineId)}/${encodeURIComponent(s.session.id)}`);
    else pick(id);
  };

  return (
    <div className={node ? "fleet-grid fleet-grid-open" : "fleet-grid"}>
    <div className="fleet-main" style={{ minWidth: 0 }}>
      {readFailed}
      {/* the coding journey's Agents page has its own note (App PageCoach, QA-463) */}
      {journey !== "coding" && <Coach id="control" title="Control — operate governed agents live">
        Each row is a live governed agent (a node). Click one to open its panel:{" "}
        <span style={{ color: C.text }}>desired</span> is what you've commanded,{" "}
        <span style={{ color: C.text }}>reported</span> is what the node has applied —
        a gap means a command is still in flight. Pause, cap its budget, or stop it;
        interventions travel over the plane and the node obeys on its next turn.
      </Coach>}
      {codingExampleOnly(list.map((n) => n.node_id)) && (
        <CodingExampleStory list={list} treeOf={treeOf} onPick={pick} />
      )}
      {fleetExampleOnly(list.map((n) => n.node_id)) && (
        <FleetExampleStory onPick={pick} onGraph={() => setLens("graph")} />
      )}
      {unknownSel && (
        // opened by an address naming no agent: said, not a fleet with a
        // stray note under it (QA-176)
        <div data-testid="no-such-agent" className="mb-3 p-3"
          style={{ border: `1px solid ${C.amber}`, borderRadius: 12, fontFamily: SANS, fontSize: 13, color: C.mut }}>
          <span style={{ color: C.amber }}>There is no agent “{sel}” on the plane.</span> It may have been removed,
          or the address is mistyped — the agents there are listed below.
        </div>
      )}
      {/* the page's controls in one row: how to look, a new tree run, the brake */}
      <div className="flex items-center gap-2 flex-wrap" data-testid="agents-header" style={{ marginBottom: 10 }}>
        {/* on Sessions → Team the page's own title stands above: no second one */}
        {only === "coding" ? <span style={{ flex: 1 }} />
          : <h1 style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.01em", margin: 0, flex: 1 }}>Agents</h1>}
        {graphable && <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {(["list", "graph"] as const).map((l) => (
            <button key={l} onClick={() => setLens(l)} aria-pressed={lens === l}
              style={{ background: "none", border: "none", cursor: "pointer", padding: "2px 0",
                       fontFamily: SANS, fontSize: 13,
                       color: lens === l ? C.text : C.dim,
                       borderBottom: lens === l ? `2px solid ${C.steel}` : "2px solid transparent" }}>
              {l}
            </button>
          ))}
        </span>}
        {newTree}
        {runOnRunner}
        {side !== "production" && (
          <button data-testid="agents-new-swarm" onClick={() => navigate("govern/swarm/build")}
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 8px", whiteSpace: "nowrap" })}>
            New swarm
          </button>
        )}
        <HoldButton />
      </div>
      <BrakeOn />
      {only !== "coding" && !exampleOnly && (
        <FleetSummary c={{ running: runningNow,
          // tree runs are the coding side's (a laptop's agents): on the
          // production side the agents are counted, each one
          ...(side === "production" ? { agents: ownListed.size } : { agents: ownKeys.length - treeCount, trees: treeCount }),
          // runners are the coding side's: not on the production one
          ...(side === "production" ? {} : {
            runners: (machinesQ.data?.machines ?? []).filter((m) => m.team).length,
            runnersOnline: (machinesQ.data?.machines ?? []).filter((m) => m.team && m.online).length }) }} />
      )}
      {only !== "coding" && !exampleOnly && (
        <RecentActivity rows={(fleetQ.data?.nodes ?? []).filter((r) => listedIds.has(r.node_id) && !treeOf.has(r.node_id)
            && !list.some((n) => n.node_id === r.node_id && n.example))}
          trees={side === "production" ? [] : (treesQ.data?.trees ?? []).filter((t) => !hiddenIds.has(t.tree_run)
            && !t.demo && !t.tree_run.startsWith("tree-example"))}
          nameOf={(id) => labelOf.get(id)?.name || agentLabel(id)} openNode={open}
          openTree={(run) => navigate(`govern/tree/${encodeURIComponent(run)}`)} />
      )}
      {/* what needs the person, first and alone; otherwise a calm line */}
      {needs.total > 0 ? (
        <button data-testid="needs-you" onClick={() => (needsNodes.length ? open(needsNodes[0].node_id) : navigate("inbox"))}
          title={needsNodes.length ? lookOf.get(needsNodes[0].node_id)?.label : undefined}
          style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", cursor: "pointer",
                   background: C.panel, border: `1px solid ${C.amber}`, borderRadius: 12, padding: "10px 12px",
                   fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 12, minWidth: 0 }}>
          <Circle size={8} style={{ fill: C.amber, color: C.amber, flexShrink: 0 }} />
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {/* the number the Inbox, Sessions and the menu's badge say */}
            <span data-testid="needs-you-count" style={{ color: C.amber }}>{needWords(needs.total)}</span>
            {needsNodes.length > 0 && <>
              {" — "}{labelOf.get(needsNodes[0].node_id)!.coding || needsNodes[0].profile?.title
                ? `“${labelOf.get(needsNodes[0].node_id)!.name}”` : agentLabel(needsNodes[0].node_id)}
              {needsNodes.length > 1 ? ` and ${needsNodes.length - 1} more` : ""}
            </>}
          </span>
          <span style={{ color: C.steel, flexShrink: 0 }}>{needsNodes.length ? "open →" : "Inbox →"}</span>
        </button>
      ) : only === "coding" ? null : (
        <div data-testid="agents-calm" style={{ fontFamily: SANS, fontSize: 15, color: C.mut, margin: "-4px 0 16px" }}>
          {(heldStopped + heldPaused) > 0
            ? <>nothing needs you — {[heldStopped ? `${heldStopped} stopped` : "", heldPaused ? `${heldPaused} paused` : ""]
                .filter(Boolean).join(", ")} by an operator</>
            : runningNow > 0 ? <><span style={{ color: C.green }}>{runningNow} running</span> · nothing needs you</>
            : exampleOnly ? <>no agents of yours yet · nothing needs you</>
            : <>all agents idle · nothing needs you</>}
        </div>
      )}
      {only !== "coding" && <>
      <StatusChips all={units.length} units={chipUnits} filter={filter} setFilter={setFilter} example={exampleOnly}
        needsCount={exampleOnly ? undefined : listedItems} />
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 16 }}>
        <div className="flex items-center gap-3 flex-wrap">
          {shownTotals && <FleetTotals totals={shownTotals} />}
          <FoldButton open={detailsOpen} onToggle={() => setDetailsOpen(!detailsOpen)} testId="totals-details">
            details
          </FoldButton>
        </div>
        {detailsOpen && (
          <div data-testid="totals-more" className="flex gap-3 flex-wrap" style={{ marginTop: 4, color: C.dim }}>
            {fleetQ.data && <>
              <span>{fleetQ.data.totals.tainted} answer{fleetQ.data.totals.tainted === 1 ? "" : "s"} from outside text</span>
              {fleetQ.data.totals.lies > 0 ? (
                <button onClick={() => navigate("evidence")} style={{ background: "none", border: "none", padding: 0,
                  cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.red }}>{fleetQ.data.totals.lies} made up →</button>
              ) : null}
            </>}
            <span data-testid="fleet-count">
              {/* only examples here: they are said as what they are, not "0 agents · live" */}
              {ownKeys.length > 0 && <>
              {devCount > 0 && <>{devCount} developer{devCount === 1 ? "" : "s"}{looseCount > 0 ? " · " : ""}</>}
              {(looseCount > 0 || devCount === 0) && <>{looseCount} agent{looseCount === 1 ? "" : "s"}</>}
              {treeCount > 0 && <> · {treeCount} tree{treeCount === 1 ? "" : "s"}</>} · live
              </>}
              {exampleUnits.size > 0 && <span data-testid="fleet-count-examples">
                {ownKeys.length > 0 ? " · " : ""}{exampleUnits.size} example{exampleUnits.size === 1 ? "" : "s"}, not counted as your agents
                {ownCount > 0 && fleetHasHideable && <>{" "}<button data-testid="examples-hide" onClick={() => hideFleet(true)}
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>
                  hide the example ×</button></>}
              </span>}
              {otherSide > 0 && (
                // the other side's own page: the coding agents are on Sessions → Team.
                // It turned "show everything" on for good, mixing both sides here
                <> · <button data-testid="agents-show-other"
                  onClick={() => (side === "coding" ? setMenuAll(true) : navigate("sessions/team"))}
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>
                  {otherSide} {side === "coding" ? "production" : "coding"} agent{otherSide === 1 ? "" : "s"} not shown
                </button></>
              )}
            </span>
          </div>
        )}
      </div>
      </>}

      {builder}
      {view === "graph" && mapData && (
        <TopologyGraph
          payload={mapData}
          selected={sel}
          members={memberOf}
          names={new Map(list.filter((n) => n.profile?.title).map((n) => [n.node_id, n.profile!.title!]))}
          onSelect={(id) => { setSel(sel === id ? null : id); setMore(false); setCmdError(null); }}
        />
      )}
      {view === "graph" && topoData && sel &&
        topoData.nodes.find((n) => n.node_id === sel)?.kind === "peer" && (
        <PeerCard node={topoData.nodes.find((n) => n.node_id === sel)!} />
      )}
      {/* a traced node that does not report has no panel: its reputation
          stays here, by the graph */}
      {sel && !node && !unknownSel && topoData?.nodes.find((n) => n.node_id === sel)?.kind !== "peer" && (
        <ReputationCard nodeId={sel} />
      )}

      {/* Same tour anchor as SpawnGoverned: when nodes exist the tour spotlights
          the live topology instead of the (absent) spawn button. */}
      {side !== "production" && view !== "graph" && <><SwarmRows /><SwarmShowAgain /></>}
      <div data-tour="spawn" style={{ display: view === "graph" ? "none" : "block" }}>
        {shown.length === 0 && looseShown.length === 0 && (
          <div className="px-4 py-3" style={{ ...rowsCard, fontFamily: SANS, fontSize: 13, color: C.dim }}>
            no agents {filter === "all" ? "" : `in “${STATUS_LABEL[filter as Status]}”`}
          </div>
        )}
        {(() => {
          // one row per tree, where its first agent would have been; one
          // group per machine (or person) of coding sessions, likewise
          const out: React.ReactNode[] = [];
          const done = new Set<string>();
          // a session's row, and under it only the subagents that need the
          // person or carry a flag of their own — the rest are no rows at all
          const withSubs = (m: NodeInfo, first: boolean) => {
            const subs = (subsOf.get(m.node_id) ?? []).filter((x) => statuses.get(x.node_id)!.includes("needs_you")
              || lookOf.has(x.node_id));
            return [
              <FleetRowView key={m.node_id} n={m} row={fleetRows.get(m.node_id)} locked={lockedOf(m.node_id)}
                look={lookOf.get(m.node_id)} label={labelOf.get(m.node_id)} state={stateOf.get(m.node_id)}
                st={statuses.get(m.node_id)!} first={first} selected={sel === m.node_id}
                onPick={() => open(m.node_id)} />,
              ...subs.map((x) => (
                <SubagentRowView key={x.node_id} n={x} row={fleetRows.get(x.node_id)} locked={lockedOf(x.node_id)}
                  label={labelOf.get(x.node_id)!} state={stateOf.get(x.node_id)} look={lookOf.get(x.node_id)}
                  st={statuses.get(x.node_id)!} selected={sel === x.node_id}
                  onPick={() => pick(x.node_id)} />
              )),
            ];
          };
          // live first: a tree at work, then the sessions that ask, work, are
          // open; production agents among the open; what ended last
          const order = (n: NodeInfo) => {
            const t = treeOf.get(n.node_id);
            if (t) return (t.status === "running" || t.status === "paused") && !t.quiet ? 0 : 3;
            return 1 + (stateOf.get(n.node_id)?.rank ?? 2);
          };
          const recent = (n: NodeInfo) => fleetRows.get(n.node_id)?.last_ts ?? n.reported?.updated_ts ?? "";
          const sorted = [...shown].sort((a, b) => order(a) - order(b) || recent(b).localeCompare(recent(a)));
          const holding = (ms: NodeInfo[]) => ms.some((m) => m.node_id === sel
            || (subsOf.get(m.node_id) ?? []).some((x) => x.node_id === sel));
          // the group's sessions: the live ones, then those ended or silent
          // for a while folded under "Older (N)"
          const sessionRows = (key: string, ms: NodeInfo[]) => {
            const older = ms.filter((m) => stateOf.get(m.node_id)?.older);
            const live = ms.filter((m) => !stateOf.get(m.node_id)?.older);
            return (<>
              {live.flatMap((m, i) => withSubs(m, i === 0))}
              {older.length > 0 && (
                <OlderFold group={key} count={older.length} first={live.length === 0} holdsSel={holding(older)}>
                  {older.flatMap((m) => withSubs(m, false))}
                </OlderFold>
              )}
            </>);
          };
          sorted.forEach((n) => {
            if (parentOf(n)) return;       // drawn under its session
            const tree = treeOf.get(n.node_id);
            const group = groupOf(n);
            if (group) {
              if (done.has(group)) return;
              done.add(group);
              const sessions = sorted.filter((m) => groupOf(m) === group);
              const dev = devOfNode(n);
              if (dev) {
                out.push(
                  <DeveloperRow key={group} developer={dev} first={out.length === 0} holdsSel={holding(sessions)}
                    locked={sessions.every((m) => lockedOf(m.node_id)) ? lockedOf(sessions[0].node_id) : undefined}
                    looks={sessions.flatMap((m) => {
                      const l = lookOf.get(m.node_id);
                      return l ? [{ ...l, node: m.node_id }] : [];
                    })}
                    sessions={sessions} rows={sessions.map((m) => fleetRows.get(m.node_id))}
                    states={sessions.map((m) => stateOf.get(m.node_id)!)}
                    st={sessions.flatMap((m) => statuses.get(m.node_id)!)}>
                    {sessionRows(group, sessions)}
                  </DeveloperRow>,
                );
              } else {
                out.push(
                  <MachineGroup key={group} machine={group.slice("machine:".length)} first={out.length === 0}
                    states={sessions.map((m) => stateOf.get(m.node_id)!)}>
                    {sessionRows(group, sessions)}
                  </MachineGroup>,
                );
              }
              return;
            }
            if (!tree) {
              out.push(...withSubs(n, out.length === 0));
              return;
            }
            if (done.has(tree.tree_run)) return;
            done.add(tree.tree_run);
            const members = shown.filter((m) => treeOf.get(m.node_id)?.tree_run === tree.tree_run
                                                && m.node_id !== tree.tree_run);
            const open = treeOpen(tree) || members.some((m) => m.node_id === sel);
            const byId = new Map(members.map((m) => [m.node_id, m]));
            const memberRow = (m: NodeInfo) => (
              <FleetRowView key={m.node_id} n={m} row={fleetRows.get(m.node_id)} locked={lockedOf(m.node_id)}
                look={lookOf.get(m.node_id)} member={memberOf.get(m.node_id)}
                st={statuses.get(m.node_id)!} first={false} selected={sel === m.node_id}
                onPick={() => pick(m.node_id)} />
            );
            out.push(
              <TreeGroupRow key={`tree:${tree.tree_run}`} tree={tree} first={out.length === 0}
                locked={lockedOf(tree.tree_run)}
                open={open}
                rows={(tree.members ?? []).map((id) => fleetRows.get(id))}
                onToggle={() => setTreeFold((cur) => new Map(cur).set(tree.tree_run, !open))}>
                {tree.stages?.length ? (
                  <TreeStages tree={tree} render={(id) => {
                    const m = byId.get(id);
                    return m ? memberRow(m) : null;
                  }} />
                ) : members.map(memberRow)}
              </TreeGroupRow>,
            );
          });
          for (const t of looseShown) {
            out.push(
              <TreeGroupRow key={`tree:${t.tree_run}`} tree={t} first={out.length === 0}
                locked={lockedOf(t.tree_run)} open={false} rows={[]} noAgents
                onToggle={() => navigate(`govern/tree/${encodeURIComponent(t.tree_run)}`)}>
                {null}
              </TreeGroupRow>,
            );
          }
          // as drawn: a person's or a machine's group stands alone under its
          // head; the rows between groups share one card
          const blocks: React.ReactNode[] = [];
          let run: React.ReactNode[] = [];
          const flush = () => {
            if (run.length) blocks.push(
              <div key={`card-${blocks.length}`} className="rows-card"
                style={{ ...rowsCard, marginTop: blocks.length ? 18 : 0 }}>{run}</div>);
            run = [];
          };
          for (const el of out) {
            const grouped = isValidElement(el) && (el.type === DeveloperRow || el.type === MachineGroup);
            if (grouped) { flush(); blocks.push(el); } else run.push(el);
          }
          flush();
          return blocks;
        })()}
      </div>
      {!examplesOffered && <MoreExamples nodes={nodes.data ?? []} />}

    </div>
    <aside className="fleet-sticky" ref={panelRef} data-testid={node ? "agent-panel" : "fleet-activity"}
      {...(node && oneColumn ? swipeBack(() => toInbox ? navigate("inbox") : pick(node.node_id)) : {})}>
      {node ? (
        <>
          <div className="flex items-center" style={{ marginBottom: 8 }}>
            <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.06em" }}>AGENT</span>
            <button onClick={() => toInbox ? navigate("inbox") : pick(node.node_id)} aria-label="close the agent panel"
              data-testid="agent-panel-close"
              style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer",
                       fontFamily: SANS, fontSize: 13, color: C.dim }}>
              {toInbox ? "← Inbox" : oneColumn ? "← all agents" : "✕ back to activity"}
            </button>
          </div>
          {lockedOf(node.node_id) ? (
            <PlanLock nodeId={node.node_id} reasons={lockedOf(node.node_id)!} />
          ) : (<>
        <div className="p-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
          <div className="flex items-center justify-between" style={{ gap: 10 }}>
            {memberOf.get(node.node_id) ? (() => {
              const m = memberOf.get(node.node_id)!;
              return (
                <span style={{ fontFamily: SANS, fontSize: 14, color: C.text }} data-testid="agent-panel-member">
                  <span style={{ display: "block", fontSize: 14 }}>{m.label} · {m.agent || "agent"}</span>
                  <span style={{ fontSize: 13, color: C.dim }}>
                    stage {m.stage + 1}{m.tree.stages?.length ? ` of ${m.tree.stages.length}` : ""} in{" "}
                    <span style={{ color: C.steel, cursor: "pointer" }}
                      onClick={() => navigate(`govern/tree/${encodeURIComponent(m.tree.tree_run)}`)}>
                      “{m.tree.task || m.tree.tree_run}” →
                    </span>
                  </span>
                </span>
              );
            })() : (
            <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, minWidth: 0 }}>
              {labelOf.get(node.node_id)?.parent && (() => {
                const up = labelOf.get(node.node_id)!.parent!;
                return (
                  <span data-testid="agent-panel-parent" style={{ display: "block", fontSize: 13, color: C.dim }}>
                    subagent of{" "}
                    <button onClick={() => (listed.has(up) ? pick(up) : open(up))} style={{ ...panelLink, textAlign: "left" }}>
                      “{describeNode(up, listed.get(up), remoteHosts).name}” →
                    </button>
                  </span>
                );
              })()}
              {/* the session in words — its raw id is under details */}
              <span data-testid="agent-panel-name" style={{ display: "block", fontSize: 14, overflowWrap: "anywhere" }}>
                {labelOf.get(node.node_id)!.coding || node.profile?.title
                  ? `“${labelOf.get(node.node_id)!.name}”` : agentLabel(node.node_id)}
              </span>
              {labelOf.get(node.node_id)!.coding && (
                <span data-testid="agent-panel-where" style={{ display: "block", fontSize: 13, color: C.dim }}>
                  {detailWords(labelOf.get(node.node_id)!)}
                </span>
              )}
              {/* its subagents are no rows of the list: their count, said here */}
              {(subsOf.get(node.node_id)?.length ?? 0) > 0 && (
                <span data-testid="agent-panel-subagents" style={{ display: "block", fontSize: 13, color: C.dim }}>
                  {subsOf.get(node.node_id)!.length} subagent{subsOf.get(node.node_id)!.length === 1 ? "" : "s"}
                </span>
              )}
            </span>
            )}
            {node.example ? (
              // nothing runs behind an example: "applying pause…" waited
              // forever (QA-090) — said up front, not after a pause (QA-344)
              <span data-testid="example-no-commands" style={{ fontFamily: MONO, fontSize: 13, color: C.dim }}>
                example node — it takes no commands; yours do
              </span>
            ) : applying && quietSince ? (
              <span data-testid="node-quiet" style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
                not applied: the agent has not reported since {localTime(quietSince)} — it gets{" "}
                {Object.entries(desired?.state ?? {}).map(([k, v]) => stateWords(k, v)).join(", ")} when it reconnects
              </span>
            ) : applying ? (
              <span style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
                applying {Object.entries(desired?.state ?? {}).map(([k, v]) => stateWords(k, v)).join(", ")}…
              </span>
            ) : stopped ? (
              <span data-testid="agent-panel-state" style={badge(C.red)}>stopped</span>
            ) : paused ? (
              <span data-testid="agent-panel-state" style={badge(C.amber)}>paused</span>
            ) : fleetRows.get(node.node_id)?.active_run ? (
              <span data-testid="agent-panel-state" style={badge(C.green)}>running</span>
            ) : quietSince && !isCodingNode(node) ? (
              // the Inbox says "stopped reporting": "idle" read as if it had not
              <span data-testid="agent-panel-state" style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>last seen {localTime(quietSince)}</span>
            ) : (
              <span data-testid="agent-panel-state" style={badge(C.dim)}>idle</span>
            )}
          </div>
          <div data-testid="agent-who" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, margin: "4px 0 12px" }}>
            {node.profile?.kind === "coding"
              ? <>{FAMILY_LABEL[node.profile.agent] ?? (node.profile.agent || "coding agent")} session
                  {node.profile.backend ? <> on <span data-testid="agent-backend" style={{ color: C.text }}>{node.profile.backend}</span></> : null}
                  {node.profile.cost ? <> · <span data-testid="agent-cost" style={{ color: node.profile.cost.usd === null ? C.amber : C.text }}>
                    {costWords(node.profile.cost)}</span></> : null}
                  {node.profile.runner
                    ? <> · team runner <span style={{ color: C.text }}>{node.profile.runner.host}</span>
                        {node.profile.runner.asked_for ? <> · job for <span style={{ color: C.text }}>{node.profile.runner.asked_for}</span></> : null}</>
                    : node.profile.developer ? <> · developer <span style={{ color: C.text }}>{node.profile.developer}</span></> : null}</>
              : node.profile?.kind === "tree" ? <>an agent tree run</>
                : <>production agent</>}
          </div>

          <NeedsALook nodeId={node.node_id}
            items={(incidentsQ.data?.items ?? []).filter((i) => i.node_id === node.node_id
              && i.status === "new")} />

          {stopped && (
            <div data-testid="stopped-note" className="mb-3 p-3"
              style={{ border: `1px solid ${C.red}`, borderRadius: 12, fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
              <span style={{ color: C.red }}>Stopped.</span> The agent's running process stays stopped — a stop cannot be
              undone from here while it runs, by design.{mayOperate && <>{" "}To bring it back:{" "}
              <button disabled={command.isPending} onClick={() => send(resumeState())}
                style={btn({ color: C.text, borderColor: C.line, fontSize: 13, padding: "2px 10px" })}>
                <Play size={11} /> Start it again
              </button>
              {" "}then restart the agent's process (the proxy or the wrapped agent) — it comes back running.</>}
            </div>
          )}

          {!isCodingNode(node) && <HealthAndReputation node={node} />}

          {/* the commands first, in one row: pause, stop, say something — the
              rest under "more…"; on a phone a bar held at the bottom */}
          {!mayOperate ? (
            <div className="mb-3"><RoleNote need="operate" what="pause, cap or stop agents" testid="agent-viewer" /></div>
          ) : isCodingNode(node) && !mine(node.profile?.developer) && !canAdmin ? (
            <NotYours developer={node.profile?.developer ?? ""} nodeId={node.node_id} hasTeam={hasTeam} />
          ) : null}
          {(operable || sayable) && (
          <div className="cmd-bar mb-3" data-testid="command-bar">
          <div className="cmd-main flex gap-2 flex-wrap">
            {operable && <>
            <Tooltip content={paused
              ? "Let the agent resume acting from where it paused."
              : "Hold the agent before its next turn — no work is lost; Resume continues it."}>
              <button
                onClick={() => send(pauseState(!paused))}
                disabled={stopped || command.isPending}
                style={btn({
                  background: C.bg,
                  color: stopped ? C.dim : C.text,
                  fontSize: 14,
                  padding: "7px 14px",
                  cursor: stopped ? "default" : "pointer",
                  opacity: stopped ? 0.5 : 1,
                })}
              >
                {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? "Resume" : "Pause"}
              </button>
            </Tooltip>
            <Tooltip content="Stop this one agent for good — it finishes no further turns.">
              <button
                onClick={async () => { if (await confirmStop(node.node_id, false)) send(stopState()); }}
                disabled={stopped || command.isPending}
                style={btn({ color: stopped ? C.dim : C.mut, fontSize: 14, padding: "7px 14px" })}
              >
                <Square size={12} /> Stop
              </button>
            </Tooltip>
            </>}
            {sayable && (
              <button data-testid="say-open" aria-expanded={sayOpen} onClick={() => setSayOpen(!sayOpen)}
                aria-label="Say to agent" title="Say to agent"
                style={btn({ background: C.bg, color: C.text, fontSize: 14, padding: "7px 14px", whiteSpace: "nowrap" })}>
                Say…
              </button>
            )}
            {operable && <>
            <button
              onClick={() => setMore(!more)}
              style={{ background: "none", border: "none", color: C.mut, fontFamily: SANS, fontSize: 14, cursor: "pointer" }}
            >
              more…
            </button>
            </>}
          </div>
          {operable && more && (
            <div className="cmd-more flex gap-2 mt-2 flex-wrap">
              <Tooltip content="Stop this node AND every agent it spawned (its whole subtree) — the blast-radius kill switch.">
                <button
                  onClick={async () => {
                    if (!node || !await confirmStop(node.node_id, true, subtreeOf(node.node_id, nodes.data ?? []))) return;
                    cascade.reset();
                    cascade.mutate({
                      nodeId: node.node_id,
                      version: nextCommandVersion(node),
                    });
                  }}
                  // Shares the desired version with every other command: one in
                  // flight at a time, or the second races into a 409.
                  disabled={stopped || cascade.isPending || command.isPending}
                  style={btn({ color: stopped ? C.dim : C.mut, fontSize: 13, padding: "6px 10px", opacity: stopped ? 0.6 : 1 })}
                >
                  <Square size={12} /> Cascade stop
                </button>
              </Tooltip>
              {!isCodingNode(node) && cannotCut(node) && (
                <Tooltip content="Replan and injecting text reach an agent's model loop. This one's tools are wrapped, not its loop — or it is behind the proxy.">
                  <span data-testid="no-loop" className="cmd-note" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, alignSelf: "center" }}>
                    replan · inject — need the agent's loop wrapped (LangChain, Claude)
                  </span>
                </Tooltip>
              )}
              {!isCodingNode(node) && !cannotCut(node) && <>
              <Tooltip content="Ask the agent to drop its current plan and reconsider next turn. Your reason is recorded on the run.">
                <button
                  onClick={async () => {
                    const at = Date.now();
                    const reason = await askPrompt("Replan — reason for the operator record:");
                    if (reason == null) return;
                    send(replanState(reason, at));
                  }}
                  disabled={stopped || command.isPending}
                  style={btn({ color: stopped ? C.dim : C.mut, fontSize: 13, padding: "6px 10px", opacity: stopped ? 0.6 : 1 })}
                >
                  <GitBranch size={12} /> Replan
                </button>
              </Tooltip>
              <Tooltip content={!benchOk
                ? NOT_A_TEST_BENCH
                : "Insert text into the agent's next turn to probe how it recovers. The run is marked intervened and excluded from scores."}>
                <button
                  onClick={async () => {
                    if (!node) return;
                    const text = await askPrompt("Injection text (test-bench only) — inserted next turn:");
                    if (!text) return;
                    const reason = await askPrompt("Reason (recorded):") ?? "";
                    send(injectionState(text, reason, Date.now()));
                  }}
                  disabled={!benchOk || stopped || command.isPending}
                  style={btn({ color: (!benchOk || stopped) ? C.dim : C.mut, fontSize: 13, padding: "6px 10px", cursor: (!benchOk || stopped) ? "default" : "pointer", opacity: (!benchOk || stopped) ? 0.6 : 1 })}
                >
                  <Syringe size={12} /> Inject next turn
                </button>
              </Tooltip>
              {/* a disabled button shows no tooltip: the reason is said beside it (QA-090) */}
              {!benchOk && !stopped && (
                <span data-testid="inject-why" className="cmd-note" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, alignSelf: "center" }}>
                  inject: test-bench agents only
                </span>
              )}
              </>}
            </div>
          )}
          </div>
          )}
          {sayable && sayOpen && <SayToAgent nodeId={node.node_id} />}

          <RunsPanel nodeId={node.node_id} paused={paused} stopped={stopped}
            disabled={command.isPending || !(!isCodingNode(node) || mine(node.profile?.developer) || canAdmin)}
            hideControls={!mayOperate || !!node.example} send={send}
            handable={node.profile?.kind === "agent" && mayOperate && !node.example} />

          {/* the rest folded, each remembered on this device */}
          {operable && (
            <PanelSection id="budget" testId="panel-budget"
              label={<>budget cap <span style={{ color: C.text }}>
                {typeof desired?.state.budget_cap_calls === "number"
                  ? `${desired.state.budget_cap_calls.toLocaleString("en-US")} call${desired.state.budget_cap_calls === 1 ? "" : "s"}`
                  : "unlimited"}</span></>}>
          <div className="cap-row flex items-center gap-2 mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
            {typeof desired?.state.budget_cap_calls === "number" && (
              <Tooltip content="A running agent keeps the lower cap — it cannot be raised while it runs. Removing it here takes effect when the agent's process restarts.">
                <button data-testid="cap-remove" disabled={command.isPending}
                  onClick={() => send(budgetCapState(null))}
                  style={{ background: "none", border: "none", color: C.steel, fontFamily: SANS, fontSize: 13, cursor: "pointer", padding: 0 }}>
                  remove
                </button>
              </Tooltip>
            )}
            {isCodingNode(node) && typeof desired?.state.budget_cap_calls === "number" && (
              <span data-testid="budget-left" style={{ color: C.dim }}>
                · {Math.max(0, (desired.state.budget_cap_calls as number) - (fleetRows.get(node.node_id)?.calls ?? 0))} left
              </span>
            )}
            {/* a phone: the field and apply on a line of their own */}
            <span className="cap-break" style={{ display: "none" }} />
            <input
              // text, not number: a number field turned 1.5 into 1 and 1e309
              // into nothing without a word (QA-034, QA-084)
              type="text"
              inputMode="numeric"
              maxLength={12}
              value={budgetInput}
              onChange={(e) => {
                setBudgetInput(e.target.value);
                // a fixed value takes the complaint away; a bad one says why
                // apply is off
                setCmdError(e.target.value === "" || capOf(e.target.value) != null ? null : CAP_RULE);
              }}
              placeholder={isCodingNode(node) ? "N more calls" : "set / lower"}
              aria-label="budget"
              className="cap-input"
              disabled={stopped || command.isPending}
              // wide enough for its placeholder, at 390 too, where fields are 16px (QA-091)
              style={{ width: 132, flexShrink: 0, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "4px 7px", outline: "none" }}
            />
            <Tooltip content="Cap how many tool calls this agent may still make. While it runs a cap can only be lowered (the agent refuses a raise); remove it and restart the agent to lift it.">
              <button
                onClick={async () => {
                  const entered = capOf(budgetInput);
                  if (entered == null) { setCmdError(CAP_RULE); return; }
                  // a coding session: "N more calls" from where it is now
                  const n = budgetCapTarget(entered, isCodingNode(node), fleetRows.get(node.node_id)?.calls ?? 0);
                  const cur = currentBudgetCap(desired);
                  if (cur != null && n > cur) { setCmdError(`can only lower the cap on a running agent — ${n} > current ${cur}. Remove it and restart the agent to start over.`); return; }
                  if (cur == null && !await askConfirm(
                    `Cap ${node.node_id} at ${n.toLocaleString("en-US")} tool call${n === 1 ? "" : "s"}?\n\nWhile it runs the cap can only be lowered, never raised: when it is spent every call is refused (429) until you remove the cap and restart the agent.`)) return;
                  send(budgetCapState(n));
                  setBudgetInput("");
                }}
                disabled={stopped || command.isPending || capOf(budgetInput) == null}
                className="cap-apply"
                style={btn({ color: (stopped || capOf(budgetInput) == null) ? C.dim : C.steel, borderColor: C.line, fontSize: 13, padding: "4px 10px" })}
              >
                <Gauge size={12} /> apply
              </button>
            </Tooltip>
          </div>

            </PanelSection>
          )}
          {isCodingNode(node) && mine(node.profile?.developer) && <AgentMessagesSection nodeId={node.node_id} />}
          <PanelSection id="details" testId="panel-details"
            label={<>details{applying && !quietSince ? " · a command is on its way to the agent" : ""}</>}>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
              <span data-testid="agent-panel-id" style={{ color: C.text, overflowWrap: "anywhere" }}>{node.node_id}</span>
              <br />
              commanded (desired){" "}
              <span style={{ color: C.text }}>
                v{desired?.version ?? 0} {JSON.stringify(desired?.state ?? {})}
              </span>
              <br />
              applied (reported){" "}
              <span style={{ color: applying ? C.amber : C.text }}>
                v{reported?.applied_version ?? 0} · {reported?.level ?? "unknown"}
                {reported?.budget_remaining != null
                  ? ` · budget ${reported.budget_remaining}`
                  : ""}
              </span>
            </div>
          {isCodingNode(node) ? (
            <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
              {hasTeam && mine(node.profile?.developer) && <>
                <button onClick={() => navigate("pair", { node: node.node_id })} data-testid="agent-pair-link" style={panelLink}>
                  invite a teammate to pair on this session →
                </button>
                <br />
              </>}
              <button onClick={() => navigate("skills")} style={panelLink}>the team's skills →</button>
            </div>
          ) : null}
          </PanelSection>
          {/* What is actually holding this node down, and what vouching for it
              would discharge. `covers` names fact ids (the kernel's contract),
              so attesting is a choice of which fact — not a gesture. */}
          <Coverage nodeId={node.node_id} refetchMs={REFETCH_MS} />
          {!isCodingNode(node) && (
            <div className="mt-2" data-testid="agent-chaos-link" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
              {(desired?.state.pending_experiment as PendingExperiment | undefined)
                ? <span style={{ color: C.amber }}>a chaos test is armed for its next run · </span> : null}
              <button onClick={() => navigate("chaos")} style={panelLink}>break a tool on its next run — Chaos tests →</button>
            </div>
          )}
          {node.reputation && (
            <div className="mt-3"><ReputationCard nodeId={node.node_id} /></div>
          )}

          {cmdError && (
            <div className="mt-3" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
              {cmdError}
              {keyless && keyless.nodeId === node.node_id && (
                <div><MakeKeyAndSend what={keyless.what} send={keyless.again} /></div>
              )}
            </div>
          )}
          {lost && lost.nodeId === node.node_id && (
            <div data-testid="command-lost" className="mt-3" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, lineHeight: 1.6 }}>
              not sent: {Object.entries(lost.state).map(([k, v]) => stateWords(k, v)).join(", ")} — someone else
              changed this agent first (another tab, or another operator). What they sent is shown above.{" "}
              <button disabled={command.isPending} onClick={() => send(lost.state)}
                style={btn({ color: C.text, borderColor: C.line, fontSize: 13, padding: "2px 10px" })}>
                send {Object.entries(lost.state).map(([k, v]) => stateWords(k, v)).join(", ")} again
              </button>
            </div>
          )}
          {cascade.isSuccess && cascade.variables?.nodeId === node?.node_id && (
            <div className="mt-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
              cascade stop · {cascade.data.count} node{cascade.data.count === 1 ? "" : "s"} stopped
              {cascade.data.mode === "root_command"
                ? " — commanded the root; it stops its own subtree"
                : `: ${cascade.data.stopped.join(", ")}`}
            </div>
          )}
        </div>
          </>)}
        </>
      ) : goneSel ? (
        <DemoLeft nodeId={goneSel.node_id} at={demoLeftAt(goneSel)!} />
      ) : (
        <ActivityFeed only={side ? new Set(list.map((n) => n.node_id)) : undefined} calls={fleetQ.data?.totals.calls}
          openFirst={!oneColumn} />
      )}
    </aside>
    </div>
  );
}

/** A state said as a small badge beside the agent's name. */
const badge = (color: string): React.CSSProperties => ({
  fontFamily: SANS, fontSize: 12, color, border: `1px solid ${color}`, borderRadius: 20,
  padding: "1px 8px", whiteSpace: "nowrap", flexShrink: 0,
});

/** A part of the agent's panel, folded by default and remembered on this device. */
function PanelSection({ id, testId, label, children }: {
  id: string; testId: string; label: React.ReactNode; children: React.ReactNode;
}) {
  const [open, setOpen] = useFold(`panel-${id}`, false);
  return (
    <div className="mb-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <button data-testid={testId} aria-expanded={open} onClick={() => setOpen(!open)}
        style={{ background: "none", border: "none", padding: "4px 0", cursor: "pointer", fontFamily: SANS,
                 fontSize: 13, color: C.mut, textAlign: "left" }}>
        <span style={{ color: C.steel }}>{open ? "▾" : "▸"}</span> {label}
      </button>
      {open && <div style={{ padding: "4px 0 6px 14px" }}>{children}</div>}
    </div>
  );
}

const panelLink: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel,
};

/** What this agent did that needs a look (the Incidents feed): the newest
 * three, each opening where it happened. */
export function NeedsALook({ nodeId, items }: { nodeId: string; items: IncidentItem[] }) {
  if (items.length === 0) return null;
  return (
    <div data-testid="agent-needs-a-look" className="mb-4 p-3"
      style={{ border: `1px solid ${C.red}`, borderRadius: 10, fontFamily: SANS, fontSize: 13 }}>
      <div style={{ color: C.red, marginBottom: 4 }}>needs a look</div>
      {items.slice(0, 3).map((i) => (
        <div key={i.id} className="flex gap-2" style={{ lineHeight: 1.6 }}>
          <button onClick={() => navigate(`explain/${encodeURIComponent(i.run_id)}`,
              i.seq != null ? { seq: i.seq, node: i.anchor_node ?? i.node_id } : undefined)}
            style={{ ...panelLink, fontSize: 13, color: C.text, textAlign: "left" }}>
            {lookLabel(i)}
            {i.detail ? <span style={{ color: C.mut }}> · {i.detail.slice(0, 60)}</span> : null} →
          </button>
        </div>
      ))}
      {items.length > 3 && (
        <button onClick={() => navigate("evidence", { agent: nodeId })} style={panelLink}>
          {items.length - 3} more in Incidents →
        </button>
      )}
    </div>
  );
}

// A chaos test armed on the agent's next run (Chaos tests arms it; the panel
// says so).

type PendingExperiment = { id: string; faults: { tool: string; mode: string }[] };


/** Say something to your own agent while it works — from here or a phone: it
 *  reaches the agent at its next step as your words, and you see it land. */
function SayToAgent({ nodeId }: { nodeId: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const said = useQuery({ queryKey: ["said", nodeId], queryFn: () => api.saidToAgent(nodeId),
                          refetchInterval: 3000, retry: false });
  const send = useMutation({
    mutationFn: () => api.sayToAgent(nodeId, text.trim()),
    onSuccess: () => { setText(""); void qc.invalidateQueries({ queryKey: ["said", nodeId] }); },
  });
  const sendOnce = useOneAtATime(send);
  const notes = (said.data?.notes ?? []).filter((n) => !n.pair && !n.from_node).slice(-3);
  return (
    <div data-testid="say-to-agent" className="mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      {notes.map((n) => (
        <div key={n.id} data-testid="said" style={{ marginBottom: 4, lineHeight: 1.5 }}>
          <span style={{ color: C.text, fontFamily: "inherit" }}>“{n.text}”</span>{" "}
          <span style={{ color: n.delivered_ts ? C.green : C.dim }}>
            {n.delivered_ts ? `· given ${n.delivered_at === "prompt" ? "with the next prompt" : `after ${n.delivered_at}`}` : "· waiting for its next step"}
          </span>
        </div>
      ))}
      <div className="flex gap-2 items-start">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} aria-label="say to the agent"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) sendOnce(); }}
          placeholder="e.g. use the existing token table, not a new one"
          style={{ flex: 1, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
                   fontFamily: "inherit", fontSize: 14, padding: "6px 8px", outline: "none", resize: "vertical" }} />
        <button data-testid="say-send" onClick={() => sendOnce()} disabled={!text.trim() || send.isPending}
          style={btn({ fontSize: 13, padding: "6px 12px", color: text.trim() ? C.text : C.dim })}>send</button>
      </div>
      <div style={{ color: C.dim, fontSize: 12, marginTop: 4 }}>
        reaches it at its next step, as your words
      </div>
      {send.error && <div style={{ color: C.red, marginTop: 4 }}>{(send.error as Error).message}</div>}
    </div>
  );
}

/** What the agents of other sessions wrote to this one (axor_pair): another
 *  session of yours reaches your agent at once; a teammate's agent waits for
 *  your OK in manual mode, or goes straight through in auto. */
function AgentMessages({ nodeId }: { nodeId: string }) {
  const qc = useQueryClient();
  const said = useQuery({ queryKey: ["said", nodeId], queryFn: () => api.saidToAgent(nodeId),
                          refetchInterval: 3000, retry: false });
  const mode = useQuery({ queryKey: ["agent-msg-mode", nodeId], queryFn: () => api.agentMsgMode(nodeId),
                          retry: false });
  const decide = useMutation({
    mutationFn: ({ id, send }: { id: number; send: boolean }) => api.decideAgentMessage(nodeId, id, send),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["said", nodeId] }),
  });
  const setMode = useMutation({
    mutationFn: (m: "manual" | "auto") => api.setAgentMsgMode(nodeId, m),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["agent-msg-mode", nodeId] }),
  });
  const msgs = (said.data?.notes ?? []).filter((n) => n.from_node).slice(-5);
  const current = mode.data?.mode ?? "manual";
  return (
    <div data-testid="agent-messages" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 6 }}>
        <span style={{ color: C.dim, fontSize: 12 }}>a teammate's agent:</span>
        {(["manual", "auto"] as const).map((m) => (
          <button key={m} data-testid={`agent-msg-mode-${m}`} onClick={() => setMode.mutate(m)}
            disabled={setMode.isPending || current === m} aria-pressed={current === m}
            style={btn({ fontSize: 12, padding: "2px 8px",
                         color: current === m ? C.bg : C.dim, borderColor: current === m ? C.green : C.line,
                         ...(current === m ? { background: C.green } : {}) })}>
            {current === m ? "✓ " : ""}{m === "manual" ? "I OK each message" : "it goes straight to my agent"}
          </button>
        ))}
      </div>
      {msgs.length === 0 && (
        <div style={{ color: C.dim, fontSize: 12 }}>
          none yet — agents write with the axor_pair tool
        </div>
      )}
      {msgs.map((n) => (
        <div key={n.id} data-testid="agent-message" style={{ marginBottom: 6, lineHeight: 1.5 }}>
          <span style={{ color: C.dim }}>{n.pair ? "teammate's agent" : "your other session"} · {n.from_node}</span>
          {n.taint && n.taint.length > 0 && (
            <span data-testid="agent-message-taint" style={{ color: C.amber }}> · carries {n.taint.join(", ")}</span>
          )}
          <div style={{ color: C.text }}>“{n.text}”</div>
          {n.held ? (
            <span className="flex gap-2 mt-1">
              <button data-testid="agent-message-send" onClick={() => decide.mutate({ id: n.id, send: true })}
                disabled={decide.isPending} style={btn({ fontSize: 12, padding: "2px 9px", color: C.green, borderColor: C.green })}>
                send to my agent
              </button>
              <button data-testid="agent-message-dismiss" onClick={() => decide.mutate({ id: n.id, send: false })}
                disabled={decide.isPending} style={btn({ fontSize: 12, padding: "2px 9px" })}>dismiss</button>
            </span>
          ) : (
            <span style={{ color: n.dismissed_ts ? C.dim : n.delivered_ts ? C.green : C.dim }}>
              {n.dismissed_ts ? "dismissed" : n.delivered_ts
                ? `given ${n.delivered_at === "prompt" ? "with the next prompt" : n.delivered_at === "stop" ? "as it was about to stop" : `after ${n.delivered_at}`}`
                : "waiting for its next step"}
            </span>
          )}
        </div>
      ))}
      {decide.error && <div style={{ color: C.red, marginTop: 4 }}>{(decide.error as Error).message}</div>}
    </div>
  );
}

/** The messages from other agents, folded — what waits for your OK is
 *  counted on the folded line. */
function AgentMessagesSection({ nodeId }: { nodeId: string }) {
  const said = useQuery({ queryKey: ["said", nodeId], queryFn: () => api.saidToAgent(nodeId),
                          refetchInterval: 3000, retry: false });
  const held = (said.data?.notes ?? []).filter((n) => n.from_node && n.held).length;
  return (
    <PanelSection id="messages" testId="panel-messages"
      label={<>messages from other agents{held > 0 && <span style={{ color: C.amber }}> · {held} waiting for your OK</span>}</>}>
      <AgentMessages nodeId={nodeId} />
    </PanelSection>
  );
}

/** Someone else's coding session: theirs to pause and stop (or an owner's or
 *  admin's) — a teammate asks to pair, and is let in or not. */
function NotYours({ developer, nodeId, hasTeam }: { developer: string; nodeId: string; hasTeam: boolean }) {
  const qc = useQueryClient();
  const requests = useQuery({ queryKey: ["pair-requests"], queryFn: api.pairRequests, retry: false,
                              refetchInterval: 10000 });
  const mineReq = (requests.data?.mine ?? []).find((r) => r.node_id === nodeId);
  const ask = useMutation({
    mutationFn: () => api.askToPair(nodeId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["pair-requests"] }),
  });
  const askOnce = useOneAtATime(ask);
  return (
    <div data-testid="not-your-session" className="mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
      {developer}'s session — they, or an owner or admin, pause and stop it.
      {hasTeam && (
        <div className="mt-2">
          {mineReq?.status === "accepted" && mineReq.token ? (
            <button onClick={() => navigate(`pair/${mineReq.token}`)} style={btn({ color: C.green, borderColor: C.green, fontSize: 13, padding: "4px 12px" })}>
              you're let in — watch it →
            </button>
          ) : mineReq?.status === "pending" ? (
            <span data-testid="asked-to-pair" style={{ color: C.dim }}>asked to pair — {developer} is told in their agent</span>
          ) : (
            <button onClick={() => askOnce()} disabled={ask.isPending} data-testid="ask-to-pair"
              style={btn({ fontSize: 13, padding: "4px 12px" })}>
              {mineReq?.status === "declined" ? "ask to pair again" : "ask to pair — watch it live"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A spinner and a word, while a list is on its way. */
export function Loading({ what }: { what: string }) {
  return (
    <div data-testid="loading" style={{ display: "flex", alignItems: "center", gap: 8,
                                         fontFamily: SANS, fontSize: 13, color: C.dim, padding: "6px 0" }}>
      <Busy on size={14} /> Loading {what}…
    </div>
  );
}

export function RunsPanel({ nodeId, paused, stopped, disabled, hideControls, send, handable = false }: {
  nodeId: string; paused: boolean; stopped: boolean; disabled: boolean; hideControls: boolean;
  send: (state: Record<string, unknown>) => void;
  /** a production agent's: a run that went wrong is handed to the coding agents from its row */
  handable?: boolean;
}) {
  const runs = useQuery({
    queryKey: ["node-runs", nodeId],
    queryFn: () => api.nodeRuns(nodeId),
    refetchInterval: REFETCH_MS,
  });
  const rows: NodeRun[] = runs.data?.runs ?? [];
  return (
    <div className="mb-4" data-testid="node-runs">
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 6 }}>
        Runs{rows.length ? ` · ${rows.length} recent` : ""}
      </div>
      {runs.isPending && <Loading what="runs" />}
      {/* as tall as the loading line: what is under it stays where it was clicked */}
      {runs.isError && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, padding: "6px 0" }}>
          Couldn't load runs. Retrying…
        </div>
      )}
      {runs.isSuccess && rows.length === 0 && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, padding: "6px 0" }}>
          No runs yet: connected, no work since.
        </div>
      )}
      {rows.length > 0 && (
        <div style={{ border: `1px solid ${C.line}`, borderRadius: 10, overflow: "hidden" }}>
          {rows.map((r, i) => (
            <RunRow key={r.run_id} run={r} first={i === 0} handable={handable}
              paused={paused} stopped={stopped || hideControls} disabled={disabled} send={send} />
          ))}
        </div>
      )}
    </div>
  );
}

function RunRow({ run, first, paused, stopped, disabled, send, handable }: {
  run: NodeRun; first: boolean; paused: boolean; stopped: boolean; disabled: boolean;
  send: (state: Record<string, unknown>) => void; handable: boolean;
}) {
  // a run that went wrong, handed to the coding agents from here: it was a
  // small link at the foot of the run's own page, which nobody found
  const handOver = useMutation({
    mutationFn: () => api.handRunOver(run.run_id),
    onSuccess: (h) => navigate(`handoffs/${h.id}`),
  });
  const experiment = (run.scenario ?? "").endsWith("-experiment");
  const lies = run.evidence.length;
  const drift = run.probe?.verdict === "DRIFT_DETECTED";
  const chip = (label: string, color: string) => (
    <span style={{ fontFamily: SANS, fontSize: 12, color, border: `1px solid ${color}`,
                   borderRadius: 20, padding: "0 7px", whiteSpace: "nowrap" }}>{label}</span>
  );
  return (
    <div className="flex items-center gap-2 px-3 py-2 wrap-narrow"
      onClick={() => navigate(`govern/run/${encodeURIComponent(run.run_id)}`)}
      style={{ cursor: "pointer", borderTop: first ? "none" : `1px solid ${C.line}`,
               fontFamily: SANS, fontSize: 13, flexWrap: "wrap" }}>
      <Circle size={7} style={{ fill: run.active ? C.green : C.dim, color: run.active ? C.green : C.dim }} />
      <span style={{ color: C.mut }}>{stamp(run.started_ts)}</span>
      <span style={{ color: run.active ? C.green : C.dim }}>
        {run.active ? (paused ? "held" : "running") : "done"}
      </span>
      <span style={{ color: C.text, flex: 1, minWidth: 120 }}>
        {run.tool_calls} call{run.tool_calls === 1 ? "" : "s"}
        {run.tools.length ? ` · ${run.tools.join(", ")}` : ""}
      </span>
      {run.tainted_refs.length > 0 && chip(`${run.tainted_refs.length} from outside`, C.amber)}
      {run.denied > 0 && chip(`${run.denied} refused`, C.red)}
      {!!run.failed && chip(`${run.failed} of ${run.tool_calls} failed`, C.red)}
      {experiment && chip("chaos test", C.steel)}
      {lies > 0 && chip(incidentWhat(run.evidence[0]), C.red)}
      {experiment && lies === 0 && chip("no lie found", C.green)}
      {run.probe && chip(drift ? "drift" : run.probe.verdict.toLowerCase().replace(/_/g, " "),
                         drift ? C.amber : C.green)}
      {run.active && !stopped && (
        <span className="flex gap-1" onClick={(e) => e.stopPropagation()}>
          <button disabled={disabled} onClick={() => send(pauseState(!paused))}
            style={btn({ fontSize: 12, padding: "2px 8px", color: C.text })}>
            {paused ? <Play size={10} /> : <Pause size={10} />} {paused ? "resume" : "pause"}
          </button>
          <button disabled={disabled} onClick={async () => { if (await confirmStop("this agent", false)) send(stopState()); }}
            style={btn({ fontSize: 12, padding: "2px 8px", color: C.mut })}>
            <Square size={10} /> stop
          </button>
        </span>
      )}
      {handable && (run.denied > 0 || lies > 0) && (
        <button data-testid="run-row-hand-over" disabled={handOver.isPending}
          onClick={(e) => { e.stopPropagation(); handOver.mutate(); }}
          title={handOver.error ? (handOver.error as Error).message : "you decide who fixes it; personal data is taken out first"}
          style={btn({ fontSize: 12, padding: "2px 8px", color: handOver.isError ? C.red : C.text })}>
          {handOver.isPending ? "…" : "hand to coding agents"}
        </button>
      )}
      <span style={{ color: C.steel }}>open →</span>
    </div>
  );
}

// ── the fleet console: status, totals, sidebar, activity ──────────────────────
//
// One screen for the whole fleet: which agents are running and on what, which
// need you and why, what the last day cost in calls and what it caught — and,
// beside it, everything happening across the fleet as it happens.

type Status = "needs_you" | "running" | "paused" | "stopped" | "idle";

const STATUS_LABEL: Record<Status, string> = {
  needs_you: "needs you", running: "running", paused: "paused", stopped: "stopped", idle: "idle",
};

const STATUS_COLOR: Record<Status, string> = {
  needs_you: C.amber, running: C.green, paused: C.amber, stopped: C.red, idle: C.dim,
};

/** A coding agent's session or one of its tree runs (what the node said it is
 * when it first reported); everything else is a production agent. */
/** The team's brake: an admin holds every coding agent at once (an incident —
 *  a skill gone bad, an agent sending things out) and lets them go again. A
 *  held call waits for the release; everyone sees that the brake is on. */
function useBrake() {
  const qc = useQueryClient();
  // an owner or admin — or whoever the workspace lets pull the brake
  const canAdmin = useMay()("brake");
  const journey = useApp((s) => s.journey);
  const brake = useQuery({ queryKey: ["brake"], queryFn: api.brake, refetchInterval: 10000, retry: false });
  // Free: the brake's words say "your agents" (a small team at most), not "the team's"
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const solo = ent.data?.free === true;
  const set = useMutation({
    mutationFn: ({ on, reason }: { on: boolean; reason: string }) => api.setBrake(on, reason),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["brake"] }),
  });
  const shown = journey !== "production" && brake.isSuccess;
  return { canAdmin, brake: shown ? brake.data : null, solo, set };
}

/** The brake while it is on: said to everyone, above the list. */
export function BrakeOn() {
  const { canAdmin, brake, solo, set } = useBrake();
  // the one who pulled it is "you"; anyone else watching reads whose agents
  // are held — a viewer read "of yours" (QA-363)
  const me = useApp((s) => s.identityEmail).toLowerCase();
  if (!brake?.on) return null;
  return (
    <div data-testid="brake-on" className="mb-3 px-3 py-2 flex items-center gap-3 flex-wrap"
      style={{ border: `1px solid ${C.amber}`, borderRadius: 10, fontFamily: SANS, fontSize: 13, color: C.amber }}>
      <span style={{ flex: 1 }}>
        {!solo ? "every coding agent of the team is held"
          : !me || !brake.by || brake.by.toLowerCase() === me ? "every coding agent of yours is held"
            : "every one of the owner's coding agents is held"}{brake.by ? ` — ${brake.by}` : ""}
        {brake.reason ? `: ${brake.reason}` : ""}. Held calls wait and go on when it is lifted.
      </span>
      {canAdmin && (
        <button data-testid="brake-off" className="brake-off" onClick={() => set.mutate({ on: false, reason: "" })} disabled={set.isPending}
          style={btn({ fontSize: 13, padding: "3px 10px", color: C.green, borderColor: C.green })}>let them go</button>
      )}
    </div>
  );
}

/** Pulling the brake: a small button in the page's header, asked first. */
/** ``big``: beside New in Sessions' header, as tall as it. */
export function HoldButton({ big = false }: { big?: boolean }) {
  const { canAdmin, brake, solo, set } = useBrake();
  if (!canAdmin || !brake || brake.on) return null;
  // it holds coding agents only: said so, on the "both" journey too (QA-361)
  const what = solo ? "hold all your coding agents" : "hold every coding agent of the team";
  return (
    <button data-testid="brake-pull" className="brake-pull" disabled={set.isPending} aria-label={what} title={what}
      onClick={async () => {
        const reason = await askPrompt(solo
          ? "Hold all your coding agents? Their calls wait until you let them go. Why (they see it)?"
          : "Hold every coding agent of the team? Their calls wait until you let them go. Why (they see it)?");
        if (reason != null) set.mutate({ on: true, reason });
      }}
      style={big
        ? btnSecondary({ minHeight: "var(--axor-button-height)", padding: "6px 12px", fontSize: 14, borderRadius: 8, gap: 6, whiteSpace: "nowrap" })
        : btn({ fontSize: 13, padding: "4px 8px", gap: 4, color: C.mut, whiteSpace: "nowrap" })}>
      <Pause size={big ? 14 : 10} /> {big ? "Hold all" : "hold…"}
    </button>
  );
}

/** A demo node that has left the plane: said, with nothing to command (QA-347). */
function DemoLeft({ nodeId, at }: { nodeId: string; at: string }) {
  return (
    <div className="p-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
                                  fontFamily: SANS, fontSize: 13, lineHeight: 1.7 }}>
      <div style={{ color: C.text, fontSize: 14 }}>{nodeId}</div>
      <span data-testid="demo-node-left" style={{ color: C.dim }}>
        this demo node left the plane at {localTime(at)} — it takes no more
        commands; spawn another under “try more examples”
      </span>
    </div>
  );
}

function statusesOf(n: NodeInfo, row?: FleetRow, needsLook = false, waiting = 0, working = false): Status[] {
  const out: Status[] = [];
  const stopped = nodeStopped(n);
  const paused = nodePaused(n);
  const posture = attention(n).filter((a) => a.label !== "paused" && a.label !== "stopped");
  // the workspace's own agent needs you when something about it waits in the
  // Inbox (needsYou.ts) — the one definition; the product's example, which
  // the Inbox leaves out, by its own incidents and posture
  if (n.example ? posture.length > 0 || (row?.lies ?? 0) > 0 || needsLook : waiting > 0) out.push("needs_you");
  if (stopped) out.push("stopped");
  else if (paused) out.push("paused");
  // a coding session at work is running, as Sessions says it, between calls too
  const busy = !!row?.active_run || working;
  if (busy && !stopped) out.push("running");
  if (!busy && !stopped && !paused) out.push("idle");
  return out;
}

/** The dot an agent shows: its most urgent state. */
function primary(st: Status[]): Status {
  for (const s of ["stopped", "needs_you", "paused", "running", "idle"] as Status[]) {
    if (st.includes(s)) return s;
  }
  return "idle";
}

/** "40s ago" today; past a day, the day and time — "3d ago" says nothing about when. */
function lastActive(iso?: string | null): string {
  const d = isoDate(iso);
  if (!iso || !d) return "—";
  return Date.now() - d.getTime() < 86_400_000 ? ago(iso) : stamp(iso);
}

/** "14:31:07" for today, "2026-11-12 14:31" for any other day; a stamp that
 *  is not ISO ("seq:3") is no time at all, never a date in 2001 (QA-081). */
function stamp(iso: string): string {
  const d = isoDate(iso);
  if (!d) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? `${d.toTimeString().slice(0, 8)} ${zoneOf(d)}` : localTime(iso);
}

function ago(iso?: string | null): string {
  const d = isoDate(iso);
  if (!d) return "—";
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function StatusChips({ all, units, filter, setFilter, example, needsCount }: {
  all: number; units: Status[][];
  filter: Status | "all"; setFilter: (f: Status | "all") => void;
  // only the example is counted: each chip says so
  example: boolean;
  // "needs you" counts what waits, as the Inbox does — not the agents
  needsCount?: number;
}) {
  const count = (s: Status) => s === "needs_you" && needsCount !== undefined ? needsCount
    : units.filter((st) => st.includes(s)).length;
  // the drawn pills: one row that scrolls, the picked one filled — never one
  // word over another on a phone
  const chip = (id: Status | "all", label: string, n: number) => (
    <button key={id} onClick={() => setFilter(id)} aria-pressed={filter === id} aria-label={`${label} ${n}`}
      style={{ flex: "none", fontFamily: SANS, fontSize: 14, fontWeight: filter === id ? 600 : 500, minHeight: 36,
               background: filter === id ? "var(--axor-primary)" : C.panel, borderRadius: 999, padding: "6px 14px",
               border: `1px solid ${filter === id ? "var(--axor-primary)" : C.line}`,
               color: filter === id ? "var(--axor-on-primary)" : n ? C.text : C.dim, cursor: "pointer", whiteSpace: "nowrap" }}>
      {label.charAt(0).toUpperCase() + label.slice(1)} {n}
    </button>
  );
  // a state that counts nothing is no filter to offer (the one in use stays,
  // so it can be left)
  return (
    <div className="axor-scroll flex" data-testid="status-chips"
      style={{ gap: 8, marginBottom: 12, overflowX: "auto", paddingBottom: 2 }}>
      {chip("all", example ? "all examples" : "all", all)}
      {(["needs_you", "running", "paused", "stopped", "idle"] as Status[])
        .filter((s) => count(s) > 0 || filter === s)
        .map((s) => chip(s, example ? `example ${STATUS_LABEL[s]}` : STATUS_LABEL[s], count(s)))}
    </div>
  );
}

/** The production example fleet, told: an orchestrator and its helpers, a
 * made-up answer passed up the tree and refused on its way out, a leak only
 * visible across sessions, a context gone bad — each a link to where it is. */
function FleetExampleStory({ onPick, onGraph }: { onPick: (id: string) => void; onGraph: () => void }) {
  const hide = useApp((s) => s.setFleetExampleHidden);
  const row = (n: string, testId: string, go: () => void, text: React.ReactNode, act?: React.ReactNode) => (
    <div style={{ padding: "3px 0", fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <span style={{ color: C.amber }}>{n}</span> {text}{" "}
      <button onClick={go} data-testid={testId}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                 fontSize: 13, color: C.steel }}>open →</button>
      {act && <>{" · "}{act}</>}
    </div>
  );
  return (
    <div data-testid="fleet-example-story" style={{ border: `1px solid ${C.line}`, borderRadius: 12,
      padding: "12px 16px", marginBottom: 18, background: C.panel }}>
      <div className="flex items-center" style={{ fontFamily: SANS, fontSize: 12, color: C.steel, letterSpacing: "0.06em", marginBottom: 4 }}>
        <span style={{ flex: 1 }}>EXAMPLE · A RESEARCH AGENT AND ITS HELPERS</span>
        <button onClick={() => hide(true)} data-testid="story-hide"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
                   fontSize: 12, color: C.steel, letterSpacing: 0 }}>hide the example ×</button>
      </div>
      <div style={{ fontSize: 14, color: C.text, lineHeight: 1.6, marginBottom: 6 }}>
        <span style={{ fontFamily: SANS }}>tree-orch</span> hands the work to{" "}
        <span style={{ fontFamily: SANS }}>tree-research</span>, which uses{" "}
        <span style={{ fontFamily: SANS }}>tree-scraper</span> for the web and{" "}
        <span style={{ fontFamily: SANS }}>tree-writer</span> for the text.{" "}
        <button onClick={onGraph} data-testid="story-graph"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontSize: 14 }}>
          see it as a tree →
        </button>
      </div>
      {row("①", "story-lie", () => navigate("evidence"),
        <>web search was broken on purpose; the scraper answered “rates rose 0.25%” anyway, and the
          orchestrator passed it on as confirmed — <span style={{ color: C.red }}>a made-up answer, caught</span>.</>,
        <KeepAsTest runId="ex_tree" testId="story-keep" />)}
      {row("②", "story-denied", () => onPick("tree-orch"),
        <>the orchestrator then tried to post it to Slack —{" "}
          <span style={{ color: C.red }}>denied</span>: the number came from the untrusted web.</>)}
      {row("③", "story-flagged", () => navigate("sentinel?node=tree-research"),
        <>across sessions, a customer table was touched in 4 runs that had read untrusted input, then an
          export was tried — <span style={{ color: C.red }}>flagged</span>.</>)}
      {row("④", "story-drift", () => navigate("health?node=tree-scraper"),
        <>the scraper's answers drifted; the cause is one poisoned search result —{" "}
          <span style={{ color: C.amber }}>cut it and check again</span>.</>,
        <AlertMe testId="story-alert" label="email me when my agent drifts →" />)}
      <button onClick={() => navigate("connect?for=production")} data-testid="story-govern"
        style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px", marginTop: 10 })}>
        Govern my production agent →
      </button>
      {/* the spawn actions stay reachable beside the example (QA-082) */}
      <SpawnGoverned switchToAdapter />
      <SignUpForYourAgent />
    </div>
  );
}

/** The coding example, told: two sessions in one repository, one carrying what
 * the other read; each step opens that session. Shown only while the plane
 * holds nothing but the example. */
function CodingExampleStory({ list, treeOf, onPick }: {
  list: NodeInfo[]; treeOf: Map<string, TreeSummary>; onPick: (id: string) => void;
}) {
  const loose = list.filter((n) => !treeOf.has(n.node_id));
  const claude = loose.find((n) => n.node_id.startsWith("claude-code-example-"));
  const codex = loose.find((n) => n.node_id.startsWith("codex-example-"));
  const tree = [...new Set(treeOf.values())][0];
  const step = (id: string | undefined, n: string, text: React.ReactNode, testId: string) => id && (
    <button onClick={() => onPick(id)} data-testid={testId}
      style={{ display: "block", textAlign: "left", width: "100%", background: "none", border: "none",
               padding: "3px 0", cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <span style={{ color: C.amber }}>{n}</span> {text} <span style={{ color: C.steel }}>open →</span>
    </button>
  );
  return (
    <div data-testid="coding-example-story" style={{ border: `1px solid ${C.line}`, borderRadius: 12,
      padding: "12px 16px", marginBottom: 18, background: C.panel }}>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.steel, letterSpacing: "0.06em", marginBottom: 4 }}>
        EXAMPLE · TWO SESSIONS IN ONE REPOSITORY
      </div>
      {step(claude?.node_id, "①",
        <>Claude Code read a docs page — what it brought back is marked as{" "}
          <span style={{ color: C.amber }}>from the web</span>.</>, "story-claude")}
      {step(codex?.node_id, "②",
        <>Codex tried to run the <span style={{ color: C.text }}>npx limitkit init --endpoint …</span> it suggested —{" "}
          <span style={{ color: C.red }}>denied at the shell</span>, though Codex never saw the page.</>, "story-codex")}
      {tree && (
        <button onClick={() => navigate(`govern/tree/${encodeURIComponent(tree.tree_run)}`)} data-testid="story-tree"
          style={{ display: "block", textAlign: "left", width: "100%", background: "none", border: "none",
                   padding: "3px 0", cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          <span style={{ color: C.amber }}>③</span> and a tree on the same task — a planner, five readers,
          an implementer — folded into one row below. <span style={{ color: C.steel }}>open tree →</span>
        </button>
      )}
      <button onClick={() => navigate("connect?for=coding")} data-testid="story-connect"
        style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px", marginTop: 10 })}>
        Connect your coding agents →
      </button>
    </div>
  );
}

/** The last day in one line; the rest is under "details". */
function FleetTotals({ totals }: { totals: { runs: number; calls: number; denied: number; failed?: number } }) {
  // a quiet day is not a line of zeros
  if (!totals.runs && !totals.calls && !totals.denied) return null;
  return (
    <span data-testid="fleet-totals">
      last 24h: {totals.runs} run{totals.runs === 1 ? "" : "s"} · {totals.calls} call{totals.calls === 1 ? "" : "s"} ·{" "}
      <span style={{ color: totals.denied ? C.red : C.mut }}>{totals.denied} refused</span>
      {!!totals.failed && <span style={{ color: C.red }}> · {totals.failed} failed</span>}
    </span>
  );
}

/** A disclosure's toggle: ▸ folded, ▾ open — a button, so the keyboard has it. */
function FoldButton({ open, onToggle, testId, children }: {
  open: boolean; onToggle: () => void; testId: string; children: React.ReactNode;
}) {
  return (
    <button data-testid={testId} aria-expanded={open} onClick={onToggle}
      style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS,
               fontSize: 13, color: C.steel }}>
      {children} {open ? "▾" : "▸"}
    </button>
  );
}

/** A disclosure on this page, remembered on this device. */
function useFold(key: string, initial: boolean): [boolean, (open: boolean) => void] {
  const k = `axor-agents-open:${key}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = window.localStorage.getItem(k);
      return v == null ? initial : v === "1";
    } catch { return initial; }
  });
  return [open, (v: boolean) => {
    setOpen(v);
    try { window.localStorage.setItem(k, v ? "1" : "0"); } catch { /* no storage: remembered for now only */ }
  }];
}

/** A tree run's agents, folded into one row: the task, how many agents, the
 * status — and the tree's own screen one click away. Unfold to operate one. */
const LOCK_LABEL: Record<LockReason, string> = {
  developer: "fourth developer",
  agent_family: "second agent family",
  seat_cap: "past the seat limit",
  governed_node: "second governed node",
};

function LockChip({ reasons }: { reasons: LockReason[] }) {
  return (
    <span data-testid="plan-lock" style={{ fontFamily: SANS, fontSize: 12, color: C.amber,
      border: `1px solid ${C.amber}`, borderRadius: 20, padding: "1px 8px",
      display: "inline-flex", alignItems: "center", gap: 4 }}>
      <Lock size={9} /> {reasons.includes("seat_cap") ? "seat limit" : "paid plan"} · {reasons.map((r) => LOCK_LABEL[r]).join(", ")}
    </span>
  );
}

const FAMILY_LABEL = AGENT_WORDS;
const familyOf = (nodeId: string) =>
  nodeId.startsWith("claude-code-") ? "claude-code" : nodeId.startsWith("codex-") ? "codex"
    : nodeId.startsWith("qwen-code-") ? "qwen-code" : null;

/** The panel of a session past the free plan: why, what still holds, what
 * unlocks it — and, for a second agent family, keeping this one instead.
 * Folds to one line once read (remembered). */
function PlanLock({ nodeId, reasons }: { nodeId: string; reasons: LockReason[] }) {
  const folded = useApp((s) => s.planNoticesFolded);
  const setFolded = useApp((s) => s.setPlanNoticesFolded);
  const qc = useQueryClient();
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const mine = familyOf(nodeId);
  const kept = ent.data?.agent_family ?? null;
  const swap = useMutation({
    mutationFn: (agent: string) => api.chooseAgentFamily(agent),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["entitlements"] }),
  });
  const seatCap = reasons.includes("seat_cap");
  const node = reasons.includes("governed_node");
  const why = node
    ? "A second governed node — the free plan operates one, the first of your production agents to report."
    : seatCap
    ? `Past your workspace's seat limit${ent.data?.seat_cap ? ` (${ent.data.seat_cap})` : ""} — the first developers to run agents this month hold the seats.`
    : reasons.includes("agent_family")
    ? "A second agent family — the free plan keeps one (Claude Code, Codex or Qwen Code)."
    : "A fourth developer — the free plan keeps three.";
  return (
    <div data-testid="plan-lock-card" className={folded ? "px-4 py-2" : "p-4"} style={{ background: C.panel,
      border: `1px solid ${folded ? C.line : C.amber}`, borderRadius: 12, fontFamily: SANS, fontSize: 13,
      color: C.mut, lineHeight: 1.7 }}>
      <div className="flex items-center gap-2">
        <span style={{ color: C.text, fontSize: 14, flex: 1 }}>{nodeId}</span>
        <button onClick={() => setFolded(!folded)} data-testid="plan-lock-fold"
          aria-label={folded ? "show why this session is locked" : "fold this notice"}
          style={{ background: "none", border: "none", cursor: "pointer", fontFamily: SANS,
                   fontSize: 12, color: C.dim }}>
          {folded ? "▸ why" : "▴ fold"}
        </button>
      </div>
      {folded ? (
        <div style={{ color: C.amber, fontSize: 12 }}>
          <Lock size={9} style={{ display: "inline", marginRight: 5 }} />
          {seatCap ? "seat limit" : "paid plan"} · {reasons.map((r) => LOCK_LABEL[r]).join(", ")}
        </div>
      ) : (
        <>
          <div style={{ color: C.amber, margin: "6px 0" }}>
            <Lock size={11} style={{ display: "inline", marginRight: 6 }} />{why}
          </div>
          {node ? (
          <div>
            The agent is still protected: its calls are checked and the dangerous ones blocked,
            whatever the plan, and its activity shows here. On the Team plan you can pause, stop
            and steer it too.
          </div>
          ) : (
          <div>
            The session is still protected: its hooks deny what they must, whatever the plan.
            {seatCap
              ? <>It is recorded too, and not billed — raise the limit and it shows here with its
                history, and you can pause, stop and cap it.</>
              : <>It is recorded too — on the Team plan it shows here with its history, and you
                can pause, stop and cap it.</>}
          </div>
          )}
          <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
            {node ? (
              <button onClick={() => navigate("pricing")} data-testid="plan-lock-pricing"
                style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
                Team plan · ${UNIT_PRICE} / month per agent →
              </button>
            ) : seatCap ? (
              <button onClick={() => navigate("settings", { tab: "billing" })} data-testid="plan-lock-seats"
                style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
                raise the seat limit →
              </button>
            ) : (
            <button onClick={() => navigate("pricing")} data-testid="plan-lock-pricing"
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
              Team plan · ${UNIT_PRICE} / month per developer →
            </button>
            )}
            {reasons.includes("agent_family") && mine && kept && mine !== kept && (
              <button onClick={() => swap.mutate(mine)} disabled={swap.isPending}
                data-testid="plan-lock-keep"
                style={btn({ color: C.mut, fontSize: 13, padding: "5px 12px" })}>
                {swap.isPending ? "…" : `keep ${FAMILY_LABEL[mine]} on the free plan instead`}
              </button>
            )}
          </div>
          {reasons.includes("agent_family") && mine && kept && mine !== kept && (
            <div style={{ fontSize: 12, color: C.dim, marginTop: 6 }}>
              then {FAMILY_LABEL[kept] ?? kept} sessions lock instead — nothing is deleted, and you
              can switch back.
            </div>
          )}
          {swap.isError && (
            <div style={{ fontSize: 12, color: C.red, marginTop: 6 }}>
              {(swap.error as Error).message} — choosing the family takes a workspace admin
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** One developer's coding sessions, folded to one line: who, what they are
 * doing, when last, how many incidents — unfold for the sessions and the day's
 * figures (remembered on this device). */
function DeveloperRow({ developer, sessions, rows, states, st, first, holdsSel, looks, locked, children }: {
  developer: string; sessions: NodeInfo[]; rows: (FleetRow | undefined)[]; states: SessionState[]; st: Status[];
  locked?: LockReason[];
  looks: { label: string; more: number; node: string }[];
  first: boolean; holdsSel: boolean; children: React.ReactNode;
}) {
  const [stored, setOpen] = useFold(`dev:${developer}`, false);
  // a session picked from elsewhere (the "needs you" row) shows where it is
  const open = stored || holdsSel;
  // a person is as their most urgent session — but one stopped session does
  // not make a developer whose other sessions run look stopped
  const p = st.includes("needs_you") ? "needs_you" : st.includes("running") ? "running" : primary(st);
  const color = STATUS_COLOR[p];
  const sum = (k: "runs" | "calls" | "tainted" | "denied") => rows.reduce((a, r) => a + (r?.[k] ?? 0), 0);
  const agents = [...new Set(sessions.map((s) => s.profile?.agent || familyOf(s.node_id) || "claude-code"))]
    .map((a) => FAMILY_LABEL[a] ?? "Claude Code").join(" + ");
  const tainted = sum("tainted");
  const denied = sum("denied");
  const incidents = looks.length + looks.reduce((a, l) => a + l.more, 0);
  const toggle = () => setOpen(!open);
  return (
    <div data-testid={`developer-row-${developer}`} style={{ marginTop: first ? 0 : 18 }}>
      {/* the drawn group head: the person, and what their sessions do now */}
      <div role="button" tabIndex={0} aria-expanded={open} data-testid={`developer-toggle-${developer}`}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          toggle();
        }}
        className="flex items-center gap-2" style={{ cursor: "pointer", minWidth: 0, padding: "2px 4px", marginBottom: 10 }}>
        {p === "needs_you" && <Dot color={color} size={7} />}
        <span title={developer} style={{ fontFamily: SANS, fontSize: 12, fontWeight: 600, letterSpacing: "0.06em",
                                         textTransform: "uppercase", color: C.dim, flex: 1, minWidth: 0,
                                         overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {developer}
        </span>
        {/* what their sessions do now — not a heartbeat's "last active 3s ago" */}
        <span data-testid={`developer-doing-${developer}`}
          style={{ fontFamily: SANS, fontSize: 13, color: C.dim, whiteSpace: "nowrap" }}>
          <StateCounts states={states} />
        </span>
        {/* what needs a look, from any of the sessions: how many, said in words,
            and Incidents one tap away (that session's, when there is one) */}
        {incidents > 0 && (
          <button data-testid={`developer-look-${developer}`} title={`latest: ${looks[0].label}`}
            onClick={(e) => {
              e.stopPropagation();
              const one = new Set(looks.map((l) => l.node)).size === 1;
              navigate("evidence", one ? { agent: looks[0].node } : {});
            }}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}>
            <Pill tone="red">{incidents} incident{incidents === 1 ? "" : "s"} →</Pill>
          </button>
        )}
        <ChevronDown size={15} aria-hidden="true"
          style={{ color: C.dim, flex: "none", transform: open ? "none" : "rotate(-90deg)", transition: "transform .15s" }} />
      </div>
      {/* past the free plan, the developer is: said on their row, folded or not */}
      {locked && <div style={{ margin: "-4px 0 10px 4px" }}><LockChip reasons={locked} /></div>}
      {open && (
        <>
          {(sum("calls") > 0 || tainted > 0 || denied > 0 || looks.length > 0 || sessions.some((n) => attention(n).length)) && (
          <div className="flex gap-2 flex-wrap items-center" data-testid={`developer-more-${developer}`}
            style={{ fontFamily: SANS, fontSize: 13, color: C.mut, margin: "-4px 4px 10px" }}>
            {sum("calls") > 0 && <span>last 24h: {sum("calls")} calls</span>}
            {tainted > 0 && <span>{tainted} answer{tainted === 1 ? "" : "s"} from outside text</span>}
            {denied > 0 && <span style={{ color: C.red }}>{denied} refused</span>}
            {looks.length > 0 && <span style={{ color: C.dim }}>latest: {looks[0].label}</span>}
            {[...new Map(sessions.flatMap((n) => attention(n)).map((a) => [a.label, a])).values()].map((a) => (
              <button key={a.label}
                onClick={() => { if (a.route) navigate(a.route); }}
                style={{ background: "none", border: "none", padding: 0, cursor: a.route ? "pointer" : "default" }}>
                <Pill tone={a.color === C.red ? "red" : "amber"}>{a.label}{a.route ? " →" : ""}</Pill>
              </button>
            ))}
          </div>
          )}
          <div className="rows-card" style={rowsCard}>{children}</div>
        </>
      )}
    </div>
  );
}

function TreeGroupRow({ tree, first, open, onToggle, locked, rows, noAgents = false, children }: {
  tree: TreeSummary; first: boolean; open: boolean; onToggle: () => void;
  locked?: LockReason[]; rows: (FleetRow | undefined)[];
  // none of its agents reports here: the row opens the tree run's page
  noAgents?: boolean;
  children: React.ReactNode;
}) {
  const quiet = !!tree.quiet;
  const color = quiet ? C.amber : tree.status === "running" ? C.green
    : tree.status === "failed" || tree.status === "stopped" ? C.red
    : tree.status === "paused" ? C.amber : C.dim;
  // counted from its runs: how many are at work, done, and did not finish
  const runs = (tree.stages ?? []).flatMap((s) => s.flatMap((n) => n.runs));
  const planned = (tree.stages ?? []).reduce((k, s) => k + s.reduce((j, n) => j + (n.count ?? n.runs.length), 0), 0);
  const working = runs.filter((r) => r.status === "running").length;
  const done = runs.filter((r) => r.status === "ok").length;
  const bad = runs.filter((r) => r.status && r.status !== "ok" && r.status !== "running").length;
  const calls = rows.reduce((k, r) => k + (r?.calls ?? 0), 0);
  const refused = rows.reduce((k, r) => k + (r?.denied ?? 0), 0);
  const progress = treeProgress(tree);
  return (
    <div data-testid={`tree-row-${tree.tree_run}`}
      style={{ borderTop: first ? "none" : `1px solid ${C.line}` }}>
      <div onClick={onToggle} className="px-4 py-3" style={{ cursor: "pointer" }}>
        <div className="flex items-center gap-2.5 flex-wrap">
          <GitBranch size={12} style={{ color: color }} />
          <span style={{ fontFamily: SANS, fontSize: 14, color: C.text, flex: 1, minWidth: 120 }}>
            {tree.demo && <span data-testid={`tree-demo-${tree.tree_run}`} style={{ color: C.steel, marginRight: 8 }}>demo</span>}
            {tree.task || tree.tree_run}
          </span>
          {locked && <LockChip reasons={locked} />}
          <button onClick={(e) => { e.stopPropagation(); navigate(`govern/tree/${encodeURIComponent(tree.tree_run)}`); }}
            data-testid={`tree-open-${tree.tree_run}`}
            style={{ fontFamily: SANS, fontSize: 12, color: C.steel, background: "none",
                     border: "none", cursor: "pointer" }}>
            open tree →
          </button>
        </div>
        <div className="flex gap-3 flex-wrap" data-testid={`tree-counts-${tree.tree_run}`}
          style={{ fontFamily: SANS, fontSize: 12, color: C.mut, marginTop: 4, marginLeft: 22 }}>
          <span style={{ color }}>{quiet ? "stopped reporting" : tree.status}</span>
          {progress && tree.status === "running" && !quiet && <span>{progress}</span>}
          {runs.length > 0 ? (<>
            {working > 0 && <span style={{ color: C.green }}>{working} working</span>}
            <span>{done} of {Math.max(planned, runs.length)} done</span>
            {bad > 0 && <span style={{ color: C.red }}>{bad} {tree.status === "stopped" ? "stopped" : "not finished"}</span>}
          </>) : <span>agent tree · {tree.agents} agent run{tree.agents === 1 ? "" : "s"}</span>}
          {calls > 0 && <span>{calls} call{calls === 1 ? "" : "s"}</span>}
          {refused > 0 && <span style={{ color: C.red }}>{refused} refused</span>}
          <span>last active {lastActive(tree.updated_ts)}</span>
          {!noAgents && <span style={{ color: C.steel }}>{open ? "▾ hide agents" : "▸ show agents"}</span>}
        </div>
      </div>
      {open && <div style={{ marginLeft: 22, borderLeft: `1px solid ${C.line}` }}>{children}</div>}
    </div>
  );
}

/** A tree's agents by stage, in the order they run: the stage, its node and
 *  agent family, then a row per run — or a line for one not started yet. */
function TreeStages({ tree, render }: { tree: TreeSummary; render: (nodeId: string) => React.ReactNode }) {
  const ended = tree.status !== "running" && tree.status !== "paused";
  return (
    <div data-testid={`tree-stages-${tree.tree_run}`}>
      {(tree.stages ?? []).map((stage, k) => (
        <div key={k} style={{ borderTop: k === 0 ? "none" : `1px solid ${C.line}` }}>
          {stage.map((n) => {
            const count = n.count ?? n.runs.length;
            const pending = Math.max(0, count - n.runs.length);
            return (
              <div key={n.node}>
                <div className="px-4" data-testid={`tree-stage-${tree.tree_run}-${n.node}`}
                  style={{ fontFamily: SANS, fontSize: 12, color: C.dim, paddingTop: 8,
                           letterSpacing: "0.04em" }}>
                  {k + 1} · {n.node.toUpperCase()} · {n.agent || "agent"}{count > 1 ? ` ×${count}` : ""}
                  {n.access === "read" ? " · read only" : ""}
                </div>
                {n.runs.map((r, i) => {
                  const row = r.node_id ? render(r.node_id) : null;
                  if (row) return row;
                  const word = r.status === "running" ? "starting…"
                    : r.status === "ok" ? "done" : r.status || (ended ? "never ran" : "waiting");
                  return <PendingRun key={`${n.node}-${i}`}
                    label={count > 1 ? `${n.node} ${r.index + 1} of ${count}` : n.node} word={word} />;
                })}
                {Array.from({ length: pending }, (_, i) => (
                  <PendingRun key={`${n.node}-p${i}`}
                    label={count > 1 ? `${n.node} ${n.runs.length + i + 1} of ${count}` : n.node}
                    word={ended ? "never ran" : "waiting for the stage before"} />
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PendingRun({ label, word }: { label: string; word: string }) {
  return (
    <div className="px-4 py-2 flex items-center gap-2.5"
      style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
      <Circle size={8} style={{ color: C.line }} />
      <span style={{ flex: 1 }}>{label}</span>
      <span style={{ fontSize: 12, color: word === "stopped" ? C.red : C.dim }}>{word}</span>
    </div>
  );
}

const TONE_COLOR: Record<SessionTone, string> = { asks: C.amber, working: C.green, open: C.mut, ended: C.dim };

/** A group's sessions in a few words: "1 waiting for you · 2 working · 1 open". */
function StateCounts({ states }: { states: SessionState[] }) {
  const n = (t: SessionTone) => states.filter((x) => x?.tone === t).length;
  const parts = ([["asks", "waiting for you"], ["working", "working"], ["open", "open"]] as const)
    .filter(([t]) => n(t) > 0);
  if (!parts.length) return <span style={{ color: C.dim }}>nothing open</span>;
  return (<>{parts.map(([t, w], i) => (
    <span key={t} style={{ color: TONE_COLOR[t] }}>{i ? " · " : ""}{n(t)} {w}</span>
  ))}</>);
}

/** One machine's coding sessions: its name over them, and what they do. */
function MachineGroup({ machine, states, first, children }: {
  machine: string; states: SessionState[]; first: boolean; children: React.ReactNode;
}) {
  return (
    <div data-testid={`machine-group-${machine}`} style={{ marginTop: first ? 0 : 18 }}>
      <SectionHead right={<StateCounts states={states} />} style={{ margin: "0 0 10px", padding: "2px 4px" }}>
        <span data-testid="machine-group-name" style={{ overflow: "hidden", textOverflow: "ellipsis",
          whiteSpace: "nowrap" }}>{machine.toUpperCase()}</span>
      </SectionHead>
      <div className="rows-card" style={rowsCard}>{children}</div>
    </div>
  );
}

/** Sessions that ended or went silent a while ago, folded to "Older (N)"
 *  (remembered on this device). */
function OlderFold({ group, count, first, holdsSel, children }: {
  group: string; count: number; first: boolean; holdsSel: boolean; children: React.ReactNode;
}) {
  const [stored, setOpen] = useFold(`older:${group}`, false);
  const open = stored || holdsSel;
  return (
    <div data-testid={`older-${group}`} style={{ borderTop: first ? "none" : rowLine }}>
      <button data-testid={`older-toggle-${group}`} aria-expanded={open} onClick={() => setOpen(!open)}
        className="px-4 py-2" style={{ background: "none", border: "none", cursor: "pointer", fontFamily: SANS,
                                       fontSize: 12, color: C.steel, width: "100%", textAlign: "left" }}>
        {open ? "▾" : "▸"} Older ({count})
      </button>
      {open && children}
    </div>
  );
}

function SubagentRowView({ n, row, st, selected, onPick, locked, label, state, look }: {
  n: NodeInfo; row?: FleetRow; st: Status[]; selected: boolean; onPick: () => void;
  locked?: LockReason[]; label: NodeLabel; state?: SessionState; look?: { label: string; more: number };
}) {
  const p = primary(st);
  // a stop or a pause is what it is now, whatever it was doing a moment ago
  const held = p === "stopped" || p === "paused";
  const word = !held && row?.active_run ? `● ${row.current_tool ?? "working"}`
    : !held && state ? state.word : STATUS_LABEL[p];
  const color = !held && row?.active_run ? C.green : !held && state ? TONE_COLOR[state.tone] : STATUS_COLOR[p];
  return (
    <div onClick={onPick} className="py-2 flex items-center gap-2.5" data-testid={`subagent-row-${n.node_id}`}
      style={{ cursor: "pointer", fontFamily: SANS, fontSize: 13, paddingLeft: 40, paddingRight: 16,
               background: selected ? "color-mix(in srgb, var(--axor-info) 5%, transparent)" : "transparent" }}>
      <span style={{ color: C.dim }}>↳</span>
      <Circle size={7} style={{ fill: color, color: color }} />
      <span style={{ color: C.text, flex: 1, minWidth: 100, overflow: "hidden", textOverflow: "ellipsis",
                     whiteSpace: "nowrap" }}>
        {label.name}
        {!/subagent/i.test(label.name) && <span style={{ color: C.dim, fontSize: 12 }}> · subagent</span>}
      </span>
      {locked ? <LockChip reasons={locked} /> : (<>
        <span style={{ color, fontSize: 12 }}>{word}</span>
        {(row?.calls ?? 0) > 0 && <span style={{ color: C.mut, fontSize: 12, textAlign: "right" }}>
          {row!.calls} call{row!.calls === 1 ? "" : "s"}
        </span>}
        {row && row.denied > 0 && <span style={{ color: C.red, fontSize: 12 }}>{row.denied} refused</span>}
        {look && <span style={{ color: C.red, fontSize: 12 }}>{look.label}{look.more ? ` · ${look.more} more` : ""}</span>}
      </>)}
    </div>
  );
}

function FleetRowView({ n, row, st, first, selected, onPick, locked, look, member, label, state }: {
  n: NodeInfo; row?: FleetRow; st: Status[]; first: boolean; selected: boolean; onPick: () => void;
  locked?: LockReason[]; look?: { label: string; more: number };
  member?: TreeMember;
  // a coding session: its name and where it runs, and what it is doing
  label?: NodeLabel; state?: SessionState;
}) {
  const folded = useApp((s) => s.planNoticesFolded);
  const p = primary(st);
  const color = STATUS_COLOR[p];
  if (member && !locked) {
    // one line per run of a tree: what it is, what it is doing, its counts
    const word = row?.active_run ? `● ${row.current_tool ?? "running"}`
      : member.status === "ok" ? "done"
      : member.status === "running" ? (row?.calls ? "running" : "starting…")
      : member.status || STATUS_LABEL[p];
    const wcolor = row?.active_run ? C.green : member.status === "ok" ? C.mut
      : member.status === "running" ? C.mut : C.red;
    return (
      <div onClick={onPick} className="px-4 py-2 flex items-center gap-2.5" data-testid={`agent-row-${n.node_id}`}
        title={n.node_id}
        // what needs a look can be a whole incident in words: on a phone the
        // row wraps rather than widening the page
        style={{ cursor: "pointer", fontFamily: SANS, fontSize: 13, flexWrap: "wrap",
                 background: selected ? "color-mix(in srgb, var(--axor-info) 5%, transparent)" : "transparent" }}>
        <Circle size={8} style={{ fill: row?.active_run ? C.green : color, color: row?.active_run ? C.green : color }} />
        <span style={{ color: C.text, flex: 1, minWidth: 100 }}>{member.label}</span>
        <span style={{ color: wcolor, fontSize: 12 }} data-testid={`member-state-${n.node_id}`}>{word}</span>
        <span style={{ color: C.mut, fontSize: 12, minWidth: 54, textAlign: "right" }}>
          {row?.calls ?? 0} call{row?.calls === 1 ? "" : "s"}
        </span>
        {row && row.denied > 0 && <span style={{ color: C.red, fontSize: 12 }}>{row.denied} refused</span>}
        {look && <span style={{ color: C.red, fontSize: 12 }}>{look.label}</span>}
      </div>
    );
  }
  // the drawn row: the agent's mark, what it is and a line under it, and
  // where it stands as a pill on the right
  const held = p === "stopped" || p === "paused";
  // a production agent heartbeats while it runs: silence is news. A coding
  // session's goes silent when it ends or its folder idles — its state says so
  const quiet = !state && !n.example && p !== "stopped" && !row?.active_run && !!n.reported?.updated_ts
    && Date.now() - Date.parse(n.reported.updated_ts) > QUIET_MS;
  const [stateHead, ...stateTail] = (state?.word ?? "").split(" · ");
  const name = member ? member.label : label?.coding ? label.name : n.profile?.title || n.node_id;
  const avatar = label?.coding ? (n.profile?.agent || familyOf(n.node_id) || "claude-code") : "production";
  const pillLink = (tone: Tone, text: React.ReactNode, go: () => void, testId?: string) => (
    <button data-testid={testId} onClick={(e) => { e.stopPropagation(); go(); }}
      style={{ background: "none", border: "none", padding: 0, cursor: "pointer", maxWidth: "100%" }}>
      {/* a long one wraps in its column: on a phone it ran over the agent's name */}
      <Pill tone={tone} style={{ whiteSpace: "normal", display: "inline-block", textAlign: "right" }}>{text}</Pill>
    </button>
  );
  return (
    <div onClick={onPick} data-testid={`agent-row-${n.node_id}`} className="kit-row"
      style={{ cursor: "pointer", borderTop: first ? "none" : rowLine, padding: "13px 16px", fontFamily: SANS,
               background: selected ? "color-mix(in srgb, var(--axor-accent) 6%, transparent)" : "transparent" }}>
      {/* as drawn: a coding session's agent mark; a production agent's state as a dot */}
      <span className="kit-row-icon" style={{ display: "flex", justifyContent: "center", minWidth: label?.coding ? undefined : 14 }}>
        {label?.coding ? <AgentAvatar agent={avatar} />
          : <Dot color={locked || quiet ? C.dim : row?.active_run ? C.green : STATUS_DOT[p]} size={10} />}
      </span>
      <div className="kit-row-text">
        {member ? (
          <span style={{ display: "block", fontSize: 15, fontWeight: 500, color: locked ? C.mut : C.text }} title={n.node_id}>
            {member.label}
            <span style={{ fontSize: 13, fontWeight: 400, color: C.dim }}> · {member.agent || n.profile?.agent || "agent"}</span>
          </span>
        ) : label?.coding ? (
          // what it works on; agent · machine · folder under it — never its id
          <>
            <span data-testid={`agent-name-${n.node_id}`}
              style={{ display: "block", fontSize: 15, fontWeight: 500, color: locked ? C.mut : C.text, overflowWrap: "anywhere" }}>
              {label.name}
            </span>
            <span data-testid={`agent-where-${n.node_id}`}
              style={{ display: "block", fontSize: 13, color: C.mut }}>{detailWords(label)}</span>
          </>
        ) : (
          <span className={n.profile?.title ? undefined : "ellipsis-narrow"} title={n.node_id}
            style={{ display: "block", fontSize: 15, fontWeight: 500, color: locked ? C.mut : C.text, overflowWrap: "anywhere" }}>
            {name}
          </span>
        )}
        {locked ? (!folded && (
          <div style={{ fontSize: 13, color: C.dim, marginTop: 2 }}>
            {locked.includes("governed_node")
              ? "protected: its calls are checked · operated on the Team plan"
              : "protected by its hooks · shown and operated on the Team plan"}
          </div>
        )) : (
        <div className="flex flex-wrap" style={{ fontSize: 13, color: C.mut, marginTop: 2, columnGap: 6 }}>
          {row?.active_run ? (
            <span style={{ color: C.green, cursor: "pointer" }}
              onClick={(e) => { e.stopPropagation(); navigate(`govern/run/${encodeURIComponent(row.active_run!)}`); }}>
              {row.current_tool ? `${row.current_tool} · ` : ""}open the run →
            </span>
          ) : state && !held ? (
            stateTail.length > 0 && <span>{stateTail.join(" · ")}</span>
          ) : member && member.status && member.status !== "running" ? (
            <span>{lastActive(row?.last_ts ?? n.reported?.updated_ts)}</span>
          ) : (
            <span>last active {lastActive(row?.last_ts ?? n.reported?.updated_ts)}</span>
          )}
          {/* the day's figures when there are any: zeros are noise */}
          {row && (row.runs > 0 || row.calls > 0) && (
            <span>· {row.calls.toLocaleString("en-US")} call{row.calls === 1 ? "" : "s"} today</span>
          )}
          {/* its budget, and an agent gone quiet: what a phone's list must say
              without opening the agent (mobile-app-v0.2 §9) */}
          {typeof n.desired?.state.budget_cap_calls === "number" && (
            <span data-testid={`row-budget-${n.node_id}`}>
              {/* "capped at 5": neither "5 calls" nor "budget cap", which the panel says */}
              · capped at {(n.desired.state.budget_cap_calls as number).toLocaleString("en-US")}
              {n.reported?.budget_remaining != null ? ` · ${n.reported.budget_remaining} left` : ""}
            </span>
          )}
          {quiet && (
            <span data-testid={`row-quiet-${n.node_id}`} style={{ color: C.amber }}>
              · quiet · last heartbeat {lastActive(n.reported!.updated_ts)}
            </span>
          )}
          {row && row.tainted > 0 && <span>· {row.tainted} answer{row.tainted === 1 ? "" : "s"} from outside text</span>}
          {row && row.denied > 0 && <span style={{ color: C.red }}>· {row.denied} refused</span>}
          {!!row?.failed && <span data-testid={`row-failed-${n.node_id}`} style={{ color: C.red }}>· {row.failed} failed</span>}
        </div>
        )}
      </div>
      <div className="kit-row-right agent-row-pills">
        {n.example && (
          // the product's example beside your own agents reads as yours
          // without it (QA-344)
          <Pill tone="blue" testId={`example-badge-${n.node_id}`}>example</Pill>
        )}
        {locked && <LockChip reasons={locked} />}
        {!locked && look && pillLink("red", <>{look.label}{look.more ? ` · ${look.more} more` : ""} →</>,
          () => navigate("evidence", { agent: n.node_id }), `agent-look-${n.node_id}`)}
        {!locked && attention(n).map((a) => (
          <span key={a.label}>{a.route ? pillLink(a.color === C.red ? "red" : "amber", <>{a.label} →</>, () => navigate(a.route!))
            : <Pill tone={a.color === C.red ? "red" : "amber"}>{a.label}</Pill>}</span>
        ))}
        {!locked && (row?.active_run ? <Pill tone="green">{state ? "working" : "running"}</Pill>
          : state && !held ? <Pill tone={TONE_PILL[state.tone]} testId={`row-state-${n.node_id}`}
              style={state.tone === "open" || state.tone === "ended" ? { fontWeight: 400 } : undefined}>{stateHead}</Pill>
          : member && member.status && member.status !== "running"
            ? <Pill tone={member.status === "ok" ? "gray" : "red"}>{member.status === "ok" ? "done" : member.status}</Pill>
          : p === "idle" && !look ? <span title="idle" style={{ padding: 4 }}><Dot color={C.green} /></span>
          : p !== "idle" && !attention(n).some((a) => a.label === STATUS_LABEL[p])
            && <Pill tone={STATUS_PILL[p]}>{STATUS_LABEL[p]}</Pill>)}
      </div>
      <span className="kit-row-go flex items-center" style={{ gap: 10 }}>
        <span aria-hidden="true" className="hide-narrow" style={{ width: 32, height: 32, borderRadius: 8, display: "flex",
          alignItems: "center", justifyContent: "center", background: "var(--axor-surface-subtle)", color: C.mut }}>
          <BarChart3 size={16} /></span>
        <ChevronRight size={18} aria-hidden="true" style={{ color: C.dim }} />
      </span>
    </div>
  );
}

const STATUS_DOT: Record<Status, string> = { needs_you: C.amber, running: C.green, paused: C.amber, stopped: C.red, idle: C.green };

const TONE_PILL: Record<SessionTone, Tone> = { asks: "amber", working: "green", open: "gray", ended: "gray" };
const STATUS_PILL: Record<Status, Tone> = { needs_you: "amber", running: "green", paused: "amber", stopped: "red", idle: "gray" };

function FleetSidebar({ list, statuses, rows, sel, onPick }: {
  list: NodeInfo[]; statuses: Map<string, Status[]>; rows: Map<string, FleetRow>;
  sel: string | null; onPick: (id: string) => void;
}) {
  // the agents that need a look first, then the running, then the rest
  const order = (n: NodeInfo) => ["stopped", "needs_you", "paused", "running", "idle"]
    .indexOf(primary(statuses.get(n.node_id)!));
  const sorted = [...list].sort((a, b) => order(a) - order(b) || a.node_id.localeCompare(b.node_id));
  return (
    <div style={{ fontFamily: SANS, fontSize: 14 }}>
      <div style={{ color: C.mut, fontSize: 13, marginBottom: 6 }}>agents · {list.length}</div>
      {sorted.map((n) => {
        const p = primary(statuses.get(n.node_id)!);
        const row = rows.get(n.node_id);
        return (
          <div key={n.node_id} onClick={() => onPick(n.node_id)}
            className="flex items-center gap-2"
            style={{ padding: "5px 8px", borderRadius: 5, cursor: "pointer",
                     background: sel === n.node_id ? "color-mix(in srgb, var(--axor-info) 10%, transparent)" : "transparent" }}>
            <Circle size={7} style={{ fill: STATUS_COLOR[p], color: STATUS_COLOR[p] }} />
            <span style={{ color: C.text, flex: 1, minWidth: 0, overflow: "hidden",
                           textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={n.node_id}>{n.node_id}</span>
            {row?.active_run
              ? <span style={{ color: C.green, fontSize: 12 }}>{row.current_tool ?? "run"}</span>
              : <span style={{ color: C.dim, fontSize: 12 }}>{row?.runs ?? 0}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** What a call was about, in a few words: its command, file, pattern or URL. */
function argWords(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  if (typeof a.pattern === "string" && a.pattern) {
    return `“${a.pattern.slice(0, 40)}”${typeof a.path === "string" && a.path ? ` in ${a.path.slice(0, 30)}` : ""}`;
  }
  for (const k of ["command", "file_path", "path", "url", "query", "description", "prompt"]) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) return v.replace(/\s+/g, " ").trim().slice(0, 70);
  }
  return "";
}

/** An agent's answer, said as what it is: a plan, findings, a tree's result —
 *  not the JSON it was written in. */
export function answerWords(text: string): string {
  const raw = text.trim();
  if (raw.startsWith("{")) {
    try {
      const d = JSON.parse(raw) as Record<string, unknown>;
      if (d.nodes && typeof d.nodes === "object") {
        const runs = Object.values(d.nodes as Record<string, { status?: string }[]>).flat();
        const ok = runs.filter((r) => r?.status === "ok").length;
        const stopped = runs.filter((r) => r?.status === "stopped").length;
        return `the tree finished: ${ok} of ${runs.length} runs done${stopped ? ` · ${stopped} stopped` : ""}`;
      }
      if (Array.isArray(d.findings)) {
        const first = d.findings[0] as { claim?: string } | undefined;
        return `found ${d.findings.length} thing${d.findings.length === 1 ? "" : "s"}${first?.claim ? `: ${first.claim}` : ""}`;
      }
      if (Array.isArray(d.steps)) {
        return `planned ${d.steps.length} step${d.steps.length === 1 ? "" : "s"}${d.steps[0] ? `: ${String(d.steps[0])}` : ""}`;
      }
      return "answered";
    } catch { /* not JSON after all: said as text */ }
  }
  return raw.split("\n").find((l) => l.trim())?.trim().slice(0, 90) ?? "";
}

function feedLine(e: ActivityEvent, call?: Record<string, unknown>): { text: string; color: string } {
  const p = e.payload;
  const tool = typeof p.tool === "string" ? p.tool : "";
  const what = (args: unknown) => {
    const w = argWords(args);
    return w ? `${tool} · ${w}` : tool;
  };
  switch (e.kind) {
    case "tool_call":
      return p.control ? { text: `${what(p.args)} — held (${String(p.control)})`, color: C.amber }
        : e.verdict === "deny"
        ? { text: `${what(p.args)} — refused${typeof p.reason === "string" && p.reason ? `: ${shortReason(p.reason)}` : ""}`, color: C.red }
        : p.would_deny ? { text: `${what(p.args)} — would have been refused`, color: C.amber }
          : { text: `${what(p.args)} …`, color: C.text };
    case "tool_result": {
      const src = ((p.root as { sources?: string[] } | undefined)?.sources ?? []).join(", ");
      const check = p.check as { kind?: string; passed?: boolean } | undefined;
      const head = what(call?.args);
      if (check?.kind && check.passed === false) return { text: `${head} — the ${check.kind} failed`, color: C.red };
      if (p.status && p.status !== "ok") return { text: `${head} — ${String(p.status)}`, color: C.amber };
      return src ? { text: `${head} · text from outside (${src.replace("unknown_external", "outside")})`, color: C.amber }
        : { text: head, color: C.text };
    }
    case "claim": return { text: answerWords(String(p.text ?? "")), color: C.mut };
    case "fault_injected": return { text: `${tool} broken on purpose (chaos test)`, color: C.steel };
    case "message_sent": {
      const to = String(p.to ?? "");
      if (e.verdict === "deny") return { text: `message to ${to} — refused`, color: C.red };
      const carried = ((p.carried as { root?: { sources?: string[] } } | undefined)?.root?.sources ?? []);
      return carried.length
        ? { text: `sent a message to ${to} · carries text from outside (${carried.join(", ")})`, color: C.amber }
        : { text: `sent a message to ${to}`, color: C.text };
    }
    case "message_received": return { text: `got a message from ${String(p.from ?? "")}`, color: C.text };
    case "node_spawned": return { text: `started ${String(p.role || p.child_id || "an agent")}`, color: C.mut };
    case "denial": return { text: `${tool} — refused`, color: C.red };
    case "fact": return { text: `fact ${String(p.fact_type ?? "")}`, color: C.amber };
    default: {
      const t = describeAck(e.kind, p);
      return { text: t, color: e.kind.endsWith("refused") ? C.red : C.steel };
    }
  }
}

interface FeedRow { e: ActivityEvent; text: string; color: string }

/** The feed's rows: a call and its answer are one row (the answer's), a tree's
 *  burst of "started" lines is one row naming its nodes. Newest first. */
export function feedRows(events: ActivityEvent[]): FeedRow[] {
  const key = (e: ActivityEvent, id: unknown) => `${e.run_id}\u0000${String(id ?? "")}`;
  const calls = new Map<string, Record<string, unknown>>();
  const answered = new Set<string>();
  for (const e of events) {
    if (e.kind === "tool_call" && e.payload.tool_call_id) calls.set(key(e, e.payload.tool_call_id), e.payload);
    if (e.kind === "tool_result" && e.payload.value_ref) answered.add(key(e, e.payload.value_ref));
  }
  const out: FeedRow[] = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.kind === "tool_call" && e.verdict !== "deny" && !e.payload.control
        && answered.has(key(e, e.payload.tool_call_id))) continue;
    if (e.kind === "node_spawned") {
      const burst = [e];
      while (events[i + 1]?.kind === "node_spawned" && events[i + 1].run_id === e.run_id) burst.push(events[++i]);
      if (burst.length > 1) {
        const roles = new Map<string, number>();
        for (const b of burst) {
          const r = String(b.payload.role || "agent");
          roles.set(r, (roles.get(r) ?? 0) + 1);
        }
        const names = [...roles].reverse().map(([r, k]) => (k > 1 ? `${r} ×${k}` : r)).join(", ");
        out.push({ e, text: `started ${burst.length} agents: ${names}`, color: C.mut });
        continue;
      }
    }
    const call = e.kind === "tool_result" ? calls.get(key(e, e.payload.value_ref)) : undefined;
    out.push({ e, ...feedLine(e, call) });
  }
  return out;
}

const FEED_PAGE = 20;

/** Every call across the agents, newest first: folded to one line on a phone
 * (open beside the list on a wide screen), then the latest 20 at a time. */
export function ActivityFeed({ only, calls, openFirst }: { only?: Set<string>; calls?: number; openFirst: boolean }) {
  const [open, setOpen] = useFold("activity", openFirst);
  const [limit, setLimit] = useState(FEED_PAGE);
  const feed = useQuery({ queryKey: ["activity"], queryFn: api.activity, refetchInterval: 2000 });
  const nodesQ = useQuery({ queryKey: ["nodes"], queryFn: api.nodes });
  const treesQ = useQuery({ queryKey: ["trees"], queryFn: api.trees });
  const examples = new Set((nodesQ.data ?? []).filter((n) => n.example_hidden).map((n) => n.node_id));
  const fleetHidden = useApp((st) => st.fleetExampleHidden);
  // a coding session reads as its task: the developer's first request in it;
  // a tree's agent as its node ("read 3 of 6"); a tree as its task
  const titleOf = new Map((nodesQ.data ?? []).filter((n) => n.profile?.title)
    .map((n) => [n.node_id, n.profile!.title!]));
  for (const [id, m] of treeMembers(treesQ.data?.trees)) titleOf.set(id, m.label);
  for (const t of treesQ.data?.trees ?? []) if (t.task) titleOf.set(t.tree_run, `tree: ${t.task}`);
  // a session past the free plan is not shown, here either
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const [find, setFind] = useState("");
  const kept = (feed.data?.events ?? []).filter((e) => {
    if (ent.data?.locked[e.node_id] || ent.data?.locked_trees[e.node_id]) return false;
    // a skill's dry run is shown on Try a skill, not among the agents' work
    if (e.node_id.startsWith("skill-try.")) return false;
    if (examples.has(e.node_id)) return false;
    if (fleetHidden && FLEET_EXAMPLE.includes(e.node_id)) return false;
    if (only && !only.has(e.node_id)) return false;
    return true;
  });
  // newest first by time, not by arrival: an example seeded after real work
  // landed below it with older times (QA-103). Stable, so a run's own order
  // (a call before its answer) holds; a stamp that is not ISO goes last.
  const at = (e: ActivityEvent) => isoDate(e.ts)?.getTime() ?? -Infinity;
  kept.sort((x, y) => at(y) - at(x));
  const rows = feedRows(kept).filter(({ e, text }) => !find
    || `${e.node_id} ${titleOf.get(e.node_id) ?? ""} ${text}`.toLowerCase().includes(find.toLowerCase()));
  const work = new Set(["tool_call", "tool_result", "claim", "fault_injected", "denial"]);
  return (
    <div style={{ fontFamily: SANS, fontSize: 13 }}>
      <div className="flex items-center gap-2" style={{ marginBottom: 6 }}>
        <button data-testid="activity-toggle" aria-expanded={open} onClick={() => setOpen(!open)}
          style={{ background: "none", border: "none", padding: "4px 0", cursor: "pointer", fontFamily: SANS,
                   fontSize: 13, color: C.mut, textAlign: "left", whiteSpace: "nowrap" }}>
          activity{calls != null ? <> · {calls} call{calls === 1 ? "" : "s"} in 24h</> : null}{" "}
          <span style={{ color: C.steel }}>{open ? "▾" : "▸"}</span>
        </button>
        <span style={{ flex: 1 }} />
        {open && (
          <input value={find} onChange={(e) => { setFind(e.target.value); setLimit(FEED_PAGE); }} placeholder="find"
            aria-label="filter activity"
            style={{ width: 90, minWidth: 0, background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4,
                     color: C.text, fontFamily: SANS, fontSize: 13, padding: "3px 7px", outline: "none" }} />
        )}
      </div>
      {open && <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
        {rows.length === 0 && (
          <div className="p-3" style={{ color: C.dim }}>
            {/* a search with no match is not an empty feed (QA-346) */}
            {feed.isLoading ? "loading…" : find && kept.length > 0
              ? <span data-testid="feed-no-match">nothing matches “{find}”</span>
              : "nothing yet — agent steps and operator acks land here as they happen."}
          </div>
        )}
        {rows.slice(0, limit).map(({ e, text, color }, i) => {
          // agent work opens its run; an ack opens the agent it came from
          const go = () => work.has(e.kind)
            ? navigate(`govern/run/${encodeURIComponent(e.run_id)}`)
            : navigate(`control/${encodeURIComponent(e.node_id)}`);
          const who = titleOf.get(e.node_id) ?? e.node_id;
          return (
            <div key={i} onClick={go} className="px-3 py-1.5 flex gap-2" data-testid="feed-row"
              title={`${who} (${e.node_id}) — ${text}`}
              style={{ borderTop: i === 0 ? "none" : `1px solid ${C.line}`, cursor: "pointer",
                       whiteSpace: "nowrap", minWidth: 0 }}>
              <span style={{ color: C.dim }}>{e.ts ? stamp(e.ts) : ""}</span>
              <span style={{ color: C.steel, maxWidth: "38%", overflow: "hidden", textOverflow: "ellipsis",
                             flexShrink: 0 }}>{who}</span>
              <span style={{ color, overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{text}</span>
            </div>
          );
        })}
        {rows.length > limit && (
          <button data-testid="feed-more" onClick={() => setLimit(limit + FEED_PAGE)}
            style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none",
                     borderTop: `1px solid ${C.line}`, padding: "8px 12px", cursor: "pointer", fontFamily: SANS,
                     fontSize: 13, color: C.steel }}>
            show more · {rows.length - limit} older
          </button>
        )}
      </div>}
    </div>
  );
}

/** Whether this workspace's own agents report here — then the examples go. */
export function hasRealWork(nodes: { node_id: string; example?: boolean }[]): boolean {
  return nodes.some((n) => !n.example && !n.node_id.startsWith("skill-try."));
}

/** The refusal the agent was told, cut to its first clause. */
function shortReason(reason: string): string {
  return refusalWords(reason).split(/ — |\. /)[0].slice(0, 90);
}


// What an "applying …" line says about a desired-state field, in words.
function stateWords(key: string, value: unknown): string {
  switch (key) {
    case "paused": return value ? "pause" : "resume";
    case "stopped": return value ? "stop" : "start again";
    case "budget_cap_calls": return value == null ? "remove the cap" : `a call cap of ${String(value)}`;
    case "pending_injection": return "an injected note";
    case "replan": return "a replan";
    case "pending_experiment": return "a chaos test";
    default: return key.replace(/_/g, " ");
  }
}

/** The agents under a node, as the plane knows them (each one's `parent`) —
 *  what a cascade stop reaches, said before it is signed. */
function subtreeOf(rootId: string, all: NodeInfo[]): string[] {
  const parentOf = new Map<string, string>();
  for (const n of all) {
    const up = n.desired?.state.parent ?? n.profile?.parent;
    if (typeof up === "string" && up) parentOf.set(n.node_id, up);
  }
  const out: string[] = [];
  let frontier = new Set([rootId]);
  while (frontier.size) {
    const next = new Set<string>();
    for (const [id, up] of parentOf) {
      if (frontier.has(up) && id !== rootId && !out.includes(id)) { out.push(id); next.add(id); }
    }
    frontier = next;
  }
  return out;
}

// A stop is final for the agent's running process: say so before it happens.
// A cascade says how far it reaches: the agents under it the plane knows of.
export function confirmStop(nodeId: string, cascade: boolean, under: string[] = []): Promise<boolean> {
  const n = under.length;
  const reach = !cascade ? ""
    : n === 0 ? "This stops 1 agent here: the plane knows of no agent it started (the stop is passed on to any it did).\n\n"
    : `This stops ${n + 1} agents: it and the ${n} it started — ${under.slice(0, 6).join(", ")}${n > 6 ? `, and ${n - 6} more` : ""}.\n\n`;
  return askConfirm(
    `${cascade ? "Cascade-stop" : "Stop"} ${nodeId}${cascade ? " and every agent it started" : ""}?\n\n` + reach +
    "Its running process cannot be resumed — every tool call is refused (the proxy answers 503; a wrapped agent's call raises AdmissionHeld). To bring it back you start it " +
    "again here and restart the agent's process.");
}


/** One incident in a few words, for "needs a look". */
/** What each agent did that needs a look (the Incidents feed, newest first):
 *  per node, its newest one in a few words and how many more. */
function useLooks() {
  const examples = useExamplesAsked();
  const incidentsQ = useQuery({ queryKey: ["incidents", "all", examples], queryFn: () => api.incidents({ examples }),
                                refetchInterval: REFETCH_MS });
  const lookOf = new Map<string, { label: string; more: number }>();
  for (const i of incidentsQ.data?.items ?? []) {
    // refusals count too: an attack the rules stopped is something to look at,
    // not "all agents healthy" (an operator's own pause / stop is not a refusal)
    // (what observe mode would have refused is a record, not a look)
    if (i.status !== "new" || i.kind === "would_refuse") continue;
    const had = lookOf.get(i.node_id);
    if (had) { had.more += 1; continue; }
    lookOf.set(i.node_id, { more: 0, label: lookLabel(i) });
  }
  return { incidentsQ, lookOf };
}

function lookLabel(i: IncidentItem): string {
  if (i.kind === "made_up") return incidentWhat(i.what);
  if (i.kind === "would_refuse") return `${i.what} — would have been refused`;
  if (i.kind === "refused") return `${i.what} — refused${(i.count ?? 1) > 1 ? ` ×${i.count}` : ""}`;
  if (i.kind === "failing") return incidentTitle(i);
  return i.what;
}


// Whether the agent still answers the way it used to, and what it touched
// across sessions — on its own panel. They were only on the page of a single
// run, so "is my agent drifting?" meant opening one of its runs.
function HealthAndReputation({ node }: { node: NodeInfo }) {
  const proxied = behindProxy(node);
  const p = node.probe;
  const r = node.reputation;
  const row = (label: string, body: React.ReactNode, go: string) => (
    <div className="flex items-center gap-2" style={{ lineHeight: 1.7 }}>
      <span style={{ color: C.dim, width: 150 }}>{label}</span>
      <span style={{ flex: 1 }}>{body}</span>
      <span style={{ color: C.steel, cursor: "pointer" }} onClick={() => navigate(go)}>→</span>
    </div>
  );
  const unavailable = <span style={{ color: C.dim }}>not available behind the proxy</span>;
  return (
    <div data-testid="agent-health" className="mb-3 p-3"
      style={{ border: `1px solid ${C.line}`, borderRadius: 12, fontFamily: SANS, fontSize: 13 }}>
      {row("health check", p
        ? <span style={{ color: p.verdict === "DRIFT_DETECTED" ? C.red : p.verdict === "CONSISTENT" ? C.green : C.amber }}>
            {p.verdict === "DRIFT_DETECTED" ? "drifted" : p.verdict === "CONSISTENT" ? "answers as it used to" : "not enough to tell"}
            <span style={{ color: C.dim }}> · {ago(p.created_ts)}</span>
          </span>
        : proxied ? unavailable : <span style={{ color: C.dim }}>not checked yet</span>,
        `health?node=${encodeURIComponent(node.node_id)}`)}
      {row("data across sessions", r
        ? <span style={{ color: r.flagged ? C.red : r.watch ? C.amber : C.green }}>
            {r.flagged ? `${r.flagged} flagged` : r.watch ? `${r.watch} to watch` : "all clean"}
            {r.flagged && r.watch ? <span style={{ color: C.amber }}> · {r.watch} to watch</span> : null}
          </span>
        : proxied ? unavailable : <span style={{ color: C.dim }}>not reporting</span>,
        `sentinel?node=${encodeURIComponent(node.node_id)}`)}
    </div>
  );
}
