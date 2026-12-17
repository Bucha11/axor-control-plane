// A phone is a real way people open the Control Plane — a link in a chat, a
// look at a run from a bus. Every surface has to fit the screen: the page used
// to be wider than the phone, so it scrolled sideways and showed white beyond
// the app.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const ROUTES = [
  "home", "eval", "replay", "regression", "control", "get-started",
  "config-builder", "health", "pricing", "settings", "evidence", "catch", "explain", "prevent", "govern", "connect",
  // the screens added since, with their example data seeded (below)
  "pair", "memory", "trees", "trees?build=1", "govern?build=1", "govern/tree/tree-example-coding", "sentinel", "chaos", "skills", "skill-evals", "skill-evals/se-example",
  "settings?tab=billing", "settings?tab=connect", "settings?tab=alerts", "settings?tab=security",
  "settings?tab=learn", "explain/ex_coding_claude", "inbox",
];

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeAll(async ({ request }) => {
    const B = "http://127.0.0.1:8400";
    for (const seed of ["seed-coding", "seed-memory", "seed-setup-health", "seed-skill-eval", "seed-team-skill"]) {
      await request.post(`${B}/v1/demo/${seed}`);
    }
  });

  test("a pair session, and two side by side, fit a 390px screen", async ({ page, request }) => {
    const B = "http://127.0.0.1:8400";
    const pair = await (await request.post(`${B}/v1/demo/seed-pair`)).json();
    const other = await (await request.post(`${B}/v1/pair`, { data: { node_id: "codex-example-77b0e4d2" } })).json();
    for (const route of [`pair/${pair.token}`, `pair/${pair.token}?with=${other.token}`]) {
      await goHash(page, route);
      await page.getByTestId("pair-pane").first().waitFor();
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, route).toBeLessThanOrEqual(390);
    }
    await request.delete(`${B}/v1/pair/${other.token}`);
  });

  test("a tree member whose incident is said in full wraps on a phone, not the page", async ({ page }) => {
    // seen once the demo tree was live and one of its members had an incident:
    // "a made-up result was stopped before it spread" ran the row off the screen
    const id = (k: number) => `gov-tree-phone-${k}`;
    const row = (node_id: string) => ({
      node_id, example: false, example_hidden: false, desired: null, facts: [], reputation: null, probe: null,
      profile: null, reported: { applied_version: 0, level: "NORMAL", budget_remaining: null,
                                 updated_ts: new Date().toISOString() } });
    await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [row(id(1)), row(id(2))] }));
    await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [{
      tree_run: "tr-phone", status: "running", updated_ts: new Date().toISOString(),
      task: "Add rate limiting to the auth module", nodes: 2, agents: 2, members: [id(1), id(2)],
      stages: [[{ node: "plan", agent: "claude-code", access: "read", runs: [{ index: 0, node_id: id(1), status: "done" }] }],
               [{ node: "orchestrator", agent: "claude-code", access: "write",
                  runs: [{ index: 0, node_id: id(2), status: "running" }] }]] }] } }));
    await page.route("**/v1/incidents?*", (r) => r.fulfill({ json: {
      items: [{ id: `made_up:${id(2)}:0`, kind: "made_up", ts: new Date().toISOString(), node_id: id(2),
                run_id: "r-phone", seq: 1, what: "fabrication_contained", detail: "", count: 1, status: "new" }],
      new: { made_up: 1, dangerous: 0, would_refuse: 0, refused: 0 }, needs_a_look: 1 } }));
    // what the real one showed: "orchestrator · running · 1 call · 1 refused · <incident>"
    await page.route("**/v1/plane/fleet", (r) => r.fulfill({ json: {
      since: new Date().toISOString(), nodes: [id(1), id(2)].map((node_id) => ({ node_id, active_run: null, current_tool: null,
        last_ts: new Date().toISOString(), runs: 1, calls: 1, tainted: 0, denied: 1, held: 0, lies: 0 })),
      totals: { active: 1, runs: 2, calls: 2, tainted: 0, denied: 2, lies: 0 } } }));
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "govern");
    await expect(page.getByTestId(`agent-row-${id(2)}`)).toContainText("a made-up result was stopped before it spread");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  for (const route of ROUTES) {
    test(`${route} fits a 390px screen`, async ({ page }) => {
      await goHash(page, route);
      await page.waitForLoadState("networkidle");
      const [width, offenders] = await page.evaluate(() => {
        const out: string[] = [];
        for (const el of Array.from(document.querySelectorAll("body *"))) {
          const rc = el.getBoundingClientRect();
          const kids = Array.from(el.children).some((c) => c.getBoundingClientRect().right > 391);
          if (rc.width > 0 && rc.right > 391 && !kids) {
            out.push(`${el.tagName.toLowerCase()} right=${Math.round(rc.right)} "${(el.textContent || "").trim().slice(0, 40)}"`);
          }
        }
        return [document.documentElement.scrollWidth, out.slice(0, 5)] as const;
      });
      // named, so a failure says what is too wide rather than only that something is
      expect(width, offenders.join("\n")).toBeLessThanOrEqual(390);
    });
  }

  test("Replay's search: each step is a card that reads, and the filters fit", async ({ page, request }) => {
    // the desktop table's four columns squeezed the call to a letter a line
    expect((await request.post("http://127.0.0.1:8400/v1/demo/seed-prod-incident")).ok()).toBeTruthy();
    await goHash(page, "explain?when=30d");
    await page.getByLabel("contains").fill("orders");
    const row = page.getByTestId("search-row").filter({ hasText: "DROP TABLE orders" }).first();
    await expect(row).toBeVisible();
    const call = await row.getByTestId("search-row-call").boundingBox();
    expect(call!.width).toBeGreaterThan(120);
    await expect(row).toContainText("let through");
    for (const field of ["agent", "tool", "contains"]) {
      const box = await page.getByTestId("search-filters").getByLabel(field).boundingBox();
      expect(box!.x + box!.width, field).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("QA-442 / QA-444: checkboxes keep their size beside long labels, and the page has its main landmark", async ({ page }) => {
    await goHash(page, "settings?tab=alerts");
    const box = page.locator('input[type="checkbox"]').first();
    await expect(box).toBeVisible();
    const b = (await box.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(12);
    expect(await page.locator("main").count()).toBe(1);
  });

  test("the nav and the account controls are both on screen", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await page.route("**/v1/auth/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        // a guest: signed out with no guest, a phone shows only the sign-in
        // screen (installed-app.spec.ts)
        body: JSON.stringify({ auth_enabled: true, authenticated: false, guest_sessions: true, scopes: [] }),
      }),
    );
    await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 201, json: {
      token: "gs_e2e_guest_token", org: "guest_e2e", ttl_seconds: 1800,
      expires_at: new Date(Date.now() + 29 * 60_000).toISOString() } }));
    await goHash(page, "home");
    // a phone: the sections are a bottom tab bar (phase 1.4), not a header row
    // that wrapped to three lines; the rest of the menu is one tap away, behind the header's round mark
    await expect(page.locator(".app-nav")).toHaveCount(0);
    const bar = page.getByTestId("bottom-bar");
    for (const id of ["Home", "Inbox", "Sessions", "Fleet", "Governance"]) {
      await expect(bar.getByRole("button", { name: new RegExp(`^${id}`) })).toBeInViewport();
    }
    await expect(page.getByRole("button", { name: "sign in", exact: true })).toBeInViewport();
    // Governance's pages are its own row of tabs, one way to each — not the account menu
    await bar.getByTestId("bar-policy").click();
    for (const key of ["skills", "explain", "prevent"]) {
      const tab = page.getByTestId(`section-tab-${key}`);
      await tab.scrollIntoViewIfNeeded();
      await expect(tab).toBeInViewport();
    }
    await page.getByTestId("section-tab-skills").click();
    await expect(page).toHaveURL(/#\/skills$/);
    await expect(bar.getByTestId("bar-policy")).toHaveAttribute("aria-current", "page");
    await page.getByTestId("menu-button").click();
    const sheet = page.getByTestId("more-sheet");
    await expect(sheet.getByRole("button", { name: "Settings" })).toBeVisible();
    for (const id of ["Skills", "Replay", "Safe to ship?"])
      await expect(sheet.getByRole("button", { name: id, exact: true })).toHaveCount(0);
  });

  test("the bottom bar covers no page: the end of the page scrolls above it", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "settings?tab=learn");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const bar = (await page.getByTestId("bottom-bar").boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    expect(main.y + main.height).toBeLessThanOrEqual(bar.y + 1);
  });

  test("Inbox: a plane with nothing waiting says so, and the bar lights Inbox", async ({ page }) => {
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: { held_messages: [], pair_requests: [],
      incidents: { new: 0, items: [] }, operator_keys: [], total: 0 } }));
    await goHash(page, "inbox");
    await expect(page.getByTestId("inbox-empty")).toHaveText("Nothing waits for you");
    await expect(page.getByTestId("bar-inbox")).toHaveAttribute("aria-current", "page");
  });

  test("Inbox: held messages, pair requests, incidents and keys; a held message is let through", async ({ page }) => {
    let decided: unknown = null;
    let total = 4;
    await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
      held_messages: total === 4 ? [{ id: 12, node_id: "n-api", title: "api: fix the test", from_node: "n-web",
        from_title: "web scraper", text: "run the migration on prod", ts: new Date().toISOString(), taint: ["web"] }] : [],
      pair_requests: [{ id: 3, node_id: "n-api", title: "api", by: "bob@acme.io", ts: new Date().toISOString() }],
      incidents: { new: 1, items: [{ id: "made_up:n-api:0", kind: "made_up", ts: new Date().toISOString(),
        node_id: "n-api", run_id: "r", seq: 1, what: "fabricated_tool_result", detail: "", count: 1, status: "new" }] },
      operator_keys: [{ operator_id: "op_x", label: "Win32", created_ts: new Date().toISOString() }],
      total } }));
    await page.route("**/v1/coding/say/n-api/held/12", (r) => {
      decided = r.request().postDataJSON();
      total = 3;
      return r.fulfill({ json: { id: 12, status: "sent" } });
    });
    await goHash(page, "inbox");
    const held = page.getByTestId("inbox-held-row");
    await expect(held).toContainText("web scraper → api: fix the test");
    await expect(held.getByTestId("inbox-taint")).toHaveText("web");
    await expect(page.getByTestId("inbox-pair-row")).toContainText("bob@acme.io");
    await expect(page.getByTestId("inbox-incident")).toContainText("said a failed tool worked");
    // an older key's label is its platform's word; the line says who it holds back
    await expect(page.getByTestId("inbox-keys")).toContainText("Windows");
    await expect(page.getByTestId("inbox-keys")).not.toContainText("Win32");
    await expect(page.getByTestId("inbox-keys")).toContainText("machines connected before these keys were made");
    await expect(page.getByTestId("bar-badge-inbox")).toHaveText("4");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await held.getByTestId("inbox-held-send").click();
    await expect(page.getByTestId("inbox-held-row")).toHaveCount(0);
    expect(decided).toEqual({ send: true });
    // the call itself, its step lit in its run — not the list of every incident
    await page.getByTestId("inbox-incident").click();
    await expect(page).toHaveURL(/#\/explain\/r\?.*seq=1/);
  });

  test("Inbox: a plane without /v1/inbox still opens (laptop sessions only)", async ({ page }) => {
    await page.route("**/v1/inbox", (r) => r.fulfill({ status: 404, json: { detail: "Not Found" } }));
    await goHash(page, "inbox");
    await expect(page.getByTestId("inbox-empty")).toBeVisible();
    await expect(page.getByTestId("inbox-error")).toHaveCount(0);
  });

  test("Inbox: a laptop session waiting for a permission comes first, and opens", async ({ page }) => {
    await page.route("**/v1/inbox", (r) => r.fulfill({ status: 404, json: { detail: "Not Found" } }));
    const sess = (id: string, status: string) => ({ id, agent: "claude-code", cwd: `/home/me/${id}`, title: id,
      status, profile: "personal", profile_color: "#7FA8CC", controllable: true, last_tool: null,
      updated: new Date().toISOString() });
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [{ machine_id: "m-laptop", host: "laptop",
      online: true, last_seen: new Date().toISOString(), terminals: ["tmux"],
      sessions: [sess("waits", "asks"), sess("asks", "permission"), sess("works", "working"), sess("idle", "done")] }] } }));
    await page.route("**/v1/remote/feed*", async (r) => {
      await new Promise((ok) => setTimeout(ok, 2000));
      return r.fulfill({ json: { items: [], next: 1 } }).catch(() => undefined);
    });
    await goHash(page, "inbox");
    const rows = page.getByTestId("inbox-sessions").getByRole("button");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("asks");
    await expect(rows.nth(1)).toContainText("waits");
    await expect(page.getByTestId("bar-badge-sessions")).toHaveText("2");
    await expect(page.getByTestId("bar-badge-inbox")).toHaveText("2");
    await rows.nth(0).click();
    await expect(page).toHaveURL(/#\/sessions\/m-laptop\/asks\?from=inbox$/);
    // the list on a phone fits, with the bar under it
    await goHash(page, "sessions");
    await expect(page.getByTestId("session-row-asks")).toBeVisible();
    await expect(page.getByTestId("bar-sessions")).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("a first visit shows the tabs and the way in without scrolling", async ({ page }) => {
    await goHash(page, "home");
    for (const id of ["home-tab-production", "home-connect-coding", "home-example-coding"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    }
  });

  // QA-030: signed in, the e-mail chip pushed the header 32px past the screen
  // on every page, and opening the account menu shifted the page ("XOR").
  test("signed in, the header and the open account menu fit a 390px screen", async ({ page }) => {
    // a new workspace: nothing connected yet, so the header carries "connect" too
    await setConnection(page, { mode: "none" });
    const email = "axor-qa3-bb8542-long-name@example.com";
    await page.route("**/identity/v1/login", (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ access_token: "acc-token", refresh_token: "ref-token", token_type: "Bearer",
        expires_in: 900, user: { user_id: "usr_1", email }, org: { org_id: "org_1", role: "owner", tier: "community" } }),
    }));
    await goHash(page, "settings");
    await page.getByLabel("email", { exact: true }).fill(email);
    await page.getByLabel("password").fill("correct horse");
    await page.getByRole("button", { name: "log in", exact: true }).click();
    await goHash(page, "govern");
    // as drawn: the account is the round mark with its initial; the account is in the menu it opens
    const chip = page.getByTestId("menu-button");
    await expect(chip).toHaveAttribute("title", email);
    await expect(chip).toHaveText("A");
    await page.waitForLoadState("networkidle");
    const scroll = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await scroll()).toBeLessThanOrEqual(390);
    await chip.click();
    const menu = page.getByTestId("more-sheet");
    await expect(menu.getByTestId("menu-account")).toContainText(email);
    expect(await scroll()).toBeLessThanOrEqual(390);
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    // the page did not slide under the menu: the logo still starts on screen
    expect((await page.locator(".app-logo").boundingBox())!.x).toBeGreaterThanOrEqual(0);
  });

  test("a connected, signed-out phone still fits (demo badge + sign in)", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await page.route("**/v1/auth/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ auth_enabled: true, authenticated: false, scopes: [] }),
      }),
    );
    await goHash(page, "evidence");
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

