import { expect, test } from "@playwright/test";

// A phone keeps the home-screen app in memory for hours: a notification opened
// a screen of the code loaded before the last deployment. Back on screen, the
// app asks for the page and loads again when the page names other code.
test("an app kept since before a deployment loads again when it comes back", async ({ page }) => {
  await page.goto("/");
  const out = await page.evaluate(async () => {
    const m = await import("/src/freshApp.ts");
    const page = (main: string) => async () => `<script type="module" src="${main}"></script>`;
    const loads: string[] = [];
    const reload = () => { loads.push("again"); };
    const t0 = 1_000_000;
    return {
      named: m.mainOf('<script src="/assets/main-D8f-fDb1.js">'),
      same: await m.freshen("/assets/main-aaa.js", page("/assets/main-aaa.js"), reload, t0),
      // asked again at once: not asked, whatever changed
      soon: await m.freshen("/assets/main-aaa.js", page("/assets/main-bbb.js"), reload, t0 + 1_000),
      other: await m.freshen("/assets/main-aaa.js", page("/assets/main-bbb.js"), reload, t0 + 60_000),
      // no answer, or a page naming no entry (an error page): nothing done
      down: await m.freshen("/assets/main-aaa.js", async () => { throw new Error("offline"); }, reload, t0 + 120_000),
      none: await m.freshen("/assets/main-aaa.js", page(""), reload, t0 + 180_000),
      dev: await m.freshen(null, page("/assets/main-bbb.js"), reload, t0 + 240_000),
      loads,
    };
  });
  expect(out).toEqual({ named: "/assets/main-D8f-fDb1.js", same: false, soon: false, other: true,
                        down: false, none: false, dev: false, loads: ["again"] });
});
