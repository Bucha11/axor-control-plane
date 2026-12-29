// The application shell. Router-driven, funnel-aware (spec section 3): every
// surface is reachable by a deep link so EvidenceCases, replay moments and share
// permalinks are addressable.
//
// The nav leads with governance, the product; the catch loop is its proof:
//   Agents         (#/govern)   — governed agents: graph, sentinel reputation, context health & repair
//   Policy         (#/policy)   — what each agent may read, send and run
//   Incidents      (#/evidence) — every EvidenceCase caught (tests run at #/catch)
//   Replay         (#/explain)  — step through a run, fork what-ifs
//   Safe to ship?  (#/prevent)  — a policy change against the caught cases
// Older route names stay as aliases, so no shared link breaks.
// It used to read eval · replay · regression · control · more…, which named
// the machinery instead of the job, and hid the first step (get started) and a
// static mock (expert) behind the same "more".
import PolicyList, { type PolicyFilter } from "./components/PolicyList";
import RouteBuilder from "./tabs/RouteBuilder";
import { SwarmCompare, SwarmReport, SwarmRunView } from "./tabs/Swarm";
import { SwarmLive } from "./tabs/SwarmLive";
import { ProgramLive, factoryIssue } from "./tabs/ProgramLive";
import { Factory } from "./tabs/Factory";
import { Tools } from "./tabs/Tools";
import { Swarms } from "./tabs/Swarms";
import { SwarmBuild } from "./tabs/SwarmBuild";
import { SwarmEdit } from "./tabs/SwarmEdit";
import { SwarmSettings } from "./tabs/SwarmSettings";
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from "react";
import { healPush } from "./push";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Circle, GraduationCap, History, Plug, Settings as SettingsIcon, ShieldCheck, UserRound, type LucideIcon } from "lucide-react";
import { type Journey as NavJourney, type NavSection, sectionOf, SECTIONS, visibleSections } from "./nav";
import { api, renewSession } from "./api";
import { C, MONO, btn, SANS } from "./theme";
import { navigate, safeDecode, useRoute } from "./router";
import PageGuard from "./components/PageGuard";
import { MODE_LABEL, isConnected, isGuestToken, useApp } from "./store";
import GuestSession, { guestTimeLeft } from "./components/GuestSession";
import Coach from "./components/Coach";
import { track } from "./funnel";
import Tooltip from "./components/Tooltip";
import { codingExampleOnly, fleetExampleOnly } from "./components/CodingOnboarding";
import Tour from "./components/Tour";
import Home, { HOME_TAB, useAgentsConnected } from "./tabs/Home";
import Evidence, { useIncidentCount } from "./tabs/Evidence";
import Settings, { IdentityLogin } from "./tabs/Settings";
import AuthReturn from "./components/AuthReturn";
const ResetPassword = lazy(() => import("./components/ResetPassword"));
import PolicySync, { PolicyNotice } from "./components/PolicySync";
import { McpMode, McpServers } from "./components/McpServers";
import { ToolAddresses } from "./components/ToolAddresses";
import { Brand } from "./components/Brand";
import GlobalSearch from "./components/GlobalSearch";
import WorkspaceSwitcher from "./components/WorkspaceSwitcher";
import Sessions from "./tabs/Sessions";
import Inbox from "./tabs/Inbox";
import { sessionNode, useNeedsYou } from "./needsYou";
import AllowAsk from "./tabs/AllowAsk";
import MobileNav, { BAR_HEIGHT, openMenu } from "./components/MobileNav";
import { PLANE_AWAY_MS, usePlaneAway } from "./planeAway";
import { useRemote, useRemoteFeed } from "./remoteStore";
import SignIn, { goSignIn, useSignedOut } from "./components/SignIn";

// screens off the phone's way from a notification to a chat: loaded when
// opened, so the app starts on Sessions, Inbox and the ask card alone
const Experiment = lazy(() => import("./tabs/Experiment"));
const ControlTab = lazy(() => import("./tabs/ControlTab"));
const ReplayTab = lazy(() => import("./tabs/ReplayTab"));
const ChaosTests = lazy(() => import("./tabs/ChaosTests"));
const ReplaySearch = lazy(() => import("./tabs/ReplaySearch"));
const Onboarding = lazy(() => import("./tabs/Onboarding"));
const RunControl = lazy(() => import("./tabs/RunControl"));
const TreeView = lazy(() => import("./tabs/Trees"));
const ConfigBuilder = lazy(() => import("./tabs/ConfigBuilder"));
const Health = lazy(() => import("./tabs/Health"));
const Sentinel = lazy(() => import("./tabs/Sentinel"));
const Regression = lazy(() => import("./tabs/Regression"));
const Pricing = lazy(() => import("./tabs/Pricing"));
const CodingPolicy = lazy(() => import("./tabs/CodingPolicy"));
const Skills = lazy(() => import("./tabs/Skills"));
const SkillEvals = lazy(() => import("./tabs/SkillEvals"));
const SetupHealth = lazy(() => import("./tabs/SetupHealth"));
const Pair = lazy(() => import("./tabs/Pair"));
const TeamMemory = lazy(() => import("./tabs/TeamMemory"));
const Handoffs = lazy(() => import("./tabs/Handoffs"));
const Invite = lazy(() => import("./tabs/Invite"));

// The menu: the five sections of nav.ts over the app's routes, each journey
// seeing its own (coding: Sessions, no Fleet; production: Fleet, no Sessions).
type Journey = NavJourney;

/** The sections this person's menu shows: their journey's, or all of them
 * when no journey was chosen or they asked for everything. `has`: whether a
 * route head is one of its tabs. */
function useMenu(): { sections: NavSection[]; has: (key: string) => boolean; journey: Journey | null; all: boolean } {
  const journey = useApp((s) => s.journey);
  // a phone shows its journey's sections alone: "show everything" is the desktop's
  const narrow = useNarrow();
  const all = useApp((s) => s.menuAll) && !narrow;
  const sections = visibleSections(journey, all);
  const has = (key: string) => sections.some((s) => s.tabs.some((t) => t.key === key));
  return { sections, has, journey, all };
}

/** Under a journey's menu: which one it is, and the way to everything else.
 * `switcher`: the way to the other journey too (the phone's sheet has its own). */
function MenuScope({ switcher = true }: { switcher?: boolean }) {
  const { journey, all } = useMenu();
  const setAll = useApp((s) => s.setMenuAll);
  const switchTo = useSwitchJourney();
  if (!journey || journey === "both") return null;
  const link = { background: "none", border: "none", padding: 0,
    cursor: "pointer", fontFamily: SANS, fontSize: 12, color: C.steel } as const;
  const other = journey === "coding" ? "production" : "coding";
  return (
    <div data-testid="menu-scope" style={{ padding: "14px 0 0 16px", fontFamily: SANS, fontSize: 12, color: C.dim }}>
      {journey === "coding" ? "coding agents" : "production agents"} ·{" "}
      <button onClick={() => setAll(!all)} style={link}>
        {all ? "show fewer" : "show everything"}
      </button>
      {switcher && <>
        <br />
        <button data-testid="journey-switch-link" onClick={() => switchTo(other)} style={{ ...link, marginTop: 6 }}>
          switch to {other} agents
        </button>
      </>}
    </div>
  );
}