// Between a phone and a wide screen the header switches from one row to two;
// from 1000px the navigation is a sidebar instead.
// It used to switch at 760px, and from ~760 to ~1000 the nav ran into the
// account controls.
test.describe("header at every width", () => {
  for (const width of [800, 900, 1000, 1024, 1101, 1280, 1400, 1440]) {
    test(`nav and account controls do not overlap at ${width}px`, async ({ page }) => {
      await setConnection(page, { mode: "demo" });
      // a guest: the header's widest state (signed out, the app is the sign-in screen)
      await page.route("**/v1/auth/status", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ auth_enabled: true, authenticated: false, guest_sessions: true, scopes: [] }),
        }),
      );
      await page.route("**/v1/auth/guest", (r) => r.fulfill({ status: 201, json: {
        token: "gs_e2e_guest_token", org: "guest_e2e", ttl_seconds: 1800,
        expires_at: new Date(Date.now() + 29 * 60_000).toISOString() } }));
      await page.setViewportSize({ width, height: 600 });
      await goHash(page, "evidence");
      await page.waitForLoadState("networkidle");
      if (width >= 1000) {
        // wide: the navigation is a sidebar, and the page still fits
        await expect(page.getByTestId("sidebar")).toBeVisible();
        await expect(page.getByRole("button", { name: "sign in", exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        return;
      }
      const overlap = await page.evaluate(() => {
        const nav = document.querySelector(".app-nav")!.getBoundingClientRect();
        const right = document.querySelector(".app-header-right")!.getBoundingClientRect();
        return !(nav.right <= right.left || nav.bottom <= right.top || right.bottom <= nav.top);
      });
      expect(overlap).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
});

test("no agents yet: one thing to do, one example to look at", async ({ page }) => {
  // a person who connected nothing met four demo buttons ("Spawn a governed
  // demo TREE", "load the canned tree (lateral + foreign peer)") as the screen
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [] }));
  await page.route("**/v1/fleet**", (r) => r.fulfill({ json: { nodes: [], summary: {} } }));
  // tree runs are rows on Agents too (other specs share this plane)
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  // no laptop of yours either (other specs share this plane): "connected" is a live machine
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await expect(page.getByTestId("agents-connect")).toHaveText("Connect your first agent →");
  await expect(page.getByRole("button", { name: "Show an example" })).toBeVisible();
  // one example: no second and third (a live agent, a live tree) to tell apart
  await expect(page.getByRole("button", { name: "Start a live example agent" })).toHaveCount(0);
  await expect(page.getByTestId("live-examples")).toHaveCount(0);
  // no laptop yet: a tree run has nothing to run on
  await expect(page.getByTestId("agents-new-tree")).toHaveCount(0);
  await page.getByTestId("agents-connect").click();
  await expect(page).toHaveURL(/#\/connect/);
});

