// Policy → Providers: an admin turns China (CN) providers off for the team, on
// a phone and on a desktop — nothing typed, each provider wears its region —
// and a coding agent's panel says where its data went and what it cost (the
// plane's catalog price × the usage its sidecar read). The providers' and the
// nodes' routes are answered here; the rest of the page is the real plane.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const PROVIDERS = {
  off: [] as string[], regions_off: [] as string[], by: "", ts: "", version: 0,
  providers: [
    { id: "anthropic", name: "Anthropic", region: "global" },
    { id: "deepseek", name: "DeepSeek", region: "cn" },
    { id: "kimi", name: "Kimi", region: "global" },
    { id: "custom", name: "a custom address", region: "" }],
  regions: [{ id: "cn", name: "China (CN)" }, { id: "global", name: "global" }, { id: "local", name: "this machine" }],
};

async function policyPage(page: Page): Promise<{ put: unknown[] }> {
  const seen = { put: [] as unknown[] };
  let held = { ...PROVIDERS };
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    data.state.journey = "coding";
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await page.route("**/v1/coding/providers", async (r) => {
    if (r.request().method() === "PUT") {
      const body = JSON.parse(r.request().postData()!);
      seen.put.push(body);
      held = { ...held, off: body.off, regions_off: body.regions_off, version: held.version + 1,
               by: "ada@acme.io", ts: new Date().toISOString() };
    }
    return r.fulfill({ json: held });
  });
  await goHash(page, "policy");
  return seen;
}

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

const node = (id: string, profile: object) => ({
  node_id: id, desired: null, facts: [], reputation: null, probe: null, profile,
  reported: { applied_version: 0, level: "NORMAL", budget_remaining: null, updated_ts: new Date().toISOString() },
});

for (const [name, viewport] of [["phone", { width: 390, height: 844 }],
                                ["desktop", { width: 1280, height: 860 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("an admin turns CN providers off: DeepSeek goes with its region, saved for the team", async ({ page }) => {
      const seen = await policyPage(page);
      const box = page.getByTestId("policy-providers");
      await expect(box.getByTestId("provider-deepseek").getByTestId("provider-badge")).toHaveText("data: CN");
      await expect(box.getByTestId("provider-kimi").getByTestId("provider-badge")).toHaveText("data: global");
      await expect(box.getByTestId("provider-custom").getByTestId("provider-badge")).toHaveText("region unknown");
      // everything is allowed until turned off
      await expect(box.getByTestId("region-cn-allowed")).toHaveAttribute("aria-checked", "true");
      await expect(box.getByTestId("provider-deepseek-allowed")).toHaveAttribute("aria-checked", "true");
      await expect(box.getByTestId("providers-save")).toBeDisabled();
      await box.getByTestId("region-cn-off").click();
      await expect(box.getByTestId("provider-deepseek")).toContainText("turned off with its region");
      await expect(box.getByTestId("provider-kimi-allowed")).toHaveAttribute("aria-checked", "true");
      await fits(page, viewport.width);
      await box.getByTestId("providers-save").click();
      await expect.poll(() => seen.put.length).toBe(1);
      expect(seen.put[0]).toEqual({ off: [], regions_off: ["cn"], version: 0 });
      await expect(box.getByTestId("policy-saved")).toContainText("saved");
      await expect(box).toContainText("by ada@acme.io");
      // one provider on its own, then back
      await box.getByTestId("provider-kimi-off").click();
      await box.getByTestId("providers-save").click();
      await expect.poll(() => seen.put.length).toBe(2);
      expect(seen.put[1]).toEqual({ off: ["kimi"], regions_off: ["cn"], version: 1 });
    });

    test("a coding agent's panel says where its data went and what it cost", async ({ page }) => {
      await page.addInitScript(() => window.localStorage.setItem("axor-app", JSON.stringify({
        state: { connection: { mode: "adapter", tools: [], testBench: false }, journey: "coding" }, version: 0 })));
      await page.route("**/v1/plane/nodes", (r) => r.fulfill({ json: [
        node("claude-code-ds", { kind: "coding", agent: "claude-code", developer: "dev-ds",
          backend: "DeepSeek · deepseek-flash", provider: "deepseek", region: "cn",
          cost: { usd: 0.4213, unknown: [], tokens: 1_200_000 } }),
        node("claude-code-odd", { kind: "coding", agent: "claude-code", developer: "dev-odd",
          backend: "a custom address · odd-model", provider: "custom", region: "",
          cost: { usd: null, unknown: ["odd-model"], tokens: 5000 } })] }));
      await page.route("**/v1/incidents**", (r) => r.fulfill({ json: { items: [], new: {}, needs_a_look: 0 } }));
      await goHash(page, "govern");
      // one row per developer: open it, then its session
      await page.getByTestId("developer-toggle-dev-ds").click();
      await page.getByTestId("agent-row-claude-code-ds").click();
      let panel = page.getByTestId("agent-panel");
      await expect(panel.getByTestId("data-residency")).toHaveText("data: CN");
      await expect(panel.getByTestId("agent-cost")).toHaveText("$0.42");
      await fits(page, viewport.width);
      await goHash(page, "govern");
      // one row per developer: open it, then its session
      await page.getByTestId("developer-toggle-dev-odd").click();
      await page.getByTestId("agent-row-claude-code-odd").click();
      panel = page.getByTestId("agent-panel");
      await expect(panel.getByTestId("data-residency")).toHaveText("region unknown");
      await expect(panel.getByTestId("agent-cost")).toHaveText("price unknown");
    });
  });
}
