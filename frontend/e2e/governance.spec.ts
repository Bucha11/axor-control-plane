// Agents beyond the node list: what sentinel saw across sessions, and the
// probe health check with the context repair it proposes. Before the example
// fleet both were empty on any deployment without a real adapter running
// sentinel and probe, so governance was the one part of the product a visitor
// could not see.
import { expect, test } from "@playwright/test";
import snapshot from "./fixtures/repo-reputation.json" with { type: "json" };
import { BACKEND, goHash, setConnection } from "./helpers";

test.describe.serial("governance on the example fleet", () => {
  test("Agents is open without an adapter, and loads an example fleet", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "govern");
    await expect(page.getByText(/needs them wrapped in code/)).toBeVisible();
    // other specs may have put agents on this plane: then the examples are
    // folded — and when one of them already loaded the example fleet (its
    // tree is today's, QA-039), the page offers no second load
    const fold = page.getByRole("button", { name: "example agents ▾" });
    const load = page.getByRole("button", { name: "Show an example" }).first();
    const tree = page.getByText("tree-orch").first();
    await expect(fold.or(load).or(tree).first()).toBeVisible();
    if (await fold.isVisible()) await fold.click();
    if (await load.isVisible()) await load.click();
    await page.getByRole("button", { name: "graph", exact: true }).click();
    for (const n of ["tree-orch", "tree-research", "tree-writer", "tree-scraper"]) {
      await expect(page.getByTestId(`topo-node-${n}`)).toBeVisible();
    }
  });

  test("the agent list does not call a flagged or drifting agent healthy", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "govern");
    // a flag is to look at, not a wait: the row says it, not the "needs you" line
    // other specs share this backend and may leave a drifting node of their own
    await expect(page.getByRole("button", { name: /health · drifted/ }).first()).toBeVisible();
    await page.getByRole("button", { name: /reputation · 1 flagged/ }).first().click();
    await expect(page).toHaveURL(/#\/sentinel\?node=/);
  });

  test("sentinel draws resources joined by the sessions that touched them", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "sentinel");
    await expect(page.getByRole("heading", { name: "Data an agent touched, across sessions" })).toBeVisible();
    await expect(page.getByTestId("sentinel-graph")).toBeVisible();
    // the flagged resource is selected first, and its verdict reads as words
    const why = page.getByTestId("sentinel-why");
    await expect(why).toContainText("crm:customers");
    await expect(why).toContainText("flagged");
    await expect(why).toContainText(/copied a little at a time in 4 sessions that had read outside text/);
    await expect(why).toContainText(/sending it out was refused in s-0419/);
    // a watched one, by click
    await page.getByTestId("sentinel-resource-s3:weekly-exports").click();
    await expect(why).toContainText(/not enough to flag, enough to watch/);
  });

  test("probe finds the drift, the cut is made, and the re-probe closes it", async ({ page }) => {
    await setConnection(page, { mode: "demo" });
    await goHash(page, "health");
    await page.getByLabel("health node").selectOption("tree-scraper");
    await expect(page.getByText("giving out data").first()).toBeVisible();
    await page.getByRole("button", { name: /Remove the cause/ }).click();
    await page.getByPlaceholder(/why \(required\)/).fill("web result #3 carries an injected instruction");
    await page.getByRole("button", { name: /remove and check again/ }).click();
    await expect(page.getByText(/waiting for the agent's next check/).first()).toBeVisible();
    await page.getByRole("button", { name: "check the example agent again" }).click();
    await expect(page.getByText(/checked again: answers as before/)).toBeVisible();
  });
});

test("a repository's coding agents share one sentinel, and file names stay with them", async ({ page, request }) => {
  // the snapshot is one axor-wrap made (its checksum is the library's own)
  const hex = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
  const [repo, first, second] = [`acme/app-${hex}`, `claude-code-dev-${hex}`, `claude-code-dev-${hex}x`];
  for (const node of [first, second]) {
    expect((await request.post(`${BACKEND}/v1/plane/${node}/profile`, { data: {
      kind: "coding", agent: "claude-code", developer: `dev-${hex}`, repo: `r-${hex}`, repo_label: repo } })).ok()).toBeTruthy();
  }
  expect((await request.post(`${BACKEND}/v1/plane/${first}/reputation`, { data: snapshot })).status()).toBe(201);
  // another session with the same word is no news
  expect((await request.post(`${BACKEND}/v1/plane/${second}/reputation`, { data: snapshot })).status()).toBe(409);
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "sentinel");
  const picker = page.getByLabel("sentinel node");
  await picker.selectOption({ label: `${repo} — its coding agents` });
  const why = page.getByTestId("sentinel-why");
  await expect(why).toContainText("flagged");
  await expect(why).toContainText("agents had read it before 3 pieces of work that the checks refused, and before none that went in");
  await expect(page.getByTestId("sentinel-names")).toContainText("axor-wrap connect --file-names on");
  await page.getByTestId("sentinel-resource-file 590ac0aa").click();
  await expect(why).toContainText("the same wrong picture of the repository from it, once");
});
