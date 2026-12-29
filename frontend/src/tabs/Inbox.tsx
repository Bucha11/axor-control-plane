// Inbox — everything that waits for the person, on one screen (the phone's
// first screen, docs/mobile-app-v0.2.md §8.1). Two sources:
//   - GET /v1/inbox (docs/remote-sessions-protocol-v0.1.md, "Inbox"): held agent
//     messages, pair requests, incidents that need a look (one card per group of
//     a session's same calls), keys nobody vouched for — and, not counted, one
//     quiet line per session and day for what observe mode would have refused;
//   - the app's own remote-session state (remoteStore.ts): laptop sessions that
//     wait for an answer or a permission. The plane cannot see those (E2E).
// Polled every 15 s while the page is visible, and again on focus. A plane
// without the route (404) still shows the laptop sessions.
//
// UI strings are Russian, as in Sessions: this feature's audience reads Russian.
import { SwarmInbox } from "./Swarm";
import { useApp } from "../store";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, CheckCircle2, ChevronRight, GitFork, Loader2, ShieldAlert, ShieldOff, SquareTerminal, Unplug, X, type LucideIcon } from "lucide-react";
import { api } from "../api";
import type { Inbox as InboxData, InboxAsk, InboxHandoff, InboxTree, InboxHeldMessage, InboxHooksOff, InboxToolLow, InboxObserved, InboxPairRequest, InboxService, InboxSuggestion, IncidentItem } from "../api";
import { PushPrompt } from "../components/PushSettings";
import { TreeWait } from "../components/TreeBuilder";
import { markOpened, useFinishedSessions, usePrompt, useRemote, type WaitingSession } from "../remoteStore";
import { needWords, useInbox, useNeedsYou } from "../needsYou";
import { navigate } from "../router";
import { errorWords, refusalWords } from "../refusal";
import { C, EASE_OUT, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { incidentTitle } from "./Evidence";
import { platformWord } from "../deviceLabel";
import { useNodeNames } from "../useNodeName";
import { AGENT_LABEL, ProfileChip, StatusBadge, sessionTitle } from "./Sessions";
import { Dot, Pill, SectionHead } from "../components/Look";
import { NeighbourCard } from "../components/Computers";
import Busy from "../components/Busy";
import { levelWords } from "../toolWords";

export { INBOX_POLL_MS, useInbox } from "../needsYou";

/** the cards of one kind, one under another */
const group: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 12, marginBottom: 12 };
const card: React.CSSProperties = {
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16, padding: "14px 16px",
};

/** What the last answer did, said at the top of the Inbox it came back to
 *  (the ask's page sets it before it returns here). */
const SAID_KEY = "axor-inbox-said";
export function sayInInbox(words: string): void {
  try { sessionStorage.setItem(SAID_KEY, words); } catch { /* private mode: nothing said */ }
}
function useSaid(): [string, (w: string) => void] {
  const [said, setSaid] = useState(() => {
    try { const w = sessionStorage.getItem(SAID_KEY) ?? ""; sessionStorage.removeItem(SAID_KEY); return w; }
    catch { return ""; }
  });
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(""), 8000);
    return () => clearTimeout(t);
  }, [said]);
  return [said, setSaid];
}

function when(ts: string | null | undefined): string {
  if (!ts) return "";
  const t = new Date(ts).getTime();
  if (Number.isNaN(t)) return "";
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

/** The card a push opened (`?item=held:<id>` / `pair:<id>`): marked, and
 *  brought into view once it is there. */
function useFocus(on: boolean): React.RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (on) ref.current?.scrollIntoView({ block: "center" }); }, [on]);
  return ref;
}
const focusRing: React.CSSProperties = { borderColor: C.steel, boxShadow: `0 0 0 1px ${C.steel}` };

