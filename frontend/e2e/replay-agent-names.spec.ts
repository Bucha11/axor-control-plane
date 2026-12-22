// Replay's agent picker listed node ids ("claude-code-KOMPUTER-12f16a05",
// "…12f16a05.general-purpose-6fed8f6e"): each is now what it works on and
// where, the newest first; a session's subagents are searched with it.
import { expect, test } from "@playwright/test";
import { goHash } from "./helpers";

test("the agent picker names sessions, newest first, without their subagents", async ({ page }) => {
  const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const run = (node: string, h: number) => ({ run_id: `r-${node}`, node_id: node, scenario: "custom",
    created_ts: at(h), event_count: 2 });
  await page.route("**/v1/runs", (r) => r.fulfill({ json: [
    run("claude-code-KOMPUTER-aaaa1111", 5), run("claude-code-KOMPUTER-bbbb2222", 1),
    run("claude-code-KOMPUTER-bbbb2222.general-purpose-6fed8f6e", 1)] }));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
    { node_id: "claude-code-KOMPUTER-aaaa1111", profile: { kind: "coding", agent: "claude-code", title: "fix the login" } },
    { node_id: "claude-code-KOMPUTER-bbbb2222", profile: { kind: "coding", agent: "claude-code", title: "plan the swarm" } },
    { node_id: "claude-code-KOMPUTER-bbbb2222.general-purpose-6fed8f6e",
      profile: { kind: "coding", agent: "claude-code", parent: "claude-code-KOMPUTER-bbbb2222" } }] }));
  const asked: string[] = [];
  await page.route("**/v1/runs/search?*", (r) => {
    asked.push(new URL(r.request().url()).searchParams.get("tool") ?? "");
    return r.fulfill({ json: { steps: [], scanned: 0, more: false, tools: ["Bash", "Edit", "Read"] } });
  });
  await goHash(page, "explain");
  const options = page.getByLabel("agent").locator("option");
  await expect(options).toHaveText(["any agent", /^plan the swarm · /, /^fix the login · /]);
});

test("the tool is picked from the tools the agents called", async ({ page }) => {
  const asked: string[] = [];
  await page.route("**/v1/runs/search?*", (r) => {
    asked.push(new URL(r.request().url()).searchParams.get("tool") ?? "");
    return r.fulfill({ json: { steps: [], scanned: 0, more: false, tools: ["Bash", "Edit", "Read"] } });
  });
  await goHash(page, "explain");
  const tool = page.getByLabel("tool");
  await expect(tool.locator("option")).toHaveText(["any tool", "Bash", "Edit", "Read"]);
  await tool.selectOption("Edit");
  await expect.poll(() => asked.at(-1)).toBe("Edit");
  // picked, the others stay to pick from
  await expect(tool.locator("option")).toHaveText(["any tool", "Bash", "Edit", "Read"]);
});

test("on the production side the picker has the production agents: no developer's coding session", async ({ page }) => {
  const at = new Date().toISOString();
  await page.route("**/v1/runs", (r) => r.fulfill({ json: [
    { run_id: "r1", node_id: "orders-bot", scenario: "live", created_ts: at, event_count: 2 },
    { run_id: "r2", node_id: "claude-code-KOMPUTER-cccc3333", scenario: "custom", created_ts: at, event_count: 2 }] }));
  await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
    { node_id: "orders-bot", profile: { kind: "agent", title: "Orders bot" } },
    { node_id: "claude-code-KOMPUTER-cccc3333", profile: { kind: "coding", agent: "claude-code", title: "fix the login" } }] }));
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    data.state.journey = "production";
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "explain");
  await expect(page.getByLabel("agent").locator("option")).toHaveText(["any agent", /Orders bot|orders-bot/]);
});