/** Switching journeys changes what the menu and the bottom bar show, nothing else. */
function useSwitchJourney(): (j: Journey) => void {
  const setJourney = useApp((s) => s.setJourney);
  const setAll = useApp((s) => s.setMenuAll);
  return (j) => { setJourney(j); setAll(false); };
}

/** The phone's bottom bar for a journey (route heads): Home and Inbox, then
 * where the journey works, then Governance (its rules, and Incidents). */
const BAR_FOR: Record<Journey, string[]> = {
  coding: ["home", "inbox", "sessions", "policy"],
  production: ["home", "inbox", "govern", "policy"],
  both: ["home", "inbox", "sessions", "govern", "policy"],
};

/** Screens without a tab of their own light up the tab they belong to. */
const PARENT_TAB: Record<string, string> = { catch: "chaos", ask: "inbox", handoffs: "inbox" };

/** Old route heads keep working — they are in shared links and bookmarks. */
const ALIAS: Record<string, string> = {
  eval: "catch",
  replay: "explain",
  regression: "prevent",
  control: "govern",
  health: "govern",
  sentinel: "govern",
  trees: "govern",
  pair: "govern",
  swarms: "govern",
  factory: "govern",
  memory: "govern",
  runners: "govern",
  "get-started": "connect",
  "config-builder": "policy",
  // a section's own address opens its first page
  fleet: "govern",
  governance: "policy",
};
const KNOWN = ["invite", "home", "inbox", "ask", "handoffs", "chaos", "evidence", "catch", "explain", "prevent", "govern", "policy", "skills", "skill-evals", "sessions", "tools", "connect", "pricing", "settings"];

function NavLink({ id, label, hint, active }: { id: string; label: string; hint: string; active: boolean }) {
  return (
    <Tooltip content={hint} side="bottom">
      <button
        onClick={() => navigate(id)}
        aria-current={active ? "page" : undefined}
        style={{
          background: "none", border: "none", padding: "2px 0", cursor: "pointer",
          color: active ? C.text : C.dim, fontSize: 14, fontFamily: SANS,
          borderBottom: `2px solid ${active ? C.steel : "transparent"}`,
        }}
      >
        {label}
      </button>
    </Tooltip>
  );
}

function routeKey(segments: string[]): string {
  const head = segments[0] ?? "home";
  return ALIAS[head] ?? head;
}

/** Notifications that are on stay on: checked when the app opens and each
 *  time it comes back to the front (src/push.ts healPush). */
