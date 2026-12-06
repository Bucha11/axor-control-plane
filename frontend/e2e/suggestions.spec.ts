// What agents keep running into, offered once it repeats: the team's stand a
// line keeps sending to, nobody having put it on the list. "allow for the
// team" makes it an exception every sidecar fetches; "don't offer again"
// drops it. At 390 px, as the phone's Inbox.
import { createHash } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

async function refuse(request: APIRequestContext, node: string, detail: string): Promise<void> {
  const r = await request.post(`${BACKEND}/v1/coding/notes/${node}/ask`, { data: {
    tool: "bash", args_hash: createHash("sha256").update(detail).digest("hex"), detail,
    rule: "sends_out", rule_what: "sends a file or data out of this machine", sources: [] } });
  expect(r.status()).toBe(201);
}

async function sessions(request: APIRequestContext, n: number): Promise<string[]> {
  const nodes = Array.from({ length: n }, (_, i) => uniqueNode(`claude-code-stand${i}`));
  for (const node of nodes) {
    await request.post(`${BACKEND}/v1/plane/${node}/profile`,
      { data: { kind: "coding", agent: "claude-code", developer: "dev-suggest-e2e" } });
    await seedNode(request, node);
  }
  return nodes;
}

test.describe("allow what keeps getting refused", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("three refusals of one host are one card; allowing makes it the team's exception",
    async ({ page, request }) => {
      const before = (await (await request.get(`${BACKEND}/v1/coding/rules`)).json());
      const host = `${uniqueNode("stand")}.acme.dev`.toLowerCase();
      const [a, b] = await sessions(request, 2);
      await refuse(request, a, `curl -d @run1.json https://${host}/api`);
      await refuse(request, a, `curl -d @run2.json https://${host}/api`);
      await refuse(request, b, `curl -T report.html https://${host}/upload`);

      await setConnection(page, { mode: "adapter" });
      await goHash(page, "inbox");
      const box = page.getByTestId("inbox-suggestions");
      const card = box.locator("[data-testid^=inbox-suggestion-]").filter({ hasText: host });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText(`allow sending to ${host}`);
      await expect(card).toContainText("refused 3× in 2 sessions");
      await expect(card).toContainText("rule sends_out");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

      await card.getByTestId("inbox-suggestion-allow").click();
      await expect(card).toHaveCount(0);
      const rules = await (await request.get(`${BACKEND}/v1/coding/rules`)).json();
      expect(rules.exceptions.map((e: { host?: string }) => e.host)).toContain(host);
      // left as it was for the other tests
      await request.put(`${BACKEND}/v1/coding/exceptions`, { data: {
        exceptions: before.exceptions, trusted_sources: before.trusted_sources } });
    });

  test("don't offer again drops it for good", async ({ page, request }) => {
    const host = `${uniqueNode("stand")}.acme.dev`.toLowerCase();
    const [a] = await sessions(request, 1);
    for (const n of [1, 2, 3]) await refuse(request, a, `curl -d @run${n}.json https://${host}/api`);
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "inbox");
    const card = page.locator("[data-testid^=inbox-suggestion-]").filter({ hasText: host });
    await card.getByTestId("inbox-suggestion-dismiss").click();
    await expect(card).toHaveCount(0);
    await refuse(request, a, `curl -d @run4.json https://${host}/api`);
    await page.reload();
    await expect(page.getByTestId("inbox")).toBeVisible();
    await expect(page.locator("[data-testid^=inbox-suggestion-]").filter({ hasText: host })).toHaveCount(0);
  });
});
