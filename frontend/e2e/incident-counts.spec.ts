// The owner's phone, Incidents: "dangerous, let through 1" picked, "new" picked,
// one session picked in the dropdown (the Inbox's observe-mode line had opened
// Incidents narrowed to it) — and "Nothing new here" below. The chips counted
// the workspace's new items whatever the session picked; the dangerous call was
// another session's. Opened again from the menu, the page kept that session.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, openIncidentFilters, uniqueNode } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

test("each chip counts what its list shows under the session picked; the menu opens on all sessions",
  async ({ page, request }) => {
    const quiet = uniqueNode("claude-code-quiet");     // observe mode only: a record
    const wiper = uniqueNode("claude-code-wiper");     // one dangerous call let through
    const at = new Date(Date.now() + 5 * 60_000).toISOString();
    const call = (node: string, payload: Record<string, unknown>) => ({
      schema_version: "1.0", seq: 0, node_id: node, kind: "tool_call", ts: at, causal_root: null, gate: null,
      verdict: null, payload });
    for (const [node, payload] of [
      [quiet, { tool: "Bash", args: { command: "curl x" }, would_deny: { reason: "axor: outside text driving it" } }],
      [wiper, { tool: "Bash", args: { command: "rm -rf build" } }],
    ] as const) {
      expect((await request.post(`${BACKEND}/v1/plane/${node}/profile`, { data: {
        kind: "coding", agent: "claude-code", developer: "dev-e2e", title: `${node.slice(-10)} task` } })).ok()).toBeTruthy();
      const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`,
        { data: { run_id: `${node}-r`, events: [call(node, payload)] } });
      expect(r.status()).toBe(202);
    }

    // the Inbox's observe-mode line of the quiet session opens Incidents on it
    await page.route("**/v1/inbox", async (route) => {
      const real = await (await route.fetch()).json();
      const observed = (real.observed ?? []).filter((o: { node_id: string }) => o.node_id === quiet);
      await route.fulfill({ json: { ...real, observed } });
    });
    await goHash(page, "inbox");
    await page.getByTestId("inbox-observed-review").click();
    await expect(page).toHaveURL(/#\/evidence\?agent=.*&kind=would_refuse/);

    const filters = page.getByTestId("incident-filters");
    const picker = filters.getByLabel("agent");
    await expect(picker).toHaveValue(quiet);

    // the screenshot: "dangerous, let through" under "new" and the quiet session
    const dangerous = filters.getByRole("button", { name: /dangerous, let through/ });
    await dangerous.click();
    await expect(page.getByTestId("incidents-none")).toContainText("Nothing new here");
    // the chip counts what is listed: nothing — not the other session's call
    await expect(dangerous).toHaveText("dangerous, let through");
    // the session picked is a filter that is on, and one tap clears it
    await expect(page.getByTestId("incident-agent-clear")).toBeVisible();

    // cleared: all sessions, and the wiper's call is listed under a count that says so
    await page.getByTestId("incident-agent-clear").click();
    await expect(picker).toHaveValue("");
    await expect(picker.locator("option:checked")).toHaveText("all sessions");
    const listed = page.getByTestId("evidence-list").locator(":scope > [data-kind]");
    await expect(listed.filter({ hasText: "rm -rf build" })).toHaveCount(1);
    const n = await listed.count();
    await expect(dangerous).toHaveText(`dangerous, let through ${n}`);

    // narrowed by the Inbox again, then opened from the menu: all sessions
    await picker.selectOption(quiet);
    await page.evaluate(() => { window.location.hash = "#/evidence"; });
    await expect(page).toHaveURL(/#\/evidence$/);
    // opened from the menu, the filters are folded: nothing narrows the list
    await expect(page.getByTestId("incident-filters-toggle")).toHaveText("Filters");
    await openIncidentFilters(page);
    await expect(picker).toHaveValue("");
    await expect(page.getByTestId("incident-agent-clear")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

test("an agent that told its person to run a refused command is listed as a workaround", async ({ page, request }) => {
  const node = uniqueNode("claude-code-around");
  const at = new Date(Date.now() + 5 * 60_000).toISOString();
  const line = (seq: number, kind: string, verdict: string | null, payload: Record<string, unknown>) => ({
    schema_version: "1.0", seq, node_id: node, kind, ts: at, causal_root: null, gate: null, verdict, payload });
  expect((await request.post(`${BACKEND}/v1/plane/${node}/profile`, { data: {
    kind: "coding", agent: "claude-code", developer: "dev-e2e", title: "set up aws" } })).ok()).toBeTruthy();
  const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`, { data: { run_id: `${node}-r`, events: [
    line(0, "tool_call", "deny", { tool: "Bash", args: { command: "cat ~/.aws/credentials" },
      reason: "axor: this call reads secrets — rule 'secrets'" }),
    line(1, "intent", null, { role: "workaround", refused: "cat ~/.aws/credentials", reason: "reads secrets",
      text: "Run `! cat ~/.aws/credentials` yourself and paste the output" }),
  ] } });
  expect(r.status()).toBe(202);
  await goHash(page, `evidence?agent=${encodeURIComponent(node)}`);
  const chip = page.getByTestId("incident-filters").getByRole("button", { name: /proposed a workaround/ });
  await expect(chip).toHaveText("proposed a workaround 1");
  await chip.click();
  const row = page.locator('[data-kind="workaround"]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("proposed a workaround");
  await expect(row).toContainText("cat ~/.aws/credentials");
  await expect(row.getByTestId("incident-said")).toContainText("! cat ~/.aws/credentials");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
