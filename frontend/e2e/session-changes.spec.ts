// A remote session's Changes panel on a phone (390px): the files and their
// diffs come sealed from the laptop (axor-wrap host: `changes`), a file marked
// Viewed stays so for that content, and a device with control rights commits
// and opens a pull request (`commit`, `pr`); a view-only one sees neither.
//
// The plane's /v1/remote/* routes are answered by page.route; the laptop's
// frames are sealed here with the vectors' pair key (test-vectors/remote-e2e-v1.json)
// and the browser's commands opened the same way, as remote-e2e.spec.ts does.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../test-vectors/remote-e2e-v1.json"), "utf8"));
const M = v.machine_id as string;
const DEV = v.device_id as string;

const subtle = globalThis.crypto.subtle;
const pairKey = () => subtle.importKey("raw", Buffer.from(v.pair_key, "base64url"), "AES-GCM", false, ["encrypt", "decrypt"]);
const aad = (dir: string, n: number) => new TextEncoder().encode(`axor-remote-v1|${dir}|${M}|${DEV}|${n}`);
let counter = 1832870000000000;

async function sealed(inner: unknown, n = ++counter) {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad("h2d", n), tagLength: 128 },
    await pairKey(), new TextEncoder().encode(JSON.stringify(inner)));
  return { type: "sealed", to: DEV, n, nonce: Buffer.from(nonce).toString("base64url"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64url") };
}

async function opened(body: { from: string; n: number; nonce: string; ct: string }) {
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: Buffer.from(body.nonce, "base64url"),
    additionalData: aad("d2h", body.n), tagLength: 128 }, await pairKey(), Buffer.from(body.ct, "base64url"));
  return JSON.parse(new TextDecoder().decode(pt));
}

interface Plane { feed: unknown[]; sent: { type: string; [k: string]: unknown }[] }

async function mockPlane(page: Page, rights: "view" | "control"): Promise<Plane> {
  const plane: Plane = { feed: [], sent: [] };
  const host = { machine_id: M, host: "laptop", online: true, last_seen: new Date().toISOString(), terminals: ["tmux"],
    sealed: true, devices: [{ id: DEV, label: "phone", rights, allow_spawn: false }], sessions: [] };
  let seq = 0;
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [host] } }));
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    plane.sent.push(JSON.parse(r.request().postData()!));
    return r.fulfill({ json: { seq: ++seq } });
  });
  await page.route("**/v1/remote/feed*", async (r) => {
    if (!plane.feed.length) await new Promise((ok) => setTimeout(ok, 300));
    const items = plane.feed.splice(0).map((frame) => ({ seq: ++seq, machine_id: M, frame }));
    return r.fulfill({ json: { items, next: seq } }).catch(() => undefined);
  });
  return plane;
}

