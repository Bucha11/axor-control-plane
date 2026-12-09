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
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2 } from "lucide-react";
import { api } from "../api";
import type { Inbox as InboxData, InboxAsk, InboxHandoff, InboxTree, InboxHeldMessage, InboxObserved, InboxPairRequest, InboxSuggestion, IncidentItem } from "../api";
import { PushPrompt } from "../components/PushSettings";
import { TreeWait } from "../components/TreeBuilder";
import { useFinishedSessions, usePrompt, useRemote, type WaitingSession } from "../remoteStore";
import { needWords, useInbox, useNeedsYou } from "../needsYou";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { incidentWhat } from "./Evidence";
import { platformWord } from "../deviceLabel";
import { useNodeNames } from "../useNodeName";
import { AGENT_LABEL, ProfileChip, StatusBadge, sessionTitle } from "./Sessions";

export { INBOX_POLL_MS, useInbox } from "../needsYou";

const section: React.CSSProperties = {
  fontFamily: SANS, fontSize: 12.5, fontWeight: 600, color: C.dim, letterSpacing: "0.06em", margin: "18px 4px 8px",
  display: "flex", alignItems: "center", gap: 8, textTransform: "uppercase",
};
/** a part of the Inbox: what waits on you, or what is only to look at */
const part: React.CSSProperties = {
  fontFamily: SANS, fontSize: 13, fontWeight: 700, color: C.mut, letterSpacing: "0.08em",
  textTransform: "uppercase", margin: "26px 4px 0", display: "flex", alignItems: "baseline", gap: 10,
};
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

