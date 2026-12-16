// The owner switched the team to observe mode, and one browser session filling
// job forms read "INCIDENTS 133" on the phone: a card per would-refuse call, a
// card per send of what a page said, each titled with the raw node id. Now the
// would-refuse calls are one quiet line, uncounted; the twelve sends one card,
// ×12, said where — the session's folder. Against the real backend: the
// grouping is the plane's.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, uniqueNode } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("observe mode is one quiet line, twelve dangerous calls one card ×12, nothing on the badge",
  async ({ page, request }) => {
    const node = uniqueNode("claude-code-KOMPUTER");
    const folder = `unity-flow-app-${node.slice(-6)}`;
    expect((await request.post(`${BACKEND}/v1/plane/${node}/profile`, { data: {
      kind: "coding", agent: "claude-code", developer: "dev-e2e",
      repo: `p-${node.slice(-12).replace(/[^a-z0-9]/g, "0")}`, repo_label: folder } })).ok()).toBeTruthy();
    // a little ahead of now: the Inbox lists the five newest groups, and specs
    // running beside this one keep adding theirs to the shared database
    const start = Date.now() + 5 * 60_000;
    const at = (i: number) => new Date(start + i * 1_000).toISOString();
    const call = (seq: number, tool: string, payload: Record<string, unknown>) => ({
      schema_version: "1.0", seq, node_id: node, kind: "tool_call", ts: at(seq), causal_root: null, gate: null,
      verdict: null, payload: { tool, ...payload } });
    const events = [
      ...Array.from({ length: 130 }, (_, n) => call(n, ["Edit", "Bash", "mcp__claude-in-chrome__navigate"][n % 3], {
        args: { command: `step ${n}` }, would_deny: { reason: "axor: outside text driving it" } })),
      ...Array.from({ length: 12 }, (_, n) => call(200 + n, "send_application", {
        args: { text: `answer ${n}` }, carries: ["web"] })),
    ];
    const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`, { data: { run_id: `${node}-r`, events } });
    expect(r.status()).toBe(202);

    // the plane's answer, narrowed to this session: other specs share the
    // database, and the badge is to count this session's alone
    await page.route("**/v1/inbox", async (route) => {
      const real = await (await route.fetch()).json();
      const items = real.incidents.items.filter((i: { node_id: string }) => i.node_id === node);
      const observed = (real.observed ?? []).filter((o: { node_id: string }) => o.node_id === node);
      await route.fulfill({ json: { ...real, held_messages: [], pair_requests: [], operator_keys: [], observed,
        incidents: { new: items.length, items }, total: items.length, waiting: 0, to_look: items.length } });
    });
    await goHash(page, "inbox");

    const cards = page.getByTestId("inbox-incident");
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText("sent out what came from outside text ×12");
    await expect(cards).toContainText(`dangerous call · ${folder}`);
    await expect(cards).not.toContainText(node);
    const line = page.getByTestId("inbox-observed-line");
    await expect(line).toHaveCount(1);
    await expect(line).toContainText(`130 calls ran that your rules would have stopped in ${folder}`);
    // nobody waits on an incident: the badge says it is there, quietly (not red)
    await expect(page.getByTestId("inbox-to-look")).toContainText("nobody is waiting");
    await expect(page.getByTestId("bar-badge-inbox")).toHaveText("1");
    await expect(page.getByTestId("bar-badge-inbox")).toHaveAttribute("data-quiet", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // review: the record, grouped, on Incidents
    await line.getByTestId("inbox-observed-review").click();
    await expect(page).toHaveURL(/#\/evidence\?agent=.*&kind=would_refuse/);
    const record = page.locator('[data-kind="would_refuse"]');
    await expect(record).toHaveCount(1);
    await expect(record).toContainText("would have been refused ×130");
    await expect(record.getByTestId("incident-when")).toContainText("first");

    // the card settled settles its group: nothing waits
    await goHash(page, "inbox");
    await page.getByTestId("inbox-incident-settle").click();
    await expect(page.getByTestId("inbox-incident")).toHaveCount(0);
    await page.getByTestId("inbox-observed-dismiss").click();
    await expect(page.getByTestId("inbox-observed-line")).toHaveCount(0);
    await expect(page.getByTestId("inbox-empty")).toBeVisible();
  });
