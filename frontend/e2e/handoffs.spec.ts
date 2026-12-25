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
      // a session that never reported (or long ago) is no one to give it to
      const gone = uniqueNode("claude-code-gone");
      await request.post(`${BACKEND}/v1/plane/${gone}/profile`,
        { data: { kind: "coding", agent: "claude-code", developer: "dev-handoff-e2e", title: "old work" } });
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
      // opened from the Inbox: back leads there, not to a list with no tab of its own
      await expect(page.getByTestId("handoff-back")).toHaveText("Inbox");
      await page.getByTestId("handoff-back").click();
      await expect(page).toHaveURL(/#\/inbox$/);
      await card.click();

      const bundle = page.getByTestId("handoff-bundle");
      await expect(bundle).toContainText("KeyError");
      await expect(bundle).not.toContainText("ann@example.com");
      // what was taken out before it left production, said as one pill each
      await expect(bundle).toContainText("email removed");
      await expect(bundle).toContainText("field removed");
      await expect(page.locator(`select option[value="${coding}"]`)).toBeAttached();
      await expect(page.locator(`select option[value="${gone}"]`)).toHaveCount(0);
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

  test("the same failure counts on one handoff; the team's fields are set in Settings",
    async ({ page, request }) => {
      const prod = uniqueNode("billing-bot");
      await request.post(`${BACKEND}/v1/plane/${prod}/profile`, { data: { kind: "agent" } });
      await seedNode(request, prod);
      const report = (order: number) => request.post(`${BACKEND}/v1/handoffs`, { data: {
        from_node: prod, bundle: { summary: "invoice fails", error: `order ${order} has no VAT id` } } });
      const a = await (await report(81723)).json();
      const b = await (await report(90211)).json();
      expect(b.id).toBe(a.id);
      expect(b.seen).toBe(2);

      await setConnection(page, { mode: "adapter" });
      await goHash(page, `handoffs/${a.id}`);
      await expect(page.getByTestId("handoff")).toContainText("seen 2×");
      // no list page of its own: the Inbox holds them
      await goHash(page, "handoffs");
      await expect(page).toHaveURL(/#\/inbox$/);
      await goHash(page, "settings?tab=security");
      const fields = page.getByTestId("handoff-fields");
      await expect(fields).toContainText("first_name");
      await fields.locator("input").fill("customer_ref, vat_note");
      await fields.getByRole("button", { name: "save" }).click();
      await expect.poll(async () => (await (await request.get(`${BACKEND}/v1/handoffs/settings/fields`)).json()).fields)
        .toEqual(["customer_ref", "vat_note"]);
      await request.put(`${BACKEND}/v1/handoffs/settings/fields`, { data: { fields: [] } });
      // the suite shares one database: an open handoff would wait in every later spec's Inbox
      expect((await request.post(`${BACKEND}/v1/handoffs/${a.id}/decline`, { data: {} })).status()).toBe(200);
    });

  test("a run that went wrong is handed over from the agent's page, and closed while being fixed",
    async ({ page, request }) => {
      const prod = uniqueNode("orders-bot");
      const coding = uniqueNode("claude-code-closer");
      await request.post(`${BACKEND}/v1/plane/${prod}/profile`, { data: { kind: "agent" } });
      await seedNode(request, prod);
      await request.post(`${BACKEND}/v1/plane/${coding}/profile`,
        { data: { kind: "coding", agent: "claude-code", developer: "dev-close-e2e" } });
      await seedNode(request, coding);
      const run = `${prod}-r1`;
      expect((await request.post(`${BACKEND}/v1/plane/${prod}/telemetry`, { data: { run_id: run, events: [
        { schema_version: "1.0", seq: 0, node_id: prod, kind: "tool_call", ts: new Date().toISOString(),
          causal_root: null, gate: "carrier", verdict: "deny",
          payload: { tool: "Bash", args: { command: "curl example.test" }, reason: "sends data out" } }] } })).ok()).toBeTruthy();
      await setConnection(page, { mode: "adapter" });
      await goHash(page, `govern/${prod}`);
      await page.getByTestId("run-row-hand-over").click();
      await expect(page).toHaveURL(/#\/handoffs\/ho-/);
      await expect(page.getByTestId("handoff-decide")).toBeVisible();
      const id = page.url().split("/").pop()!;
      expect((await request.post(`${BACKEND}/v1/handoffs/${id}/take`,
        { data: { fixer: "session", node_id: coding } })).ok()).toBeTruthy();
      await page.reload();
      await page.getByTestId("handoff-close").click();
      await expect(page.getByTestId("handoff-status")).toContainText("declined");
    });

  test("said to be fixed, deployed, and a new run where the call works makes it Fixed",
    async ({ page, request }) => {
      const prod = uniqueNode("docs-bot");
      const coding = uniqueNode("claude-code-mender");
      await request.post(`${BACKEND}/v1/plane/${prod}/profile`, { data: { kind: "agent" } });
      await seedNode(request, prod);
      await request.post(`${BACKEND}/v1/plane/${coding}/profile`,
        { data: { kind: "coding", agent: "claude-code", developer: "dev-mend-e2e" } });
      const run = async (id: string, status: string) => expect((await request.post(`${BACKEND}/v1/plane/${prod}/telemetry`, {
        data: { run_id: `${prod}-${id}`, events: [
          { schema_version: "1.0", seq: 0, node_id: prod, kind: "tool_call", ts: new Date().toISOString(), causal_root: null,
            gate: null, verdict: null, payload: { tool: "WebFetch", args: { url: "https://docs.example/x" } } },
          { schema_version: "1.0", seq: 1, node_id: prod, kind: "tool_result", ts: new Date().toISOString(), causal_root: null,
            gate: null, verdict: null, payload: { tool: "WebFetch", status, ...(status === "error" ? { preview: "status 503" } : {}) } }] } })).ok()).toBeTruthy();
      await run("bad", "error");
      const h = await (await request.post(`${BACKEND}/v1/handoffs`, { data: { run_id: `${prod}-bad` } })).json();
      await request.post(`${BACKEND}/v1/handoffs/${h.id}/take`, { data: { fixer: "session", node_id: coding } });

      await setConnection(page, { mode: "adapter" });
      await goHash(page, `handoffs/${h.id}`);
      await page.getByTestId("handoff-fixed").click();
      await expect(page.getByTestId("handoff-status")).toContainText("a fix is ready");
      await page.getByTestId("handoff-deployed").click();
      await expect(page.getByTestId("handoff-works")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await run("good", "ok");
      await page.reload();
      await expect(page.getByTestId("handoff-status")).toContainText("fixed — it works in production");
      await expect(page.getByTestId("handoff-verify").getByRole("link", { name: "see the run" }))
        .toHaveAttribute("href", new RegExp(`${prod}-good`));
    });
});
