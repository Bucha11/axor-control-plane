// A phone's first look before the way in (AXOR Design Kit, onboarding): three
// slides, swiped or stepped through, skipped at any one. Seen once per browser.
// Swiping is the browser's own scroll snap: reduced motion gets no glide.
import { useRef, useState } from "react";
import { ShieldCheck, Users, Workflow } from "lucide-react";
import { C, SANS, btnPrimary } from "../theme";

const SEEN = "axor-intro-seen";
export const introSeen = (): boolean => { try { return localStorage.getItem(SEEN) === "1"; } catch { return true; } };

const SLIDES = [
  { Icon: Users, title: "Build together", text: "Your coding agents' sessions, on your laptop and on your phone — pair with a teammate on one." },
  { Icon: Workflow, title: "Run & scale", text: "Tree runs of many agents, on your machine or a runner of the team's." },
  { Icon: ShieldCheck, title: "Keep control", text: "One policy for every agent: what they may read, send and run — and what needs you." },
];

export default function IntroCarousel({ onDone }: { onDone: () => void }) {
  const [at, setAt] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  // while Next or a dot glides the track to a slide, its scrolling is not a swipe
  const glideTo = useRef<number | null>(null);
  const done = () => { try { localStorage.setItem(SEEN, "1"); } catch { /* private mode: shown again */ } onDone(); };
  const go = (i: number) => {
    const el = track.current;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    glideTo.current = i;
    el?.scrollTo({ left: i * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
    setAt(i);
  };
  const last = at === SLIDES.length - 1;
  return (
    <section data-testid="intro" aria-roledescription="carousel" aria-label="what Axor does"
      style={{ maxWidth: 480, margin: "0 auto", fontFamily: SANS }}>
      <div className="flex" style={{ justifyContent: "flex-end" }}>
        <button data-testid="intro-skip" onClick={done}
          style={{ background: "none", border: "none", color: C.steel, fontSize: 14, minHeight: 44, cursor: "pointer" }}>
          Skip
        </button>
      </div>
      <div ref={track} data-testid="intro-track" className="flex"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          const pos = el.scrollLeft / Math.max(1, el.clientWidth);
          // gliding: wait until it rests on a slide (where it went, or where a swipe took it)
          if (glideTo.current !== null) {
            if (Math.abs(pos - Math.round(pos)) >= 0.02) return;
            glideTo.current = null;
          }
          setAt(Math.round(pos));
        }}
        style={{ overflowX: "auto", scrollSnapType: "x mandatory", scrollbarWidth: "none" }}>
        {SLIDES.map(({ Icon, title, text }, i) => (
          <div key={title} data-testid="intro-slide" role="group" aria-roledescription="slide"
            aria-label={`${i + 1} of ${SLIDES.length}`} aria-hidden={i !== at}
            style={{ flex: "0 0 100%", scrollSnapAlign: "start", padding: "32px 8px", textAlign: "center" }}>
            <Icon size={48} aria-hidden="true" style={{ color: C.steel }} />
            <h2 style={{ fontSize: 24, fontWeight: 700, margin: "18px 0 8px", color: C.text }}>{title}</h2>
            <p style={{ fontSize: 15, lineHeight: 1.6, color: C.mut, margin: 0 }}>{text}</p>
          </div>
        ))}
      </div>
      <div className="flex" style={{ justifyContent: "center", margin: "0 0 12px" }}>
        {SLIDES.map((s, i) => (
          <button key={s.title} aria-label={`slide ${i + 1}`} aria-current={i === at ? "step" : undefined} onClick={() => go(i)}
            style={{ width: 44, height: 44, border: "none", background: "none", padding: 0, cursor: "pointer",
              display: "grid", placeItems: "center" }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: i === at ? C.steel : C.line }} />
          </button>
        ))}
      </div>
      <button data-testid="intro-next" onClick={() => (last ? done() : go(at + 1))}
        style={btnPrimary({ width: "100%", minHeight: "var(--axor-button-height)", fontSize: 15 })}>
        {last ? "Get started" : "Next"}
      </button>
    </section>
  );
}