export default function Inbox({ item }: { item?: string } = {}) {
  const qc = useQueryClient();
  const inbox = useInbox();
  const needs = useNeedsYou();
  const waiting = needs.sessions;
  const finished = useFinishedSessions();
  const d: InboxData | undefined = inbox.data;

  // on focus too: the phone came back from the lock screen or another app
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible") void qc.invalidateQueries({ queryKey: ["inbox"] }); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [qc]);

  const asks = d?.asks ?? [];
  const held = d?.held_messages ?? [];
  const pairs = d?.pair_requests ?? [];
  // a coding menu: only what puts the work in doubt — a plain refusal held,
  // and the agent stopped on one asks above; the rest is on Incidents (More)
  const coding = useApp((st) => st.journey) === "coding";
  const all = d?.incidents ?? { new: 0, items: [] };
  const incidents = coding && all.caught ? all.caught : all;
  const keys = d?.operator_keys ?? [];
  const observed = d?.observed ?? [];
  const suggested = d?.suggestions ?? [];
  const handoffs = d?.handoffs ?? [];
  const trees = d?.trees ?? [];
  const service = d?.service ?? [];
  const hooksOff = d?.hooks_off ?? [];
  const neighbours = d?.neighbours ?? [];
  const toolsLow = d?.tools_low ?? [];
  // a push's request already answered (here or elsewhere): said, not a blank
  const itemGone = !!item && inbox.isSuccess
    && ![...held.map((m) => `held:${m.id}`), ...pairs.map((r) => `pair:${r.id}`)].includes(item);
  const [said, setSaid] = useSaid();
  const loading = inbox.isPending && !waiting.length;

  const waitsHere = waiting.length + trees.length + asks.length + handoffs.length + held.length + pairs.length + keys.length + neighbours.length;
  const looks = finished.length + suggested.length + incidents.items.length + observed.length + service.length + hooksOff.length + toolsLow.length;
  // what waits, by kind: a pill narrows the list to one
  const [kind, setKind] = useState<Kind>("all");
  const counts: Record<Kind, number> = {
    all: waitsHere, requests: waiting.length + trees.length + asks.length + pairs.length + keys.length + neighbours.length,
    handoffs: handoffs.length, messages: held.length,
  };
  const show = (k: Kind) => kind === "all" || kind === k;

  return (
    <div data-testid="inbox" className="inbox-page" style={{ margin: "0 auto" }}>
      <div className="flex items-center justify-between" style={{ gap: 8 }}>
        <h1 style={{ fontSize: 28, lineHeight: "34px", fontWeight: 650, letterSpacing: "-0.01em", margin: 0 }}>Inbox</h1>
        {inbox.isFetching && <Loader2 size={14} className="animate-spin" style={{ color: C.dim }} />}
      </div>
      {/* nothing waiting is said once, below, with the day's summary */}
      {needs.total > 0 ? (
        <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 4, lineHeight: 1.5 }}>
          Actions, requests and handoffs that need your input · <span data-testid="needs-you-count">{needWords(needs.total)}</span>
        </div>
      ) : !loading && waitsHere === 0 && !(inbox.isError && !inbox.missing) && (
        <div data-testid="inbox-empty" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 4 }}>
          Nothing waits for you
        </div>
      )}
      {said && (
        <div role="status" data-testid="inbox-said" className="flex items-center gap-2" style={{
          fontFamily: SANS, fontSize: 14, color: C.text, background: "color-mix(in srgb, var(--axor-success) 10%, transparent)",
          border: "1px solid color-mix(in srgb, var(--axor-success) 30%, transparent)", borderRadius: 12, padding: "10px 14px", marginTop: 14 }}>
          <span style={{ color: C.green }}>✓</span><span style={{ flex: 1, overflowWrap: "anywhere" }}>{said}</span>
        </div>
      )}
      {/* "Включить уведомления", where push can work and is not on yet */}
      <PushPrompt />
      {itemGone && (
        <div data-testid="inbox-item-gone" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 14 }}>
          that request is not waiting any more — it was answered or it expired
        </div>
      )}

      {inbox.isError && !inbox.missing && (
        <div role="alert" className="flex items-center gap-2 flex-wrap" data-testid="inbox-error"
          style={{ fontFamily: SANS, fontSize: 14, color: C.text, border: `1px solid ${C.red}`, borderRadius: 12,
            padding: "10px 12px", marginTop: 14 }}>
          <span style={{ flex: 1 }}>could not load: {errorWords((inbox.error as Error).message)}</span>
          <button onClick={() => void inbox.refetch()} style={btn()}>retry</button>
        </div>
      )}
      {loading && (
        <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 18 }}>
          <Loader2 size={14} className="animate-spin" /> loading…
        </div>
      )}

      <div className="inbox-grid">
      <div style={{ minWidth: 0 }}>
      {waitsHere > 0 && <SectionHead testId="inbox-waiting">Waiting for you</SectionHead>}
      {waitsHere > 0 && <KindPills counts={counts} kind={kind} set={setKind} />}

      {show("requests") && waiting.length > 0 && (
        <>
          <div style={group} data-testid="inbox-sessions">
            {waiting.map((w) => <WaitingRow key={`${w.machineId}/${w.session.id}`} w={w} />)}
          </div>
        </>
      )}

      {show("requests") && trees.length > 0 && (
        <>
          <div style={group} data-testid="inbox-trees">
            {trees.map((t) => <TreeRow key={`${t.job_id}/${t.wait}`} t={t} />)}
          </div>
        </>
      )}

      <SwarmInbox />

      {show("requests") && asks.length > 0 && (
        <>
          <div style={group} data-testid="inbox-asks">
            {asks.map((a) => <AskRow key={a.id} a={a} onSaid={setSaid} />)}
          </div>
        </>
      )}

      {show("handoffs") && handoffs.length > 0 && (
        <>
          <div style={group} data-testid="inbox-handoffs">
            {handoffs.map((x) => <HandoffRow key={x.id} x={x} />)}
          </div>
        </>
      )}

      {show("messages") && held.length > 0 && (
        <>
          <div style={group} data-testid="inbox-held">
            {held.map((m) => <HeldRow key={m.id} m={m} focused={item === `held:${m.id}`} />)}
          </div>
        </>
      )}

      {show("requests") && pairs.length > 0 && (
        <>
          <div style={group} data-testid="inbox-pairs">
            {pairs.map((r) => <PairRow key={r.id} r={r} focused={item === `pair:${r.id}`} />)}
          </div>
        </>
      )}

      {show("requests") && neighbours.length > 0 && (
        <div style={group} data-testid="inbox-neighbours">
          {neighbours.map((a) => <NeighbourCard key={a.id} a={a} style={card} />)}
        </div>
      )}

      {show("requests") && keys.length > 0 && (
        <>
          <div style={{ ...card, marginBottom: 12 }} data-testid="inbox-keys">
            {keys.map((k) => (
              <div key={k.operator_id} style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 4,
                overflowWrap: "anywhere" }}>
                {platformWord(k.label) || k.operator_id}
                <span style={{ color: C.dim }}>{k.email ? ` · ${k.email}` : ""} · {when(k.created_ts)}</span>
              </div>
            ))}
            <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.5, margin: "6px 0 10px" }}>
              machines connected before these keys were made take no commands signed with them until someone in the team vouches for them
            </div>
            <button data-testid="inbox-keys-open" onClick={openOperatorKeys} style={btn()}>
              vouch in Settings <ChevronRight size={14} />
            </button>
          </div>
        </>
      )}

      {!loading && waitsHere === 0 && !(inbox.isError && !inbox.missing) && (
        <Today />
      )}
      </div>

      {/* beside the list on a wide screen, under it on a phone */}
      <div style={{ minWidth: 0 }}>
      {looks > 0 && (
        <SectionHead testId="inbox-to-look" right="nobody is waiting" style={{ marginTop: 22 }}>To look at</SectionHead>
      )}

      {hooksOff.length > 0 && (
        <div style={group} data-testid="inbox-hooks-off">
          {hooksOff.map((x) => <HooksOffRow key={`${x.machine_id}/${x.path}`} x={x} />)}
        </div>
      )}

      {toolsLow.length > 0 && (
        <div style={group} data-testid="inbox-tools-low">
          {toolsLow.map((x) => <ToolLowRow key={`${x.machine_id}/${x.tool}`} x={x} />)}
        </div>
      )}

      {service.length > 0 && (
        <div style={group} data-testid="inbox-service">
          {service.map((x) => <ServiceRow key={`${x.kind}/${x.id}`} x={x} />)}
        </div>
      )}

      {finished.length > 0 && (
        <>
          <div style={group} data-testid="inbox-finished">
            {finished.map((w) => <FinishedRow key={`${w.machineId}/${w.session.id}`} w={w} />)}
          </div>
        </>
      )}

      {suggested.length > 0 && (
        <>
          <div style={group} data-testid="inbox-suggestions">
            {suggested.map((x) => <SuggestionRow key={x.id} x={x} />)}
          </div>
        </>
      )}

      {(incidents.new > 0 || incidents.items.length > 0) && (
        <>
          <div style={group} data-testid="inbox-incidents">
            {incidents.items.slice(0, 5).map((i) => <IncidentRow key={i.id} i={i} />)}
            {incidents.new > incidents.items.length && (
              <button onClick={() => navigate("evidence")}
                style={{ ...btn(), alignSelf: "flex-start" }}>
                all {incidents.new} in Incidents →
              </button>
            )}
          </div>
        </>
      )}

      {/* what observe mode would have refused: a record, one quiet line for
          all of it, not counted — the operator chose to only record (a line per
          session and day read "1 call would have been refused in repo" ×30) */}
      {observed.length > 0 && (
        <div style={{ marginTop: 14 }} data-testid="inbox-observed">
          <ObservedLine all={observed} />
        </div>
      )}
      </div>
      </div>
    </div>
  );
}

