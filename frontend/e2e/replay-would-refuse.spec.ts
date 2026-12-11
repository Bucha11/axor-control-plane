// A call observe mode let through that the rules, enforced, would refuse: an
// incident's "What it did" opened its step marked "let through", green, with
// no word on why it was an incident — and the way back was "find another step".
import { expect, test, type APIRequestContext } from "@playwright/test";
import { BACKEND, goHash } from "./helpers";

async function run(request: APIRequestContext): Promise<{ node: string; seq: number }> {
  expect((await request.post(`${BACKEND}/v1/demo/seed-prod-incident`)).ok()).toBeTruthy();
  const node = `would-refuse-${Date.now().toString(36)}`;
  const events = (await (await request.get(`${BACKEND}/v1/runs/ex_prod_drop/events`)).json()) as
    { kind: string; seq: number; payload: Record<string, unknown> }[];
  const call = events.find((e) => e.kind === "tool_call")!;
  call.payload = { ...call.payload, would_deny: { reason: "it deletes files" } };
  // what the person asked, a paste in it: a row in their words, no markup
  const last = events[events.length - 1];
  events.push({ ...last, kind: "intent", seq: last.seq + 1,
    payload: { role: "developer", text: '<pasted_content id="49fe"> fix the og:image preview</pasted_content>' } });
  events.push({ ...last, kind: "intent", seq: last.seq + 2,
    payload: { role: "developer", text: "[Subagent hand-back] The text below is the final report" } });
  const own = await request.post(`${BACKEND}/v1/ingest/${node}-run`, { data: { node_id: node, scenario: "custom",
    events: events.map(({ id: _id, run_id: _run, ...e }: Record<string, unknown>) => ({ ...e, node_id: node })) } });
  expect(own.ok(), await own.text()).toBeTruthy();
  return { node, seq: call.seq };
}

test("a call that would be refused says so, and from an incident the way back is Incidents", async ({ page, request }) => {
  const { node, seq } = await run(request);
  await goHash(page, "evidence");
  await goHash(page, `explain/${node}-run?seq=${seq}&node=${node}&from=incidents`);
  const step = page.getByTestId("replay-step");
  await expect(step).toContainText("Your rules refuse this call — it deletes files — but they only watch");
  await expect(page.locator('[aria-current], [data-testid^="step-"]').getByTestId("step-mark")
    .filter({ hasText: "would be refused" })).toHaveCount(1);
  await expect(page.getByTestId("replay-back")).toHaveText("← Incidents");
  const asked = page.locator('[data-testid^="step-"]').filter({ hasText: "you asked" });
  await expect(asked.getByTestId("step-name")).toHaveText("fix the og:image preview");
  // a subagent's report Claude Code hands back as a user turn: not "you asked"
  await expect(page.locator('[data-testid^="step-"]').filter({ hasText: "subagent reported" })).toHaveCount(1);
  await page.getByTestId("replay-back").click();
  await expect(page).toHaveURL(/#\/evidence$/);
});