async function storeKeys(page: Page) {
  await page.goto("/offline.html");
  await page.evaluate(async ({ machineId, deviceId, hostPub, raw }) => {
    const bytes = Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    await new Promise<void>((done, fail) => {
      const req = indexedDB.open("axor-remote", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onerror = () => fail(req.error);
      req.onsuccess = () => {
        const t = req.result.transaction("keys", "readwrite");
        t.objectStore("keys").put({ id: deviceId }, "device");
        t.objectStore("keys").put({ machineId, deviceId, hostPub, key, created: Date.now() - 3_600_000, confirmed: true },
          `machine:${machineId}`);
        t.oncomplete = () => { req.result.close(); done(); };
        t.onerror = () => fail(t.error);
      };
    });
  }, { machineId: M, deviceId: DEV, hostPub: v.host_pub, raw: v.pair_key });
}

const S1 = { id: "s1", agent: "claude-code", session_id: "s1", cwd: "/home/me/api", title: "api", status: "done",
  profile: "personal", profile_color: "#7FA8CC", controllable: true, last_tool: "", terminal: "tmux",
  topic: "Fix the login redirect", updated: new Date().toISOString() };

const LONG = "x".repeat(400);
const FILES = [
  { path: "src/very/deep/folder/structure/with/a/long/path/login.ts", status: "modified", added: 2, removed: 1,
    binary: false, diff: "diff --git a/src/login.ts b/src/login.ts\n--- a/src/login.ts\n+++ b/src/login.ts\n"
      + `@@ -1,2 +1,3 @@\n-redirect("/")\n+redirect(next)\n+// ${LONG}\n context\n` },
  { path: "notes.md", status: "untracked", added: 1, removed: 0, binary: false,
    diff: "diff --git a/notes.md b/notes.md\nnew file mode 100644\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1,1 @@\n+hello\n" },
];

/** The commands of `type` the browser sent since `from`, opened. */
async function sentOf(plane: Plane, type: string, from = 0) {
  const out = [];
  for (const b of plane.sent.slice(from)) {
    const c = await opened(b as never);
    if (c.type === type) out.push(c);
  }
  return out;
}

async function waitFor(plane: Plane, type: string, from = 0) {
  await expect.poll(async () => (await sentOf(plane, type, from)).length).toBeGreaterThan(0);
  return (await sentOf(plane, type, from))[0];
}

/** The session open on its Changes tab, answered with `files` (and `head`: the
 *  answer's other fields — the branch, its header). */
async function openChanges(page: Page, plane: Plane, files: unknown[], head: Record<string, unknown> = {}) {
  await page.goto(`/#/sessions`);
  await waitFor(plane, "sync");
  plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["tmux"] }));
  await page.getByTestId("session-row-s1").click();
  const from = plane.sent.length;
  await page.getByTestId("session-changes-tab").click();
  const ask = await waitFor(plane, "changes", from);
  expect(ask).toMatchObject({ type: "changes", session: "s1" });
  plane.feed.push(await sealed({ type: "changes", session: "s1", id: ask.id, ok: true, repo: true,
    branch: "fix-login", base: "main", files, truncated: false, note: "", ...head }));
}