type Kind = "all" | "requests" | "handoffs" | "messages";
const KINDS: [Kind, string][] = [["all", "All"], ["requests", "Requests"], ["handoffs", "Handoffs"], ["messages", "Messages"]];

/** All / Requests / Handoffs / Messages, each with how many wait; a kind with none is not offered. */
function KindPills({ counts, kind, set }: { counts: Record<Kind, number>; kind: Kind; set: (k: Kind) => void }) {
  const offered = KINDS.filter(([k]) => k === "all" || counts[k] > 0);
  if (offered.length < 3) return null;   // one kind: nothing to narrow
  return (
    <div role="group" aria-label="what waits" data-testid="inbox-kinds" className="flex gap-2 flex-wrap" style={{ marginBottom: 12 }}>
      {offered.map(([k, label]) => (
        <button key={k} data-testid={`inbox-kind-${k}`} aria-pressed={kind === k} onClick={() => set(k)} style={{
          fontFamily: SANS, fontSize: 14, fontWeight: 600, borderRadius: 999, padding: "5px 12px", cursor: "pointer",
          border: `1px solid ${kind === k ? "var(--axor-primary)" : C.line}`,
          background: kind === k ? "var(--axor-primary)" : "transparent",
          color: kind === k ? "var(--axor-on-primary)" : C.mut,
        }}>
          {label} <span style={{ fontWeight: 500, opacity: 0.8 }}>{counts[k]}</span>
        </button>
      ))}
    </div>
  );
}

/** Nothing waits: the day instead — what works now on your machines, and the
 *  last 24 hours of the team's agents. */
