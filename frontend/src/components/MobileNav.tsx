// The phone's navigation: a bottom tab bar instead of the header's row of
// sections, which wrapped to three lines on a 390px screen.
//   coding: Home · Inbox · Sessions · More; production: Home · Inbox · Fleet · Incidents · More
// "Ещё" opens a sheet with the rest of the person's menu and Settings. The
// desktop layout (header row from 768px, sidebar from 1000px) is unchanged.
import { useEffect, useState } from "react";
import { AlertTriangle, ChevronRight, Ellipsis, House, Inbox as InboxIcon, Network, Settings as SettingsIcon, SquareTerminal, X } from "lucide-react";
import { C, MONO, SANS } from "../theme";
import { navigate } from "../router";

export interface NavItem { key: string; label: string; hint: string; short?: string }

const BAR: { key: string; label: string; Icon: typeof InboxIcon }[] = [
  { key: "home", label: "Home", Icon: House },
  { key: "inbox", label: "Inbox", Icon: InboxIcon },
  { key: "sessions", label: "Sessions", Icon: SquareTerminal },
  { key: "govern", label: "Fleet", Icon: Network },
  { key: "evidence", label: "Incidents", Icon: AlertTriangle },
];

/** Height of the bar above the safe area; pages pad their bottom by it. */
export const BAR_HEIGHT = 58;

export default function MobileNav({ items, active, badges, quiet = [], bar: keys, top, scope }: {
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
}) {
  const [open, setOpen] = useState(false);
  // the bar's sections in the order the journey gives them
  const bar = keys.map((k) => BAR.find((b) => b.key === k)).filter((b): b is (typeof BAR)[number] => !!b);
  const sections = items.filter((i) => !bar.some((b) => b.key === i.key));
  const rest = sections;
  // what the sheet holds counts on More: new incidents are not lost off the bar
  const moreN = rest.reduce((n, i) => n + (badges[i.key] ?? 0), 0);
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
                <Icon size={20} style={{ color: on ? C.text : C.mut }} />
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
        <button data-testid="bar-more" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={moreN > 0 ? `More, ${moreN}` : "More"}
          aria-current={moreActive ? "page" : undefined} style={tab(moreActive || open)}>
          <span style={{ position: "relative", display: "flex" }}>
            <Ellipsis size={20} style={{ color: moreActive || open ? C.text : C.mut }} />
            {moreN > 0 && (
              <span data-testid="bar-badge-more" aria-hidden="true" style={{
                position: "absolute", top: -6, left: 13, minWidth: 16, height: 16, borderRadius: 12,
                padding: "0 4px", background: C.amber, color: C.bg,
                fontSize: 10.5, fontWeight: 700, lineHeight: "16px", textAlign: "center",
              }}>{moreN > 99 ? "99+" : moreN}</span>
            )}
          </span>
          <span>More</span>
        </button>
      </nav>
      {open && (
        <div onClick={() => setOpen(false)} className="fade-in" style={{
          position: "fixed", inset: 0, zIndex: 45, background: "var(--axor-overlay)",
        }}>
          <div role="dialog" aria-label="more sections" data-testid="more-sheet" onClick={(e) => e.stopPropagation()}
            className="sheet-in" style={{
              position: "absolute", left: 0, right: 0, bottom: 0, background: C.panel,
              borderTop: `1px solid ${C.line}`, borderRadius: "20px 20px 0 0",
              maxHeight: "80dvh", overflowY: "auto",
              padding: `8px 0 calc(${BAR_HEIGHT + 10}px + env(safe-area-inset-bottom))`,
            }}>
            <div aria-hidden="true" style={{ width: 36, height: 4, borderRadius: 2, background: "var(--axor-border-strong)",
              margin: "0 auto 8px" }} />
            <div className="flex items-center justify-between" style={{ padding: "4px 18px 12px",
              borderBottom: "1px solid var(--axor-divider)" }}>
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
      background: on ? "color-mix(in srgb, var(--axor-accent) 8%, transparent)" : "none", border: "none", borderBottom: "1px solid var(--axor-divider)",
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
      <ChevronRight size={16} style={{ color: C.dim, flex: "none" }} />
    </button>
  );
}
