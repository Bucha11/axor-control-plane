// Shared E2E helpers. The app is a hash-routed SPA whose funnel position lives
// in a persisted Zustand store (localStorage key "axor-app"). To reach a deep
// surface deterministically — without clicking through onboarding every test —
// we seed that store before the page loads, then deep-link to the tab.
import type { APIRequestContext, Page, Route } from "@playwright/test";
import { expect } from "@playwright/test";

// The Vite dev server proxies /v1 -> backend and /axor -> proxy, so in the
// browser everything is same-origin. For direct backend seeding from the test
// process we talk to the backend port directly.
export const BACKEND = "http://127.0.0.1:8400";

export const SEEDED = { block: "ex_block", pass: "ex_pass" } as const;

// A fresh node id per test run — intervention tests mutate persisted plane state
// (pause, budget cap), so reusing a name across runs against the same DB would
// carry that state over and flip a "Pause" button to "Resume".
export function uniqueNode(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export type Mode = "none" | "demo" | "proxy" | "adapter";

interface ConnOpts {
  mode: Mode;
  testBench?: boolean;
  tools?: { name: string; url: string }[];
  apiToken?: string;
  // Arms the signed posture: with a key id selected, the client canonicalizes
  // and signs every operator action through the vault before sending it.
  signingKeyId?: string;
}

// Seed the persisted store BEFORE any script on the page runs. Mirrors zustand
// persist's on-disk shape ({ state, version }); functions come from the store
// initializer on hydrate, so only data fields are needed here.
export async function setConnection(page: Page, opts: ConnOpts): Promise<void> {
  const state = {
    connection: {
      mode: opts.mode,
      tools: opts.tools ?? [],
      testBench: opts.testBench ?? opts.mode === "demo",
    },
    lastRunId: null,
    apiToken: opts.apiToken ?? "",
    signingKeyId: opts.signingKeyId ?? "",
  };
  await page.addInitScript(
    (s) => window.localStorage.setItem("axor-app", JSON.stringify({ state: s, version: 0 })),
    state,
  );
}

// Deep-link to a hash route (e.g. "replay/ex_block?cursor=3").
export async function goHash(page: Page, hash: string): Promise<void> {
  await page.goto("/#/" + hash.replace(/^#?\/?/, ""));
}

// The app's in-app confirm/prompt (components/Ask.tsx): answer it — with
// `text` typed in for a prompt — and wait for it to close.
export async function answerAsk(page: Page, text?: string): Promise<void> {
  const ask = page.getByTestId("ask");
  await expect(ask).toBeVisible();
  if (text !== undefined) await ask.getByLabel("answer").fill(text);
  await ask.getByRole("button", { name: "ok" }).click();
  await expect(ask).toHaveCount(0);
}

// A node whose recorded trace carries a degradation fact, so Control has
// something real to attest. The event is kernel-schema (the coverage recompute
// reads the kernel trace, and a line without `schema_version` is plane
// telemetry, not a fact); severity 2 is RESTRICTED.
export async function seedDegradedNode(
  request: APIRequestContext,
  nodeId: string,
  factId = "quar_0",
): Promise<void> {
  const r = await request.post(`${BACKEND}/v1/plane/${nodeId}/telemetry`, {
    data: {
      run_id: `${nodeId}-hb`,
      scenario: "live",
      events: [
        {
          schema_version: "1.0", seq: 0, node_id: nodeId, kind: "fact",
          ts: "t", causal_root: "v_ext_1",
          payload: {
            fact_id: factId, fact_type: "source_quarantined", severity: 2,
            reason: "untrusted source quarantined",
          },
        },
        {
          schema_version: "1.0", seq: 1, node_id: nodeId, kind: "heartbeat",
          ts: "t",
          payload: { applied_version: 0, level: "RESTRICTED", budget_remaining: null },
        },
      ],
    },
  });
  expect(r.ok(), "degraded node telemetry should be accepted").toBeTruthy();
}

// Ingest the two canned adapter-fidelity runs (recorded verdicts + provenance)
// so Replay, the taint graph and two-sided regression have real data.
export async function seedAdapterRuns(request: APIRequestContext): Promise<void> {
  const r = await request.post(`${BACKEND}/v1/demo/seed-adapter-runs`);
  expect(r.ok(), "seed-adapter-runs should succeed").toBeTruthy();
}

// Make a governed node exist on the plane immediately (a heartbeat upserts its
// reported state), so Control tests don't depend on spawning a real IntentLoop
// and waiting for its first heartbeat.
export async function seedNode(
  request: APIRequestContext,
  nodeId: string,
): Promise<void> {
  const r = await request.post(`${BACKEND}/v1/plane/${nodeId}/telemetry`, {
    data: {
      run_id: `${nodeId}-hb`,
      scenario: "live",
      events: [
        {
          seq: 0,
          kind: "heartbeat",
          payload: { applied_version: 0, level: "NORMAL", budget_remaining: null },
        },
      ],
    },
  });
  expect(r.ok(), `node heartbeat should be accepted: ${r.status()} ${await r.text()}`).toBeTruthy();
}


// The tool policy is the workspace's (/v1/policy), and specs share one backend:
// a spec that reads "the tools in your policy" starts from an empty one.
export async function resetPolicy(request: APIRequestContext): Promise<void> {
  const r = await request.put(`${BACKEND}/v1/policy`, { data: { tools: {} } });
  if (!r.ok()) throw new Error(`policy reset failed: ${r.status()}`);
}

// The suite's backend is on Team (playwright.config.ts): it operates many
// production agents, and Free operates one. A test about what Free shows makes
// the page see Free — the plan endpoints answer as on a workspace without a
// license, the rest of each answer real. `ent` adds to the entitlements, e.g.
// the sessions Free would lock: `{ locked: { [node]: ["developer"] } }`.
export async function asFree(page: Page, ent: Record<string, unknown> = {}): Promise<void> {
  // a page still polling when its test ends fails the real fetch ("Test ended"),
  // and that error lands on the next test: drop that request instead
  const on = (url: string, handler: (r: Route) => Promise<void>) =>
    page.route(url, (r) => handler(r).catch(() => r.abort().catch(() => {})));
  await on("**/v1/license/status", async (route) => {
    const { vendor_key_configured, licensed_to, auto_renewal, usage_reporting, hosted } =
      await (await route.fetch()).json();
    await route.fulfill({ json: { active: false, vendor_key_configured, licensed_to, auto_renewal, usage_reporting, hosted } });
  });
  await on("**/v1/license/entitlements", async (route) => {
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: {
      ...real, tier: "community", free: true, developers: 3, agent_families: 1, governed_nodes: 1,
      seat_cap: undefined, seats_used: undefined, ...ent } });
  });
  await on("**/v1/license/billing", async (route) => {
    const real = await (await route.fetch()).json();
    const free = (st: Record<string, unknown>) => ({ ...st, workspace_tier: "community", total: "$0.00", total_cents: 0 });
    await route.fulfill({ json: {
      ...real,
      plan: { ...real.plan, tier: "community", licensed: false, organization: "", expires_at: null,
              base: null, base_cents: null, per_node_cents: null, seat: "$0.00", seat_cents: null,
              included_nodes: 1, included_developers: 0, priced: false },
      current: real.current && free(real.current),
      history: real.history.map(free),
      forecast: null,
      // what this month would cost on each paid rung (an estimate from the same usage)
      if_paid: real.current ? ["coding", "team", "security"].map((tier) => ({ ...real.current, tier })) : [],
    } });
  });
}

/** On an empty Agents page the live examples are folded: open them (once). */
export async function openLiveExamples(page: import("@playwright/test").Page): Promise<void> {
  const live = page.getByTestId("live-examples");
  if (await live.count() && !(await live.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await live.locator("summary").click();
  }
}

/** This browser asked for an example (Show an example, a live demo): the
 *  examples' map shows on an empty Agents page. Call after setConnection. */
export async function askedForExamples(page: import("@playwright/test").Page): Promise<void> {
  await page.addInitScript(() => {
    const held = JSON.parse(window.localStorage.getItem("axor-app") || '{"state":{},"version":0}');
    held.state = { ...held.state, examplesAsked: true };
    window.localStorage.setItem("axor-app", JSON.stringify(held));
  });
}

/** The sidebar's More, opened when it is folded: sections outside the
 *  journey's first ones are under it. No sidebar (a phone): nothing. */
export async function openSideMore(page: import("@playwright/test").Page): Promise<void> {
  const more = page.getByTestId("side-more");
  if (await more.count() && (await more.getAttribute("aria-expanded")) === "false") await more.click();
}

/** Incidents: the kinds and the session picker sit behind "Filters". */
export async function openIncidentFilters(page: Page): Promise<void> {
  const filters = page.getByTestId("incident-filters");
  if (await filters.isVisible()) return;
  await page.getByTestId("incident-filters-toggle").click();
  await filters.waitFor();
}
