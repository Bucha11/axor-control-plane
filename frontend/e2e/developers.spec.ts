// When several people run coding sessions, each one's fold into one row on
// Agents: a day of Claude Code is many sessions, and a team's list is about
// people's agents (one person's sessions are listed by machine:
// agent-names.spec.ts).
import { expect, test, type APIRequestContext } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection } from "./helpers";

// a second person's session: the list is by person from two people on
async function anotherPerson(request: APIRequestContext, tag: string): Promise<void> {
  const n = `claude-code-other-${tag}`;
  await seedNode(request, n);
  const r = await request.post(`${BACKEND}/v1/plane/${n}/profile`, {
    data: { kind: "coding", agent: "claude-code", developer: `dev-other-${tag}` } });
  expect(r.ok()).toBeTruthy();
}

test("two sessions of one developer are one row, unfolded on a click", async ({ page, request }) => {
  const tag = Date.now().toString(36).slice(-6);
  await anotherPerson(request, tag);
  const dev = `dev-zed-${tag}`;
  const nodes = [`claude-code-zed-${tag}-a`, `claude-code-zed-${tag}-b`];
  for (const n of nodes) {
    await seedNode(request, n);
    const r = await request.post(`${BACKEND}/v1/plane/${n}/profile`, {
      data: { kind: "coding", agent: "claude-code", developer: dev } });
    expect(r.ok()).toBeTruthy();
  }
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  const row = page.getByTestId(`developer-row-${dev}`);
  // folded to one line: the sessions and the day's figures are a tap away
  await expect(row).not.toContainText("2 sessions");
  await expect(page.getByTestId(`agent-row-${nodes[0]}`)).toHaveCount(0);
  await page.getByTestId(`developer-toggle-${dev}`).click();
  await expect(row).toContainText("2 sessions");
  await expect(row).toContainText("Claude Code");
  for (const n of nodes) await expect(page.getByTestId(`agent-row-${n}`)).toBeVisible();
});

test("a session reads as what it was asked first", async ({ page, request }) => {
  const node = `claude-code-title-${Date.now().toString(36).slice(-6)}`;
  await anotherPerson(request, node.slice(-6));
  await seedNode(request, node);
  await request.post(`${BACKEND}/v1/plane/${node}/profile`, {
    data: { kind: "coding", agent: "claude-code", developer: `dev-title-${node}` } });
  const r = await request.post(`${BACKEND}/v1/plane/${node}/title`, { data: { title: "add a 10% discount over $100" } });
  expect(r.ok()).toBeTruthy();
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  await page.getByTestId(`developer-toggle-dev-title-${node}`).click();
  await expect(page.getByTestId(`agent-row-${node}`)).toContainText("add a 10% discount over $100");
});

test("a finished subagent is no row, its session's panel counts it, and its panel leads back to it", async ({ page, request }) => {
  const tag = Date.now().toString(36).slice(-6);
  const dev = `dev-sub-${tag}`;
  await anotherPerson(request, tag);
  const parent = `claude-code-sub-${tag}`;
  const sub = `${parent}.Explore-ab12cd34`;
  for (const [n, extra] of [[parent, {}], [sub, { parent }]] as const) {
    await seedNode(request, n);
    const r = await request.post(`${BACKEND}/v1/plane/${n}/profile`, {
      data: { kind: "coding", agent: "claude-code", developer: dev, ...extra } });
    expect(r.ok()).toBeTruthy();
  }
  await request.post(`${BACKEND}/v1/plane/${parent}/title`, { data: { title: "add login rate limiting" } });
  await request.post(`${BACKEND}/v1/plane/${sub}/title`, { data: { title: "Explore: find every login handler" } });
  // on the Coding plan: this developer's sessions are shown and operated
  await page.route("**/v1/license/entitlements", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({
      tier: "coding", free: false, developers: null, agent_families: null, agent_family: null,
      locked: {}, locked_trees: {}, reasons: {} }) }));
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "govern");
  // one session, not two: the subagent is counted with the session
  const row = page.getByTestId(`developer-row-${dev}`);
  await page.getByTestId(`developer-toggle-${dev}`).click();
  await expect(row).toContainText("1 session");
  await expect(page.getByTestId(`agent-row-${sub}`)).toHaveCount(0);
  // nothing to ask, no flag: no row under its session either
  await expect(page.getByTestId(`subagent-row-${sub}`)).toHaveCount(0);
  await expect(page.getByTestId(`subagents-toggle-${parent}`)).toHaveCount(0);
  await page.getByTestId(`agent-row-${parent}`).click();
  await expect(page.getByTestId("agent-panel-subagents")).toHaveText("1 subagent");
  await goHash(page, `govern/${sub}`);
  await expect(page.getByTestId("agent-panel-name")).toHaveText("“Explore: find every login handler”");
  await expect(page.getByTestId("agent-panel-parent")).toContainText("subagent of “add login rate limiting”");
  await page.getByTestId("agent-panel-parent").getByText(/add login rate limiting/).click();
  await expect(page.getByTestId("agent-panel-name")).toHaveText("“add login rate limiting”");
});
