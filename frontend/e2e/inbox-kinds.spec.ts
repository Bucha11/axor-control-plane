// The Inbox by kind: All / Requests / Handoffs / Messages, each with how many
// wait; on a wide screen what is only to look at sits beside what waits.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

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
  await expect(page.getByTestId("inbox-to-look")).toBeVisible();
  await expect(page.getByTestId("inbox-waiting")).toBeVisible();
  const [w2, l2] = [(await page.getByTestId("inbox-waiting").boundingBox())!, (await page.getByTestId("inbox-to-look").boundingBox())!];
  expect(l2.y).toBeGreaterThan(w2.y);
  const refuse = (await page.getByTestId("inbox-ask-refuse").first().boundingBox())!;
  expect(refuse.height).toBeGreaterThanOrEqual(44);
});
