// "Your rules" on the policy screen, on a phone: a rule is chosen (what to
// check, how, what to do), only its pattern typed; it reaches the sidecars in
// the team's policy, and can be turned off and deleted.
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash, setConnection } from "./helpers";

const CLEAR = { allow: [], mode: "enforce", exceptions: [], trusted_sources: [], own: [] };

async function policyPage(page: Page) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    data.state.journey = "coding";
    data.state.menuAll = false;
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "policy");
  await expect(page.getByTestId("your-rules")).toBeVisible();
}

async function sent(request: import("@playwright/test").APIRequestContext) {
  return (await (await request.get(`${BACKEND}/v1/coding/policy`)).json()).rules?.own ?? [];
}

test.describe("your rules, at 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(async ({ request }) => {
    await request.put(`${BACKEND}/v1/coding/rules`, { data: CLEAR });
  });
  test.afterEach(async ({ request }) => {
    await request.put(`${BACKEND}/v1/coding/rules`, { data: CLEAR });
  });

  test("add a rule by choosing its parts, turn it off, delete it", async ({ page, request }) => {
    await policyPage(page);
    const box = page.getByTestId("your-rules");
    await box.getByTestId("own-rule-new").click();
    const form = box.getByTestId("own-rule-form");
    // nothing typed: said what to type, nothing saved
    await form.getByTestId("own-rule-add").click();
    await expect(box.getByTestId("own-rule-ask")).toContainText("type what to look for");
    expect(await sent(request)).toEqual([]);

    await form.getByTestId("own-rule-on-command").click();
    await form.getByTestId("own-rule-op-contains").click();
    await form.getByTestId("own-rule-pattern").fill("prisma migrate reset");
    await form.getByTestId("own-rule-action-ask").click();
    await expect(form.getByTestId("own-rule-preview")).toHaveText("command contains prisma migrate reset → ask me");
    // the form fits the phone
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const id of ["own-rule-pattern", "own-rule-add", "own-rule-action-ask", "own-rule-op-matches"]) {
      const b = await form.getByTestId(id).boundingBox();
      expect(b!.x + b!.width, id).toBeLessThanOrEqual(390);
    }
    await form.getByTestId("own-rule-add").click();
    await expect(box.getByTestId("own-rule")).toHaveCount(1);
    await expect(box.getByTestId("own-rule-name")).toHaveText("command contains prisma migrate reset → ask me");
    await expect(box.getByTestId("policy-saved")).toBeVisible();
    await expect(box.getByTestId("own-rule-form")).toHaveCount(0);
    let own = await sent(request);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ on: "command", op: "contains", pattern: "prisma migrate reset",
                                   action: "ask", off: false });

    // a second one, with a name
    await box.getByTestId("own-rule-new").click();
    await form.getByTestId("own-rule-on-path").click();
    await form.getByTestId("own-rule-op-matches").click();
    await form.getByTestId("own-rule-pattern").fill("**/.env*");
    await form.getByTestId("own-rule-action-refuse").click();
    await form.getByTestId("own-rule-label-input").fill("Env files");
    await form.getByTestId("own-rule-add").click();
    await expect(box.getByTestId("own-rule")).toHaveCount(2);
    await expect(box.getByTestId("own-rule-label")).toHaveText("Env files");
    await expect(box.getByTestId("own-rule").nth(1)).toContainText("file path matches **/.env* → refused");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // turned off: still listed, sent as off
    await box.getByTestId("own-rule").first().getByTestId("own-rule-toggle").click();
    await expect(box.getByTestId("own-rule").first()).toContainText("turned off");
    await expect.poll(async () => (await sent(request))[0]?.off).toBe(true);

    // deleted: gone from the screen and the policy
    await box.getByTestId("own-rule").first().getByTestId("own-rule-delete").click();
    await expect(box.getByTestId("own-rule")).toHaveCount(1);
    own = await sent(request);
    expect(own.map((r: { label: string }) => r.label)).toEqual(["Env files"]);
  });

  test("a pattern the plane refuses says why", async ({ page }) => {
    await policyPage(page);
    const box = page.getByTestId("your-rules");
    await box.getByTestId("own-rule-new").click();
    const form = box.getByTestId("own-rule-form");
    await form.getByTestId("own-rule-on-path").click();
    await form.getByTestId("own-rule-op-matches").click();
    await form.getByTestId("own-rule-pattern").fill("**");
    await form.getByTestId("own-rule-add").click();
    await expect(box).toContainText("that matches everything");
    await expect(box.getByTestId("own-rule")).toHaveCount(0);
  });
});