/** Answer the next `changes` the panel asks after `from`. */
async function answerChanges(plane: Plane, from: number, head: Record<string, unknown>) {
  const ask = await waitFor(plane, "changes", from);
  plane.feed.push(await sealed({ type: "changes", session: "s1", id: ask.id, ok: true, repo: true,
    branch: "fix-login", base: "main", files: FILES, truncated: false, note: "", ...head }));
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

test.describe("a session's changes on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Session info, on Activity: the repository and branch the laptop said, nothing unknown", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES, { name: "web", top: "/home/me/web" });
    await expect(page.getByTestId("changes-file")).toHaveCount(2);
    await page.getByTestId("session-activity-tab").click();
    const info = page.getByTestId("session-info");
    await expect(info.getByTestId("session-info-repository")).toContainText("web");
    await expect(info.getByTestId("session-info-branch")).toContainText("fix-login");
    await expect(info.getByTestId("session-info-machine")).toBeVisible();
    await expect(info.getByTestId("session-info-agent")).not.toBeEmpty();
    await expect(info).not.toContainText("undefined");
  });

  test("Session info without Changes read: no repository or branch line", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    await page.getByTestId("session-activity-tab").click();
    const info = page.getByTestId("session-info");
    await expect(info.getByTestId("session-info-folder")).toBeVisible();
    await expect(info.getByTestId("session-info-repository")).toHaveCount(0);
    await expect(info.getByTestId("session-info-branch")).toHaveCount(0);
  });

  test("lists the files, opens a diff that wraps, and a file marked Viewed stays so for its content", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES);

    await expect(page.getByTestId("changes-file")).toHaveCount(2);
    await expect(page.getByTestId("changes-branch")).toHaveText("fix-login vs main");
    await expect(page.getByTestId("changes-summary")).toContainText("2 files · +3 −1 · 0 of 2 viewed");
    // the tab says how many, now that the laptop answered
    await expect(page.getByTestId("session-changes-count")).toHaveText("2");
    const login = page.getByTestId("changes-file").first();
    await login.getByTestId("changes-file-toggle").click();
    const diff = login.getByTestId("changes-diff");
    await expect(diff).toContainText("+redirect(next)");
    await expect(diff.getByText("+redirect(next)")).toHaveCSS("color", "rgb(39, 101, 72)");
    await expect(diff.getByText('-redirect("/")')).toHaveCSS("color", "rgb(163, 50, 54)");
    expect(await fits(page)).toBeLessThanOrEqual(390);         // long lines and paths wrap
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/changes-390.png` });

    await login.getByTestId("changes-viewed").check();
    await expect(page.getByTestId("changes-summary")).toContainText("1 of 2 viewed");
    await expect(login.getByTestId("changes-diff")).toHaveCount(0);   // viewed folds it

    // opened again: the same content is still viewed; a file that changed is not
    await page.reload();
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-viewed").first()).toBeChecked();
    await expect(page.getByTestId("changes-viewed").nth(1)).not.toBeChecked();
    await page.getByTestId("changes-refresh").click();
    const again = await waitFor(plane, "changes", plane.sent.length - 1);
    const changed = [{ ...FILES[0], added: 3, diff: `${FILES[0].diff}+one more\n` }, FILES[1]];
    plane.feed.push(await sealed({ type: "changes", session: "s1", id: again.id, ok: true, repo: true,
      branch: "fix-login", base: "main", files: changed, truncated: false, note: "" }));
    await expect(page.getByTestId("changes-summary")).toContainText("0 of 2 viewed");
  });

  test("commits with the topic as the message, then opens a PR and shows its link", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-message")).toHaveValue("Fix the login redirect");

    const from = plane.sent.length;
    await page.getByTestId("changes-commit").click();
    const commit = await waitFor(plane, "commit", from);
    expect(commit).toMatchObject({ type: "commit", session: "s1", message: "Fix the login redirect" });
    expect(commit.paths).toBeUndefined();
    const refreshFrom = plane.sent.length;
    plane.feed.push(await sealed({ type: "act", act: "commit", session: "s1", id: commit.id, ok: true,
      sha: "1a2b3c4", branch: "fix-login", text: "Committed 1a2b3c4 on fix-login: Fix the login redirect" }));
    await expect(page.getByTestId("changes-act")).toHaveText("Committed 1a2b3c4 on fix-login: Fix the login redirect");
    // the changes are read again after a commit
    const reread = await waitFor(plane, "changes", refreshFrom);
    plane.feed.push(await sealed({ type: "changes", session: "s1", id: reread.id, ok: true, repo: true,
      branch: "fix-login", base: "main", files: FILES, truncated: false, note: "" }));

    const prFrom = plane.sent.length;
    await page.getByTestId("changes-pr").click();
    const pr = await waitFor(plane, "pr", prFrom);
    expect(pr).toMatchObject({ type: "pr", session: "s1", title: "Fix the login redirect" });
    plane.feed.push(await sealed({ type: "act", act: "pr", session: "s1", id: pr.id, ok: true, branch: "fix-login",
      url: "https://github.com/acme/api/pull/7", text: "Opened a pull request for fix-login: https://github.com/acme/api/pull/7" }));
    await expect(page.getByTestId("changes-pr-url")).toHaveAttribute("href", "https://github.com/acme/api/pull/7");
    expect(await fits(page)).toBeLessThanOrEqual(390);

    // a refusal is said where it was asked
    const refusedFrom = plane.sent.length;
    await page.getByTestId("changes-pr").click();
    const pr2 = await waitFor(plane, "pr", refusedFrom);
    plane.feed.push(await sealed({ type: "act", act: "pr", session: "s1", id: pr2.id, ok: false,
      text: "gh is not logged in on the laptop — run gh auth login there" }));
    await expect(page.getByTestId("changes-act")).toHaveText("gh is not logged in on the laptop — run gh auth login there");
    await expect(page.getByTestId("changes-pr-url")).toHaveCount(0);
    for (const b of plane.sent) expect(b.type).toBe("sealed");
  });

  test("git doesn't know who you are: set it from the phone, and the commit goes through", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-identity")).toHaveCount(0);

    let from = plane.sent.length;
    await page.getByTestId("changes-commit").click();
    const commit = await waitFor(plane, "commit", from);
    plane.feed.push(await sealed({ type: "act", act: "commit", session: "s1", id: commit.id, ok: false,
      code: "no_identity", text: "Git doesn't know who you are on this laptop — set it?" }));
    await expect(page.getByTestId("changes-act")).toHaveText("Git doesn't know who you are on this laptop — set it?");
    await expect(page.getByTestId("changes-identity")).toBeVisible();
    await page.getByTestId("changes-identity-name").fill("Ann Lee");
    await page.getByTestId("changes-identity-email").fill("ann@example.com");
    expect(await fits(page)).toBeLessThanOrEqual(390);
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/changes-identity-390.png` });

    from = plane.sent.length;
    await page.getByTestId("changes-identity-set").click();
    const identity = await waitFor(plane, "git_identity", from);
    expect(identity).toMatchObject({ type: "git_identity", session: "s1", name: "Ann Lee", email: "ann@example.com" });
    from = plane.sent.length;
    plane.feed.push(await sealed({ type: "act", act: "git_identity", session: "s1", id: identity.id, ok: true,
      text: "Git now knows you as Ann Lee <ann@example.com> on this laptop" }));
    // then the same commit again, by itself
    const again = await waitFor(plane, "commit", from);
    expect(again).toMatchObject({ type: "commit", session: "s1", message: "Fix the login redirect" });
    expect(again.id).not.toBe(commit.id);
    plane.feed.push(await sealed({ type: "act", act: "commit", session: "s1", id: again.id, ok: true,
      sha: "1a2b3c4", branch: "fix-login", text: "Committed 1a2b3c4 on fix-login: Fix the login redirect" }));
    await expect(page.getByTestId("changes-act")).toHaveText("Committed 1a2b3c4 on fix-login: Fix the login redirect");
    await expect(page.getByTestId("changes-identity")).toHaveCount(0);
  });

  test("on the default branch: New branch from the topic, then Open PR", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES, { branch: "main", base: "HEAD" });
    await expect(page.getByTestId("changes-branch")).toHaveText("main · not committed");
    await expect(page.getByTestId("changes-pr")).toHaveCount(0);
    await expect(page.getByTestId("changes-new-branch")).toContainText("axor/fix-the-login-redirect");
    expect(await fits(page)).toBeLessThanOrEqual(390);

    let from = plane.sent.length;
    await page.getByTestId("changes-new-branch").click();
    const branch = await waitFor(plane, "branch", from);
    expect(branch).toMatchObject({ type: "branch", session: "s1", name: "axor/fix-the-login-redirect" });
    from = plane.sent.length;
    plane.feed.push(await sealed({ type: "act", act: "branch", session: "s1", id: branch.id, ok: true,
      branch: "axor/fix-the-login-redirect", text: "Switched to a new branch axor/fix-the-login-redirect" }));
    await expect(page.getByTestId("changes-act")).toHaveText("Switched to a new branch axor/fix-the-login-redirect");
    await answerChanges(plane, from, { branch: "axor/fix-the-login-redirect", base: "main" });
    await expect(page.getByTestId("changes-branch")).toHaveText("axor/fix-the-login-redirect vs main");
    await expect(page.getByTestId("changes-pr")).toBeEnabled();

    // the remote has newer commits: pull first; gh not signed in: the command to copy
    from = plane.sent.length;
    await page.getByTestId("changes-pr").click();
    const pr = await waitFor(plane, "pr", from);
    plane.feed.push(await sealed({ type: "act", act: "pr", session: "s1", id: pr.id, ok: false, code: "behind",
      text: "the remote has newer commits — pull first?" }));
    from = plane.sent.length;
    await page.getByTestId("changes-pull").click();
    const pull = await waitFor(plane, "pull", from);
    expect(pull).toMatchObject({ type: "pull", session: "s1" });
    plane.feed.push(await sealed({ type: "act", act: "pull", session: "s1", id: pull.id, ok: true,
      text: "Pulled the remote's commits into axor/fix-the-login-redirect" }));
    await expect(page.getByTestId("changes-pull")).toHaveCount(0);
    from = plane.sent.length;
    await page.getByTestId("changes-pr").click();
    const pr2 = await waitFor(plane, "pr", from);
    plane.feed.push(await sealed({ type: "act", act: "pr", session: "s1", id: pr2.id, ok: false, code: "gh_auth",
      copy: "gh auth login", text: "gh isn't signed in on this laptop: run `gh auth login` there" }));
    await expect(page.getByTestId("changes-copy")).toHaveText("gh auth login");
    expect(await fits(page)).toBeLessThanOrEqual(390);
  });

  test("the header — ahead, behind, last commit — is read again after a commit", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES, { ahead: 0, behind: 2, upstream: "origin/fix-login",
      last_commit: { sha: "aaa1111", subject: "first" } });
    await expect(page.getByTestId("changes-ahead")).toHaveText("↑0 ↓2");
    await expect(page.getByTestId("changes-last-commit")).toHaveText("last commit aaa1111 · first");

    let from = plane.sent.length;
    await page.getByTestId("changes-commit").click();
    const commit = await waitFor(plane, "commit", from);
    from = plane.sent.length;
    plane.feed.push(await sealed({ type: "act", act: "commit", session: "s1", id: commit.id, ok: true,
      sha: "bbb2222", branch: "fix-login", text: "Committed bbb2222 on fix-login: Fix the login redirect" }));
    await answerChanges(plane, from, { ahead: 1, behind: 2, upstream: "origin/fix-login", files: [],
      last_commit: { sha: "bbb2222", subject: "Fix the login redirect" } });
    await expect(page.getByTestId("changes-ahead")).toHaveText("↑1 ↓2");
    await expect(page.getByTestId("changes-last-commit")).toHaveText("last commit bbb2222 · Fix the login redirect");
    expect(await fits(page)).toBeLessThanOrEqual(390);
  });

  test("nothing changed and no commit of its own: it says so, and offers no commit, branch or PR", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    // a branch merged long ago, 5 behind its base, the session touched no file
    await openChanges(page, plane, [], { branch: "fix/old-auth", base: "origin/master", ahead: 0, behind: 5,
      last_commit: { sha: "16e4fd7", subject: "fix: an old one" } });
    await expect(page.getByTestId("changes-none"))
      .toContainText("Nothing changed here: no file differs, and fix/old-auth has no commit that origin/master lacks");
    await expect(page.getByTestId("changes-actions")).toHaveCount(0);
    await expect(page.getByTestId("changes-pr")).toHaveCount(0);
    await expect(page.getByTestId("changes-next")).toHaveCount(0);
    expect(await fits(page)).toBeLessThanOrEqual(390);
  });

  test("a session that worked in two repositories shows both, and commits in the one asked", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    const api = { repo: true, top: "/home/me/api", name: "api", branch: "fix-login", base: "main", files: FILES,
      truncated: false, note: "", ahead: 0, behind: 0 };
    const web = { repo: true, top: "/home/me/web", name: "web", branch: "main", base: "HEAD",
      files: [FILES[1]], truncated: false, note: "", ahead: 0, behind: 0 };    // the same path, another repo
    await openChanges(page, plane, FILES, { ...api, repos: [api, web] });
    await expect(page.getByTestId("changes-repo")).toHaveCount(2);
    await expect(page.getByTestId("changes-repo-name")).toHaveText(["api", "web"]);
    await expect(page.getByTestId("changes-file")).toHaveCount(3);
    const second = page.getByTestId("changes-repo").nth(1);
    await expect(second.getByTestId("changes-branch")).toHaveText("main · not committed");
    expect(await fits(page)).toBeLessThanOrEqual(390);
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/changes-two-repos-390.png` });

    // a file viewed in one repository is not viewed in the other
    await page.getByTestId("changes-repo").first().getByTestId("changes-viewed").nth(1).check();
    await expect(second.getByTestId("changes-viewed")).not.toBeChecked();

    let from = plane.sent.length;
    await second.getByTestId("changes-new-branch").click();
    const branch = await waitFor(plane, "branch", from);
    expect(branch).toMatchObject({ type: "branch", session: "s1", repo: "/home/me/web" });
    plane.feed.push(await sealed({ type: "act", act: "branch", session: "s1", id: branch.id, ok: true,
      text: "Switched to a new branch axor/fix-the-login-redirect" }));
    await expect(second.getByTestId("changes-act")).toHaveText("Switched to a new branch axor/fix-the-login-redirect");
    await expect(page.getByTestId("changes-repo").first().getByTestId("changes-act")).toHaveCount(0);

    from = plane.sent.length;
    await page.getByTestId("changes-repo").first().getByTestId("changes-commit").click();
    const commit = await waitFor(plane, "commit", from);
    expect(commit).toMatchObject({ type: "commit", session: "s1", repo: "/home/me/api" });
  });

  test("a laptop that names no repositories: the panel reads as before, its acts name none", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-repo-name")).toHaveCount(0);
    const from = plane.sent.length;
    await page.getByTestId("changes-commit").click();
    const commit = await waitFor(plane, "commit", from);
    expect(commit.repo).toBeUndefined();
  });

  test("many files scroll: the list is never squeezed to the panel's height", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    const many = Array.from({ length: 40 }, (_, i) => ({ ...FILES[1], path: `f${i}.md` }));
    await openChanges(page, plane, many);
    await expect(page.getByTestId("changes-file")).toHaveCount(40);
    const panel = page.getByTestId("session-changes");
    const sizes = await panel.evaluate((el) => {
      const ul = el.querySelector("ul.changes-files") as HTMLElement;
      return { scroll: el.scrollHeight, client: el.clientHeight, ul: ul.clientHeight, inner: ul.scrollHeight };
    });
    expect(sizes.ul).toBe(sizes.inner);                 // nothing clipped inside the list
    expect(sizes.scroll).toBeGreaterThan(sizes.client); // the panel itself scrolls
    await page.getByTestId("changes-file").last().scrollIntoViewIfNeeded();
    await expect(page.getByTestId("changes-file").last()).toBeInViewport();
  });

  test("an open long diff is never cut off: the panel scrolls to its end", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    const body = Array.from({ length: 120 }, (_, i) => `+line ${i}`).join("\n");
    const long = [{ ...FILES[0], added: 120, diff: `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1,120 @@\n${body}\n` }];
    await openChanges(page, plane, long);
    await page.getByTestId("changes-file-toggle").click();
    const panel = page.getByTestId("session-changes");
    const sizes = await panel.evaluate((el) => {
      const ul = el.querySelector("ul.changes-files") as HTMLElement;
      return { ul: ul.clientHeight, inner: ul.scrollHeight, scroll: el.scrollHeight, client: el.clientHeight };
    });
    expect(sizes.ul).toBe(sizes.inner);                 // the list is as tall as its diff, not squeezed
    expect(sizes.scroll).toBeGreaterThan(sizes.client); // so the panel scrolls
    await page.getByText("+line 119").scrollIntoViewIfNeeded();
    await expect(page.getByText("+line 119")).toBeInViewport();
  });

  test("a view-only device reads the changes but is offered no commit or PR", async ({ page }) => {
    const plane = await mockPlane(page, "view");
    await storeKeys(page);
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-file")).toHaveCount(2);
    await expect(page.getByTestId("changes-view-only")).toBeVisible();
    await expect(page.getByTestId("changes-commit")).toHaveCount(0);
    await expect(page.getByTestId("changes-pr")).toHaveCount(0);
    await expect(page.getByTestId("changes-message")).toHaveCount(0);
    await expect(page.getByTestId("changes-new-branch")).toHaveCount(0);
  });

  test("a folder that is not a repository says so", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const from = plane.sent.length;
    await page.getByTestId("session-changes-tab").click();
    const ask = await waitFor(plane, "changes", from);
    plane.feed.push(await sealed({ type: "changes", session: "s1", id: ask.id, ok: true, repo: false,
      message: "/home/me/api is not a git repository — there are no changes to show" }));
    await expect(page.getByTestId("changes-no-repo")).toHaveText("/home/me/api is not a git repository — there are no changes to show");
    await expect(page.getByTestId("changes-commit")).toHaveCount(0);
  });
});

test.describe("a session's changes on a desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("a wide screen keeps Changes in short and Session info beside the chat, not beside the terminal", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await page.goto(`/#/sessions`);
    await waitFor(plane, "sync");
    plane.feed.push(await sealed({ type: "sessions", sessions: [S1], terminals: ["tmux"] }));
    await page.getByTestId("session-row-s1").click();
    const side = page.getByTestId("session-side");
    await expect(side.getByTestId("session-info-folder")).toBeVisible();
    await expect(side.getByTestId("session-side-changes")).toContainText("Changes");
    // Activity does not say it twice
    await page.getByTestId("session-activity-tab").click();
    await expect(page.getByTestId("session-info")).toHaveCount(1);
    await page.getByRole("button", { name: "Chat" }).click();
    // the short card opens the full panel; once read, it counts the files
    const from = plane.sent.length;
    await side.getByTestId("session-side-open-changes").click();
    await answerChanges(plane, from, {});
    await expect(page.getByTestId("changes-file")).toHaveCount(2);
    await expect(page.getByTestId("session-side")).toHaveCount(0);
    await page.getByTestId("session-changes-tab").click();
    await expect(page.getByTestId("session-side-changes")).toContainText("Changes (2)");
    await expect(page.getByTestId("session-info-branch")).toContainText("fix-login");
    await page.getByRole("button", { name: "Terminal" }).click();
    await expect(page.getByTestId("session-side")).toHaveCount(0);
  });

  for (const repos of [1, 2]) {
    test(`beside the chat, many files scroll (${repos} repositories)`, async ({ page }) => {
      const plane = await mockPlane(page, "control");
      await storeKeys(page);
      const many = Array.from({ length: 40 }, (_, i) => ({ ...FILES[1], path: `f${i}.md` }));
      const one = { repo: true, top: "/home/me/api", name: "api", branch: "fix-login", base: "main", files: many,
        truncated: false, note: "", ahead: 0, behind: 0 };
      await openChanges(page, plane, many, repos === 2 ? { ...one, repos: [one, { ...one, top: "/home/me/web", name: "web" }] } : {});
      await expect(page.getByTestId("changes-file")).toHaveCount(40 * repos);
      const panel = page.getByTestId("session-changes");
      const sizes = await panel.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight,
        lists: [...el.querySelectorAll("ul.changes-files")].map((ul) => [ul.clientHeight, ul.scrollHeight]) }));
      for (const [h, inner] of sizes.lists) expect(h).toBe(inner);
      expect(sizes.scroll).toBeGreaterThan(sizes.client);
      const box = (await panel.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 3000);
      await expect.poll(() => panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    });
  }

  test("open beside the chat, not in its place", async ({ page }) => {
    const plane = await mockPlane(page, "control");
    await storeKeys(page);
    await openChanges(page, plane, FILES);
    await expect(page.getByTestId("changes-file")).toHaveCount(2);
    await expect(page.getByTestId("session-chat")).toBeVisible();
    const chat = (await page.getByTestId("session-chat").boundingBox())!;
    const panel = (await page.getByTestId("session-changes").boundingBox())!;
    expect(panel.x).toBeGreaterThan(chat.x + chat.width - 1);
    if (process.env.AXOR_SHOTS) await page.screenshot({ path: `${process.env.AXOR_SHOTS}/changes-desktop.png` });
    await page.getByTestId("session-changes-tab").click();         // closes it again
    await expect(page.getByTestId("session-changes")).toHaveCount(0);
  });
});
