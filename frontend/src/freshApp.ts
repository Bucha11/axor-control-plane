// An app kept in memory (a phone keeps the home-screen app alive for hours)
// runs the code it loaded, deployment after deployment: a notification opens a
// screen of that old code. When the app comes back on screen it asks for the
// page, and loads again — at the same screen — if the page names other code.

/** The app's own entry file a page names (`/assets/main-<hash>.js`). */
export function mainOf(html: string): string | null {
  return /\/assets\/main-[\w-]+\.js/.exec(html)?.[0] ?? null;
}

const LOOK_EVERY_MS = 30_000;
let looked = 0;

/** Loads the app again when the page names other code than `loaded`; whether
 *  it does. Not more than once in LOOK_EVERY_MS, and never without an answer. */
export async function freshen(loaded: string | null,
                              page: () => Promise<string> = async () =>
                                (await fetch("/", { cache: "no-store" })).text(),
                              reload: () => void = () => window.location.reload(),
                              now = Date.now()): Promise<boolean> {
  if (!loaded || now - looked < LOOK_EVERY_MS) return false;
  looked = now;
  let named: string | null;
  try { named = mainOf(await page()); } catch { return false; }
  if (!named || named === loaded) return false;
  reload();
  return true;
}

/** From the built app (a dev server names no such file): on coming back. */
export function freshenOnReturn(entryUrl: string): void {
  const loaded = mainOf(new URL(entryUrl).pathname);
  if (!loaded) return;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void freshen(loaded);
  });
}
