// The phone's navigation: a bottom tab bar instead of the header's row of
// sections, which wrapped to three lines on a 390px screen.
//   coding: Inbox · Sessions · More; production: Inbox · Agents · Incidents · More
// "Ещё" opens a sheet with the rest of the person's menu and Settings. The
// desktop layout (header row from 768px, sidebar from 1000px) is unchanged.
import { useEffect, useState } from "react";
import { AlertTriangle, Bot, ChevronRight, Ellipsis, Inbox as InboxIcon, Puzzle, Settings as SettingsIcon, SquareTerminal, X } from "lucide-react";
import { C, MONO, SANS } from "../theme";
import { navigate } from "../router";

export interface NavItem { key: string; label: string; hint: string; short?: string }

const BAR: { key: string; label: string; Icon: typeof InboxIcon }[] = [
  { key: "inbox", label: "Inbox", Icon: InboxIcon },
  { key: "sessions", label: "Sessions", Icon: SquareTerminal },
  { key: "govern", label: "Agents", Icon: Bot },
  { key: "evidence", label: "Incidents", Icon: AlertTriangle },
  { key: "skills", label: "Skills", Icon: Puzzle },
];

/** Height of the bar above the safe area; pages pad their bottom by it. */
export const BAR_HEIGHT = 58;