function usePushHeal() {
  // again on a sign-in; an open plane has no token and still has push. Not
  // signed in: nothing is remembered, or the plane answers 401 — nothing done
  const token = useApp((s) => s.apiToken);
  useEffect(() => {
    void healPush(true);
    const back = () => { if (document.visibilityState === "visible") void healPush(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [token]);
}

export default function App() {
  usePushHeal();
  const menu = useMenu();
  const route = useRoute();
  const { mode } = useApp((s) => s.connection);
  const key = routeKey(route.segments);

  // No route: a first visit lands on Home (the funnel entry), and so does
  // someone set up (Home is their work then); connected without an account
  // (an open plane, an example), on what the connection shows.
  const setUp = useAgentsConnected();
  useEffect(() => {
    // governed (or the example fleet) → the agents; proxy-only → what it caught
    if (route.segments.length === 0) {
      navigate(setUp || !isConnected(mode) ? "home" : mode === "proxy" ? "evidence" : "govern");
    }
  }, [route.segments.length, mode, setUp]);

  const head = route.segments[0] ?? "home";
  const runIdParam = route.segments[1];
  // agent trees were a tab of their own: a tree run is now a row on Agents,
  // its page under it — the old links land there
  useEffect(() => {
    if (head !== "trees") return;
    window.location.replace(runIdParam ? `#/govern/tree/${runIdParam}`
      : route.query.build === "1" ? "#/govern?build=1" : "#/govern");
  }, [head, runIdParam, route.query.build]);
  // a machine's accounts and the team's runners are Settings' tabs again
  useEffect(() => { if (head === "runners") window.location.replace("#/settings?tab=runners"); }, [head]);
  // a coding menu has no Agents: its old address lands on Sessions → Team
  // (every coding session of the team, as Agents listed them), its "new tree
  // run" on Sessions' form; an agent's, a run's or a tree's own page stays
  const noAgents = !menu.has("govern");
  useEffect(() => {
    if (!noAgents || !["govern", "control", "fleet"].includes(head) || runIdParam) return;
    window.location.replace(route.query.build === "1" ? "#/sessions/new" : "#/sessions/team");
  }, [noAgents, head, runIdParam, route.query.build]);
  // an agent's page (a push about it) on a coding menu: its session, at Activity —
  // the agent page is one the menu never reaches
  const remoteHosts = useRemote((st) => st.hosts);
  useEffect(() => {
    if (!noAgents || (head !== "govern" && head !== "control") || !runIdParam
        || runIdParam === "run" || runIdParam === "tree") return;
    for (const h of remoteHosts ?? []) {
      const s = h.sessions.find((x) => sessionNode([runIdParam], x, h.host) === runIdParam);
      if (s) {
        window.location.replace(`#/sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}?tab=activity`);
        return;
      }
    }
  }, [noAgents, head, runIdParam, remoteHosts]);
  // the page's tab: its own route head when that is a tab (pair, memory… are
  // aliased to govern for rendering), else the page it belongs to (PARENT_TAB)
  // a swarm and a program are a laptop's coding agents: Swarms' (an issue's: the
  // Factory's), not Fleet's; so is a tree run on a menu without Fleet
  const codingPage = head === "govern" && menu.has("swarms") && (runIdParam === "program" || (runIdParam === "tree" && noAgents)
    || (runIdParam === "swarm" && ["build", "live", "settings"].includes(route.segments[2] ?? "")));
  const navTab = codingPage ? (runIdParam === "program" && factoryIssue(safeDecode(route.segments[2] ?? "")) ? "factory" : "swarms") : SECTIONS.some((x) => x.tabs.some((t) => t.key === head)) ? head : PARENT_TAB[key] ?? key;
  // ...and its section; what is still under the govern route (a tree, a run)
  // belongs to Sessions on a menu without Fleet
  const navSection = sectionOf(navTab) === "fleet" && noAgents ? "sessions" : sectionOf(navTab);
  const wide = useWide();
  const narrow = useNarrow();
  const signedOut = useSignedOut();
  // Someone who has not tried anything yet sees no menu on Home: five tabs of
  // product vocabulary is what made a first visit read as "close and leave".
  // Once a section was opened, Home keeps the menu: the way back in stays.
  const lookedAround = useApp((s) => s.lookedAround);
  const setLookedAround = useApp((s) => s.setLookedAround);
  const inSection = navSection !== "" && key !== "home";
  useEffect(() => {
    if (inSection && !lookedAround) setLookedAround(true);
  }, [inSection, lookedAround, setLookedAround]);
  // an invitation is one decision: join or not — no product menu around it
  // set up already (signed in, work started) on a device not connected yet: still their menu
  const firstVisit = (key === "home" && !isConnected(mode) && !lookedAround && !setUp) || key === "invite";
  // here, not in the header: the header is another one on the page it goes to
  const [welcome, setWelcome] = useState(false);
  const signedInAs = useApp((st) => st.identityEmail);
  // a new workspace goes on to Connect — or back to Pricing, where it was buying a plan
  const signedUp = (next?: string) => {
    setWelcome(true);
    if (next?.startsWith("pricing")) window.location.hash = `#/${next}`; else navigate("connect");
  };

  // A wide screen gets the navigation as a sidebar: the sections and, under
  // Agents, its views — instead of a row of sections plus a row of views on
  // top of every page. A phone keeps the compact header.
  const sidebar = wide && !firstVisit;
  // a phone gets a bottom tab bar instead of the header's row of sections
  const bottomBar = narrow && !firstVisit;
  const header = (
    <div className="app-header" style={{ maxWidth: 1200, margin: bottomBar ? "0 auto 18px" : "0 auto 36px" }}>
      <div className="app-header-left">
        <button
          className="app-logo"
          onClick={() => navigate(signedInAs ? HOME_TAB : "home")}
          style={{ background: "none", border: "none", cursor: "pointer", fontFamily: SANS, fontSize: 14, fontWeight: 700, color: C.text, padding: 0, whiteSpace: "nowrap" }}
        >
          <Brand suffixClass="hide-narrow hide-medium" />
        </button>
        {!firstVisit && !bottomBar && <nav className="app-nav">
          {menu.sections.map((x) => (
            <NavLink key={x.key} id={x.tabs[0].key} label={x.label} hint={x.hint}
              active={navSection === x.key} />
          ))}
        </nav>}
      </div>
      <div className="app-header-right">
        {/* a phone has these in the bottom bar's "more" sheet and Settings */}
        {!firstVisit && !bottomBar && (
          <>
            <LearnToggle />
            <span className="hide-narrow hide-medium"><VersionBadge /></span>
            <ConnectionBadge onConnect={key === "connect"} />
            <SettingsButton active={key === "settings"} />
          </>
        )}
        {/* a phone: the round mark opens the menu, the account in it; a guest
            keeps "sign in" beside it */}
        {(!bottomBar || !signedInAs) && <AccountButton onSignedUp={signedUp} />}
        {bottomBar && <MenuButton />}
      </div>
    </div>
  );
  const body = (
    <Suspense fallback={<div data-testid="screen-loading" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, padding: "12px 0" }}>loading…</div>}>
      {/* only while the account it greets is signed in: after a sign-out it read
          "signed in as ." over the guest that came next */}
      {welcome && signedInAs && <SignedUpNote onDismiss={() => setWelcome(false)} />}
      <GuestSession invite={key === "invite"} />
      <Offline />
      <PlaneAway />
      <PageCoach page={key === "govern" ? ((head === "govern" || head === "control") && !runIdParam ? "agents" : head === "memory" ? "memory" : "")
        : key} journey={menu.journey} />
      <AuthReturn />
      {!firstVisit && <SectionTabs section={menu.sections.find((x) => x.key === navSection)}
        tabs={menu.sections.find((x) => x.key === navSection)?.tabs ?? []} active={navTab} phone={narrow} />}
      {key === "home" && <Home />}
      {key === "inbox" && <Inbox item={route.query.item} />}
      {/* a production agent's handoff: the card a push opens */}
      {key === "handoffs" && <Handoffs key={runIdParam ?? ""} id={runIdParam ? safeDecode(runIdParam) : undefined} />}
      {/* a refused call asked of its developer: the card a push opens */}
      {key === "ask" && runIdParam && <AllowAsk key={runIdParam} id={Number(runIdParam)} />}
      {key === "chaos" && <ChaosTests />}
      {/* keyed by its link: opened again from the menu it starts on all
          sessions, not on the one an Inbox link narrowed it to */}
      {key === "evidence" && <Evidence key={`${route.query.agent ?? ""}|${route.query.kind ?? ""}|${route.query.incident ?? ""}`}
        agent={route.query.agent} kind={route.query.kind} incident={route.query.incident} />}
      {key === "catch" && <Experiment runId={runIdParam} autostart={route.query.auto === "1"} />}
      {key === "explain" && (runIdParam
        ? <ReplayTab runId={runIdParam} cursor={route.query.cursor} seq={route.query.seq} node={route.query.node}
            from={route.query.from} />
        : <ReplaySearch query={route.query} />)}
      {key === "prevent" && <Regression rules={route.query.rules} />}
      {key === "govern" && (
        <>
          {head === "health" ? <ContextHealth journey={menu.journey} node={route.query.node} /> : head === "sentinel" ? <Sentinel />
            : head === "trees" ? null
            : head === "memory" ? <TeamMemory />
            : head === "swarms" ? <Swarms />
            : head === "factory" ? <Factory board={runIdParam} issue={route.segments[2]} />
            : head === "pair" ? <Pair token={runIdParam} withToken={route.query.with} node={route.query.node} />
            : runIdParam === "program" && route.segments[2]
              ? <ProgramLive key={route.segments[2]} program={safeDecode(route.segments[2])} />
            : runIdParam === "swarm" && route.segments[2] === "new"
              ? <RouteBuilder from={route.query.from} task={route.query.task} />
            : runIdParam === "swarm" && route.segments[2] === "compare" ? <SwarmCompare />
            : runIdParam === "swarm" && route.segments[2] === "settings" ? <SwarmSettings />
            : runIdParam === "swarm" && route.segments[2] === "build"
              ? <SwarmBuild key={route.segments[3] ?? ""} from={route.segments[3] ? safeDecode(route.segments[3]) : undefined} />
            : runIdParam === "swarm" && route.segments[2] === "live" && route.segments[3] && route.segments[4] === "edit"
              ? <SwarmEdit key={route.segments[3]} swarm={safeDecode(route.segments[3])} />
            : runIdParam === "swarm" && route.segments[2] === "live" && route.segments[3]
              ? <SwarmLive key={route.segments[3]} swarm={safeDecode(route.segments[3])} />
            : runIdParam === "swarm" && route.segments[2] && route.segments[3] === "report"
              ? <SwarmReport id={safeDecode(route.segments[2])} />
            : runIdParam === "swarm" && route.segments[2]
              ? <SwarmRunView key={route.segments[2]} id={safeDecode(route.segments[2])} gate={route.query.gate} />
            : runIdParam === "run" && route.segments[2]
              ? <RunControl runId={safeDecode(route.segments[2])} />
            : runIdParam === "tree" && route.segments[2]
              ? <TreeView treeRun={safeDecode(route.segments[2])}
                  run={route.segments[3] ? safeDecode(route.segments[3]) : undefined} />
              // beside Sessions (both kinds of agents), Agents is the production
              // side: the coding side is Sessions → Team. An agent asked for by
              // name opens whichever side it is on.
              : <ControlTab focusNode={runIdParam} build={route.query.build === "1"}
                  only={menu.journey === "both" && !menu.all && !runIdParam ? "production" : undefined} />}
        </>
      )}
      {key === "policy" && (menu.journey === "coding"
        ? <><CodingPolicy /><div id="policy-mcp" style={{ marginTop: 40 }}><McpMode /><McpServers empty /></div></>
        : <PolicyPage both={menu.journey === "both"} />)}
      {key === "skills" && <Skills />}
      {key === "skill-evals" && <SkillEvals evalId={runIdParam ? safeDecode(runIdParam) : undefined} />}
      {key === "sessions" && <Sessions machine={runIdParam ? safeDecode(runIdParam) : undefined}
        session={route.segments[2] ? safeDecode(route.segments[2]) : undefined} query={route.query} />}
      {key === "tools" && <Tools />}
      {key === "connect" && <Onboarding />}
      {key === "pricing" && <Pricing />}
      {key === "settings" && <Settings tab={route.query.tab} />}
      {key === "invite" && runIdParam && <Invite token={safeDecode(runIdParam)} />}
      {!KNOWN.includes(key) && (
        <div style={{ maxWidth: 640, margin: "0 auto", fontFamily: SANS, fontSize: 14, color: C.mut }}>
          No page at <span style={{ color: C.text }}>#/{route.segments.join("/")}</span>.{" "}
          <span style={{ color: C.steel, cursor: "pointer" }} onClick={() => navigate("home")}>Go home →</span>
        </div>
      )}
    </Suspense>
  );

  // the sign-in screen; signed out, the only one — at any width: a page of
  // panels each saying "you are signed out" under a banner saying it again
  // was what "sign up" on the landing page opened. Not over an invitation, nor
  // Pricing: the landing's "get Coding" opens it, and its card signs in first
  // and comes back to that plan's checkout
  // a reset e-mail's link: its own page, signed in or out
  if (key === "reset") return <Suspense fallback={null}><ResetPassword /></Suspense>;
  if (key === "signin" || (signedOut && key !== "invite" && key !== "pricing")) {
    return <SignIn next={key === "signin" ? route.query.next : undefined}
      signup={key === "signin" && route.query.mode === "signup"} onSignedUp={signedUp} />;
  }
  // one tree for both layouts: two would mount the page again, its filled form
  // empty, whenever the window's width passes the line (a phone turned)
  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "Inter, system-ui, sans-serif",
      ...(sidebar ? { display: "flex" } : {
        // installed on a home screen the page runs under the status bar (and the
        // bottom bar sits over the end of the page): pad by both
        paddingTop: "calc(28px + var(--axor-safe-top, env(safe-area-inset-top)))", paddingLeft: 20, paddingRight: 20,
        paddingBottom: bottomBar ? `calc(${BAR_HEIGHT + 28}px + env(safe-area-inset-bottom))` : 28 }) }}>
      {sidebar ? <Sidebar active={navSection} page={key} /> : header}
      {/* the page's landmark on a narrow screen too (QA-444) */}
      <main style={sidebar ? { flex: 1, minWidth: 0, paddingBottom: 28 } : undefined}>
        {sidebar && <TopBar
          section={SECTIONS.find((x) => x.key === navSection)?.label ?? PAGE_TITLE[key] ?? ""}
          view={tabLabel(navSection, navTab)}
          connectPage={key === "connect"} onSignedUp={signedUp} />}
        <div style={sidebar ? { padding: "0 24px" } : undefined}><PageGuard route={route.raw}>{body}</PageGuard></div>
      </main>
      {bottomBar && <PhoneNav section={navSection} tab={navTab} />}
      <Tour />
      <WorkspaceJourney />
      <RoleSync />
      <PolicySync />
      <ExamplesGone />
      <RemoteFeed open={key} />
    </div>
  );
}

