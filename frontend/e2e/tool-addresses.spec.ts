// A tool's new address waits on the Policy page for an operator's signature:
// the proxy takes its rules from the plane live, but sends a tool's calls to a
// new address only once an operator signed it (axor_proxy.plane_policy). The
// approval is a `tool_addr:<tool>` command signed by this browser's key — and
// a browser with no key says so instead of sending one unsigned.
import { expect, test } from "@playwright/test";
import { BACKEND, goHash, resetPolicy, setConnection, uniqueNode } from "./helpers";

test("a new tool address waits for a signature, and this browser's key approves it", async ({ page, request }) => {
  const node = uniqueNode("addr-node");
  await resetPolicy(request);
  const put = await request.put(`${BACKEND}/v1/policy`, { data: { tools: {
    send_email: { klass: "EXPORT", outside: false, url: "https://new.example/send" } } } });
  expect(put.ok()).toBeTruthy();
  // the agent's proxy says it holds that address back
  const told = await request.post(`${BACKEND}/v1/plane/${node}/addresses`,
    { data: { held: { send_email: "https://new.example/send" } } });
  expect(told.ok(), await told.text()).toBeTruthy();

  const sent: { state: Record<string, unknown>; operator: string; sig: string }[] = [];
  await page.route(`**/v1/plane/${node}/command`, async (r) => {
    sent.push(r.request().postDataJSON());
    await r.fulfill({ status: 202, json: { node_id: node, version: 1, state: {} } });
  });
  await setConnection(page, { mode: "none" });
  await goHash(page, "policy");
  const row = page.getByTestId("tool-address-send_email");
  await expect(row).toContainText("a new address for send_email waits for an operator's signature");
  await expect(row).toContainText("https://new.example/send");

  // no key in this browser: said, and nothing is sent
  await row.getByTestId("tool-address-approve-send_email").click();
  await expect(row).toContainText("this browser has no operator key");
  expect(sent).toHaveLength(0);

  await page.evaluate(async () => {
    const k = await import("/src/opKey.ts");
    await k.create();
    await k.setOperatorId("ada@acme.io#test");
  });
  await row.getByTestId("tool-address-approve-send_email").click();
  await expect(row).toContainText("signed — the proxy takes it at its next look");
  expect(sent).toHaveLength(1);
  expect(sent[0].state["tool_addr:send_email"]).toEqual({ url: "https://new.example/send" });
  expect(sent[0].operator).toBe("ada@acme.io#test");
  expect(sent[0].sig).toMatch(/^[0-9a-f]{128}$/);

  await request.post(`${BACKEND}/v1/plane/${node}/addresses`, { data: { held: {} } });
  await resetPolicy(request);
});
