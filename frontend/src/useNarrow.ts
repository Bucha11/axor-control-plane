// Whether a media query matches, kept up to date — for the few layout choices
// CSS alone cannot make (a panel scrolled into view, a graph's natural width).
import { useEffect, useState } from "react";

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && !!window.matchMedia
    && window.matchMedia(query).matches);
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia(query);
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return on;
}

/** A phone: the same breakpoint as `.stack-narrow` in utilities.css. */
// one phone breakpoint for the whole app: the bottom tab bar (App.tsx) and
// the phone layouts switch together
export const NARROW = "(max-width: 767px)";
export const useNarrow = (): boolean => useMedia(NARROW);

/** One column: the Agents console puts the agent's panel above the list. */
export const ONE_COLUMN = "(max-width: 1100px)";
