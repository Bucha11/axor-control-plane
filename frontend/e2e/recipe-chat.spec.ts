// A recipe run reads as a chat, like a session: the task, each step's agent
// saying what it did, the person's messages to it, and a box to write more.
import { expect, test, type Page } from "@playwright/test";
import { goHash } from "./helpers";

const TREE = "tree-chat-1";
const now = () => new Date().toISOString();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function coding(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const raw = localStorage.getItem("axor-app");
    const data = raw ? JSON.parse(raw) : { state: {}, version: 0 };
    Object.assign(data.state, { journey: "coding" });
    localStorage.setItem("axor-app", JSON.stringify(data));
  });
}

async function plane(page: Page, state: "running" | "done", said: { id: string; text: string; ts: string }[]) {
  await page.route(`**/v1/trees/${TREE}`, (r) => r.fulfill({ json: {
    tree_run: TREE, updated_ts: now(), task: "add a login page", status: state, stages: [["plan"], ["build"]],
    items: [], flow: {}, excised: [],
    nodes: {
      plan: { agent: "claude-code", model: "", count: 1, access: "read", out: "plan", after: [],
              runs: [{ index: 0, node_id: "n-plan", status: "ok" }] },
      build: { agent: "codex", model: "", count: 1, access: "write", out: "text", after: ["plan"],
               runs: [{ index: 0, node_id: "n-build", status: state === "running" ? "running" : "ok" }] } } } }));
  await page.route(`**/v1/trees/${TREE}/runs/n-plan/steps`, (r) => r.fulfill({ json: { node_id: "n-plan", steps: [
    { id: 1, ts: ago(60_000), kind: "task", text: "the prompt it was given" },
    { id: 2, ts: ago(59_000), kind: "said", role: "assistant", text: "Plan: a form, then a session cookie." }] } }));
  await page.route(`**/v1/trees/${TREE}/runs/n-build/steps`, (r) => r.fulfill({ json: { node_id: "n-build", steps: [
    { id: 3, ts: ago(30_000), kind: "tool_call", tool: "Edit", target: "login.tsx" },
    { id: 4, ts: ago(29_000), kind: "said", role: "assistant", text: "Building the form." }] } }));
  const job = { job_id: "jc1", machine_id: "m1", owner: "", created_by: "", kind: "tree_run",
    spec: { task: "add a login page" }, state, cancel_requested: false, lease_until: null,
    progress: { tree_run: TREE, heard: said.slice(0, 1).map((m) => m.id) }, eval_id: null, error: "",
    created_ts: ago(90_000), updated_ts: now() };
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [job] } }));
  await page.route("**/v1/machine-jobs/jc1", (r) => r.fulfill({ json: { ...job, said } }));
}

test("a running recipe reads as a chat, and a message to it is sent from its box", async ({ page }) => {
  await coding(page);
  const said = [{ id: "s1", text: "use cookies, not tokens", ts: ago(40_000) }];
  await plane(page, "running", said);
  const sent: string[] = [];
  await page.route("**/v1/machine-jobs/jc1/message", (r) => {
    sent.push(JSON.parse(r.request().postData()!).text);
    said.push({ id: "s2", text: "and a logout button", ts: now() });
    return r.fulfill({ json: said[said.length - 1] });
  });
  await goHash(page, `govern/tree/${TREE}`);
  const chat = page.getByTestId("recipe-chat");
  await expect(chat.getByTestId("recipe-chat-task")).toHaveText("add a login page");
  // each step's agent says what it did, in order; the prompt it was given is not shown
  const runs = chat.getByTestId("recipe-chat-run");
  await expect(runs).toHaveCount(2);
  await expect(runs.nth(0)).toContainText("plan · Claude Code");
  await expect(runs.nth(0)).toContainText("Plan: a form, then a session cookie.");
  await expect(chat).not.toContainText("the prompt it was given");
  await expect(runs.nth(1)).toContainText("build · Codex");
  await expect(runs.nth(1)).toContainText("working…");
  await expect(runs.nth(1)).toContainText("1 tool call");
  // what you wrote sits where you wrote it: after the plan, before the build
  const you = chat.getByTestId("recipe-chat-you");
  await expect(you).toHaveText(["use cookies, not tokens"]);
  await expect(chat.getByTestId("recipe-chat-heard")).toHaveText("the agents have it");
  const order = await chat.locator('[data-testid="recipe-chat-run"], [data-testid="recipe-chat-you"]').allTextContents();
  expect(order.findIndex((x) => x.includes("cookies"))).toBe(1);
  await page.getByTestId("recipe-chat-input").fill("and a logout button");
  await page.getByTestId("recipe-chat-send").click();
  await expect(you).toHaveText(["use cookies, not tokens", "and a logout button"]);
  await expect(chat.getByTestId("recipe-chat-heard").last()).toHaveText("sent — the agents take it at their next turn");
  expect(sent).toEqual(["and a logout button"]);
  // the stepper is folded under the chat; the way back is Sessions
  await expect(page.getByTestId("tree-details")).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("tree-back")).toHaveText(/Sessions/);
});

test("an ended recipe run says so where its box was", async ({ page }) => {
  await coding(page);
  await plane(page, "done", []);
  await goHash(page, `govern/tree/${TREE}`);
  await expect(page.getByTestId("recipe-chat-run")).toHaveCount(2);
  await expect(page.getByTestId("recipe-chat-input")).toHaveCount(0);
  await expect(page.getByTestId("recipe-chat-ended")).toContainText("This run has ended");
});