// Nobody copies an install command or a key from a phone: where a page sets up
// a laptop or an agent, a phone gets one line and a link sent to the computer.
// (New session sends it to Connect, with Pair a phone beside: launch-clarity.spec.ts)
const SETUP_PAGES: [string, "coding" | "production"][] = [
  ["connect?for=coding", "coding"], ["sessions", "coding"],
  // (a coding tree run is started from New session: no setup page of its own)
  ["settings?tab=connect", "coding"],
  ["connect?for=production&how=code", "production"], ["connect?for=production&how=guard", "production"],
];

test.describe("setting up, on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
    await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  });

  test("no command block: the Connect link is sent to the computer", async ({ page }) => {
    await page.addInitScript(() => {
      const sent: string[] = [];
      (window as unknown as { shared: string[] }).shared = sent;
      Object.defineProperty(navigator, "share", { configurable: true,
        value: (d: ShareData) => { sent.push(String(d.url)); return Promise.resolve(); } });
    });
    for (const [route, side] of SETUP_PAGES) {
      await goHash(page, route);
      const send = page.getByTestId("send-to-computer").first();
      await expect(send, route).toBeVisible();
      await expect(page.locator("pre:visible"), route).toHaveCount(0);
      await expect(page.getByText(/axor-wrap connect|uv tool install|pip install/), route).toHaveCount(0);
      await send.click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared.at(-1)), route)
        .toBe(`http://localhost:5173/#/connect?for=${side}`);
    }
  });

  test("without a share sheet the link is copied, and says so", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    });
    await goHash(page, "connect?for=coding");
    await page.getByTestId("send-to-computer").click();
    await expect(page.getByText("link copied")).toBeVisible();
  });
});