function Count({ n, color = C.amber }: { n: number; color?: string }) {
  return (
    <span style={{ fontSize: 12, color: C.bg, background: color, borderRadius: 9, padding: "0 6px", fontWeight: 700,
      letterSpacing: 0 }}>{n}</span>
  );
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
  const incidents = d?.incidents ?? { new: 0, items: [] };
  const keys = d?.operator_keys ?? [];
  const observed = d?.observed ?? [];
  const suggested = d?.suggestions ?? [];
  const handoffs = d?.handoffs ?? [];
  const trees = d?.trees ?? [];
  // a push's request already answered (here or elsewhere): said, not a blank
  const itemGone = !!item && inbox.isSuccess
    && ![...held.map((m) => `held:${m.id}`), ...pairs.map((r) => `pair:${r.id}`)].includes(item);
  const [said, setSaid] = useSaid();
  const loading = inbox.isPending && !waiting.length;

  const waitsHere = waiting.length + trees.length + asks.length + handoffs.length + held.length + pairs.length + keys.length;
  const looks = finished.length + suggested.length + incidents.items.length + observed.length;

  return (
    <div data-testid="inbox" style={{ maxWidth: 720, margin: "0 auto" }}>
      <div className="flex items-center justify-between" style={{ gap: 8 }}>
        <h1 style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", margin: 0 }}>Inbox</h1>
        {inbox.isFetching && <Loader2 size={14} className="animate-spin" color={C.dim} />}
      </div>
      {/* nothing waiting is said once, below, with the day's summary */}
      {needs.total > 0 && (
        <div style={{ fontFamily: SANS, fontSize: 14.5, color: C.mut, marginTop: 4, lineHeight: 1.5 }}>
          <span data-testid="needs-you-count" style={{ color: C.amber }}>{needWords(needs.total)}</span>
        </div>
      )}
      {said && (
        <div role="status" data-testid="inbox-said" className="flex items-center gap-2" style={{
          fontFamily: SANS, fontSize: 14, color: C.text, background: "rgba(76,195,138,0.10)",
          border: "1px solid rgba(76,195,138,0.30)", borderRadius: 12, padding: "10px 14px", marginTop: 14 }}>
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

      {waitsHere > 0 && <div data-testid="inbox-waiting" style={part}>Waiting for you</div>}

      {waiting.length > 0 && (
        <>
          <div style={section}>Sessions <Count n={waiting.length} color={C.amber} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-sessions">
            {waiting.map((w) => <WaitingRow key={`${w.machineId}/${w.session.id}`} w={w} />)}
          </div>
        </>
      )}

      {trees.length > 0 && (
        <>
          <div style={section}>Agent trees <Count n={trees.length} color={C.amber} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-trees">
            {trees.map((t) => <TreeRow key={`${t.job_id}/${t.wait}`} t={t} />)}
          </div>
        </>
      )}

      {asks.length > 0 && (
        <>
          <div style={section}>Stopped — allow once? <Count n={asks.length} color={C.amber} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-asks">
            {asks.map((a) => <AskRow key={a.id} a={a} onSaid={setSaid} />)}
          </div>
        </>
      )}

      {handoffs.length > 0 && (
        <>
          <div style={section}>Production handed over <Count n={handoffs.length} color={C.amber} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-handoffs">
            {handoffs.map((x) => <HandoffRow key={x.id} x={x} />)}
          </div>
        </>
      )}

      {held.length > 0 && (
        <>
          <div style={section}>Agents' messages <Count n={held.length} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-held">
            {held.map((m) => <HeldRow key={m.id} m={m} focused={item === `held:${m.id}`} />)}
          </div>
        </>
      )}

      {pairs.length > 0 && (
        <>
          <div style={section}>Pair requests <Count n={pairs.length} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-pairs">
            {pairs.map((r) => <PairRow key={r.id} r={r} focused={item === `pair:${r.id}`} />)}
          </div>
        </>
      )}

      {keys.length > 0 && (
        <>
          <div style={section}>Keys not vouched for <Count n={keys.length} /></div>
          <div style={card} data-testid="inbox-keys">
            {keys.map((k) => (
              <div key={k.operator_id} style={{ fontFamily: SANS, fontSize: 14.5, color: C.text, marginBottom: 4,
                overflowWrap: "anywhere" }}>
                {platformWord(k.label) || k.operator_id}
                <span style={{ color: C.dim }}>{k.email ? ` · ${k.email}` : ""} · {when(k.created_ts)}</span>
              </div>
            ))}
            <div style={{ fontFamily: SANS, fontSize: 13.5, color: C.mut, lineHeight: 1.5, margin: "6px 0 10px" }}>
              machines connected before these keys were made take no commands signed with them until someone in the team vouches for them
            </div>
            <button data-testid="inbox-keys-open" onClick={openOperatorKeys} style={btn()}>
              vouch in Settings <ChevronRight size={14} />
            </button>
          </div>
        </>
      )}

      {!loading && waitsHere === 0 && !(inbox.isError && !inbox.missing) && (
        <>
          <div data-testid="inbox-empty" style={{ fontFamily: SANS, fontSize: 15, color: C.mut, textAlign: "center",
            padding: looks ? "20px 0 4px" : "36px 0 8px" }}>
            Nothing waits for you
          </div>
          <Today />
        </>
      )}

      {looks > 0 && (
        <div data-testid="inbox-to-look" style={part}>
          To look at <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0, color: C.dim }}>nobody is waiting</span>
        </div>
      )}

      {finished.length > 0 && (
        <>
          <div style={section}>Finished <Count n={finished.length} color={C.green} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-finished">
            {finished.map((w) => <FinishedRow key={`${w.machineId}/${w.session.id}`} w={w} />)}
          </div>
        </>
      )}

      {suggested.length > 0 && (
        <>
          <div style={section}>Keeps getting refused — allow for the team? <Count n={suggested.length} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-suggestions">
            {suggested.map((x) => <SuggestionRow key={x.id} x={x} />)}
          </div>
        </>
      )}

      {(incidents.new > 0 || incidents.items.length > 0) && (
        <>
          <div style={section}>Incidents <Count n={incidents.new} /></div>
          <div className="flex flex-col" style={{ gap: 10 }} data-testid="inbox-incidents">
            {incidents.items.slice(0, 5).map((i) => <IncidentRow key={i.id} i={i} />)}
            {incidents.new > incidents.items.length && (
              <button onClick={() => navigate("evidence")} style={{ ...btn(), alignSelf: "flex-start" }}>
                all {incidents.new} in Incidents →
              </button>
            )}
          </div>
        </>
      )}

      {/* what observe mode would have refused: a record, one quiet line per
          session and day, not counted — the operator chose to only record */}
      {observed.length > 0 && (
        <div className="flex flex-col" style={{ gap: 6, marginTop: 14 }} data-testid="inbox-observed">
          {observed.map((o) => <ObservedLine key={`${o.node_id}/${o.day}`} o={o} />)}
        </div>
      )}
    </div>
  );
}