function Today() {
  const hosts = useRemote((s) => s.hosts);
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, staleTime: 30_000, retry: false });
  // coding sessions on your machines: not a production menu's
  const coding = useApp((s) => s.journey) !== "production";
  const working = (coding ? hosts ?? [] : []).flatMap((h) => h.sessions
    .filter((s) => s.status === "working")
    .map((s) => ({ h, s })));
  const t = fleet.data?.totals;
  const loading = fleet.isLoading;
  if (!working.length && !t?.runs && !loading) return null;
  const stat = (n: number, words: string) => (
    <div style={{ ...card, padding: "12px 14px", flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 22, fontWeight: 700 }}>{n}</div>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 2 }}>{words}</div>
    </div>
  );
  return (
    <div data-testid="inbox-today">
      {working.length > 0 && (
        <>
          <SectionHead>Working now</SectionHead>
          <div style={{ ...card, padding: 0, overflow: "hidden" }}>
            {working.slice(0, 5).map(({ h, s }, i) => (
              <button key={`${h.machine_id}/${s.id}`}
                onClick={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`, { from: "inbox" })}
                className="flex items-center gap-3" style={{ width: "100%", background: "none", border: "none",
                  cursor: "pointer", textAlign: "left", padding: "11px 16px", color: C.text,
                  borderTop: i ? "1px solid var(--axor-divider)" : "none" }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: C.green, flexShrink: 0,
                  boxShadow: "0 0 0 4px color-mix(in srgb, var(--axor-success) 15%, transparent)" }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 14, fontWeight: 500, overflowWrap: "anywhere" }}>{s.topic || sessionTitle(s)}</span>
                  <span style={{ display: "block", fontSize: 13, color: C.dim, marginTop: 2 }}>
                    {AGENT_LABEL[s.agent] ?? s.agent} · {h.host}
                    {s.started && Date.now() - Date.parse(s.started) > 60_000
                      ? ` · ${runningFor(Date.now() - Date.parse(s.started))}` : ""}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {loading && (
        <>
          <SectionHead>Last 24 hours</SectionHead>
          <div data-testid="inbox-today-loading" className="flex items-center" style={{ ...card, padding: "12px 14px",
            gap: 8, fontFamily: SANS, fontSize: 13, color: C.mut }}>
            <Busy on /> counting the last 24 hours…
          </div>
        </>
      )}
      {t && t.runs > 0 && (
        <>
          <SectionHead>Last 24 hours</SectionHead>
          <div className="flex" style={{ gap: 10 }}>
            {/* the calls too, as Agents' "last 24h" line said them */}
            {stat(t.runs, `${t.runs === 1 ? "run" : "runs"} · ${t.calls} call${t.calls === 1 ? "" : "s"}`)}
            {stat(t.denied, "stopped by Axor")}
            {/* only when caught: most answers are not checked, and a 0 read as "all true" */}
            {t.lies > 0 && stat(t.lies, t.lies === 1 ? "made-up claim" : "made-up claims")}
            {!!t.failed && stat(t.failed, t.failed === 1 ? "failed call" : "failed calls")}
          </div>
        </>
      )}
    </div>
  );
}

/** The call itself (its command, address or path) and why, under an
 *  incident's title: not the tool's name alone. */
function IncidentCall({ i }: { i: IncidentItem }) {
  const call = (i.target?.command || i.target?.path || i.detail || "").split("\n")[0].trim();
  const why = i.cause_words || (!i.reason ? "" : i.kind === "failing" ? i.reason.split("\n")[0] : refusalWords(i.reason));
  const line: React.CSSProperties = { display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
  return (
    <>
      {call && call !== i.what && (
        <span data-testid="inbox-incident-call" style={{ ...line, fontFamily: MONO, fontSize: 13, color: C.mut, marginTop: 4 }}>{call}</span>
      )}
      {why && <span data-testid="inbox-incident-why" style={{ ...line, fontSize: 13, color: C.dim, marginTop: 2 }}>{why}</span>}
    </>
  );
}

/** The operator keys live in Settings → workspace, under the team: go there
 *  and bring the list into view once it has rendered. */
function openOperatorKeys() {
  navigate("settings", { tab: "workspace" });
  let tries = 0;
  const t = window.setInterval(() => {
    const el = document.querySelector('[data-testid="operator-keys"]');
    if (el || ++tries > 30) {
      window.clearInterval(t);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, 100);
}

/** what a card is, in its tile's colour */
const TILE = {
  amber: { bg: "color-mix(in srgb, var(--axor-warning) 14%, transparent)", fg: "var(--axor-warning)" },
  green: { bg: "color-mix(in srgb, var(--axor-success) 14%, transparent)", fg: "var(--axor-success)" },
  steel: { bg: "var(--axor-selection)", fg: "var(--axor-primary)" },
} as const;

/** A card's head, as drawn: a tile with what it is, a title, a quiet line under it. */
function CardHead({ icon: Icon, tone = "steel", title, meta, right }: {
  icon: LucideIcon; tone?: keyof typeof TILE;
  title: React.ReactNode; meta?: React.ReactNode; right?: React.ReactNode;
}) {
  return (
    <div className="flex items-start" style={{ gap: 12, minWidth: 0 }}>
      <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 10, flex: "none", display: "flex",
        alignItems: "center", justifyContent: "center", background: TILE[tone].bg, color: TILE[tone].fg }}>
        <Icon size={20} />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: SANS, fontSize: 15, fontWeight: 600, lineHeight: 1.35, color: C.text,
          overflowWrap: "anywhere" }}>{title}</div>
        {meta && <div className="flex items-center flex-wrap" style={{ gap: "0 6px", fontFamily: SANS, fontSize: 13,
          color: C.mut, marginTop: 2, lineHeight: 1.45, minWidth: 0 }}>{meta}</div>}
      </div>
      {right}
    </div>
  );
}
const sep = <span style={{ color: C.dim }}>·</span>;
/** "rewrites history everyone shares" → "Rewrites history everyone shares" */
const upper = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

function WaitingRow({ w }: { w: WaitingSession }) {
  const s = w.session;
  // what it asks, when the laptop said (its card opens with the session)
  const prompt = usePrompt(w.machineId, s.id);
  const asks = prompt ? (prompt.kind === "question" ? prompt.detail : prompt.detail.split("\n")[0] || prompt.title) : "";
  return (
    <button data-testid={`inbox-session-${s.id}`}
      onClick={() => navigate(`sessions/${encodeURIComponent(w.machineId)}/${encodeURIComponent(s.id)}`, { from: "inbox" })}
      style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer", color: C.text }}>
      <CardHead icon={s.status === "permission" ? ShieldAlert : SquareTerminal} tone="amber"
        title={s.topic || sessionTitle(s)}
        meta={<>{s.topic && <>{sessionTitle(s)}{sep}</>}<span>{w.host}</span>{sep}<span>{AGENT_LABEL[s.agent] ?? s.agent}</span>
          {s.last_tool && <>{sep}<span style={{ color: C.dim }}>{s.last_tool}</span></>}</>}
        right={<StatusBadge status={s.status} />} />
      {asks && (
        <div data-testid="inbox-session-asks" style={{ marginTop: 10, fontFamily: MONO, fontSize: 13, color: C.text,
          background: C.bg, border: "1px solid var(--axor-border)", borderRadius: 10, padding: "9px 12px",
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{asks}</div>
      )}
    </button>
  );
}

/** A session that finished its task since its chat was last opened here:
 *  opening it takes it off, and so does "seen" — or a swipe left on a phone —
 *  without opening it. */
function FinishedRow({ w }: { w: WaitingSession }) {
  const s = w.session;
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState(false);
  // where the finger went down; whether it goes sideways (settled past a few
  // pixels, so a tap that wobbles is still a tap and a scroll stays a scroll)
  const start = useRef<{ x: number; y: number; t: number; along: boolean | null } | null>(null);
  const swiped = useRef(false);
  const seen = () => markOpened(w.machineId, s.id, s.finished);
  const away = () => { setLeaving(true); window.setTimeout(seen, 200); };
  const open = () => navigate(`sessions/${encodeURIComponent(w.machineId)}/${encodeURIComponent(s.id)}`, { from: "inbox" });
  return (
    <div data-testid={`inbox-finished-${s.id}`} role="button" tabIndex={0}
      onClick={() => { if (!swiped.current) open(); swiped.current = false; }}
      onKeyDown={(e) => { if (e.key === "Enter") open(); }}
      onTouchStart={(e) => {
        start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), along: null };
        swiped.current = false;
      }}
      onTouchMove={(e) => {
        const at = start.current;
        if (!at) return;
        const x = e.touches[0].clientX - at.x, y = e.touches[0].clientY - at.y;
        if (at.along === null && Math.hypot(x, y) > 10) at.along = Math.abs(x) > Math.abs(y);
        if (!at.along) return;
        swiped.current = true;
        // left takes it off; right only gives a little, then holds
        setDx(x < 0 ? x : Math.min(24, x / 4));
      }}
      onTouchEnd={() => {
        const at = start.current;
        start.current = null;
        if (!at?.along) return;
        // far enough, or a quick flick left
        const flick = dx < -40 && Date.now() - at.t < 250;
        if (dx < -90 || flick) away();
        else setDx(0);
      }}
      style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer", color: C.text,
               transform: leaving ? "translateX(-110%)" : dx ? `translateX(${dx}px)` : undefined,
               opacity: leaving ? 0 : dx < 0 ? Math.max(0.35, 1 + dx / 260) : 1,
               transition: start.current?.along
                 ? "none" : `transform ${leaving ? 200 : 280}ms ${EASE_OUT}, opacity 200ms ${EASE_OUT}` }}>
      <CardHead icon={CheckCircle2} tone="green" title={s.topic || sessionTitle(s)}
        meta={<><span>{w.host}</span>{sep}<span>{AGENT_LABEL[s.agent] ?? s.agent}</span>{sep}
          <span style={{ color: C.dim }}>{when(s.finished)}</span><ProfileChip s={s} /></>}
        right={
          <span className="inline-flex items-center" style={{ gap: 8 }}>
            <Pill tone="green">✓ done</Pill>
            <button data-testid={`inbox-finished-seen-${s.id}`} className="round" aria-label="mark as seen" title="mark as seen"
              onClick={(e) => { e.stopPropagation(); away(); }}
              style={{ background: "none", border: "1px solid var(--axor-border-strong)", borderRadius: 999, width: 30, height: 30,
                       display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
                       color: C.mut, flexShrink: 0 }}>
              <X size={14} />
            </button>
          </span>} />
    </div>
  );
}

function AskRow({ a, onSaid }: { a: InboxAsk; onSaid: (w: string) => void }) {
  const { name, describe } = useNodeNames();
  const qc = useQueryClient();
  // the profile's agent, else the one the node's id names, else "the agent"
  const agent = AGENT_LABEL[a.agent as keyof typeof AGENT_LABEL] ?? (a.agent || describe(a.node_id).agent || "the agent");
  // Refuse from the list: the same answer the ask's page sends, with no words
  const refuse = useMutation({
    mutationFn: async () => {
      const full = await api.allowAsk(a.id);
      return api.answerAsk(full, "refuse", `The developer refused \`${a.detail.slice(0, 200)}\` — do not run it; carry on another way.`);
    },
    // the spinner stays until the Inbox is read again: the card goes with it
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["inbox"] });
      onSaid(`Refused. ${agent} was told why and goes on another way.`);
    },
  });
  return (
    <div data-testid={`inbox-ask-${a.id}`} style={{ ...card, display: "flex", flexDirection: "column", gap: 12 }}>
      <CardHead icon={ShieldAlert} tone="amber"
        title={`${upper(agent)} wants to run`}
        meta={<><span style={{ overflowWrap: "anywhere" }}>{name(a.node_id, a.title)}</span>
          {a.sources.length > 0 && <>{sep}<span style={{ color: C.amber }}>from {a.sources.join(", ")}</span></>}
          {sep}<span>{when(a.ts)}</span></>} />
      <div data-testid="inbox-ask-detail" style={{ fontFamily: MONO, fontSize: 13, color: C.text, background: C.bg,
        border: "1px solid var(--axor-border)", borderRadius: 10, padding: "9px 12px", overflowWrap: "anywhere",
        overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
        {a.detail}
      </div>
      {/* which rule refused it and — a team runner's job — where and for whom,
          before the card is opened */}
      <div className="flex items-center flex-wrap" style={{ gap: "2px 8px", fontFamily: SANS, fontSize: 14, marginTop: -2 }}>
        <span data-testid="inbox-ask-rule" title={a.rule}
          style={{ color: "var(--axor-danger)", overflowWrap: "anywhere" }}>{a.rule_what ? upper(a.rule_what) : `Rule ${a.rule}`}</span>
        {a.runner !== undefined && (
          <span data-testid="inbox-ask-runner" style={{ color: C.text, overflowWrap: "anywhere", minWidth: 0 }}>
            {a.runner || "team runner"}{a.asked_for ? ` · job for ${a.asked_for}` : ""}
          </span>
        )}
      </div>
      <div className="flex" style={{ gap: 8 }}>
        <button data-testid="inbox-ask-refuse" disabled={refuse.isPending} onClick={() => refuse.mutate()}
          style={btnPrimary({ flex: 1 })}><Busy on={refuse.isPending} /> Refuse</button>
        <button data-testid="inbox-ask-open" onClick={() => navigate(`ask/${a.id}`)}
          style={btnSecondary({ flex: 1 })}>Review</button>
      </div>
      {refuse.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
          {errorWords((refuse.error as Error).message)}
        </div>
      )}
    </div>
  );
}