/** The remote-session feed (remoteStore.ts), run once for the whole app: the
 * Inbox and the bottom bar know which laptop sessions wait, whatever tab is
 * open. Only for someone whose menu has Sessions (or on Sessions / Inbox). */
function RemoteFeed({ open }: { open: string }) {
  const menu = useMenu();
  // an ask's card too: a phone paired with the laptop answers it through the laptop
  const enabled = menu.has("sessions") || open === "sessions" || open === "inbox"
    || open === "ask";
  useRemoteFeed(enabled, open === "sessions");
  return null;
}

/** The bottom tab bar, with its badges: Inbox = everything waiting, Sessions =
 * sessions waiting for you or a permission, Incidents = new ones. The rest of
 * the menu — Governance's pages, a section not on the bar — is in "more". */
function PhoneNav({ section, tab }: { section: string; tab: string }) {
  const menu = useMenu();
  const needs = useNeedsYou(60_000);
  // what waits on you (red); else, quieter, what is there to look at
  const inbox = needs.total || needs.quiet;
  const sessions = needs.sessions.length;
  const incidents = useIncidentCount();
  const bar = BAR_FOR[menu.journey ?? "both"].filter((k) => menu.has(k));
  // a section on the bar is lit for any of its pages; Incidents for its own
  const first = menu.sections.find((x) => x.key === section)?.tabs[0]?.key ?? tab;
  const active = bar.includes(tab) ? tab : bar.includes(first) ? first : tab;
  // one way to each page: a section's pages are its own tabs, so the menu lists
  // only a section the bar has no place for ("show everything"), never a page
  const items = menu.sections.filter((x) => !x.tabs.some((t) => bar.includes(t.key)))
    .map((x) => ({ key: x.tabs[0].key, label: x.label, hint: x.hint, short: x.hint }));
  return (
    <MobileNav items={items} active={active} badges={{ inbox, sessions, policy: incidents }}
      quiet={needs.total ? [] : ["inbox"]}
      bar={bar} account={<MenuAccount />}
      scope={<>
        <div style={{ padding: "14px 0 0 12px", display: "flex" }}>
          <ConnectionBadge onConnect={tab === "connect"} full />
        </div>
      </>} />
  );
}

/** What the workspace is for is the workspace's, not this browser's: a
 * teammate who joins sees what the team chose; the first choice made in a
 * workspace that has none becomes it. */
/** The header said "example data" because the visitor opened an example. Once
 * the workspace's own agents report, the examples are gone from every list:
 * what is on screen is theirs, and the header says so. */
function ExamplesGone() {
  const apiToken = useApp((s) => s.apiToken);
  const mode = useApp((s) => s.connection.mode);
  const connect = useApp((s) => s.connect);
  const ws = useQuery({ queryKey: ["workspace", apiToken], queryFn: api.workspace,
                        enabled: mode === "demo", staleTime: 30_000, retry: false });
  useEffect(() => {
    if (mode === "demo" && ws.data?.work_started) connect("adapter", []);
  }, [mode, ws.data?.work_started, connect]);
  return null;
}

/** An owner changed this person's role: the access token still carries the old
 * one until it is refreshed. /v1/me says both (the token's, and the
 * membership as stored); when they differ, refresh, and every screen reads the
 * new authority — no signing out and in again. */
function RoleSync() {
  const email = useApp((s) => s.identityEmail);
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled: !!email,
                        refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false });
  const d = me.data;
  const stored = d?.memberships.find((m) => m.org_id === d.active_org)?.role;
  useEffect(() => {
    if (!d || !stored || stored === d.role) return;
    void renewSession().then((ok) => { if (ok) void qc.invalidateQueries(); });
  }, [d, stored, qc]);
  return null;
}

