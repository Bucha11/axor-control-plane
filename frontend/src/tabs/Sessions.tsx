// Sessions — watch and drive coding-agent sessions (Claude Code / Codex) that
// run in terminals on the owner's machines, through the plane's relay.
// Phase 1.0 prototype of docs/mobile-app-v0.2.md (§3, §8.3); the wire contract
// is docs/remote-sessions-protocol-v0.1.md (long-poll JSON, no SSE).
//
// Data flow: the host list comes from GET /v1/remote/hosts, an open session's
// history from GET …/sessions/{id}; after that one long-poll loop on
// /v1/remote/feed keeps both live. Input goes out as POST …/send commands; their
// outcome comes back in the feed as `result` frames.
//
// UI strings are Russian: this feature's audience reads Russian.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, Loader2, Plus, X } from "lucide-react";
import {
  api, RemoteAgent, RemoteCommand, RemoteEvent, RemoteFrame, RemoteHost, RemoteKey, RemoteSession,
  RemoteStatus,
} from "../api";
import { navigate } from "../router";
import { errorWords } from "../refusal";
import { C, MONO, btn } from "../theme";

// ── helpers ──────────────────────────────────────────────────────────────────

const STATUS: Record<RemoteStatus, { label: string; color: string }> = {
  working: { label: "работает", color: C.steel },
  waiting: { label: "ждёт вас", color: C.amber },
  permission: { label: "ждёт разрешения", color: C.red },
  ended: { label: "закончена", color: C.dim },
  unknown: { label: "неизвестно", color: C.dim },
};

const AGENT_LABEL: Record<RemoteAgent, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** Sessions that need the owner come first, then live ones, then the rest. */
function statusRank(s: RemoteStatus): number {
  return s === "waiting" || s === "permission" ? 0 : s === "working" ? 1 : s === "unknown" ? 2 : 3;
}

function sortSessions(list: RemoteSession[]): RemoteSession[] {
  return [...list].sort((a, b) =>
    statusRank(a.status) - statusRank(b.status) || (b.updated ?? "").localeCompare(a.updated ?? ""));
}

function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function sessionTitle(s: RemoteSession): string {
  return s.title || basename(s.cwd) || s.session_id;
}

/** Append events not seen yet (by id), keeping arrival order. */
function mergeEvents(prev: RemoteEvent[], incoming: RemoteEvent[]): RemoteEvent[] {
  if (!incoming.length) return prev;
  const seen = new Set(prev.map((e) => e.id));
  const add = incoming.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
  return add.length ? [...prev, ...add] : prev;
}