/** Nothing waits: the day instead — what works now on your machines, and the
 *  last 24 hours of the team's agents. */
function Today() {
  const hosts = useRemote((s) => s.hosts);
  const fleet = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, staleTime: 30_000, retry: false });
  const working = (hosts ?? []).flatMap((h) => h.sessions
    .filter((s) => s.status === "working")
    .map((s) => ({ h, s })));
  const t = fleet.data?.totals;
  if (!working.length && !t?.runs) return null;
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
          <div style={section}>Working now</div>
          <div style={{ ...card, padding: "4px 0" }}>
            {working.slice(0, 5).map(({ h, s }) => (
              <button key={`${h.machine_id}/${s.id}`}
                onClick={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)}
                className="flex items-center gap-3" style={{ width: "100%", background: "none", border: "none",
                  cursor: "pointer", textAlign: "left", padding: "10px 16px", color: C.text }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: C.green, flexShrink: 0,
                  boxShadow: "0 0 0 4px rgba(76,195,138,0.15)" }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 14.5, fontWeight: 500, overflowWrap: "anywhere" }}>{sessionTitle(s)}</span>
                  <span style={{ display: "block", fontSize: 13, color: C.dim, marginTop: 2 }}>
                    {AGENT_LABEL[s.agent] ?? s.agent} · {h.host}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {t && t.runs > 0 && (
        <>
          <div style={section}>Last 24 hours</div>
          <div className="flex" style={{ gap: 10 }}>
            {stat(t.runs, t.runs === 1 ? "run" : "runs")}
            {stat(t.denied, "stopped by Axor")}
            {stat(t.lies, t.lies === 1 ? "made-up claim" : "made-up claims")}
          </div>
        </>
      )}
    </div>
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

