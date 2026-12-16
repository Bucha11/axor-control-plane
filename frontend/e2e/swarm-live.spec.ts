// A swarm the hosted controller runs (plans U7, U8): a row on Agents; its page
// shows lanes declared against live, slots, a gate's refused checks and the
// signer's refusals; it signs nothing (axor Keys, U0).
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection, uniqueNode } from "./helpers";

function env(body: Record<string, unknown>) {
  return { doc: { body, sigs: [] }, chain: [] };
}

test("a live swarm: lanes, slots, a refused gate, read-only", async ({ page, request }) => {
  const swarm = uniqueNode("swarm").toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  const base = `${BACKEND}/v1/swarms/${swarm}`;
  expect((await request.post(`${base}/spec`, { data: env({
    kind: "spec", swarm, seq: 1, lanes: { answers: { replicas: 2 } },
    template: { id: "worker", version: "7" }, pools: ["laptops"] }) })).status()).toBe(204);
  await request.post(`${base}/hosts/h1/report`, { data: { pool: "laptops", free: 4 } });
  const { orders } = await (await request.get(`${base}/orders`)).json();
  // the signer signs one spawn and refuses the other
  await request.post(`${base}/orders/${orders[0].n}/answer`,
    { data: { signed: env({ ...orders[0].order, not_after: 9_999_999_999 }) } });
  await request.post(`${base}/orders/${orders[1].n}/answer`,
    { data: { refused: "beyond replicas (1) for answers/default", held: { attempt: 0, live: false } } });
  await request.post(`${base}/gates`, { data: env({
    kind: "gate_result", doc_id: "g1", repo: "acme/bot", lane: "answers", head_sha: "b".repeat(40),
    base_sha: "a".repeat(40), verdict: "fail", isolation: "sandbox",
    checks: [{ kind: "beats_main", holds: false, reason: "passes 1 of 3 counted items, main 1: no gain" }] }) });

  await seedNode(request, uniqueNode("swarm-agent"));   // Agents lists its rows once an agent reports
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await page.getByTestId(`swarm-live-row-${swarm}`).click();
  await expect(page).toHaveURL(new RegExp(`#/govern/swarm/live/${swarm}$`));
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("1 of 2 running");
  await expect(page.getByTestId("swarm-live-lane-answers")).toContainText("short");
  await expect(page.getByTestId("swarm-live-gate-g1")).toContainText("no gain");
  await expect(page.getByTestId("swarm-live-refusals")).toContainText("beyond replicas");
  await expect(page.getByTestId("swarm-live-keys")).toContainText("axor Keys");
});
