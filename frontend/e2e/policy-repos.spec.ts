// Allowed repositories (coding policy): picked from what sessions reported —
// the ids are opaque — saved with the team's rules, and none named reads as any.
// The plane is answered here: the shared backend's rules stay as they were.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const REPOS = [
  { repo: "a1b2c3d4", label: "acme/api" },
  { repo: "e5f6a7b8", label: "acme/web" },
].map((r) => ({ ...r, items: [], preview: "", given_ids: [], sessions_given: 0, version: "", changes: [],
                drift: null, given: false }));

test("an admin allows a repository sessions reported, and takes it back", async ({ page }) => {
  let rules = { set: true, allow: [] as string[], mode: "enforce", by: "", ts: "", exceptions: [], trusted_sources: [],
                own: [], repos: [] as string[], version: 1, catalog: [] };
  const saved: string[][] = [];
  await page.route("**/v1/coding/rules", async (r) => {
    if (r.request().method() === "PUT") {
      const body = r.request().postDataJSON();
      saved.push(body.repos);
      rules = { ...rules, repos: body.repos, version: rules.version + 1 };
    }
    await r.fulfill({ json: rules });
  });
  await page.route("**/v1/memory", (r) => r.fulfill({ json: { repos: REPOS.slice(0, 1), others: REPOS.slice(1), fresh_days: 30, plan_tier: "team" } }));
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(data.state, { journey: "coding", menuAll: false });
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
  await goHash(page, "policy");
  const box = page.getByTestId("policy-repos");
  await expect(box.getByTestId("repos-any")).toBeVisible();
  await box.getByTestId("repo-pick").selectOption({ label: "acme/web" });
  await box.getByTestId("repo-add").click();
  await expect(box.getByTestId("allowed-repo")).toHaveText(["acme/webAllowed"]);
  expect(saved).toEqual([["e5f6a7b8"]]);
  // what is allowed is no longer offered (one named: the picker is behind "Add")
  await box.getByTestId("repo-add-open").click();
  await expect(box.getByTestId("repo-pick").locator("option")).toHaveText(["a repository sessions reported…", "acme/api"]);
  await box.getByRole("button", { name: "stop allowing acme/web" }).click();
  await expect(box.getByTestId("repos-any")).toBeVisible();
  expect(saved).toEqual([["e5f6a7b8"], []]);
});
