// The header's search: the plane's answer grouped by kind, plus this person's
// own sessions on their machines found here; a result opens where it lives.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

test("a query finds steps, sessions, skills and memory, and a hit opens it", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  const asked: string[] = [];
  await page.route("**/v1/search?*", (r) => {
    asked.push(new URL(r.request().url()).searchParams.get("q") ?? "");
    return r.fulfill({ json: {
      q: "login",
      steps: [{ run_id: "run-1", node_id: "claude-code-ada-1", seq: 3, ts: "2026-12-16T10:00:00+00:00",
        tool: "Bash", what: "pytest tests/test_login.py" }],
      sessions: [{ node_id: "claude-code-bob-1", title: "fix login", repo: "web", pair: "tok-9" }],
      skills: [{ name: "login-helper", description: "signs a test user in" }],
      memory: [{ repo: "web", key: "k1", text: "tests: `pytest tests/test_login.py`" }],
    } });
  });
  await goHash(page, "inbox");
  await page.getByTestId("global-search").fill("l");
  await expect(page.getByTestId("search-results")).toHaveCount(0);
  await page.getByTestId("global-search").fill("login");
  const results = page.getByTestId("search-results");
  await expect(results.getByTestId("search-hit")).toHaveCount(4);
  for (const g of ["Sessions", "Skills", "Team memory", "Steps"]) await expect(results).toContainText(g);
  expect(asked).toEqual(["login"]);
  await results.getByText("fix login").click();
  await expect(page).toHaveURL(/#\/pair\/tok-9/);
});

test("nothing found says so", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/search?*", (r) => r.fulfill({ json: {
    q: "zzz", steps: [], sessions: [], skills: [], memory: [] } }));
  await goHash(page, "inbox");
  await page.getByTestId("global-search").fill("zzz");
  await expect(page.getByTestId("search-empty")).toContainText("Nothing found");
});