function WorkspaceJourney() {
  const qc = useQueryClient();
  const journey = useApp((s) => s.journey);
  const setJourney = useApp((s) => s.setJourney);
  const apiToken = useApp((s) => s.apiToken);
  const identityEmail = useApp((s) => s.identityEmail);
  const auth = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus, staleTime: 60_000 });
  // a workspace is a team's: signed in with an account on a plane with sign-in.
  // An open local plane is one person's, and this browser's choice is enough.
  const signedIn = auth.data?.auth_enabled === true && auth.data?.authenticated === true
    && !auth.data?.guest && !!identityEmail;
  const ws = useQuery({ queryKey: ["workspace", apiToken], queryFn: api.workspace, enabled: signedIn,
                        retry: false, staleTime: 60_000 });
  // the query is shared (Home and the tour read work_started from it), so the
  // answer can be there on an open plane too: only a signed-in team's counts
  const theirs = signedIn ? ws.data?.journey ?? null : null;
  useEffect(() => {
    // a browser that has not chosen takes the team's choice (a teammate who
    // just joined); one that has chosen keeps it
    if (theirs && !journey) setJourney(theirs);
    // only when the workspace's answer arrives or changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theirs]);
  useEffect(() => {
    if (signedIn && ws.isSuccess && !theirs && journey) {
      void api.setWorkspaceJourney(journey).then(() => qc.invalidateQueries({ queryKey: ["workspace"] }));
    }
  }, [signedIn, ws.isSuccess, theirs, journey, qc]);
  return null;
}

/** Context health: a coding team's is its setup (skills, CLAUDE.md) checked
 * in a sandbox; a production agent's is probe's drift on its live context.
 * A journey sees its own; no journey or both sees both. Opened from an agent
 * (`?node=`) it is that agent's check, whichever menu: the coding setup came
 * first, and an agent's "health check" read as leading to the coding agents. */
function ContextHealth({ journey, node }: { journey: Journey | null; node?: string }) {
  if (node) return <Health />;
  if (journey === "coding") return <SetupHealth />;
  if (journey === "production") return <Health />;
  return (
    <>
      <SetupHealth />
      <div style={{ maxWidth: 860, margin: "40px auto 28px", borderTop: `1px solid ${C.line}`, paddingTop: 8,
        fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em" }}>PRODUCTION AGENTS</div>
      <Health />
    </>
  );
}

const WIDE = "(min-width: 1000px)";

/** The title of a page outside the sections. */
const PAGE_TITLE: Record<string, string> = { connect: "Connect", pricing: "Pricing", settings: "Settings" };

/** The tab's name beside its section's in the top bar, when the section has more than one page. */
function tabLabel(section: string, tab: string): string {
  const x = SECTIONS.find((y) => y.key === section);
  if (!x || x.tabs.length < 2) return "";
  return x.tabs.find((t) => t.key === tab)?.label ?? "";
}

/** A phone: the bottom tab bar instead of the header's sections. */
function useNarrow(): boolean {
  const q = "(max-width: 767px)";
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setOn(mq.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return on;
}

/** Whether the window is wide enough for the sidebar. */
function useWide(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== "undefined" && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

/** A count beside a menu entry: amber waits on you, steel is only to look at. */
function Count({ n, quiet = false, testid, title }: { n: number; quiet?: boolean; testid: string; title: string }) {
  if (n <= 0) return null;
  return (
    <span data-testid={testid} aria-hidden="true" title={title} style={{ marginLeft: "auto", fontSize: 12,
      color: quiet ? C.steel : C.amber, background: quiet ? "var(--axor-info-bg)" : "var(--axor-warning-bg)",
      borderRadius: 9, padding: "0 7px", fontWeight: 700, lineHeight: "20px" }}>{n}</span>
  );
}

/** The navigation as a sidebar (224 px): the sections, Settings at the
 * bottom; a section's own pages are tabs over the page (SectionTabs). */
function Sidebar({ active, page }: { active: string; page: string }) {
  const menu = useMenu();
  const incidentCount = useIncidentCount();
  const needs = useNeedsYou(60_000);
  const needsYou = needs.total || needs.quiet;
  // signed in, the logo leads to the app's home tab, not the marketing Home
  const signedIn = useApp((s) => s.identityEmail !== "");
  const item = (on: boolean): React.CSSProperties => ({
    display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", cursor: "pointer",
    background: on ? "var(--axor-selection)" : "none", border: "none", borderRadius: 8,
    color: on ? C.text : C.mut, fontFamily: SANS, fontSize: 14, fontWeight: on ? 600 : 500,
    padding: "0 12px", minHeight: 40,
  });
  const shortcuts: [string, string, LucideIcon][] = menu.journey === "production"
    ? ([["evidence", "Incidents", AlertTriangle], ["explain", "Replay", History], ["prevent", "Safe to ship", ShieldCheck]] as
      [string, string, LucideIcon][]).filter(([k]) => menu.has(k)) : [];
  const onShortcut = shortcuts.some(([k]) => k === page);
  return (
    <aside data-testid="sidebar" style={{
      width: 224, flexShrink: 0, borderRight: `1px solid ${C.line}`, position: "sticky", top: 0,
      height: "100vh", display: "flex", flexDirection: "column", padding: "20px 12px 16px",
      overflowY: "auto", background: "var(--axor-sidebar)",
    }}>
      <button onClick={() => navigate(signedIn ? HOME_TAB : "home")} style={{
        background: "none", border: "none", cursor: "pointer", textAlign: "left", padding: "0 0 22px 8px",
        fontFamily: SANS, fontSize: 14, fontWeight: 700, color: C.text,
      }}>
        <Brand />
      </button>
      <WorkspaceSwitcher />
      <nav aria-label="sections" className="flex flex-col" style={{ gap: 2 }}>
        {menu.sections.map((x) => (<Fragment key={x.key}>
          {/* production's day-to-day pages, as the design kit draws its menu: by
              themselves under Fleet, not only Governance's tabs */}
          {x.key === "governance" && shortcuts.map(([k, label, Icon]) => (
            <button key={k} data-testid={`side-${k}`} onClick={() => navigate(k)}
              aria-current={page === k ? "page" : undefined} style={item(page === k)}>
              <Icon size={20} aria-hidden="true" style={{ flex: "none" }} />{label}
              {k === "evidence" && <Count n={incidentCount} testid="side-incidents-count" title="new, needing a look" />}
            </button>
          ))}
          <button title={x.hint} data-testid={`side-${x.key}`} onClick={() => navigate(x.tabs[0].key)}
            aria-current={active === x.key && !onShortcut ? "page" : undefined} style={item(active === x.key && !onShortcut)}>
            <x.Icon size={20} aria-hidden="true" style={{ flex: "none" }} />
            {x.label}
            {x.key === "inbox" && <Count n={needsYou} quiet={!needs.total} testid="inbox-count"
              title={needs.total ? "waiting on your decision" : "to look at"} />}
            {x.key === "governance" && !shortcuts.length && menu.has("evidence") && <Count n={incidentCount}
              testid="governance-count" title="new incidents" />}
          </button>
        </Fragment>))}
      </nav>
      <MenuScope switcher={false} />
      <div style={{ flex: 1 }} />
      <button onClick={() => navigate("settings")} aria-current={page === "settings" ? "page" : undefined}
        style={item(page === "settings")}>
        <SettingsIcon size={20} aria-hidden="true" style={{ flex: "none" }} /> Settings
      </button>
      <div style={{ padding: "12px 0 0 8px" }}>
        <VersionBadge />
      </div>
    </aside>
  );
}

/** A section's pages as tabs over the page: underlined, arrows move between
 * them; nothing when the section has one page. Incidents carries its count. */
// the tab moved to by keyboard, for a moment: kept through the page drawing the tabs again
let tabFocus = { key: "", at: 0 };

/** What the design kit says under a section's name, where the section has a
 *  head of its own (its pages are the tabs under it). */
const SECTION_SUB: Record<string, string> = {
  governance: "Control how agents work across your workspace.",
  fleet: "Your production agents, live.",
};

function SectionTabs({ section, tabs, active, phone = false }: {
  section?: NavSection; tabs: NavSection["tabs"]; active: string; phone?: boolean;
}) {
  const incidentCount = useIncidentCount();
  const focusRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el && tabFocus.key === key && Date.now() - tabFocus.at < 3000 && document.activeElement !== el) el.focus();
  };
  // the page open is in view in the row, not past its edge on a phone
  useEffect(() => {
    document.querySelector(`[data-testid="section-tab-${active}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  const sub = section ? SECTION_SUB[section.key] : undefined;
  // as drawn: the section's name and what it is over its pages
  const head = sub && section && (
    <div data-testid="section-head" style={{ maxWidth: 1200, margin: "0 auto 14px" }}>
      <div style={{ fontFamily: SANS, fontSize: 28, lineHeight: "34px", fontWeight: 650, color: C.text,
        letterSpacing: "-0.01em" }}>{section.label}</div>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 2 }}>{sub}</div>
    </div>
  );
  if (tabs.length < 2) return head || null;
  const move = (e: React.KeyboardEvent, i: number) => {
    const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1
      : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (j < 0 || j >= tabs.length) return;
    e.preventDefault();
    navigate(tabs[j].key);
    // the page it opens may draw the tabs anew: the tab takes the focus when it is drawn
    tabFocus = { key: tabs[j].key, at: Date.now() };
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="section-tab-${tabs[j].key}"]`)?.focus());
  };
  // a phone: the pages as one row of pills (a segmented control), as drawn
  const pills = phone && !!head;
  return (<>
    {head}
    <div role="tablist" aria-label="pages" data-testid="section-tabs" className="axor-scroll" style={pills ? {
      margin: "0 -12px 20px", padding: "0 12px 2px", display: "flex", gap: 8, overflowX: "auto" } : {
      maxWidth: 1200, margin: head ? "0 auto 24px" : "-8px auto 24px", display: "flex", gap: 22, overflowX: "auto",
      borderBottom: `1px solid ${C.line}` }}>
      {tabs.map((t, i) => {
        const on = t.key === active;
        // a page outside the tabs (a tree, a hit from search): the first is the way in by keyboard
        const reach = on || (i === 0 && !tabs.some((x) => x.key === active));
        return (
          <button key={t.key} ref={focusRef(t.key)} role="tab" aria-selected={on} tabIndex={reach ? 0 : -1} title={t.hint}
            data-testid={`section-tab-${t.key}`} onClick={() => navigate(t.key)} onKeyDown={(e) => move(e, i)}
            style={pills ? { display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap", cursor: "pointer",
              border: `1px solid ${on ? "var(--axor-primary)" : C.line}`, borderRadius: 999, padding: "7px 16px",
              minHeight: 38, fontFamily: SANS, fontSize: 14, fontWeight: on ? 600 : 500, flex: "none",
              background: on ? "var(--axor-primary)" : C.panel, color: on ? "var(--axor-on-primary)" : C.text } : {
              display: "flex", alignItems: "center", gap: 6, background: "none", border: "none",
              borderBottom: `2px solid ${on ? "var(--axor-primary)" : "transparent"}`, marginBottom: -1,
              padding: "10px 0", minHeight: 44, whiteSpace: "nowrap", cursor: "pointer", fontFamily: SANS,
              fontSize: 14, fontWeight: on ? 600 : 500, color: on ? C.text : C.mut }}>
            {t.label}
            {t.key === "evidence" && <Count n={incidentCount} testid="incidents-count" title="new, needing a look" />}
          </button>
        );
      })}
    </div>
  </>);
}

/** Governance → Policy beyond coding alone: the library, then each policy's own
 *  screen; All / Coding / Production narrows both. */
function PolicyPage({ both }: { both: boolean }) {
  const [filter, setFilter] = useState<PolicyFilter>("all");
  const on = (g: "coding" | "production") => filter === "all" || filter === g;
  return (<>
    <PolicyList show={both ? ["coding", "mcp", "production"] : ["mcp", "production"]} filter={filter} setFilter={setFilter} />
    {both && on("coding") && <><div id="policy-coding"><CodingPolicy /></div><div style={{ height: 40 }} /></>}
    {on("production") && <>
      <div id="policy-mcp"><McpMode /><McpServers /><ToolAddresses /></div>
      <div id="policy-production"><PolicyNotice /><ConfigBuilder /></div>
    </>}
  </>);
}

/** The bar over the page beside the sidebar: where you are, and the
 * session's controls — the header's job, without its navigation. */
function TopBar({ section, view, connectPage, onSignedUp }: {
  section: string; view: string; connectPage: boolean; onSignedUp: () => void;
}) {
  return (
    <div data-testid="topbar" className="flex items-center" style={{
      gap: 12, padding: "0 24px", minHeight: 56, borderBottom: `1px solid ${C.line}`, marginBottom: 24,
      position: "sticky", top: 0, background: C.bg, zIndex: 20,
    }}>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, fontWeight: 700, minWidth: 0 }}>
        {section}
        {view && <span style={{ color: C.dim, fontWeight: 400 }}>{"  ·  "}{view}</span>}
      </div>
      <div style={{ flex: 1 }} />
      <GlobalSearch />
      <LearnToggle />
      <ConnectionBadge onConnect={connectPage} />
      <AccountButton onSignedUp={onSignedUp} />
    </div>
  );
}

/** Said once a sign-up from the header made the workspace: it ended on the
 * marketing Home with nothing said (QA-036). */
function SignedUpNote({ onDismiss }: { onDismiss: () => void }) {
  const email = useApp((s) => s.identityEmail);
  return (
    // in the page's flow, above it: fixed at the top it covered the header's
    // "connect" (QA-070)
    <div role="status" data-testid="signup-done" style={{
      maxWidth: 1040, margin: "0 auto 12px", borderRadius: 12,
      background: C.panel, border: `1px solid ${C.green}`, padding: "8px 14px",
      fontFamily: SANS, fontSize: 13, color: C.green,
      display: "flex", gap: 12, alignItems: "center",
    }}>
      your workspace is ready — signed in as {email}. Next: connect your first agent.
      <button onClick={onDismiss} style={btn({ color: C.mut, fontSize: 12, padding: "2px 8px" })}>
        dismiss
      </button>
    </div>
  );
}

function SettingsButton({ active }: { active: boolean }) {
  return (
    <button
      onClick={() => navigate("settings")}
      aria-label="settings"
      title="settings"
      style={{
        display: "flex", alignItems: "center", background: "none", cursor: "pointer",
        border: `1px solid ${active ? C.steel : C.line}`, borderRadius: 20, padding: "5px 8px",
        color: active ? C.steel : C.mut,
      }}
    >
      <SettingsIcon size={13} />
    </button>
  );
}

function LearnToggle() {
  const learn = useApp((s) => s.learnMode);
  const setLearn = useApp((s) => s.setLearnMode);
  return (
    <Tooltip
      content={
        learn
          ? "Learn mode is on — coach notes explain each surface. Click to turn off."
          : "Turn on Learn mode: concise coach notes appear on each screen to explain what it does."
      }
      side="bottom"
    >
      <button
        onClick={() => setLearn(!learn)}
        aria-pressed={learn}
        aria-label="toggle learn mode"
        data-tour="learn"
        style={{
          display: "flex", alignItems: "center", gap: 5,
          background: learn ? "color-mix(in srgb, var(--axor-info) 12%, transparent)" : "none",
          border: `1px solid ${learn ? C.steel : C.line}`, borderRadius: 20,
          padding: "4px 10px", cursor: "pointer",
          color: learn ? C.steel : C.mut, fontFamily: SANS, fontSize: 12,
        }}
      >
        <GraduationCap size={12} /> <span className="hide-narrow">learn</span>
      </button>
    </Tooltip>
  );
}

// The deployed version, where an operator can see it without going looking.
// Quiet by design: it renders nothing until the backend answers, and nothing at
// all if the call fails — a header that shouts "unknown" on every blip would be
// noise about the one thing that is almost never wrong. The kernel is the one
// shown, because that is the version deciding what this deployment DOES; the
// rest of the stack is in the tooltip.
// QA-463: learn mode explained only some pages of the coding journey. These
// are the main ones; each says what the page is for, in a sentence or two.
const PAGE_NOTES: Record<string, { title: string; text: string; coding?: boolean }> = {
  agents: { coding: true, title: "Agents — every coding session of the team",
    text: "Each row is a Claude Code or Codex session that reported in: whose it is, which repository, "
      + "what it ran and what it was refused. Open one to see its steps, or stop it from here." },
  policy: { coding: true, title: "Policy — what every coding agent is refused",
    text: "One set of rules for every developer's Claude Code and Codex. A repository may refuse more; "
      + "it cannot allow what is refused here." },
  evidence: { title: "Incidents — what needs a look",
    text: "An agent made something up, a dangerous call went through, or a rule refused a call. "
      + "Mark each one — looked at, kept as a test, made a rule of, or not a problem — and the list stays short." },
  memory: { title: "Memory — what the agents learned in each repository",
    text: "Notes the agents wrote down, given to the next session in that repository. Remove one that is wrong; "
      + "a version that made sessions worse shows up under Incidents." },
  skills: { title: "Skills — what the agents may load",
    text: "The skills found on the team's machines, and which are on. Turn one off and the agents stop loading it." },
  connect: { coding: true, title: "Connect — one command on each machine",
    text: "axor-wrap connects this machine's Claude Code and Codex to the workspace. "
      + "Once a session reports in, it is under Sessions." },
};

function PageCoach({ page, journey }: { page: string; journey: string | null }) {
  const note = PAGE_NOTES[page];
  if (!note || (note.coding && journey !== "coding")) return null;
  return (
    <div style={{ maxWidth: 1040, margin: "0 auto" }}>
      <Coach id={`page-${page}`} title={note.title}>{note.text}</Coach>
    </div>
  );
}

// QA-465: offline, a save waits for the connection with its button on "…" —
// said, not left to look stuck
function Offline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);
  if (online) return null;
  return (
    <div data-testid="offline" role="status" style={{
      maxWidth: 1040, margin: "0 auto 12px", fontFamily: SANS, fontSize: 13, color: C.amber,
      border: `1px solid ${C.amber}`, borderRadius: 12, padding: "8px 12px" }}>
      you are offline — nothing is sent until the connection is back
    </div>
  );
}

