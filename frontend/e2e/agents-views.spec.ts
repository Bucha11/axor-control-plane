// Agents' own views follow the journey: team memory and pair sessions are a
// coding team's, data across sessions a production agent's — whatever
// "show everything" shows of the sections. They are Governance's tabs.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function journey(page: import("@playwright/test").Page, j: string, menuAll: boolean) {
  await page.addInitScript(([j, menuAll]) => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: j, menuAll });
    localStorage.setItem("axor-app", JSON.stringify(data));
  }, [j, menuAll] as const);
}

for (const menuAll of [false, true]) {
  test(`production agents: no team memory under Agents${menuAll ? ", even showing everything" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setConnection(page, { mode: "adapter" });
    await journey(page, "production", menuAll);
    await goHash(page, "policy");
    await expect(page.getByTestId("section-tab-sentinel")).toBeVisible();
    await expect(page.getByTestId("section-tab-health")).toBeVisible();
    await expect(page.getByTestId("section-tab-memory")).toHaveCount(0);
  });
}

test("coding agents: team memory under Agents, no data across sessions", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "coding", false);
  await goHash(page, "policy");
  await expect(page.getByTestId("section-tab-memory")).toBeVisible();
  await expect(page.getByTestId("section-tab-sentinel")).toHaveCount(0);
});

test("on a phone, production agents' Agents has no team memory tab", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setConnection(page, { mode: "adapter" });
  await journey(page, "production", true);
  await goHash(page, "govern");
  // its own views are in More, not a tab row over the list
  await page.getByTestId("menu-button").click();
  await expect(page.getByText("Data across sessions", { exact: true })).toBeVisible();
  await expect(page.getByText("Team memory", { exact: true })).toHaveCount(0);
});
