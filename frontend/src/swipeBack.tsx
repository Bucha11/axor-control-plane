import type React from "react";
import { EASE_OUT } from "./theme";

const SWIPE_PX = 80;
const SLOP_PX = 10;

/** A swipe right anywhere on a screen that has a way back: back, as a phone's own apps do (a
 *  PWA on the home screen has no back gesture of its own). The page follows
 *  the finger and slides away, or springs back when the swipe falls short.
 *  Not from a field being typed in, nor from a code block scrolled sideways
 *  (it scrolls back first). Its start is kept outside React: a screen
 *  may re-render mid-swipe (a chat does). */
let swipeStart: { x: number; y: number; dx: number; along: boolean | null } | null = null;
export function swipeBack(back: () => void): React.HTMLAttributes<HTMLDivElement> {
  const settle = (el: HTMLElement, to: string, ms: number) => {
    el.style.transition = `transform ${ms}ms ${EASE_OUT}, opacity ${ms}ms ${EASE_OUT}`;
    el.style.transform = to;
    el.style.opacity = to === "" ? "" : "0.6";
  };
  return {
    // the innermost screen's own way back: a screen inside another (a session
    // in Sessions' full screen) is the one that goes
    onTouchStart: (e) => {
      e.stopPropagation();
      const t = e.touches[0];
      swipeStart = e.touches.length === 1 && !scrolledOrTyped(e.target as Element, e.currentTarget)
        ? { x: t.clientX, y: t.clientY, dx: 0, along: null } : null;
    },
    onTouchMove: (e) => {
      e.stopPropagation();
      const at = swipeStart, t = e.touches[0];
      if (!at || !t) return;
      const dx = t.clientX - at.x, dy = t.clientY - at.y;
      // which way it goes is settled once, past a few pixels: a scroll stays a scroll
      if (at.along === null && Math.hypot(dx, dy) > SLOP_PX) at.along = Math.abs(dx) > Math.abs(dy) * 1.5;
      if (!at.along) return;
      at.dx = Math.max(0, dx);
      const el = e.currentTarget;
      el.style.transition = "none";
      el.style.transform = `translateX(${at.dx}px)`;
    },
    onTouchEnd: (e) => {
      e.stopPropagation();
      const at = swipeStart, t = e.changedTouches[0], el = e.currentTarget;
      swipeStart = null;
      if (!at) return;
      const dx = t ? t.clientX - at.x : at.dx;
      const dy = t ? Math.abs(t.clientY - at.y) : 0;
      if (dx > SWIPE_PX && dy * 2 < dx && at.along !== false) {
        settle(el, "translateX(100%)", 180);
        window.setTimeout(() => { back(); settle(el, "", 0); }, 170);
      } else if (at.dx) {
        settle(el, "", 260);
      }
    },
  };
}
function scrolledOrTyped(el: Element | null, root: Element): boolean {
  for (let n = el; n && n !== root; n = n.parentElement) {
    if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement || n instanceof HTMLSelectElement) return true;
    if (n.scrollLeft > 0) return true;
  }
  return false;
}

/** A screen's own way back, as a swipe right on it too. */
export function SwipeBack({ onBack, children, ...rest }: React.HTMLAttributes<HTMLDivElement> & { onBack: () => void }) {
  return <div {...rest} {...swipeBack(onBack)}>{children}</div>;
}