/** The plane does not answer: once, for the whole page (planeAway.ts). */
function PlaneAway() {
  const { away, since } = usePlaneAway();
  const [long, setLong] = useState(false);
  useEffect(() => {
    setLong(false);
    if (!away) return;
    const t = window.setTimeout(() => setLong(true), Math.max(0, since + PLANE_AWAY_MS - Date.now()));
    return () => window.clearTimeout(t);
  }, [away, since]);
  if (!away || !navigator.onLine) return null;      // offline is said above
  return (
    <div data-testid="plane-away" role="status" style={{
      maxWidth: 1040, margin: "0 auto 12px", fontFamily: SANS, fontSize: 13, color: C.text,
      border: `1px solid ${C.line}`, background: C.panel, borderRadius: 12, padding: "8px 12px" }}>
      {long ? "Axor has not answered for a while — still trying. "
        : away === "updating" ? "Axor is updating, back in about a minute. " : "No connection to Axor — reconnecting. "}
      <span style={{ color: C.dim }}>Your agents keep working; this page catches up by itself.</span>
    </div>
  );
}

function VersionBadge() {
  const [versions, setVersions] = useState<Record<string, string | null> | null>(null);
  // asked again once this tab signs in: before, the plane answered nothing
  // and the badge stayed away until a reload (QA-462)
  const signedIn = useApp((s) => Boolean(s.apiToken));
  useEffect(() => {
    let alive = true;
    api
      .version()
      .then((v) => {
        if (alive) setVersions(v.versions);
      })
      .catch(() => {
        /* not signed in yet, or a backend older than this route: say nothing */
      });
    return () => {
      alive = false;
    };
  }, [signedIn]);
  const kernel = versions?.["axor-core"];
  if (!kernel) return null;
  const detail = Object.entries(versions ?? {})
    .filter(([, v]) => v)
    .map(([name, v]) => `${name} ${v}`)
    .join("\n");
  return (
    <span
      title={detail}
      style={{ fontFamily: SANS, fontSize: 12, color: C.dim, border: `1px solid ${C.line}`, borderRadius: 20, padding: "4px 10px" }}
    >
      kernel {kernel}
    </span>
  );
}