const HANDOFF_WAITS: Record<InboxHandoff["waits"], string> = {
  fixer: "who fixes it?", message: "a message waits for you", fix: "a fix is ready to look at",
};

/** A repository that switches its agents' hooks off: what it means and what
 *  to do — on the machine, so there is nothing here to tap. */
function HooksOffRow({ x }: { x: InboxHooksOff }) {
  return (
    <div data-testid="inbox-hooks-off-row" style={card}>
      <CardHead icon={ShieldOff} tone="amber" title={`${x.name} can run agents without Axor`}
        meta={`on ${x.host}`} />
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.5, marginTop: 8, overflowWrap: "anywhere" }}>
        <span style={{ fontFamily: MONO, fontSize: 13, color: C.text }}>{x.files.join(", ")}</span>
        {" "}{x.files.length === 1 ? "switches" : "switch"} agents’ hooks off. Sessions you start from an IDE or a desktop app there
        have no rules and no record. Remove the setting, or start the agent from a terminal or from here.
      </div>
    </div>
  );
}

/** One of your tools guarded less than a factory there asks: its work is refused until it holds. */
function ToolLowRow({ x }: { x: InboxToolLow }) {
  return (
    <div data-testid="inbox-tool-low" style={card}>
      <button onClick={() => navigate("tools")} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left", width: "100%" }}>
        <CardHead icon={ShieldOff} tone="amber" title={`${x.name} on ${x.host} is not guarded`}
          meta={`${levelWords(x.level)} · ${x.repos.join(", ")} asks ${levelWords(x.wants)}`} />
      </button>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.5, marginTop: 8, overflowWrap: "anywhere" }}>
        Its work there is refused. On {x.host}: <span style={{ fontFamily: MONO, fontSize: 13, color: C.text }}>{x.connect || x.check}</span>
      </div>
    </div>
  );
}