function WaitingRow({ w }: { w: WaitingSession }) {
  const s = w.session;
  // what it asks, when the laptop said (its card opens with the session)
  const prompt = usePrompt(w.machineId, s.id);
  const asks = prompt ? (prompt.kind === "question" ? prompt.detail : prompt.detail.split("\n")[0] || prompt.title) : "";
  return (
    <button data-testid={`inbox-session-${s.id}`}
      onClick={() => navigate(`sessions/${encodeURIComponent(w.machineId)}/${encodeURIComponent(s.id)}`)}
      style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer" }}>
      <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
        <span style={{ fontFamily: SANS, fontSize: 14.5, color: C.text, fontWeight: 700, overflow: "hidden",
          textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{sessionTitle(s)}</span>
        <StatusBadge status={s.status} />
      </div>
      <div className="flex items-center flex-wrap gap-2" style={{ marginTop: 5, fontFamily: SANS, fontSize: 12.5, color: C.mut }}>
        <span>{w.host}</span>
        <span style={{ color: C.dim }}>·</span>
        <span>{AGENT_LABEL[s.agent] ?? s.agent}</span>
        <ProfileChip s={s} />
        {s.last_tool && <span style={{ color: C.dim }}>· {s.last_tool}</span>}
      </div>
      {asks && (
        <div data-testid="inbox-session-asks" style={{ marginTop: 5, fontFamily: SANS, fontSize: 13, color: C.text,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{asks}</div>
      )}
    </button>
  );
}

/** A session that finished its task since its chat was last opened here:
 *  opening it takes it off. */
function FinishedRow({ w }: { w: WaitingSession }) {
  const s = w.session;
  return (
    <button data-testid={`inbox-finished-${s.id}`}
      onClick={() => navigate(`sessions/${encodeURIComponent(w.machineId)}/${encodeURIComponent(s.id)}`)}
      style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer" }}>
      <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
        <span style={{ color: C.green }}>✓</span>
        <span style={{ fontFamily: SANS, fontSize: 14.5, color: C.text, fontWeight: 700, overflow: "hidden",
          textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{sessionTitle(s)}</span>
        <span style={{ fontFamily: SANS, fontSize: 12.5, color: C.dim, flexShrink: 0 }}>{when(s.finished)}</span>
      </div>
      <div className="flex items-center flex-wrap gap-2" style={{ marginTop: 5, fontFamily: SANS, fontSize: 12.5, color: C.mut }}>
        <span>{w.host}</span>
        <span style={{ color: C.dim }}>·</span>
        <span>{AGENT_LABEL[s.agent] ?? s.agent}</span>
        <ProfileChip s={s} />
      </div>
    </button>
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
    onSuccess: () => {
      onSaid(`Refused. ${agent} was told why and goes on another way.`);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
  return (
    <div data-testid={`inbox-ask-${a.id}`} style={{ ...card, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontFamily: SANS, fontSize: 15.5, fontWeight: 600, color: C.text, lineHeight: 1.35 }}>
        {agent} asks to run this
      </div>
      <div data-testid="inbox-ask-detail" style={{ fontFamily: MONO, fontSize: 13, color: C.text, background: C.bg,
        border: `1px solid ${C.line}`, borderRadius: 10, padding: "9px 12px", overflowWrap: "anywhere",
        overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
        {a.detail}
      </div>
      {/* which rule refused it and — a team runner's job — where and for whom,
          before the card is opened */}
      <div className="flex items-center flex-wrap" style={{ gap: "2px 8px", fontFamily: SANS, fontSize: 13.5 }}>
        <span data-testid="inbox-ask-rule" title={a.rule}
          style={{ color: "#F2A09B", overflowWrap: "anywhere" }}>{a.rule_what ? `it ${a.rule_what}` : `rule ${a.rule}`}</span>
        {a.runner !== undefined && (
          <span data-testid="inbox-ask-runner" style={{ color: C.text, overflowWrap: "anywhere", minWidth: 0 }}>
            {a.runner || "team runner"}{a.asked_for ? ` · job for ${a.asked_for}` : ""}
          </span>
        )}
      </div>
      <div className="flex items-center flex-wrap gap-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        <span style={{ overflowWrap: "anywhere" }}>{name(a.node_id, a.title)}</span>
        {a.sources.length > 0 && <span style={{ color: C.amber }}>· from {a.sources.join(", ")}</span>}
        <span style={{ color: C.dim }}>· {when(a.ts)}</span>
      </div>
      <div className="flex" style={{ gap: 8 }}>
        <button data-testid="inbox-ask-refuse" disabled={refuse.isPending} onClick={() => refuse.mutate()}
          style={btnPrimary({ flex: 1 })}>Refuse</button>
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

/** A production agent's handoff waiting on a person: opens its thread. */
/** A tree waiting for its owner: after its plan, or on a step's question —
 *  answered here, the tree goes on. */
function TreeRow({ t }: { t: InboxTree }) {
  return (
    <div data-testid={`inbox-tree-${t.job_id}`} style={{ ...card }}>
      <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, overflowWrap: "anywhere" }}>
        <span style={{ color: C.text, flex: 1, minWidth: 0 }}>{t.task}</span>
        <span style={{ color: C.dim, whiteSpace: "nowrap" }}>{when(t.ts)}</span>
        {t.tree_run && (
          <button data-testid="inbox-tree-open" onClick={() => navigate(`govern/tree/${encodeURIComponent(t.tree_run)}`)}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 12.5,
              color: C.steel, whiteSpace: "nowrap" }}>the tree →</button>
        )}
      </div>
      <TreeWait jobId={t.job_id} node={t.node} question={t.question} plan={t.plan} stopping={false} />
    </div>
  );
}

function HandoffRow({ x }: { x: InboxHandoff }) {
  const { name } = useNodeNames();
  return (
    <button data-testid={`inbox-handoff-${x.id}`} onClick={() => navigate(`handoffs/${x.id}`)}
      style={{ ...card, textAlign: "left", cursor: "pointer", color: C.text }}>
      <div className="flex items-center" style={{ gap: 8 }}>
        <div style={{ flex: 1, fontSize: 14.5, lineHeight: 1.45, overflowWrap: "anywhere" }}>{x.title || x.id}</div>
        <ChevronRight size={14} color={C.dim} />
      </div>
      <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 3 }}>
        {name(x.node_id)} · <span style={{ color: C.amber }}>{HANDOFF_WAITS[x.waits]}</span>
        {x.held > 1 && <> ({x.held})</>}<span style={{ color: C.dim }}> · {when(x.ts)}</span>
      </div>
    </button>
  );
}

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
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["coding-rules"] });
    },
  });
  return (
    <div data-testid={`inbox-suggestion-${x.id}`} style={{ ...card }}>
      <div style={{ fontSize: 14.5, color: C.text, lineHeight: 1.5, overflowWrap: "anywhere" }}>
        {SUGGEST_WHAT[x.kind]} <code style={{ fontFamily: MONO }}>{x.value}</code>
      </div>
      <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 4, overflowWrap: "anywhere" }}>
        <span style={{ color: C.amber }}>refused {x.count}×</span> in {x.sessions} session{x.sessions === 1 ? "" : "s"}
        {" · "}rule {x.rule}<span style={{ color: C.dim }}> · last {when(x.last)}</span>
      </div>
      {x.kind !== "command" && (
        <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.dim, marginTop: 3, overflowWrap: "anywhere",
          overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
          e.g. {x.example}
        </div>
      )}
      <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <button data-testid="inbox-suggestion-allow" disabled={decide.isPending} onClick={() => decide.mutate(true)}
          style={btn({ color: C.green })}>allow for the team</button>
        <button data-testid="inbox-suggestion-dismiss" disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ color: C.mut })}>don't offer again</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red, marginTop: 6 }}>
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
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
  return (
    <div ref={ref} data-testid="inbox-held-row" data-focused={focused || undefined}
      style={{ ...card, ...(focused ? focusRing : {}) }}>
      <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginBottom: 6, overflowWrap: "anywhere" }}>
        <span style={{ color: C.text }}>{m.from_node ? name(m.from_node, m.from_title) : m.from_title || "agent"}</span>
        {" → "}
        <span style={{ color: C.text }}>{name(m.node_id, m.title)}</span>
        <span style={{ color: C.dim }}> · {when(m.ts)}</span>
      </div>
      <div style={{ fontSize: 14.5, color: C.text, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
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
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px" })}>Let through</button>
        <button data-testid="inbox-held-dismiss" disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ padding: "8px 14px" })}>Dismiss</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red, marginTop: 6 }}>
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
    onSuccess: (out) => {
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["pair-requests"] });
      void qc.invalidateQueries({ queryKey: ["pairs"] });
      if (out.token) navigate(`pair/${out.token}`);
    },
  });
  return (
    <div ref={ref} data-testid="inbox-pair-row" data-focused={focused || undefined}
      style={{ ...card, ...(focused ? focusRing : {}) }}>
      <div style={{ fontFamily: SANS, fontSize: 13.5, color: C.text, overflowWrap: "anywhere" }}>
        {r.by} <span style={{ color: C.mut }}>asks to pair on</span> {name(r.node_id, r.title)}
        <span style={{ color: C.dim }}> · {when(r.ts)}</span>
      </div>
      <div className="flex gap-2 flex-wrap" style={{ marginTop: 10 }}>
        <button disabled={decide.isPending} onClick={() => decide.mutate(true)}
          style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px" })}>Let in</button>
        <button disabled={decide.isPending} onClick={() => decide.mutate(false)}
          style={btn({ padding: "8px 14px" })}>Decline</button>
      </div>
      {decide.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red, marginTop: 6 }}>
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
};

