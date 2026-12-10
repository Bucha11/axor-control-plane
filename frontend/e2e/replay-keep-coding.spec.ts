// A kept test is checked on Safe to ship?, which a coding menu does not have:
// "normal work — must keep passing" then offered "check it in Safe to ship? →",
// a page the menu never shows. Coding: no keep-as-a-test; production keeps it.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { BACKEND, goHash } from "./helpers";

async function ownRun(request: APIRequestContext): Promise<string> {
  expect((await request.post(`${BACKEND}/v1/demo/seed-prod-incident`)).ok()).toBeTruthy();
  const node = `keep-coding-${Date.now().toString(36)}`;
  const events = (await (await request.get(`${BACKEND}/v1/runs/ex_prod_drop/events`)).json()) as Record<string, unknown>[];
  const own = await request.post(`${BACKEND}/v1/ingest/${node}-drop`, { data: { node_id: node, scenario: "custom",
    events: events.map(({ id: _id, run_id: _run, ...e }) => ({ ...e, node_id: node })) } });
  expect(own.ok(), await own.text()).toBeTruthy();
  return node;
}

async function as(page: Page, journey: string): Promise<void> {
  await page.addInitScript((j) => window.localStorage.setItem("axor-app", JSON.stringify({
    state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: j }, version: 0 })), journey);
}

for (const [journey, offered] of [["coding", false], ["production", true]] as const) {
  test(`${journey}: Replay ${offered ? "offers" : "does not offer"} keeping the run as a test`, async ({ page, request }) => {
    const node = await ownRun(request);
    await as(page, journey);
    await goHash(page, `explain/${node}-drop?seq=4&node=${node}`);
    await page.getByTestId("whatif-open").click();
    await page.getByTestId("whatif-outside").click();
    await expect(page.getByTestId("make-rule-apply")).toBeVisible();
    await expect(page.getByTestId("replay-keep")).toHaveCount(offered ? 1 : 0);
    await expect(page.getByText("check it in Safe to ship?")).toHaveCount(0);
  });
}
