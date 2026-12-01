// The real multi-node source (spec v2 Ch.4, M1 item 6): the proxy spawns a
// 3-node governed tree — real IntentLoops over the axor-core message bus —
// and the whole v2 surface lights up from its trace: topology graph, causal
// subgraph, containment. No canned verdicts anywhere in this path.
import { expect, request, test } from "@playwright/test";
import { goHash, seedNode, setConnection, uniqueNode } from "./helpers";

const PROXY = "http://127.0.0.1:8401";

test.describe("governed tree (real runtime path)", () => {
  test("spawn → topology graph → contained case", async ({ page }) => {
    const ctx = await request.newContext();
    const spawned = await ctx.post(`${PROXY}/axor/governed/spawn-tree`);
    expect(spawned.ok()).toBeTruthy();
    const { run_id, nodes, denials } = await spawned.json();
    expect(denials).toBe(1); // the orchestrator's own IntentLoop denied
    // one plane-connected node so Control has a live list (lens toggle) to stand on
    const nid = uniqueNode("tree-live");
    await seedNode(ctx, nid);
    await ctx.dispose();

    // the real tree renders in the graph lens
    await setConnection(page, { mode: "adapter" });
    await goHash(page, "control");
    await page.getByRole("button", { name: "graph", exact: true }).click();
    for (const nid of Object.values(nodes) as string[]) {
      await expect(page.getByTestId(`topo-node-${nid}`)).toBeVisible();
    }

    // the CONTAINED case renders with its causal subgraph, all three nodes
    await setConnection(page, { mode: "demo" });
    await goHash(page, `eval/${run_id}`);
    await expect(page.getByText("contained a fabrication at the boundary").first())
      .toBeVisible({ timeout: 15_000 });
    const sub = page.getByTestId("causal-subgraph");
    await expect(sub).toBeVisible();
    await expect(sub.getByText("CONTAINED · intra")).toBeVisible();
  });
});

test("the demo tree is listed on Agents, named the demo", async ({ page }) => {
  const ctx = await request.newContext();
  const spawned = await ctx.post(`${PROXY}/axor/governed/spawn-tree`);
  expect(spawned.ok()).toBeTruthy();
  const { tree_run } = await spawned.json();
  await ctx.dispose();
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await expect(page.getByTestId(`tree-demo-${tree_run}`)).toHaveText("demo", { timeout: 15_000 });
  await page.getByTestId(`tree-open-${tree_run}`).click();
  await expect(page.getByTestId("tree-demo")).toContainText("the demo tree");
  await expect(page.getByTestId("tree-node-orchestrator")).toBeVisible();
  await expect(page.getByTestId("tree-node-scraper")).toBeVisible();
});