/** What went quiet or runs out: a tap opens where it is looked at. */
function ServiceRow({ x }: { x: InboxService }) {
  const n = x.count ?? 0;
  // the license's page: on the vendor's hosted plane the plan (Pricing) — its
  // Settings have no license to look at, and a tap landed on their top
  const lic = useQuery({ queryKey: ["license-status"], queryFn: api.licenseStatus,
    enabled: x.kind === "license_expiring" });
  const s = (k: number) => (k === 1 ? "" : "s");
  const [title, meta, to] = {
    machine_quiet: [`${x.name} went quiet`,
      `${n > 0 ? `${n} agent${s(n)} ran there · ` : ""}last seen ${when(x.ts)}`, `sessions/${encodeURIComponent(x.id)}`],
    node_stale: [`${x.name} stopped reporting`, `last seen ${when(x.ts)}`, `govern/${encodeURIComponent(x.id)}`],
    mcp_drift: [`${n} MCP server${s(n)} changed ${n === 1 ? "its" : "their"} tools`,
      `${x.name} · waits for your approval`, "settings?tab=mcp"],
    license_expiring: [n < 0 ? "The license expired" : n === 0 ? "The license expires today" : `The license expires in ${n} day${s(n)}`,
      x.name, lic.data?.hosted ? "pricing" : "settings"],
  }[x.kind];
  const qc = useQueryClient();
  const seen = useMutation({
    mutationFn: () => api.setIncidentStatus(`${x.kind}:${x.id}`, "looked_at"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
  return (
    <div style={card}>
      <button data-testid={`inbox-service-${x.kind}`} onClick={() => navigate(to)}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left", width: "100%" }}>
        <CardHead icon={Unplug} tone="amber" title={title} meta={meta}
          right={<ChevronRight size={16} style={{ color: C.dim, flex: "none", marginTop: 4 }} />} />
      </button>
      {/* what is still to be decided (the tools, the license) stays until it is */}
      {(x.kind === "machine_quiet" || x.kind === "node_stale") && (
        <button data-testid="inbox-service-seen" disabled={seen.isPending} onClick={() => seen.mutate()}
          title="It leaves the Inbox, and is back if it goes quiet again"
          style={{ background: "none", border: "none", padding: "10px 0 0 52px", cursor: "pointer", color: C.mut,
            fontFamily: SANS, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Busy on={seen.isPending} /> Mark as seen</button>
      )}
      {seen.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((seen.error as Error).message)}
        </div>
      )}
    </div>
  );
}

/** A production agent's handoff waiting on a person: opens its thread. */
/** A tree waiting for its owner: after its plan, or on a step's question —
 *  answered here, the tree goes on. */
function TreeRow({ t }: { t: InboxTree }) {
  return (
    <div data-testid={`inbox-tree-${t.job_id}`} style={{ ...card }}>
      <CardHead icon={GitFork}
        title={t.waits === "plan" ? <>The plan for “{t.task}” is ready</> : <>“{t.task}” asks you</>}
        meta={<><span>tree of agents</span>{sep}<span>{when(t.ts)}</span>
          {t.tree_run && <>{sep}<button data-testid="inbox-tree-open"
            onClick={() => navigate(`govern/tree/${encodeURIComponent(t.tree_run)}`)}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13,
              color: C.steel, whiteSpace: "nowrap" }}>{t.waits === "plan" ? "Read the plan" : "the tree"} →</button></>}</>} />
      <div style={{ marginTop: 12 }}>
        <TreeWait jobId={t.job_id} node={t.node} question={t.question} plan={t.plan} stopping={false} bare />
      </div>
    </div>
  );
}

function HandoffRow({ x }: { x: InboxHandoff }) {
  const { name } = useNodeNames();
  const open = () => navigate(`handoffs/${x.id}`);
  return (
    <div data-testid={`inbox-handoff-${x.id}`} onClick={open} style={{ ...card, cursor: "pointer", color: C.text }}>
      <CardHead icon={ArrowLeftRight} tone="amber" title={x.title || x.id}
        meta={<><span>{name(x.node_id)}</span>{sep}<span style={{ color: C.amber }}>{HANDOFF_WAITS[x.waits]}</span>
          {x.held > 1 && <span>({x.held})</span>}{sep}<span style={{ color: C.dim }}>{when(x.ts)}</span></>} />
      {/* what to do: one button — a second, "Details", opened the same page */}
      <div className="flex" style={{ gap: 8, marginTop: 12, paddingLeft: 46 }}>
        <button onClick={(e) => { e.stopPropagation(); open(); }} style={btnPrimary({ minHeight: 38, padding: "7px 14px", fontSize: 14 })}>
          {HANDOFF_ACT[x.waits]}
        </button>
      </div>
    </div>
  );
}

const HANDOFF_ACT: Record<InboxHandoff["waits"], string> = {
  fixer: "Choose who fixes", message: "Read the message", fix: "Look at the fix",
};

const SUGGEST_WHAT: Record<InboxSuggestion["kind"], string> = {
  host: "allow sending to", source: "trust pages from", path: "allow the path", command: "allow exactly",
};

/** What agents keep running into: one allowlist entry, granted for the team
 *  (an exception or a trusted source, on the audit trail) or not offered again. */
function SuggestionRow({ x }: { x: InboxSuggestion }) {
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: async (allow: boolean): Promise<unknown> =>
      (allow ? api.acceptSuggestion(x.id) : api.dismissSuggestion(x.id)),
    onSuccess: async () => {
      void qc.invalidateQueries({ queryKey: ["coding-rules"] });
      await qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
  return (
    <div data-testid={`inbox-suggestion-${x.id}`} style={{ ...card }}>
      <div style={{ fontSize: 14, color: C.text, lineHeight: 1.5, overflowWrap: "anywhere" }}>
        {SUGGEST_WHAT[x.kind]} <code style={{ fontFamily: MONO }}>{x.value}</code>
      </div>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 4, overflowWrap: "anywhere" }}>
        <span style={{ color: C.amber }}>refused {x.count}×</span> in {x.sessions} session{x.sessions === 1 ? "" : "s"}
        {" · "}rule {x.rule}<span style={{ color: C.dim }}> · last {when(x.last)}</span>
      </div>
      {x.kind !== "command" && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 3, overflowWrap: "anywhere",
          overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
          e.g. {x.example}
        </div>
      )}
      <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <button data-testid="inbox-suggestion-allow" disabled={decide.isPending} onClick={() => decide.mutate(true)}
          style={btn({ color: C.green })}><Busy on={decide.isPending && decide.variables === true} /> allow for the team</button>
        <button data-testid="inbox-suggestion-dismiss" disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ color: C.mut })}><Busy on={decide.isPending && decide.variables === false} /> don't offer again</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((decide.error as Error).message)}
        </div>
      )}
    </div>
  );
}