function IncidentRow({ i }: { i: IncidentItem }) {
  const { name } = useNodeNames();
  const qc = useQueryClient();
  const settle = useMutation({
    // the card is the group: settling it settles every call in it
    mutationFn: () => api.setIncidentStatus(i.id, "looked_at"),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["incidents"] });
    },
  });
  const title = i.kind === "made_up" ? incidentWhat(i.what) : i.what;
  return (
    <div style={{ ...card }}>
      <div className="flex items-start" style={{ gap: 8 }}>
        <button data-testid="inbox-incident"
          // the Incidents tab narrows to this agent's: the incident is at the top of it
          onClick={() => navigate("evidence", { agent: i.node_id })}
          style={{ background: "none", border: "none", padding: 0, flex: 1, minWidth: 0, textAlign: "left",
            cursor: "pointer" }}>
          <div style={{ fontFamily: SANS, fontSize: 13.5, color: C.text, fontWeight: 700, overflowWrap: "anywhere" }}>
            {title}{i.count > 1 ? ` ×${i.count}` : ""}
          </div>
          <div style={{ fontFamily: SANS, fontSize: 12.5, color: C.mut, marginTop: 4, overflowWrap: "anywhere" }}>
            {KIND_WORDS[i.kind] ?? i.kind} · {i.where || name(i.node_id)}{i.ts ? ` · ${when(i.ts)}` : ""}
          </div>
        </button>
        <button data-testid="inbox-incident-settle" disabled={settle.isPending} onClick={() => settle.mutate()}
          style={{ ...btn({ padding: "6px 12px" }), whiteSpace: "nowrap" }}>Mark as handled</button>
      </div>
      {settle.isError && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 12.5, color: C.red, marginTop: 6 }}>
          {errorWords((settle.error as Error).message)}
        </div>
      )}
    </div>
  );
}

