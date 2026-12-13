// One press saves the team's policy for every laptop: a laptop connected with
// operator keys takes what widens only from a SIGNED policy
// (axor_wrap.agents.signed.trusted_policy), so with an operator key in this
// browser "save for the team" saves and signs; without one it says the save
// is not applied there — never "every sidecar picks it up".
import { expect, test, type Page } from "@playwright/test";
import { BACKEND, goHash, setConnection } from "./helpers";

const CLEAR = { allow: [], mode: "enforce", exceptions: [], trusted_sources: [] };

async function policyPage(page: Page, withKey: boolean) {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    data.state.journey = "coding";
    data.state.menuAll = false;
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "policy");
  if (withKey) {
    // an operator key made in this browser (as Settings does), then the page
    // loaded afresh: the key is read back from IndexedDB, not left in memory
    await page.evaluate(async () => {
      const k = await import("/src/opKey.ts");
      await k.create();
      await k.setOperatorId("ada@acme.io#policy");
    });
    await page.reload();
  }
  await expect(page.getByTestId("rule-secrets")).toBeVisible();
}

async function signed(request: import("@playwright/test").APIRequestContext) {
  return (await (await request.get(`${BACKEND}/v1/coding/policy/document`)).json()).signed as
    { seq: number; current: boolean };
}

test.describe("saving the team's policy signs it (one press)", () => {
  test.beforeEach(async ({ request }) => {
    await request.put(`${BACKEND}/v1/coding/rules`, { data: CLEAR });
  });
  test.afterEach(async ({ request }) => {
    await request.put(`${BACKEND}/v1/coding/rules`, { data: CLEAR });
  });

  test("with an operator key here, save for the team leaves it signed", async ({ page, request }) => {
    await policyPage(page, true);
    const view = page.getByTestId("coding-policy");
    await view.getByTestId("policy-mode-observe").check();
    await view.getByTestId("policy-save").click();
    await expect(view.getByTestId("policy-saved")).toHaveText("saved and signed — every laptop applies it within a minute");
    expect((await signed(request)).current).toBe(true);
    await expect(view.getByTestId("policy-signature")).toContainText("signed — sidecars with operator keys apply this policy");
    const doc = (await (await request.get(`${BACKEND}/v1/coding/policy`)).json()).signed.payload;
    expect(doc.rules.mode).toBe("observe");
    // an exception widens too: signed in the same press
    const ex = page.getByTestId("policy-exceptions");
    await ex.getByLabel("rule").selectOption("secrets");
    await ex.getByTestId("policy-exception-value").fill("tests/fixtures/*");
    await ex.getByTestId("policy-exception-add").click();
    await expect(ex.getByTestId("policy-saved")).toContainText("saved and signed");
    expect((await signed(request)).current).toBe(true);
  });

  test("without a key, the save says laptops with operator keys keep refusing", async ({ page, request }) => {
    await policyPage(page, false);
    const view = page.getByTestId("coding-policy");
    await view.getByTestId("policy-mode-observe").check();
    await view.getByTestId("policy-save").click();
    const said = view.getByTestId("policy-saved");
    await expect(said).toContainText("saved, not signed");
    await expect(said).toContainText("laptops connected with operator keys keep refusing it until it is signed");
    await expect(said).toContainText("Settings → workspace → operator keys");
    await expect(view).not.toContainText("every sidecar picks it up");
    expect((await signed(request)).current).toBe(false);
  });

  test("on a phone, which makes no operator key, it says to sign on the computer", async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await policyPage(page, false);
    const view = page.getByTestId("coding-policy");
    await view.getByTestId("policy-mode-observe").check();
    await view.getByTestId("policy-save").click();
    const said = view.getByTestId("policy-saved");
    await expect(said).toContainText("sign it on your computer: open Policy in the browser that holds your operator key");
    await expect(said).not.toContainText("make an operator key in this browser");
    await expect(page.getByTestId("policy-sign-where")).toHaveText(
      "sign it on your computer: open Policy in the browser that holds your operator key");
    expect((await signed(request)).current).toBe(false);
  });

  test("saved but the signature refused: the error, not saved", async ({ page }) => {
    await policyPage(page, true);
    await page.route("**/v1/coding/policy/signature", (r) => r.fulfill({ status: 409, contentType: "application/json",
      body: JSON.stringify({ detail: "the policy changed since this document was fetched — fetch it again and sign that" }) }));
    const view = page.getByTestId("coding-policy");
    await view.getByTestId("policy-mode-observe").check();
    await view.getByTestId("policy-save").click();
    await expect(view).toContainText("saved, but not signed");
    await expect(view).toContainText("the policy changed since this document was fetched");
    await expect(view.getByTestId("policy-saved")).toHaveCount(0);
  });
});