function HeldRow({ m, focused }: { m: InboxHeldMessage; focused: boolean }) {
  const { name } = useNodeNames();
  const qc = useQueryClient();
  const ref = useFocus(focused);
  const decide = useMutation({
    mutationFn: (send: boolean) => api.decideAgentMessage(m.node_id, m.id, send),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
  return (
    <div ref={ref} data-testid="inbox-held-row" data-focused={focused || undefined}
      style={{ ...card, ...(focused ? focusRing : {}) }}>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 6, overflowWrap: "anywhere" }}>
        <span style={{ color: C.text }}>{m.from_node ? name(m.from_node, m.from_title) : m.from_title || "agent"}</span>
        {" → "}
        <span style={{ color: C.text }}>{name(m.node_id, m.title)}</span>
        <span style={{ color: C.dim }}> · {when(m.ts)}</span>
      </div>
      <div style={{ fontSize: 14, color: C.text, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {m.text}
      </div>
      {m.taint.length > 0 && (
        <div className="flex flex-wrap gap-1.5" style={{ marginTop: 6 }}>
          {m.taint.map((t) => (
            <span key={t} data-testid="inbox-taint" title="the text carries data from outside"
              style={{ border: `1px solid ${C.amber}`, color: C.amber, borderRadius: 999, padding: "0 7px",
                fontFamily: SANS, fontSize: 12 }}>{t}</span>
          ))}
        </div>
      )}
      <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <button data-testid="inbox-held-send" disabled={decide.isPending} onClick={() => decide.mutate(true)}
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px" })}><Busy on={decide.isPending && decide.variables === true} /> Let through</button>
        <button data-testid="inbox-held-dismiss" disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ padding: "8px 14px" })}><Busy on={decide.isPending && decide.variables === false} /> Dismiss</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((decide.error as Error).message)}
        </div>
      )}
    </div>
  );
}

function PairRow({ r, focused }: { r: InboxPairRequest; focused: boolean }) {
  const { name } = useNodeNames();
  const qc = useQueryClient();
  const ref = useFocus(focused);
  const decide = useMutation({
    mutationFn: (accept: boolean) => api.decidePairRequest(r.id, accept),
    onSuccess: async (out) => {
      await qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["pair-requests"] });
      void qc.invalidateQueries({ queryKey: ["pairs"] });
      if (out.token) navigate(`pair/${out.token}`);
    },
  });
  return (
    <div ref={ref} data-testid="inbox-pair-row" data-focused={focused || undefined}
      style={{ ...card, ...(focused ? focusRing : {}) }}>
      <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, overflowWrap: "anywhere" }}>
        {r.by} <span style={{ color: C.mut }}>asks to pair on</span> {name(r.node_id, r.title)}
        <span style={{ color: C.dim }}> · {when(r.ts)}</span>
      </div>
      <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <button disabled={decide.isPending} onClick={() => decide.mutate(true)}
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px" })}><Busy on={decide.isPending && decide.variables === true} /> Let in</button>
        <button disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ padding: "8px 14px" })}><Busy on={decide.isPending && decide.variables === false} /> Decline</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((decide.error as Error).message)}
        </div>
      )}
    </div>
  );
}

