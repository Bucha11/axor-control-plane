// A production agent hands a problem to the coding agents: one card in the
// Inbox, personal data already out; a person gives it to a developer's
// session; the bundle reaches it as production data; the coding agent's
// question waits in the thread until a person lets it through; deployed, the
// production agent says whether it is fixed. At 390 px, as the phone.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

test.describe("production hands a problem to the coding agents", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("handed over, given to a session, a held question let through",
    async ({ page, request }) => {
      const prod = uniqueNode("support-bot");
      const coding = uniqueNode("claude-code-fixer");
      await request.post(`${BACKEND}/v1/plane/${prod}/profile`, { data: { kind: "agent" } });
      await seedNode(request, prod);
      await request.post(`${BACKEND}/v1/plane/${coding}/profile`,
        { data: { kind: "coding", agent: "claude-code", developer: "dev-handoff-e2e", title: "refund fix" } });
      await seedNode(request, coding);
      const made = await request.post(`${BACKEND}/v1/handoffs`, { data: {
        from_node: prod, title: `Refund fails ${prod}`,
        bundle: { summary: "refund endpoint 500s", error: "KeyError: 'iban' for ann@example.com",
          input: { email: "ann@example.com" }, count: 3 } } });
      expect(made.status()).toBe(201);
      const h = await made.json();

      await setConnection(page, { mode: "adapter" });
      await goHash(page, "inbox");
      const card = page.getByTestId(`inbox-handoff-${h.id}`);
      await expect(card).toContainText("who fixes it?");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await card.click();

      const bundle = page.getByTestId("handoff-bundle");
      await expect(bundle).toContainText("KeyError");
      await expect(bundle).not.toContainText("ann@example.com");
      await expect(bundle).toContainText("taken out before it left production: 2 email");
      await page.locator("select").selectOption(coding);
      await page.getByRole("button", { name: "give it to that session" }).click();
      await expect(page.getByTestId("handoff-decide")).toHaveCount(0);
      await expect(page.getByTestId("handoff-thread")).toContainText("untrusted (production)");

      // the session gets the bundle as production data
      const notes = await (await request.get(`${BACKEND}/v1/coding/notes/${coding}`)).json();
      expect(notes.notes[0].taint).toContain("production");

      // the coding agent asks: held until a person lets it through
      const sent = await request.post(`${BACKEND}/v1/coding/notes/${coding}/send`,
        { data: { to: prod, text: "Which currency was the refund in?" } });
      expect((await sent.json()).status).toBe("held");
      await page.reload();
      const msg = page.getByTestId(`handoff-msg-${(await sent.json()).id}`);
      await expect(msg).toContainText("Which currency");
      await msg.getByTestId("handoff-msg-send").click();
      await expect(msg.getByTestId("handoff-msg-send")).toHaveCount(0);
      const seen = await (await request.get(`${BACKEND}/v1/handoffs/${h.id}`)).json();
      expect(seen.messages.some((m: { text: string; held: boolean }) => m.text.startsWith("Which") && !m.held)).toBe(true);

      // deployed only once a fix is proposed
      await request.post(`${BACKEND}/v1/handoffs/${h.id}/status`, { data: { status: "deployed" } })
        .then((r) => expect(r.status()).toBe(409)); // nothing proposed yet
    });
});