// `full`: the label on a phone too (the "more" sheet, where a bare dot said nothing)
function ConnectionBadge({ onConnect, full = false }: { onConnect: boolean; full?: boolean }) {
  const { mode } = useApp((s) => s.connection);
  // One word for what is on screen, decided once the plane has answered: it
  // flipped between "demo-mode · mock tools", "example data" and "connected ·
  // your agents" as the example's links switched the connection (QA-091). The
  // demo connection is the example agent; an adapter connection holding only
  // the example shows example data too.
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, enabled: mode === "demo" || mode === "adapter" });
  const ids = (nodes.data ?? []).map((n) => n.node_id);
  // "connected" is said once one of the workspace's own agents has reported:
  // a key minted, or an agent named, is not an agent on the plane (QA-485)
  const reporting = (nodes.data ?? []).some((n) => !n.example && n.reported);
  const waiting = mode === "adapter" && nodes.isSuccess && !reporting;
  const label = mode === "demo" || (mode === "adapter" && (codingExampleOnly(ids) || fleetExampleOnly(ids)))
    ? "example data" : waiting ? "no agent reporting yet" : MODE_LABEL[mode];
  const known = mode !== "adapter" || nodes.isSuccess || nodes.isError;
  // On the connect page itself a "connect" button leads where you already are.
  if (mode === "none" && onConnect) return null;
  if (mode === "none") {
    // the first step, so it is a button that says what it does — not a grey
    // status pill that happens to be clickable
    return (
      <button
        onClick={() => navigate("connect")}
        style={{
          display: "flex", alignItems: "center", gap: 6, background: C.steel, cursor: "pointer",
          border: `1px solid ${C.steel}`, borderRadius: 20, padding: "4px 12px",
          color: C.bg, fontFamily: SANS, fontSize: 12, fontWeight: 700, whiteSpace: "nowrap",
        }}
      >
        <Plug size={11} /> connect
      </button>
    );
  }
  const color = mode === "adapter" && !waiting ? C.green : C.steel;
  return (
    <button
      onClick={() => navigate("connect")}
      title={`connection: ${label}`}
      aria-label={`connection: ${label}`}
      style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: `1px solid ${C.line}`, borderRadius: 20, padding: "6px 10px", cursor: "pointer" }}
    >
      <Circle size={7} style={{ fill: color, color: color }} />
      {/* on a phone the dot alone: the full mode is one tap away, on Connect */}
      <span className={full ? undefined : "hide-narrow"} style={{ fontFamily: SANS, fontSize: 12, color: C.mut, whiteSpace: "nowrap" }}>{known ? label : ""}</span>
    </button>
  );
}