const KIND_WORDS: Record<string, string> = {
  made_up: "made something up", dangerous: "dangerous call", would_refuse: "would have been refused",
  refused: "refused by a rule", memory_worse: "worse after a memory change",
  workaround: "proposed a workaround",
  provider: "talked to a provider your team turned off",
  failing: "the same call, no success since",
};

function IncidentRow({ i }: { i: IncidentItem }) {
  const { name } = useNodeNames();
  const qc = useQueryClient();
  const settle = useMutation({
    // the card is the group: settling it settles every call in it
    mutationFn: () => api.setIncidentStatus(i.id, "looked_at"),
    // "Mark as handled" spins until the Inbox is read again: the card goes with it
    onSuccess: async () => {
      void qc.invalidateQueries({ queryKey: ["incidents"] });
      await qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
  const title = incidentTitle(i);
  // the call itself, its step lit in its run; with no run, the agent's incidents
  const open = () => i.run_id
    ? navigate(`explain/${encodeURIComponent(i.run_id)}`,
        i.seq != null ? { seq: i.seq, node: i.anchor_node ?? i.node_id } : undefined)
    : navigate("evidence", { agent: i.node_id });
  return (
    <div style={{ ...card }}>
      <button data-testid="inbox-incident" onClick={open}
        className="flex items-start"
        style={{ background: "none", border: "none", padding: 0, width: "100%", gap: 10, textAlign: "left",
          cursor: "pointer", color: C.text }}>
        <span style={{ marginTop: 6 }}><Dot color={C.red} /></span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: SANS, fontSize: 15, fontWeight: 600, lineHeight: 1.35,
            overflowWrap: "anywhere" }}>
            {title}
          </span>
          <span style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 2, overflowWrap: "anywhere" }}>
            {KIND_WORDS[i.kind] ?? i.kind} · {i.where || name(i.node_id)}{i.ts ? ` · ${when(i.ts)}` : ""}
          </span>
          <IncidentCall i={i} />
        </span>
      </button>
      <div className="flex items-center" style={{ gap: 18, marginTop: 12, paddingLeft: 18 }}>
        <button data-testid="inbox-incident-settle" disabled={settle.isPending} onClick={() => settle.mutate()}
          style={{ ...btnSecondary({ minHeight: 38, padding: "0 14px", fontSize: 14, borderRadius: 10 }), whiteSpace: "nowrap" }}>
          <Busy on={settle.isPending} /> Mark as handled</button>
        <button onClick={open} style={{ background: "none", border: "none", padding: 0, cursor: "pointer",
          fontFamily: SANS, fontSize: 14, color: C.steel }}>What it did</button>
      </div>
      {settle.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((settle.error as Error).message)}
        </div>
      )}
    </div>
  );
}

/** How long it has been running: "12 min", "3h 5m", "7d 18h". */
export function runningFor(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function ObservedLine({ all }: { all: InboxObserved[] }) {
  const qc = useQueryClient();
  const count = all.reduce((n, o) => n + o.count, 0);
  const nodes = [...new Set(all.map((o) => o.node_id))];
  const wheres = [...new Set(all.map((o) => o.where).filter(Boolean))];
  const days = [...new Set(all.map((o) => o.day))];
  const settle = useMutation({
    // all of them, not only the lines listed here (the Inbox lists 50 of a session and day each)
    mutationFn: () => api.setIncidentStatusAll("would_refuse", "looked_at"),
    // "Mark as handled" spins until the Inbox is read again: the card goes with it
    onSuccess: async () => {
      void qc.invalidateQueries({ queryKey: ["incidents"] });
      await qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
  const today = new Date().toISOString().slice(0, 10);
  const where = wheres.length === 1 ? ` in ${wheres[0]}` : nodes.length > 1 ? ` in ${nodes.length} sessions` : "";
  const when = days.length === 1 && days[0] && days[0] !== today
    ? ` on ${new Date(`${days[0]}T12:00:00`).toLocaleDateString()}` : "";
  return (
    <div data-testid="inbox-observed-line" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.5,
      border: `1px solid ${C.line}`, borderRadius: 14, padding: "12px 14px" }}>
      {/* observe mode: the rules record what they would refuse, and let it run */}
      <div style={{ fontSize: 14, color: C.text, fontWeight: 500, overflowWrap: "anywhere" }}>
        {count} {count === 1 ? "call" : "calls"} ran that your rules would have stopped{where}{when}
      </div>
      <div style={{ marginTop: 2, overflowWrap: "anywhere" }}>
        {nodes.length === 1 ? "This session runs" : "These sessions run"} in observe mode: rules only watch and
        record, nothing is refused.
      </div>
      <div className="flex items-center" style={{ gap: 18, marginTop: 8 }}>
        <button data-testid="inbox-observed-review"
          onClick={() => navigate("evidence", nodes.length === 1
            ? { agent: nodes[0], kind: "would_refuse" } : { kind: "would_refuse" })}
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
            fontFamily: SANS, fontSize: 14 }}>See the calls</button>
        <button data-testid="inbox-observed-dismiss" disabled={settle.isPending} onClick={() => settle.mutate()}
          title="Mark them as looked at: they leave the Inbox, and stay in Incidents"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.mut,
            fontFamily: SANS, fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Busy on={settle.isPending} /> Mark as seen</button>
      </div>
      {settle.isError && (
        <div role="alert" data-testid="inbox-observed-error" style={{ fontSize: 13, color: C.red, marginTop: 6 }}>
          {errorWords((settle.error as Error).message)}
        </div>
      )}
    </div>
  );
}
