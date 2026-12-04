// A tool's answer on a replay step: its start shows, "show all" opens the
// whole stored text — pretty-printed when it is JSON — in a box that scrolls
// and wraps, never widening a phone's page; an answer the laptop cut says so.
// (The answer used to arrive cut at 120 characters, mid-word, for good.)
import { expect, test, type APIRequestContext } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection } from "./helpers";

test.use({ viewport: { width: 390, height: 844 } });

const LONG = "pair the chosen machine with this phone, then confirm the code it shows; ".repeat(40);
const ANSWER = JSON.stringify({ isAsync: true, status: "async_launched", agentId: "a7f3c2e9b1d40", description: "Console: pair the chosen machine",
  prompt: LONG, outputFile: "/tmp/claude/tasks/a7f3c2e9b1d40.output" });

async function seed(request: APIRequestContext, payload: object): Promise<string> {
  const node = `claude-code-PHONE-${Date.now().toString(36).slice(-6)}a1`;
  await seedNode(request, node);
  const at = (seq: number, kind: string, p: object) => ({
    schema_version: "1.0", seq, node_id: node, kind, ts: new Date(Date.now() + seq * 1000).toISOString(),
    causal_root: null, gate: null, verdict: kind === "tool_call" ? "pass" : null, payload: p,
  });
  const runId = `${node}-r1`;
  const r = await request.post(`${BACKEND}/v1/plane/${node}/telemetry`, { data: { run_id: runId, events: [
    at(0, "tool_call", { tool: "Agent", args: { description: "Console: pair the chosen machine" }, tool_call_id: "t1" }),
    at(1, "tool_result", { tool: "Agent", status: "ok", value_ref: "t1", root: { sources: [], sensitive: false }, ...payload }),
  ] } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return runId;
}

test("show all reveals the whole answer, pretty-printed, inside a phone's width", async ({ page, request }) => {
  const runId = await seed(request, { preview: ANSWER });
  await setConnection(page, { mode: "adapter" });
  await goHash(page, `replay/${runId}`);
  await page.getByTestId("step-2").click();
  const answer = page.getByTestId("replay-step").getByTestId("tool-answer");
  const text = answer.getByTestId("tool-answer-text");

  // the start, pretty-printed — not the whole thing
  await expect(text).toContainText('"status": "async_launched"');
  await expect(text).not.toContainText('"outputFile"');
  await expect(answer.getByTestId("tool-answer-cut")).toHaveCount(0);

  await answer.getByRole("button", { name: "show all" }).click();
  await expect(text).toContainText('"outputFile": "/tmp/claude/tasks/a7f3c2e9b1d40.output"');
  expect(await text.textContent()).toBe(JSON.stringify(JSON.parse(ANSWER), null, 2));
  // it scrolls inside its own box, and the page never scrolls sideways
  const box = await text.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, wide: el.scrollWidth - el.clientWidth }));
  expect(box.scroll).toBeGreaterThan(box.client);
  expect(box.wide).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await answer.getByRole("button", { name: "show less" }).click();
  await expect(text).not.toContainText('"outputFile"');
});

test("an answer the laptop cut says how much of it there is", async ({ page, request }) => {
  const runId = await seed(request, { preview: "x".repeat(16384), preview_of: 40960 });
  await setConnection(page, { mode: "adapter" });
  await goHash(page, `replay/${runId}`);
  await page.getByTestId("step-2").click();
  const answer = page.getByTestId("replay-step").getByTestId("tool-answer");
  await expect(answer.getByTestId("tool-answer-cut")).toHaveText("the first 16 KB of 40 KB — the rest stayed on the laptop");
  await answer.getByRole("button", { name: "show all" }).click();
  expect((await answer.getByTestId("tool-answer-text").textContent())!.length).toBe(16384);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
