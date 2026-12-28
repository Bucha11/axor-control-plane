// Team memory kept tidy: what nothing was learned in is not listed, what is no
// longer wanted is deleted (an item, a repository, several at once), a note goes
// to any repository from the top of the page. On a phone, as it was found.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const B = "http://127.0.0.1:8400";
const SHOTS = process.env.AXOR_SHOTS;

test.describe("team memory on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("lists only what was learned; notes added, an item, folders and a repository deleted", async ({ page, request }) => {
    const tag = Math.random().toString(36).slice(2, 8);
    const place = async (id: string, label: string, note?: string) => {
      expect((await request.post(`${B}/v1/plane/tm-${id}/profile`, { data: { kind: "coding", agent: "claude-code",
        developer: `dev-${tag}`, repo: id, repo_label: label } })).ok()).toBeTruthy();
      if (note) expect((await request.post(`${B}/v1/memory/notes`, { data: { repo: id, text: note } })).ok()).toBeTruthy();
    };
    const api = `r-api-${tag}`;
    await place(`p-a-${tag}`, `test_tree_${tag}_a0`, "left by a test");
    await place(`p-b-${tag}`, `test_tree_${tag}_b0`, "left by a test");
    await place(`p-c-${tag}`, `test_tree_${tag}_empty0`);
    await place(`r-web-${tag}`, `${tag}/web`);
    const note = `Use pnpm, says ${tag}.`;            // other specs leave notes of their own
    await place(api, `${tag}/api`, note);
    await place("r-of-another", "acme/of-another", "It stays."); // the list is there while there are two

    await setConnection(page, { mode: "adapter" });
    await goHash(page, `memory?repo=${api}`);
    const view = page.getByTestId("team-memory");
    await expect(view.getByTestId("memory-preview")).toContainText(note);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/team-memory-390.png` });

    // the folder nothing was learned in is not in the list
    await view.getByTestId("memory-switch").click();
    await view.getByLabel("find a repository").fill(tag);
    const rows = view.getByTestId("memory-repo");
    await expect(rows).toHaveCount(3);
    await expect(rows.filter({ hasText: "empty0" })).toHaveCount(0);
    // both of the tests' folders, at once
    await view.getByTestId("memory-choose").click();
    await view.getByTestId("memory-choose-folders").click();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/team-memory-choose-390.png` });
    await view.getByTestId("memory-delete-chosen").click();
    await expect(page.getByTestId("ask")).toContainText("Delete the memory of 2 repositories?");
    await page.getByTestId("ask").locator("button[type=submit]").click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(`${tag}/api`);

    // a note to a repository nothing is remembered in yet: it opens there
    await view.getByTestId("memory-add").click();
    await view.getByTestId("memory-note-repo").selectOption({ label: `${tag}/web` });
    await view.getByLabel("note for every agent").fill("Node 22 only.");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/team-memory-add-390.png` });
    await view.getByRole("button", { name: "add the note" }).click();
    await expect(view.getByTestId("memory-preview")).toContainText("Node 22 only.");
    await expect(page).toHaveURL(new RegExp(`repo=r-web-${tag}`));

    // one item deleted: its repository, empty now, leaves the page
    await view.getByTestId("memory-on").getByRole("button", { name: "delete" }).click();
    await page.getByTestId("ask").locator("button[type=submit]").click();
    await expect(view.getByText("Node 22 only.")).toHaveCount(0);

    // the whole repository, from its own page; asked first, and No keeps it
    await goHash(page, `memory?repo=${api}`);
    await view.getByTestId("memory-forget").click();
    await page.keyboard.press("Escape");
    await expect(view.getByTestId("memory-preview")).toContainText(note);
    await view.getByTestId("memory-forget").click();
    await page.getByTestId("ask").locator("button[type=submit]").click();
    await expect(view.getByText(note)).toHaveCount(0);
    const left = (await (await request.get(`${B}/v1/memory`)).json()).repos as { repo: string }[];
    expect(left.filter((r) => r.repo.includes(tag))).toEqual([]);
  });

  test("a shell line that only names a runner is not remembered; a check is, without what was around it", async ({ page, request }) => {
    const tag = Math.random().toString(36).slice(2, 8);
    const repo = `r-cmd-${tag}`, node = `tm-cmd-${tag}`;
    expect((await request.post(`${B}/v1/plane/${node}/profile`, { data: { kind: "coding", agent: "claude-code",
      developer: `dev-${tag}`, repo, repo_label: `${tag}/cmd` } })).ok()).toBeTruthy();
    const lines = ['ps -eo pid,etime,args | grep -E "pytest|axor" | grep -v grep | head;',
      "cd packages/api && uv run pytest -q 2>&1 | tail -3; git status"];
    expect((await request.post(`${B}/v1/plane/${node}/telemetry`, { data: { run_id: `run-${tag}`,
      events: lines.map((command, seq) => ({ schema_version: "1.0", seq, node_id: node, kind: "tool_result",
        ts: new Date().toISOString(), causal_root: null, gate: null, verdict: null, payload: { tool: "Bash", status: "ok",
          preview: "", check: { kind: "tests", passed: true, command, summary: "3 passed" } } })) } })).ok()).toBeTruthy();
    await setConnection(page, { mode: "adapter" });
    await goHash(page, `memory?repo=${repo}`);
    const items = page.getByTestId(/^memory-item-/);
    await expect(items).toHaveCount(1);
    await expect(items).toContainText("cd packages/api && uv run pytest -q");
    await expect(items).not.toContainText("tail");
    await expect(items).toContainText("passed in 1 session ·");
    if (SHOTS) await items.screenshot({ path: `${SHOTS}/team-memory-cmd-390.png` });
  });
});
