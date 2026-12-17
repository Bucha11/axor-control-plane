// The header's bell: what the plane told this person (and the whole workspace),
// kept by the server (routers/notices_api) — also for someone who never turned
// push on. Opening it marks everything up to now seen.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell as BellIcon } from "lucide-react";
import { api } from "../api";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, SANS } from "../theme";
import { localTime } from "../time";

export default function Bell() {
  const email = useApp((s) => s.identityEmail);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // where the panel opens: under the bell, its right edge on the bell's but never
  // past the screen's — on a phone the bell is not at the edge, so a panel hung
  // off it went out of sight on the left
  const [at, setAt] = useState({ top: 0, right: 12 });
  // what was seen when it opened: what is new stays marked while it is open
  const [seenAtOpen, setSeenAtOpen] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const q = useQuery({ queryKey: ["notices"], queryFn: api.notices, enabled: !!email, refetchInterval: 60_000 });
  const seen = useMutation({ mutationFn: api.noticesSeen, onSuccess: () => qc.invalidateQueries({ queryKey: ["notices"] }) });
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!email) return null;
  const notices = q.data?.notices ?? [];
  const unread = q.data?.unread ?? 0;
  const toggle = () => {
    setOpen(!open);
    if (open) return;
    const r = button.current!.getBoundingClientRect();
    const w = window.innerWidth, width = Math.min(360, w - 24);
    setAt({ top: r.bottom + 8, right: Math.min(Math.max(12, w - r.right), w - 12 - width) });
    setSeenAtOpen(q.data?.seen ?? "");
    // seen up to the newest one shown, not the server's now: one kept meanwhile stays new
    if (unread > 0 && notices[0]) seen.mutate(notices[0].ts);
  };
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button ref={button} data-testid="bell" onClick={toggle} aria-label={unread ? `notifications, ${unread} new` : "notifications"}
        aria-expanded={open} title="Notifications" style={{
          position: "relative", display: "flex", alignItems: "center", justifyContent: "center",
          width: 36, height: 36, borderRadius: 8, background: "none", cursor: "pointer",
          border: `1px solid ${C.line}`, color: C.mut,
        }}>
        <BellIcon size={16} />
        {unread > 0 && (
          <span data-testid="bell-count" style={{
            position: "absolute", top: -4, right: -4, minWidth: 18, height: 18, padding: "0 5px",
            borderRadius: 9, background: C.red, color: "#fff", fontFamily: SANS, fontSize: 11,
            fontWeight: 700, lineHeight: "18px", textAlign: "center",
          }}>{unread > 99 ? "99+" : unread}</span>
        )}
      </button>
      {open && (
        <div data-testid="bell-panel" role="dialog" aria-label="Notifications" style={{
          position: "fixed", right: at.right, top: at.top, width: "min(360px, calc(100vw - 24px))",
          maxHeight: `min(420px, calc(100dvh - ${at.top + 12}px))`, overflowWrap: "anywhere",
          overflowY: "auto", background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
          boxShadow: "0 8px 24px var(--axor-shadow)", zIndex: 40, fontFamily: SANS,
        }}>
          <div style={{ padding: "12px 14px", borderBottom: `1px solid ${C.line}`, fontSize: 14, fontWeight: 700, color: C.text }}>
            Notifications
          </div>
          {notices.length === 0 && (
            <div data-testid="bell-empty" style={{ padding: 16, fontSize: 13, color: C.mut }}>
              Nothing yet. What needs you shows up here, and on your phone once push is on.
            </div>
          )}
          {notices.map((n) => (
            <button key={n.id} data-testid="bell-item" onClick={() => {
              setOpen(false);
              // a push's url is a page of this app ("/#/inbox"); anything else opens the Inbox
              navigate(/^\/?#\//.test(n.url) ? n.url.replace(/^\/?#\//, "") : "inbox");
            }} style={{
              display: "block", width: "100%", textAlign: "left", padding: "10px 14px", cursor: "pointer",
              background: n.ts > seenAtOpen ? "color-mix(in srgb, var(--axor-info) 8%, transparent)" : "none",
              border: "none", borderBottom: `1px solid ${C.line}`,
            }}>
              <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: C.text }}>{n.title}</span>
                <span style={{ fontSize: 12, color: C.dim, whiteSpace: "nowrap" }}>{localTime(n.ts)}</span>
              </div>
              {n.body && <div style={{ fontSize: 13, color: C.mut, marginTop: 2 }}>{n.body}</div>}
              {n.everyone && <div style={{ fontSize: 12, color: C.dim, marginTop: 2 }}>to the whole workspace</div>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