function ObservedLine({ o }: { o: InboxObserved }) {
  const qc = useQueryClient();
  const settle = useMutation({
    mutationFn: () => Promise.all(o.ids.map((id) => api.setIncidentStatus(id, "looked_at"))),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["incidents"] });
    },
  });
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div data-testid="inbox-observed-line" className="flex items-center flex-wrap"
      style={{ gap: 6, fontFamily: SANS, fontSize: 12.5, color: C.dim, lineHeight: 1.5 }}>
      <span style={{ overflowWrap: "anywhere", minWidth: 0 }}>
        observe mode: {o.count} {o.count === 1 ? "call" : "calls"} would have been refused in {o.where}
        {o.day && o.day !== today ? ` on ${new Date(`${o.day}T12:00:00`).toLocaleDateString()}` : ""}
      </span>
      <button data-testid="inbox-observed-review"
        onClick={() => navigate("evidence", { agent: o.node_id, kind: "would_refuse" })}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel,
          fontFamily: SANS, fontSize: 12.5 }}>review →</button>
      <button data-testid="inbox-observed-dismiss" disabled={settle.isPending} onClick={() => settle.mutate()}
        style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim,
          fontFamily: SANS, fontSize: 12.5, textDecoration: "underline" }}>dismiss</button>
    </div>
  );
}
