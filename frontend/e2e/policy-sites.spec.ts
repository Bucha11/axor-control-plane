// Sites agents may reach (coding policy): the registries until the team changes
// the list; what is trusted or sent to is shown open too, and never saved into it.
// The plane is answered here: the shared backend's rules stay as they were.
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

async function open(page: Page, more: object) {
  let rules = { set: true, allow: [], mode: "enforce", by: "", ts: "", trusted_sources: ["docs.acme.dev"], own: [], repos: [],
                exceptions: [{ rule: "sends_out", host: "stand.acme.dev" }], version: 1, catalog: [], ...more };
  const saved: unknown[] = [];
  await page.route("**/v1/coding/rules", (r) => r.fulfill({ json: rules }));
  await page.route("**/v1/coding/exceptions", async (r) => {
    const { reach } = r.request().postDataJSON();
    saved.push(reach);
    rules = { ...rules, reach, version: rules.version + 1 } as typeof rules;
    await r.fulfill({ json: rules });
  });
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: "coding", menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "policy");
  return saved;
}

test("an admin opens a private registry beside the public ones, closes one, and goes back", async ({ page }) => {
  const saved = await open(page, { reach: null, reach_default: ["pypi.org", "registry.npmjs.org"] });
  const box = page.getByTestId("policy-sites");
  await expect(box.getByTestId("site")).toHaveText([/pypi\.org/, /registry\.npmjs\.org/]);
  await expect(box.getByTestId("site-also")).toHaveText(["docs.acme.dev · trusted", "stand.acme.dev · sends to"]);
  await expect(box.getByTestId("sites-default")).toHaveCount(0);
  await box.getByTestId("site-add").click();
  await expect(box.getByTestId("site-ask")).toBeVisible();
  await box.getByTestId("site-host").fill("https://NPM.acme.dev:8443/simple");
  await box.getByTestId("site-add").click();
  await expect(box.getByTestId("site")).toHaveCount(3);
  await box.getByRole("button", { name: "close pypi.org to agents" }).click();
  await expect(box.getByTestId("site")).toHaveCount(2);
  await box.getByTestId("sites-default").click();
  await expect(box.getByTestId("site")).toHaveText([/pypi\.org/, /registry\.npmjs\.org/]);
  expect(saved).toEqual([["pypi.org", "registry.npmjs.org", "npm.acme.dev"], ["registry.npmjs.org", "npm.acme.dev"], null]);
});

test("a plane that has no such list shows none", async ({ page }) => {
  await open(page, {});
  await expect(page.getByTestId("policy-trusted-sources")).toBeVisible();
  await expect(page.getByTestId("policy-sites")).toHaveCount(0);
});
