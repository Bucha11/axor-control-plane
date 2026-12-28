// The Inbox by kind: All / Requests / Handoffs / Messages, each with how many
// wait; on a wide screen what is only to look at sits beside what waits.
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

const TS = "2026-12-15T10:00:00Z";
async function inbox(page: Page): Promise<void> {
  const ask = (id: number) => ({ id, node_id: "n", title: `push ${id}`, agent: "claude-code", detail: "", rule: "sends_out",
    rule_what: "sends data out", sources: [], ts: TS });
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    asks: [ask(1), ask(2)],
    held_messages: [{ id: 7, node_id: "n2", title: "billing", from_node: "n3", from_title: "scraper",
      text: "wire the refund", ts: TS, taint: ["web"] }],
    handoffs: [{ id: "h1", node_id: "n4", title: "fix login", status: "waiting", waits: "fixer", held: 0, ts: TS }],
    pair_requests: [], operator_keys: [], nodes: {},
    incidents: { new: 1, items: [{ id: 1, node_id: "n5", kind: "policy", title: "a refused call", ts: TS }] },
    waiting: 4, total: 5 } }));
}

test("a pill narrows the list to one kind, with how many wait", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await inbox(page);
  await goHash(page, "inbox");
  const kinds = page.getByTestId("inbox-kinds");
  await expect(kinds.getByTestId("inbox-kind-all")).toHaveText("All 4");
  await expect(kinds.getByTestId("inbox-kind-requests")).toHaveText("Requests 2");
  await kinds.getByTestId("inbox-kind-messages").click();
  await expect(kinds.getByTestId("inbox-kind-messages")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("inbox-held")).toBeVisible();
  await expect(page.getByTestId("inbox-asks")).toHaveCount(0);
  await expect(page.getByTestId("inbox-handoffs")).toHaveCount(0);
  await kinds.getByTestId("inbox-kind-all").click();
  await expect(page.getByTestId("inbox-asks")).toBeVisible();
});

test("wide: what is only to look at is beside what waits; a phone has them one under the other", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await inbox(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await goHash(page, "inbox");
  const waits = (await page.getByTestId("inbox-waiting").boundingBox())!;
  const looks = (await page.getByTestId("inbox-to-look").boundingBox())!;
  expect(looks.x).toBeGreaterThan(waits.x + waits.width - 1);
  await page.setViewportSize({ width: 390, height: 844 });
  // the phone's layout is drawn anew: measured before it, a block is gone mid-measure
  await expect(page.getByTestId("bottom-bar")).toBeVisible();
  await expect(page.getByTestId("inbox-to-look")).toBeVisible();
  await expect(page.getByTestId("inbox-waiting")).toBeVisible();
  const [w2, l2] = [(await page.getByTestId("inbox-waiting").boundingBox())!, (await page.getByTestId("inbox-to-look").boundingBox())!];
  expect(l2.y).toBeGreaterThan(w2.y);
  const refuse = (await page.getByTestId("inbox-ask-refuse").first().boundingBox())!;
  expect(refuse.height).toBeGreaterThanOrEqual(44);
});

test("what went quiet or runs out is a card to look at, and a tap opens its place", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    held_messages: [], pair_requests: [], operator_keys: [], nodes: {}, incidents: { new: 0, items: [] },
    service: [
      { kind: "machine_quiet", id: "m1", name: "ada-laptop", count: 2, ts: TS },
      { kind: "node_stale", id: "orders-bot", name: "orders-bot", ts: TS },
      { kind: "mcp_drift", id: "mcp", name: "weather", count: 1, ts: TS },
      { kind: "license_expiring", id: "license", name: "2026-12-20", count: 1, ts: null },
    ],
    waiting: 0, to_look: 4, total: 4 } }));
  await goHash(page, "inbox");
  await expect(page.getByTestId("inbox-service-machine_quiet")).toContainText("ada-laptop went quiet");
  await expect(page.getByTestId("inbox-service-node_stale")).toContainText("orders-bot stopped reporting");
  await expect(page.getByTestId("inbox-service-license_expiring")).toContainText("The license expires in 1 day");
  await expect(page.getByTestId("bell")).toHaveCount(0);
  await page.getByTestId("inbox-service-mcp_drift").click();
  // by way of settings?tab=mcp, which goes on to Policy: where MCP servers are looked at
  await expect(page).toHaveURL(/#\/policy/);
  await expect(page.locator("#policy-mcp")).toBeVisible();
  // on the vendor's hosted plane the license is its plan: Pricing, not the top of Settings
  const status = await page.request.get("/v1/license/status");
  await page.route("**/v1/license/status", async (r) => r.fulfill({ json: { ...(await status.json()), hosted: true } }));
  await goHash(page, "inbox");
  await page.getByTestId("inbox-service-license_expiring").click();
  await expect(page).toHaveURL(/#\/pricing/);
});