export default function MobileNav({ items, active, badges, quiet = [], bar: keys, top, scope, extra = [], extraTitle = "Agents" }: {
  /** the person's menu (their journey's sections) */
  items: NavItem[];
  /** the section lit now (a route's parent tab) */
  active: string;
  badges: Partial<Record<string, number>>;
  /** tabs whose number is only to look at, nobody waiting: a quieter badge */
  quiet?: string[];
  /** which sections the bar shows (the journey's), besides "more" */
  bar: string[];
  /** the coding / production switch, at the top of the sheet */
  top?: React.ReactNode;
  /** "show everything / fewer", under the sheet's list */
  scope?: React.ReactNode;
  /** more places for the sheet, after the menu's sections (Agents' own views) */
  extra?: NavItem[];
  /** their group's heading: Agents — or Sessions, a coding menu having no Agents */
  extraTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const has = new Set(items.map((i) => i.key));
  const bar = BAR.filter((b) => has.has(b.key) && keys.includes(b.key));
  const sections = items.filter((i) => !bar.some((b) => b.key === i.key));
  const rest = [...sections, ...extra];
  const moreActive = active === "settings" || rest.some((i) => i.key === active);

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const away = () => setOpen(false);
    document.addEventListener("keydown", esc);
    window.addEventListener("hashchange", away);
    return () => {
      document.removeEventListener("keydown", esc);
      window.removeEventListener("hashchange", away);
    };
  }, [open]);

  const tab = (on: boolean): React.CSSProperties => ({
    flex: "1 1 0", minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
    gap: 3, background: "none", border: "none", cursor: "pointer", padding: "6px 2px 4px", position: "relative",
    color: on ? C.text : C.mut, fontFamily: SANS, fontSize: 11.5, fontWeight: on ? 600 : 400,
    WebkitTapHighlightColor: "transparent",
  });

  return (
    <>
      <nav data-testid="bottom-bar" aria-label="sections" style={{
        position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 40, background: C.bg,
        borderTop: `1px solid ${C.line}`, display: "flex",
        height: `calc(${BAR_HEIGHT}px + env(safe-area-inset-bottom))`,
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)",
      }}>
        {bar.map(({ key, label, Icon }) => {
          const on = active === key;
          const n = badges[key] ?? 0;
          return (
            <button key={key} data-testid={`bar-${key}`} onClick={() => navigate(key)}
              aria-current={on ? "page" : undefined}
              aria-label={n > 0 ? `${label}, ${n}` : label} style={tab(on)}>
              <span style={{ position: "relative", display: "flex" }}>
                <Icon size={20} color={on ? C.text : C.mut} />
                {n > 0 && (
                  <span data-testid={`bar-badge-${key}`} data-quiet={quiet.includes(key) || undefined} aria-hidden="true" style={{
                    position: "absolute", top: -6, left: 13, minWidth: 16, height: 16, borderRadius: 12,
                    padding: "0 4px", background: quiet.includes(key) ? C.steel : key === "evidence" ? C.amber : C.red, color: C.bg,
                    fontSize: 10.5, fontWeight: 700, lineHeight: "16px", textAlign: "center",
                  }}>{n > 99 ? "99+" : n}</span>
                )}
              </span>
              <span style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {label}
              </span>
            </button>
          );
        })}
        <button data-testid="bar-more" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          aria-current={moreActive ? "page" : undefined} style={tab(moreActive || open)}>
          <Ellipsis size={20} color={moreActive || open ? C.text : C.mut} />
          <span>More</span>
        </button>
      </nav>
      {open && (
        <div onClick={() => setOpen(false)} className="fade-in" style={{
          position: "fixed", inset: 0, zIndex: 45, background: "rgba(0,0,0,0.5)",
        }}>
          <div role="dialog" aria-label="more sections" data-testid="more-sheet" onClick={(e) => e.stopPropagation()}
            className="sheet-in" style={{
              position: "absolute", left: 0, right: 0, bottom: 0, background: C.panel,
              borderTop: `1px solid ${C.line}`, borderRadius: "20px 20px 0 0",
              maxHeight: "80dvh", overflowY: "auto",
              padding: `8px 0 calc(${BAR_HEIGHT + 10}px + env(safe-area-inset-bottom))`,
            }}>
            <div aria-hidden="true" style={{ width: 36, height: 4, borderRadius: 2, background: "#3A404D",
              margin: "0 auto 8px" }} />
            <div className="flex items-center justify-between" style={{ padding: "4px 18px 12px",
              borderBottom: "1px solid #20242D" }}>
              <span style={{ fontFamily: SANS, fontSize: 18, fontWeight: 700, color: C.text }}>More</span>
              <button aria-label="close" onClick={() => setOpen(false)}
                style={{ background: "none", border: "none", color: C.mut, cursor: "pointer", padding: 4 }}>
                <X size={16} />
              </button>
            </div>
            {top}
            {sections.map((i) => (
              <SheetItem key={i.key} label={i.label} hint={i.short || i.hint} on={active === i.key}
                onClick={() => { setOpen(false); navigate(i.key); }} />
            ))}
            <SheetItem label="Settings" hint="Workspace, keys, alerts, app lock" on={active === "settings"}
              icon={<SettingsIcon size={14} />} onClick={() => { setOpen(false); navigate("settings"); }} />
            {/* Agents' own views: a short group under the sections, one line each */}
            {extra.length > 0 && (
              <div data-testid="more-sheet-agents" style={{ padding: "14px 18px 4px" }}>
                <div style={{ fontFamily: SANS, fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", color: C.dim,
                  textTransform: "uppercase", marginBottom: 4 }}>{extraTitle}</div>
                {extra.map((i) => (
                  <button key={i.key} aria-label={i.label} title={i.short || i.hint}
                    aria-current={active === i.key ? "page" : undefined}
                    onClick={() => { setOpen(false); navigate(i.key); }}
                    style={{ display: "flex", alignItems: "center", width: "100%", textAlign: "left", cursor: "pointer",
                      background: "none", border: "none", padding: "9px 0", fontFamily: SANS, fontSize: 15,
                      color: C.text, fontWeight: active === i.key ? 600 : 400 }}>
                    <span style={{ flex: 1 }}>{i.label}</span>
                    <ChevronRight size={15} color="#6B7280" />
                  </button>
                ))}
              </div>
            )}
            {scope}
          </div>
        </div>
      )}
    </>
  );
}

function SheetItem({ label, hint, on, icon, onClick }: {
  label: string; hint: string; on: boolean; icon?: React.ReactNode; onClick: () => void;
}) {
  return (
    <button onClick={onClick} aria-current={on ? "page" : undefined} aria-label={label} title={hint} style={{
      display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", cursor: "pointer",
      background: on ? "rgba(124,156,255,0.08)" : "none", border: "none", borderBottom: "1px solid #20242D",
      padding: "12px 18px",
    }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 15, color: C.text, fontWeight: on ? 600 : 500 }}>
          {icon}{label}
        </span>
        <span style={{ display: "block", fontFamily: SANS, fontSize: 13, color: C.dim, lineHeight: 1.45, marginTop: 1 }}>
          {hint}
        </span>
      </span>
      <ChevronRight size={16} color="#6B7280" style={{ flex: "none" }} />
    </button>
  );
}