test.describe("setting up, on a computer", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the commands are still there", async ({ page }) => {
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
    await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
    for (const [route] of SETUP_PAGES) {
      await goHash(page, route);
      await expect(page.locator("pre:visible").first(), route).toBeVisible();
      await expect(page.getByTestId("send-to-computer"), route).toHaveCount(0);
    }
  });
});

test("an empty Agents page does not draw the examples' map until an example was asked for", async ({ page }) => {
  // a person whose guest work had moved into the account met the example
  // fleet's map (tree-orch, the demo node, a DENIED edge) as their Agents page
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [] }));
  await page.route("**/v1/trees", (r) => r.fulfill({ json: { trees: [] } }));
  const topo = (ids: string[]) => ({ nodes: ids.map((id) => ({ node_id: id, kind: "self" })), edges: [] });
  let ids = ["tree-orch", "tree-research", "governed-356493"];
  await page.route("**/v1/plane/topology", (r) => r.fulfill({ json: topo(ids) }));
  // no laptop of yours either (other specs share this plane): "connected" is a live machine
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await expect(page.getByTestId("agents-connect")).toBeVisible();
  await expect(page.getByTestId("topo-node-tree-orch")).toHaveCount(0);
  await expect(page.getByText(/the examples traced/)).toHaveCount(0);
  // something of the workspace's own traced here: its map is worth showing
  ids = ["tree-orch", "billing-agent"];
  await page.reload();
  await expect(page.getByTestId("topo-node-billing-agent")).toBeVisible();
});

test("on a phone, add and trust with an empty field say what to type instead of doing nothing", async ({ page }) => {
  // the grey example in the field read as typed; "add" and "trust" just stayed put
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {   // the coding side: its policy has the exceptions
    const data = JSON.parse(localStorage.getItem("axor-app") || '{"state":{},"version":0}');
    data.state.journey = "coding";
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "policy");
  const ex = page.getByTestId("policy-exceptions");
  await ex.scrollIntoViewIfNeeded();
  await expect(ex.getByTestId("policy-exception-value")).toHaveAttribute("placeholder", /^e\.g\. /);
  await ex.getByLabel("why").fill("Poo");
  await ex.getByTestId("policy-exception-add").click();
  await expect(ex.getByTestId("policy-exception-ask")).toContainText("type the path to let through");
  const src = page.getByTestId("policy-trusted-sources");
  await src.getByTestId("trusted-source-add").click();
  await expect(src.getByTestId("trusted-source-ask")).toContainText("type a host to trust");
});