test("on a coding menu, \"stopped reporting\" opens that agent, and back is the Inbox", async ({ page, request }) => {
  const prod = uniqueNode("orders-bot");
  await request.post(`${BACKEND}/v1/plane/${prod}/profile`, { data: { kind: "agent" } });
  await seedNode(request, prod);
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const s = JSON.parse(window.localStorage.getItem("axor-app") ?? "{}");
    window.localStorage.setItem("axor-app", JSON.stringify({ ...s, state: { ...s.state, journey: "coding" } }));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  // it went silent an hour ago
  await page.route("**/v1/plane/nodes", async (r) => {
    const res = await r.fetch();
    const nodes = (await res.json()) as { node_id: string; reported?: { updated_ts: string } }[];
    for (const n of nodes) if (n.node_id === prod && n.reported) n.reported.updated_ts = TS;
    await r.fulfill({ response: res, json: nodes });
  });
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    held_messages: [], pair_requests: [], operator_keys: [], nodes: {}, incidents: { new: 0, items: [] },
    service: [{ kind: "node_stale", id: prod, name: prod, ts: TS }], waiting: 0, to_look: 1, total: 1 } }));
  await goHash(page, "inbox");
  await page.getByTestId("inbox-service-node_stale").click();
  await expect(page.getByTestId("agent-panel")).toContainText(prod);
  await expect(page.getByTestId("agent-panel-state")).toContainText("last seen");
  await expect(page.getByTestId("agents-header")).toBeHidden();
  await expect(page.getByTestId("agent-panel-close")).toHaveText("← Inbox");
  await page.getByTestId("agent-panel-close").click();
  await expect(page).toHaveURL(/#\/inbox$/);
  // seen: it leaves the Inbox, by the plane's word
  let sent: unknown;
  await page.route("**/v1/incidents/status", async (r) => {
    sent = r.request().postDataJSON();
    await page.unroute("**/v1/inbox");
    await r.continue();
  });
  await page.getByTestId("inbox-service-seen").click();
  await expect(page.getByTestId("inbox-service-node_stale").filter({ hasText: prod })).toHaveCount(0);
  expect(sent).toEqual({ id: `node_stale:${prod}`, status: "looked_at" });
});

test("a repository that switches its agents' hooks off is said, with the file and what to do", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    held_messages: [], pair_requests: [], operator_keys: [], nodes: {}, incidents: { new: 0, items: [] },
    hooks_off: [{ machine_id: "m1", host: "ada-laptop", path: "/w/api", name: "acme/api",
      files: [".claude/settings.json", ".codex/config.toml"] }],
    waiting: 0, to_look: 0, total: 0 } }));
  await goHash(page, "inbox");
  await expect(page.getByTestId("inbox-to-look")).toBeVisible();
  const row = page.getByTestId("inbox-hooks-off-row");
  await expect(row).toContainText("acme/api can run agents without Axor");
  await expect(row).toContainText("on ada-laptop");
  await expect(row).toContainText(".claude/settings.json, .codex/config.toml switch agents’ hooks off");
  // said, not counted
  await expect(page.getByTestId("bell")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a colleague asks for this person's computer: how much of it, and yes or no there", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.setViewportSize({ width: 390, height: 844 });
  const ask = { id: "r1", state: "asked", side: "to", who: "ada@acme.dev", repo: "acme/app", machine_id: "m2", host: "bob-linux",
    asker_machine: "m1", asker_host: "ada-mac", name: "bob", why: "", at: 1 };
  let waits: object[] = [ask];
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ machine_id: "m2", host: "bob-linux", repo_label: "", agents: ["claude-code", "codex"],
    last_seen: "", online: true, yours: true, jobs: [], repos: [] }] } }));
  await page.route("**/v1/inbox", (r) => r.fulfill({ json: {
    held_messages: [], pair_requests: [], operator_keys: [], nodes: {}, incidents: { new: 0, items: [] },
    neighbours: waits, waiting: waits.length, to_look: 0, total: waits.length } }));
  await page.route("**/v1/neighbours/r1/close", (r) => { waits = []; return r.fulfill({ status: 204 }); });
  await goHash(page, "inbox");
  const card = page.getByTestId("inbox-neighbour-r1");
  await expect(card).toContainText("ada@acme.dev asks for bob-linux");
  await card.getByLabel("agents at once").selectOption("8");
  await expect(card).toContainText("axor-wrap neighbour sign r1 --agents 8 --runtime claude-code,codex");
  await card.getByLabel("Claude Code").uncheck();
  await expect(card).toContainText("--agents 8 --runtime codex");
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/inbox-ask.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await card.getByRole("button", { name: "No" }).click();
  await expect(page.getByTestId("inbox-neighbour-r1")).toHaveCount(0);
});