/** Sign in from anywhere, in one click — not a wall in front of the product
 * and not a form buried in Settings. Anyone can look around first; the moment
 * they want their own data, the button is in the corner of every screen. */
/** The menu sheet's account: who is signed in, the workspace, sign out. */
function MenuAccount() {
  const email = useApp((s) => s.identityEmail);
  if (!email) return null;
  return (
    <div data-testid="menu-account" style={{ padding: "12px 18px", borderBottom: "1px solid var(--axor-divider)" }}>
      <IdentityLogin compact />
    </div>
  );
}

/** The phone's menu, as the design kit draws it: a round mark in the header —
 *  the account's initial, or a person for nobody signed in. */
function MenuButton() {
  const email = useApp((s) => s.identityEmail);
  return (
    <button data-testid="menu-button" onClick={openMenu} aria-label="account" title={email || "account"} style={{
      width: 34, height: 34, borderRadius: "50%", border: `1px solid ${C.line}`, cursor: "pointer",
      background: "var(--axor-surface-subtle)", color: C.text, fontFamily: SANS, fontSize: 14, fontWeight: 600,
      display: "flex", alignItems: "center", justifyContent: "center", padding: 0, flex: "none" }}>
      {email ? email.charAt(0).toUpperCase() : <UserRound size={18} aria-hidden="true" />}
    </button>
  );
}

/** Signed in: the avatar, the account's initial in a circle, as the design kit
 *  draws it; it opens the account. */
function AccountButton({ onSignedUp }: { onSignedUp: () => void }) {
  const email = useApp((s) => s.identityEmail);
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const guestExpiresAt = useApp((s) => s.guestExpiresAt);
  // re-render the countdown
  const [, tick] = useState(0);
  useEffect(() => {
    if (!guest) return;
    const t = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(t);
  }, [guest]);
  // a guest is not told about a clock from the first second: only when the
  // half hour is nearly up is it worth saying, and then with what to do
  const late = guest && new Date(guestExpiresAt).getTime() - Date.now() < 10 * 60_000;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // A local `docker compose up` runs with auth OFF: every request already
  // works, and a "sign in" there is a button that changes nothing. Asked once;
  // a failed probe keeps the button, since offering a login is the safe side.
  const [authOn, setAuthOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .authStatus()
      .then((st) => alive && setAuthOn(st.auth_enabled))
      .catch(() => alive && setAuthOn(true));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // a URL typed, pasted, or back/forward is leaving the page too (QA-021)
    const away = () => setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    window.addEventListener("hashchange", away);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("hashchange", away);
    };
  }, [open]);
  if (authOn !== true && !email) return null;
  return (
    <div ref={ref} style={{ position: "relative", minWidth: 0 }}>
      <button
        onClick={() => {
          if (!open && guest) track("signup_prompt_shown", "header");
          // signing in is its own screen, not a form under the header
          if (!email) { goSignIn(undefined, late); return; }
          setOpen((v) => !v);
        }}
        aria-expanded={open}
        aria-label={email ? `account ${email}` : undefined} title={email || undefined}
        data-testid="account-button"
        style={email ? {
          width: 34, height: 34, borderRadius: "50%", border: `1px solid ${C.line}`, cursor: "pointer",
          background: "var(--axor-surface-subtle)", color: C.text, fontFamily: SANS, fontSize: 14, fontWeight: 600,
          display: "flex", alignItems: "center", justifyContent: "center", padding: 0, flex: "none",
        } : {
          background: "none", cursor: "pointer", borderRadius: 20, padding: "4px 12px",
          fontFamily: SANS, fontSize: 12,
          border: `1px solid ${email ? C.line : late ? C.amber : C.steel}`,
          color: email ? C.mut : late ? C.amber : C.steel,
          maxWidth: `min(${guest ? 260 : 180}px, 100%)`, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}
      >
        {email ? email.charAt(0).toUpperCase() : (late
          ? <><span className="hide-narrow">save your work · </span>guest, {guestTimeLeft(guestExpiresAt)}</>
          : "sign in")}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={email ? "account" : "sign in"}
          style={{
            position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 50, width: 300,
            maxWidth: "calc(100vw - 40px)",
            // never past the bottom of the screen, whatever the form grows to
            maxHeight: "calc(100vh - 80px)", overflowY: "auto",
            background: C.bg, border: `1px solid ${C.line}`, borderRadius: 12, padding: 14,
            boxShadow: "0 8px 24px var(--axor-shadow)",
          }}
        >
          {guest && (
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6, marginBottom: 10 }}>
              You are working as a guest: nothing is kept after the session ends. Sign up free —
              your runs, agents and incidents move into the new workspace.
            </div>
          )}
          {/* The panel opens on what its button says: "sign in" → log in,
              "save your work" → create a workspace. Keyed on `guest` it
              depended on whether the guest session had arrived yet, so a fresh
              browser got one or the other by timing (QA-022). */}
          <IdentityLogin initialMode={late ? "signup" : "login"} onDone={() => setOpen(false)} compact
            onSignedUp={onSignedUp} />
        </div>
      )}
    </div>
  );
}