function errText(e: unknown): string {
  return errorWords((e as Error | null)?.message ?? "запрос не прошёл");
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return on;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

const BACKOFF = [1000, 2000, 5000];

const label: React.CSSProperties = {
  fontFamily: MONO, fontSize: 10.5, color: C.dim, letterSpacing: "0.1em",
};

const field: React.CSSProperties = {
  width: "100%", background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 6, color: C.text,
  fontFamily: MONO, fontSize: 12.5, padding: "8px 10px", outline: "none",
};

function chip(on: boolean, color: string = C.steel): React.CSSProperties {
  return {
    background: on ? "rgba(127,168,204,0.12)" : "none", border: `1px solid ${on ? color : C.line}`,
    color: on ? C.text : C.mut, borderRadius: 999, padding: "3px 10px", fontFamily: MONO, fontSize: 11,
    cursor: "pointer", whiteSpace: "nowrap",
  };
}

// ── page ─────────────────────────────────────────────────────────────────────

interface Toast { id: number; text: string }

/** `machine` + `session` (from #/sessions/<machine>/<session>) open a session;
 *  `machine === "new"` with no session opens the new-session form. */
export default function Sessions({ machine, session }: { machine?: string; session?: string }) {
  const narrow = useMedia("(max-width: 767px)");
  const [hosts, setHosts] = useState<RemoteHost[] | null>(null);
  const [hostsError, setHostsError] = useState<unknown>(null);
  const [events, setEvents] = useState<RemoteEvent[]>([]);
  const [screen, setScreen] = useState<string | null>(null);
  const [detailSession, setDetailSession] = useState<RemoteSession | null>(null);
  const [detailState, setDetailState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [detailError, setDetailError] = useState<unknown>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [feedDown, setFeedDown] = useState(false);

  const isNew = machine === "new" && !session;
  const openKey = machine && session ? { machine, session } : null;
  // the feed loop reads the open session through a ref: it outlives renders
  const openRef = useRef(openKey);
  openRef.current = openKey;

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 8000);
  }, []);

  const loadHosts = useCallback(() => {
    api.remoteHosts()
      .then((r) => { setHosts(r.hosts); setHostsError(null); })
      .catch((e) => setHostsError(e));
  }, []);

  useEffect(() => { loadHosts(); }, [loadHosts]);

  // ── the open session's history ────────────────────────────────────────────
  // a different session (or none) starts from nothing
  useEffect(() => {
    setEvents([]); setScreen(null); setDetailSession(null); setDetailState("idle"); setDetailError(null);
  }, [machine, session]);
  // (re)load the history: on open, and on a feed reset or a retry
  useEffect(() => {
    if (!machine || !session) return;
    let live = true;
    setDetailState("loading");
    api.remoteSession(machine, session)
      .then((d) => {
        if (!live) return;
        // frames that arrived while the history loaded are kept after it
        setEvents((prev) => mergeEvents(d.events, prev));
        setScreen((s) => d.screen ?? s);
        setDetailSession(d.session);
        setDetailState("ready");
        setDetailError(null);
      })
      .catch((e) => { if (live) { setDetailError(e); setDetailState("error"); } });
    return () => { live = false; };
  }, [machine, session, reloadTick]);

  // ── live updates: one long-poll loop for the page ─────────────────────────
  const applyFrame = useCallback((machineId: string, frame: RemoteFrame) => {
    const open = openRef.current;
    switch (frame.type) {
      case "sessions":
        setHosts((prev) => {
          const list = prev ?? [];
          const i = list.findIndex((h) => h.machine_id === machineId);
          if (i < 0) {
            return [...list, { machine_id: machineId, host: machineId, online: true,
              last_seen: new Date().toISOString(), sessions: frame.sessions,
              terminals: frame.terminals ?? [] }];
          }
          const next = [...list];
          // a frame from the host means it is up right now
          next[i] = { ...next[i], online: true, sessions: frame.sessions,
            terminals: frame.terminals ?? next[i].terminals };
          return next;
        });
        break;
      case "chat":
        if (open && open.machine === machineId && open.session === frame.session) {
          setEvents((prev) => (frame.reset ? mergeEvents([], frame.events) : mergeEvents(prev, frame.events)));
        }
        break;
      case "screen":
        if (open && open.machine === machineId && open.session === frame.session) setScreen(frame.text);
        break;
      case "result":
        if (!frame.ok) toast(`команда #${frame.ref} не выполнена: ${frame.error || "ошибка на машине"}`);
        break;
    }
  }, [toast]);

  useEffect(() => {
    const ctl = new AbortController();
    const { signal } = ctl;
    void (async () => {
      let after = 0;
      let first = true;
      let fails = 0;
      while (!signal.aborted) {
        const started = Date.now();
        try {
          const r = await api.remoteFeed(after, 25, signal);
          if (signal.aborted) return;
          fails = 0;
          setFeedDown(false);
          if (r.reset) {
            // we fell behind the relay's buffer: reread everything
            loadHosts();
            setReloadTick((t) => t + 1);
          } else if (first) {
            // the first answer (after=0) only says where the feed is now;
            // reread the list so nothing between the two reads is missed
            loadHosts();
          }
          first = false;
          for (const it of r.items) applyFrame(it.machine_id, it.frame);
          after = r.next;
          // after=0 is "the first request" to the plane, which answers at once:
          // never spin on an empty, instant answer
          if (!r.items.length && Date.now() - started < 500) await sleep(1000, signal);
        } catch {
          if (signal.aborted) return;
          setFeedDown(fails >= 1);
          await sleep(BACKOFF[Math.min(fails, BACKOFF.length - 1)], signal);
          fails += 1;
        }
      }
    })();
    return () => ctl.abort();
  }, [applyFrame, loadHosts]);

  // ── derived ───────────────────────────────────────────────────────────────
  const openHost = openKey ? hosts?.find((h) => h.machine_id === openKey.machine) : undefined;
  const openSession = (openKey && openHost?.sessions.find((s) => s.id === openKey.session)) || detailSession;

  const send = useCallback(async (machineId: string, cmd: RemoteCommand): Promise<boolean> => {
    try {
      await api.remoteSend(machineId, cmd);
      return true;
    } catch (e) {
      toast(errText(e));
      return false;
    }
  }, [toast]);

  // ── layout ────────────────────────────────────────────────────────────────
  const list = (
    <SessionList hosts={hosts} error={hostsError} retry={loadHosts} openKey={openKey}
      feedDown={feedDown} />
  );
  const right = isNew ? (
    <NewSession hosts={hosts ?? []} send={send} />
  ) : openKey ? (
    <SessionView key={`${openKey.machine}/${openKey.session}`} machineId={openKey.machine}
      host={openHost} session={openSession ?? null} events={events} screen={screen}
      state={detailState} error={detailError} retry={() => setReloadTick((t) => t + 1)}
      send={send} narrow={narrow} />
  ) : null;

  const paneHeight = "calc(100vh - 150px)";

  return (
    <div data-testid="sessions" style={{ maxWidth: 1200, margin: "0 auto", position: "relative" }}>
      {narrow ? (
        right ? (
          // a phone: the open session takes the whole screen, like an app —
          // under the site's header the composer fell below the fold
          <div data-testid="sessions-fullscreen" style={{ position: "fixed", inset: 0, zIndex: 50,
            background: C.bg, height: "100dvh", display: "flex", flexDirection: "column",
            padding: "12px 12px calc(12px + env(safe-area-inset-bottom))" }}>
            <button onClick={() => navigate("sessions")} data-testid="sessions-back"
              style={btn({ alignSelf: "flex-start", marginBottom: 10, padding: "4px 10px" })}>
              <ArrowLeft size={13} /> к списку
            </button>
            <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{right}</div>
          </div>
        ) : list
      ) : (
        <div style={{ display: "flex", gap: 16, height: paneHeight, minHeight: 480 }}>
          <div style={{ width: 360, flexShrink: 0, overflowY: "auto", paddingRight: 4 }}>{list}</div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column",
            border: `1px solid ${C.line}`, borderRadius: 8, background: C.panel2, padding: 12 }}>
            {right ?? (
              <div style={{ margin: "auto", fontFamily: MONO, fontSize: 12, color: C.dim, textAlign: "center" }}>
                выберите сессию слева или запустите новую
              </div>
            )}
          </div>
        </div>
      )}
      {toasts.length > 0 && (
        <div role="alert" style={{ position: "fixed", left: "50%", bottom: 16, transform: "translateX(-50%)",
          zIndex: 60, display: "flex", flexDirection: "column", gap: 6, width: "min(520px, calc(100vw - 24px))" }}>
          {toasts.map((t) => (
            <div key={t.id} data-testid="sessions-toast" className="flex items-start gap-2"
              style={{ background: C.panel, border: `1px solid ${C.red}`, borderRadius: 8, padding: "8px 10px",
                fontFamily: MONO, fontSize: 12, color: C.text, lineHeight: 1.5,
                boxShadow: "0 8px 24px rgba(0,0,0,0.35)" }}>
              <span style={{ flex: 1 }}>{t.text}</span>
              <button aria-label="закрыть" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}
                style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", padding: 0 }}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── list ─────────────────────────────────────────────────────────────────────

function SessionList({ hosts, error, retry, openKey, feedDown }: {
  hosts: RemoteHost[] | null; error: unknown; retry: () => void;
  openKey: { machine: string; session: string } | null; feedDown: boolean;
}) {
  const [profile, setProfile] = useState<string | null>(null);
  const profiles = useMemo(() => {
    const seen = new Map<string, string | null>();
    for (const h of hosts ?? []) for (const s of h.sessions) {
      if (s.profile && !seen.has(s.profile)) seen.set(s.profile, s.profile_color);
    }
    return [...seen.entries()];
  }, [hosts]);

  return (
    <div data-testid="sessions-list">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div style={{ ...label, fontSize: 11 }}>СЕССИИ</div>
        <button data-testid="sessions-new" onClick={() => navigate("sessions/new")}
          style={btn({ padding: "4px 10px", color: C.text })}>
          <Plus size={13} /> Новая сессия
        </button>
      </div>
      {feedDown && (
        <div style={{ fontFamily: MONO, fontSize: 11, color: C.amber, marginBottom: 8 }}>
          нет связи с плейном, переподключаюсь…
        </div>
      )}
      {profiles.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-3" role="group" aria-label="фильтр профилей">
          <button onClick={() => setProfile(null)} aria-pressed={profile === null} style={chip(profile === null)}>
            Все
          </button>
          {profiles.map(([name, color]) => (
            <button key={name} onClick={() => setProfile(name)} aria-pressed={profile === name}
              style={chip(profile === name, color ?? C.steel)}>
              <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 7, marginRight: 6,
                background: color ?? C.mut }} />
              {name}
            </button>
          ))}
        </div>
      )}
      {error != null && hosts == null && (
        <div role="alert" className="flex items-center gap-2 flex-wrap"
          style={{ fontFamily: MONO, fontSize: 12, color: C.text, border: `1px solid ${C.red}`, borderRadius: 8,
            padding: "8px 10px", marginBottom: 10 }}>
          <span style={{ flex: 1 }}>не удалось загрузить машины: {errText(error)}</span>
          <button onClick={retry} style={btn({ padding: "3px 10px" })}>повторить</button>
        </div>
      )}
      {hosts == null && error == null && (
        <div className="flex items-center gap-2" style={{ fontFamily: MONO, fontSize: 12, color: C.mut }}>
          <Loader2 size={13} className="animate-spin" /> загрузка…
        </div>
      )}
      {hosts != null && hosts.length === 0 && (
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.mut, lineHeight: 1.6 }}>
          Пока нет ни одной машины. Запустите на ноутбуке <span style={{ color: C.text }}>axor-wrap host</span>,
          и его сессии появятся здесь.
        </div>
      )}
      {(hosts ?? []).map((h) => {
        const shown = sortSessions(h.sessions.filter((s) => profile === null || s.profile === profile));
        return (
          <div key={h.machine_id} style={{ marginBottom: 16 }} data-testid={`sessions-host-${h.machine_id}`}>
            <div className="flex items-center gap-2" style={{ marginBottom: 6 }}>
              <span style={{ width: 7, height: 7, borderRadius: 7, background: h.online ? C.green : C.dim }} />
              <span style={{ fontFamily: MONO, fontSize: 12, color: C.text, fontWeight: 700 }}>{h.host || h.machine_id}</span>
              {!h.online && <span style={{ fontFamily: MONO, fontSize: 10.5, color: C.dim }}>офлайн</span>}
            </div>
            {shown.length === 0 && (
              <div style={{ fontFamily: MONO, fontSize: 11.5, color: C.dim, paddingLeft: 15 }}>
                {h.sessions.length ? "нет сессий этого профиля" : "нет сессий"}
              </div>
            )}
            <div className="flex flex-col" style={{ gap: 4 }}>
              {shown.map((s) => (
                <SessionRow key={s.id} s={s} offline={!h.online}
                  active={openKey?.machine === h.machine_id && openKey.session === s.id}
                  onOpen={() => navigate(`sessions/${encodeURIComponent(h.machine_id)}/${encodeURIComponent(s.id)}`)} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const TERMINAL_LABEL: Record<string, string> = {
  wezterm: "WezTerm", tmux: "tmux", kitty: "kitty", iterm2: "iTerm2",
  terminal_app: "Terminal.app", ghostty: "Ghostty", alacritty: "Alacritty", custom: "своя команда",
};

function ProfileChip({ s }: { s: Pick<RemoteSession, "profile" | "profile_color"> }) {
  const color = s.profile ? s.profile_color ?? C.steel : C.dim;
  return (
    <span style={{ border: `1px solid ${color}`, color: s.profile ? color : C.mut, borderRadius: 999,
      padding: "0 7px", fontFamily: MONO, fontSize: 10.5, whiteSpace: "nowrap" }}>
      {s.profile ?? "неизвестный профиль"}
    </span>
  );
}

function StatusBadge({ status }: { status: RemoteStatus }) {
  const st = STATUS[status] ?? STATUS.unknown;
  const loud = status === "waiting" || status === "permission";
  return (
    <span data-testid="session-status" style={{
      fontFamily: MONO, fontSize: 10.5, whiteSpace: "nowrap", borderRadius: 4, padding: "1px 6px",
      color: loud ? C.bg : st.color, background: loud ? st.color : "none",
      border: `1px solid ${st.color}`, fontWeight: loud ? 700 : 400,
    }}>{st.label}</span>
  );
}

function SessionRow({ s, offline, active, onOpen }: {
  s: RemoteSession; offline: boolean; active: boolean; onOpen: () => void;
}) {
  return (
    <button onClick={onOpen} aria-current={active ? "page" : undefined} data-testid={`session-row-${s.id}`}
      style={{
        display: "block", width: "100%", textAlign: "left", cursor: "pointer",
        background: active ? "rgba(127,168,204,0.10)" : C.panel, borderRadius: 8, padding: "9px 11px",
        border: `1px solid ${active ? C.steel : C.line}`, opacity: offline ? 0.6 : 1,
      }}>
      <div className="flex items-center gap-2" style={{ minWidth: 0 }}>
        <span style={{ fontFamily: MONO, fontSize: 13, color: C.text, fontWeight: 700, overflow: "hidden",
          textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>{sessionTitle(s)}</span>
        <StatusBadge status={s.status} />
      </div>
      <div className="flex items-center flex-wrap gap-2" style={{ marginTop: 5 }}>
        <span style={{ fontFamily: MONO, fontSize: 11, color: C.mut }}>{AGENT_LABEL[s.agent] ?? s.agent}</span>
        <ProfileChip s={s} />
        {s.last_tool && (
          <span style={{ fontFamily: MONO, fontSize: 11, color: C.dim }}>· {s.last_tool}</span>
        )}
        {offline && <span style={{ fontFamily: MONO, fontSize: 10.5, color: C.dim }}>· офлайн</span>}
      </div>
    </button>
  );
}

// ── session view ─────────────────────────────────────────────────────────────

const KEYS: { label: string; keys: RemoteKey[]; title: string }[] = [
  { label: "Стоп", keys: ["esc"], title: "Esc" },
  { label: "Enter", keys: ["enter"], title: "Enter" },
  { label: "Режим", keys: ["shift_tab"], title: "⇧Tab" },
  { label: "↑", keys: ["up"], title: "стрелка вверх" },
  { label: "↓", keys: ["down"], title: "стрелка вниз" },
  { label: "1", keys: ["1"], title: "1" },
  { label: "2", keys: ["2"], title: "2" },
  { label: "3", keys: ["3"], title: "3" },
  { label: "Ctrl‑C", keys: ["ctrl_c"], title: "Ctrl-C" },
];

function SessionView({ machineId, host, session, events, screen, state, error, retry, send, narrow }: {
  machineId: string; host: RemoteHost | undefined; session: RemoteSession | null;
  events: RemoteEvent[]; screen: string | null; state: "idle" | "loading" | "ready" | "error";
  error: unknown; retry: () => void;
  send: (machineId: string, cmd: RemoteCommand) => Promise<boolean>; narrow: boolean;
}) {
  const [mode, setMode] = useState<"chat" | "terminal">("chat");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const desktop = useMedia("(hover: hover) and (pointer: fine)");

  const sessionId = session?.id;
  const controllable = !!session?.controllable;
  const known = !!session?.profile;
  const canDrive = !!session && controllable && known;
  const readOnlyWhy = !session ? null
    : !known ? "только чтение: профиль сессии не опознан, ввод и содержимое не передаются"
    : !controllable ? "только чтение: сессия запущена не в поддерживаемом терминале"
    : null;

  // the screen is streamed only while the terminal view is open
  const watching = mode === "terminal" && canDrive && !!sessionId;
  useEffect(() => {
    if (!watching || !sessionId) return;
    void send(machineId, { type: "screen", session: sessionId, watch: true });
    return () => {
      void api.remoteSend(machineId, { type: "screen", session: sessionId, watch: false }).catch(() => {});
    };
  }, [watching, machineId, sessionId, send]);

  // ── auto-scroll: stick to the bottom unless the reader scrolled up ────────
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events, screen, mode]);

  const submit = async () => {
    const t = text.trim();
    if (!t || !sessionId || !canDrive || sending) return;
    setSending(true);
    const ok = await send(machineId, { type: "text", session: sessionId, text: t, submit: true });
    setSending(false);
    if (ok) { setText(""); stick.current = true; }
  };

  if (!session) {
    return (
      <div style={{ fontFamily: MONO, fontSize: 12, color: C.mut, padding: 8 }}>
        {state === "error" ? (
          <div role="alert" className="flex items-center gap-2 flex-wrap">
            <span style={{ flex: 1, color: C.text }}>не удалось открыть сессию: {errText(error)}</span>
            <button onClick={retry} style={btn({ padding: "3px 10px" })}>повторить</button>
          </div>
        ) : (
          <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> загрузка…</span>
        )}
      </div>
    );
  }

  return (
    <div data-testid="session-view" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {/* header */}
      <div style={{ paddingBottom: 8, borderBottom: `1px solid ${C.line}`, marginBottom: 8 }}>
        <div className="flex items-center gap-2 flex-wrap">
          <span style={{ fontFamily: MONO, fontSize: 14, color: C.text, fontWeight: 700 }}>{sessionTitle(session)}</span>
          <StatusBadge status={session.status} />
          <span style={{ flex: 1 }} />
          <div role="group" aria-label="режим просмотра" className="flex" style={{ gap: 4 }}>
            <button onClick={() => setMode("chat")} aria-pressed={mode === "chat"} style={chip(mode === "chat")}>Чат</button>
            <button onClick={() => setMode("terminal")} aria-pressed={mode === "terminal"}
              style={chip(mode === "terminal")}>Терминал</button>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 5 }}>
          <span style={{ fontFamily: MONO, fontSize: 11, color: C.mut }}>{AGENT_LABEL[session.agent] ?? session.agent}</span>
          <ProfileChip s={session} />
          <span style={{ fontFamily: MONO, fontSize: 11, color: C.dim }}>
            {host?.host ?? machineId}{host && !host.online ? " · офлайн" : ""}
          </span>
          <span title={session.cwd} style={{ fontFamily: MONO, fontSize: 11, color: C.dim, overflow: "hidden",
            textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>{session.cwd}</span>
        </div>
      </div>

      {/* body */}
      <div ref={scroller} onScroll={onScroll} data-testid={mode === "chat" ? "session-chat" : "session-screen"}
        style={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: mode === "terminal" ? "auto" : "hidden",
          paddingRight: 2 }}>
        {state === "error" && (
          <div role="alert" className="flex items-center gap-2 flex-wrap"
            style={{ fontFamily: MONO, fontSize: 12, color: C.text, marginBottom: 8 }}>
            <span style={{ flex: 1 }}>не удалось загрузить историю: {errText(error)}</span>
            <button onClick={retry} style={btn({ padding: "3px 10px" })}>повторить</button>
          </div>
        )}
        {mode === "chat" ? (
          <>
            {state === "loading" && events.length === 0 && (
              <span className="flex items-center gap-2" style={{ fontFamily: MONO, fontSize: 12, color: C.mut }}>
                <Loader2 size={13} className="animate-spin" /> загрузка…
              </span>
            )}
            {state !== "loading" && events.length === 0 && (
              <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim }}>
                {known ? "сообщений пока нет" : "содержимое сессии неопознанного профиля не передаётся"}
              </div>
            )}
            <div className="flex flex-col" style={{ gap: 6 }}>
              {events.map((e) => <EventRow key={e.id} e={e} />)}
            </div>
          </>
        ) : (
          <>
            {!canDrive && screen == null && (
              <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim, marginBottom: 8 }}>
                экран недоступен для этой сессии
              </div>
            )}
            {canDrive && screen == null && (
              <span className="flex items-center gap-2" style={{ fontFamily: MONO, fontSize: 12, color: C.mut }}>
                <Loader2 size={13} className="animate-spin" /> жду экран…
              </span>
            )}
            {screen != null && (
              <pre style={{ fontFamily: MONO, fontSize: narrow ? 11 : 12, lineHeight: 1.35, color: C.text,
                background: "#0c0f12", border: `1px solid ${C.line}`, borderRadius: 6, padding: 10,
                margin: 0, whiteSpace: "pre", width: "max-content", minWidth: "100%" }}>{screen}</pre>
            )}
          </>
        )}
      </div>

      {/* input */}
      <div style={{ borderTop: `1px solid ${C.line}`, paddingTop: 8, marginTop: 8 }}>
        {readOnlyWhy && (
          <div data-testid="session-readonly" style={{ fontFamily: MONO, fontSize: 11.5, color: C.amber, marginBottom: 6 }}>
            {readOnlyWhy}
          </div>
        )}
        <div className="flex flex-wrap" style={{ gap: 4, marginBottom: 6 }}>
          {KEYS.map((k) => (
            <button key={k.label} title={k.title} disabled={!canDrive}
              onClick={() => { if (sessionId) void send(machineId, { type: "keys", session: sessionId, keys: k.keys }); }}
              style={btn({ padding: "4px 9px", fontSize: 11, opacity: canDrive ? 1 : 0.4,
                cursor: canDrive ? "pointer" : "not-allowed",
                color: k.keys[0] === "esc" || k.keys[0] === "ctrl_c" ? C.red : C.mut })}>
              {k.label}
            </button>
          ))}
        </div>
        <div className="flex items-end" style={{ gap: 6 }}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} disabled={!canDrive}
            data-testid="session-input"
            placeholder={canDrive ? (desktop ? "сообщение агенту (Enter — отправить, Shift+Enter — новая строка)"
              : "сообщение агенту") : "ввод недоступен"}
            rows={narrow ? 2 : 3} maxLength={8000}
            onKeyDown={(e) => {
              if (desktop && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            style={{ ...field, resize: "vertical", flex: 1, opacity: canDrive ? 1 : 0.5 }} />
          <button data-testid="session-send" onClick={() => void submit()}
            disabled={!canDrive || sending || !text.trim()}
            style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px",
              opacity: !canDrive || !text.trim() ? 0.4 : 1 })}>
            {sending ? <Loader2 size={13} className="animate-spin" /> : null} Отправить
          </button>
        </div>
      </div>
    </div>
  );
}

function EventRow({ e }: { e: RemoteEvent }) {
  const [open, setOpen] = useState(false);
  if (e.role === "user" || e.role === "assistant") {
    const mine = e.role === "user";
    return (
      <div style={{ display: "flex", justifyContent: mine ? "flex-end" : "flex-start" }}>
        <div data-testid={`event-${e.role}`} style={{
          maxWidth: "85%", whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.5, fontSize: 13,
          background: mine ? "rgba(127,168,204,0.16)" : C.panel, color: e.is_error ? C.red : C.text,
          border: `1px solid ${e.is_error ? C.red : mine ? "rgba(127,168,204,0.35)" : C.line}`,
          borderRadius: mine ? "10px 10px 2px 10px" : "10px 10px 10px 2px", padding: "7px 10px",
        }}>{e.text}</div>
      </div>
    );
  }
  // tool calls and their results: one collapsed line, opened on demand
  const color = e.is_error ? C.red : e.role === "tool" ? C.mut : C.dim;
  const firstLine = e.text.split("\n", 1)[0];
  const more = e.text.length > firstLine.length;
  return (
    <div data-testid={`event-${e.role}`} style={{ fontFamily: MONO, fontSize: 11.5, color,
      border: `1px solid ${e.is_error ? C.red : "transparent"}`, borderRadius: 6, padding: "2px 6px" }}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open}
        style={{ display: "flex", alignItems: "center", gap: 4, width: "100%", textAlign: "left", background: "none",
          border: "none", padding: 0, cursor: "pointer", color, fontFamily: MONO, fontSize: 11.5, minWidth: 0 }}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {e.role === "tool_result" && <span style={{ flexShrink: 0 }}>↳</span>}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
          {e.role === "tool_result" && !firstLine ? (e.is_error ? "ошибка" : "результат") : firstLine}
          {!open && more ? " …" : ""}
        </span>
      </button>
      {open && (
        <pre style={{ margin: "4px 0 2px 16px", whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: MONO,
          fontSize: 11.5, color: e.is_error ? C.red : C.mut, lineHeight: 1.45 }}>{e.text}</pre>
      )}
    </div>
  );
}

// ── new session ──────────────────────────────────────────────────────────────

const DEFAULT_PROFILE = "";

function NewSession({ hosts, send }: {
  hosts: RemoteHost[]; send: (machineId: string, cmd: RemoteCommand) => Promise<boolean>;
}) {
  const online = hosts.filter((h) => h.online);
  const [machineId, setMachineId] = useState("");
  const [agent, setAgent] = useState<RemoteAgent>("claude-code");
  const [cwd, setCwd] = useState("");
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [prompt, setPrompt] = useState("");
  const [terminal, setTerminal] = useState("");     // "" = the machine decides
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  // the first online machine, until one is picked
  const chosen = online.find((h) => h.machine_id === machineId) ?? online[0];
  const cwds = useMemo(() => [...new Set((chosen?.sessions ?? []).map((s) => s.cwd).filter(Boolean))], [chosen]);
  const profiles = useMemo(() => {
    const all = new Set<string>();
    for (const h of hosts) for (const s of h.sessions) if (s.profile) all.add(s.profile);
    return [...all];
  }, [hosts]);

  const submit = async () => {
    if (!chosen || !cwd.trim() || busy) return;
    setBusy(true);
    const ok = await send(chosen.machine_id, {
      type: "spawn", agent, cwd: cwd.trim(), prompt: prompt.trim(), profile: profile || null,
      terminal: terminal || null,
    });
    setBusy(false);
    if (ok) { setDone(true); setPrompt(""); }
  };

  const row: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, marginBottom: 12 };
  return (
    <div data-testid="new-session" style={{ overflowY: "auto", maxWidth: 560 }}>
      <div style={{ fontFamily: MONO, fontSize: 14, color: C.text, fontWeight: 700, marginBottom: 14 }}>Новая сессия</div>
      {online.length === 0 ? (
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.mut, lineHeight: 1.6 }}>
          Нет машин в сети. Запустите <span style={{ color: C.text }}>axor-wrap host</span> на ноутбуке.
        </div>
      ) : (
        <>
          <label style={row}>
            <span style={label}>МАШИНА</span>
            <select value={chosen?.machine_id ?? ""} onChange={(e) => setMachineId(e.target.value)} style={field}>
              {online.map((h) => <option key={h.machine_id} value={h.machine_id}>{h.host || h.machine_id}</option>)}
            </select>
          </label>
          <div style={row}>
            <span style={label}>АГЕНТ</span>
            <div className="flex gap-1.5" role="group" aria-label="агент">
              {(["claude-code", "codex"] as RemoteAgent[]).map((a) => (
                <button key={a} onClick={() => setAgent(a)} aria-pressed={agent === a} style={chip(agent === a)}>
                  {AGENT_LABEL[a]}
                </button>
              ))}
            </div>
          </div>
          <label style={row}>
            <span style={label}>ПАПКА</span>
            <input value={cwd} onChange={(e) => setCwd(e.target.value)} list="remote-cwds"
              placeholder="/Users/me/src/project" style={field} data-testid="new-session-cwd" />
            <datalist id="remote-cwds">
              {cwds.map((c) => <option key={c} value={c} />)}
            </datalist>
          </label>
          <label style={row}>
            <span style={label}>ПРОФИЛЬ</span>
            <select value={profile} onChange={(e) => setProfile(e.target.value)} style={field}>
              <option value={DEFAULT_PROFILE}>по умолчанию</option>
              {profiles.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          {(chosen?.terminals?.length ?? 0) > 0 && (
            <label style={row}>
              <span style={label}>ТЕРМИНАЛ</span>
              <select value={terminal} onChange={(e) => setTerminal(e.target.value)} style={field}
                data-testid="new-session-terminal">
                <option value="">как обычно (решает машина)</option>
                {chosen!.terminals!.map((t) => <option key={t} value={t}>{TERMINAL_LABEL[t] ?? t}</option>)}
              </select>
            </label>
          )}
          <label style={row}>
            <span style={label}>ПРОМПТ</span>
            <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4}
              placeholder="что сделать (можно оставить пустым)" style={{ ...field, resize: "vertical" }}
              data-testid="new-session-prompt" />
          </label>
          <div className="flex items-center gap-2 flex-wrap">
            <button data-testid="new-session-submit" onClick={() => void submit()} disabled={!cwd.trim() || busy}
              style={btn({ color: C.text, borderColor: C.steel, padding: "8px 14px", opacity: !cwd.trim() ? 0.4 : 1 })}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Запустить
            </button>
            <button onClick={() => navigate("sessions")} style={btn({ padding: "8px 14px" })}>Отмена</button>
          </div>
          {done && (
            <div style={{ fontFamily: MONO, fontSize: 12, color: C.green, marginTop: 10, lineHeight: 1.6 }}>
              Команда отправлена. Сессия появится в списке, когда машина её запустит.
            </div>
          )}
        </>
      )}
    </div>
  );
}
