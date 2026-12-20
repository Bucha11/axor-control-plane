// The team's runners: Settings → runners lists them, "Add a runner" gives one
// install command with its key, remove takes one away. New tree run offers a
// runner — labelled "team runner" — to whoever may use it, and only then. On a
// phone. An admin picks who is on call for a runner from the
// workspace's people; on call, a card answered by someone else says so. The
// runners, machines, people and asks are stubbed on the wire; the plane is a
// signed-in one (an open plane has no team: no runners tab).
import { createHmac, createDecipheriv, hkdfSync, webcrypto } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const NOW = new Date().toISOString();
const RUNNER = { machine_id: "m-runner", host: "ci-box", repo_label: "acme/api", agents: ["claude-code"],
                 last_seen: NOW, online: true, yours: false, team: true, usable: true,
                 jobs: ["tree_run"], platform: "linux", capabilities: [],
                 repos: [{ path: "/srv/acme/api", label: "acme/api", skills: [] }] };
const LAPTOP = { ...RUNNER, machine_id: "m-ada", host: "ada-laptop", yours: true, team: false };

/** A signed-in admin of a plane that needs a sign-in, with three teammates. */
async function signedIn(page: Page, email = "lead@acme.io", role = "admin"): Promise<void> {
  await setConnection(page, { mode: "adapter" });
  await page.addInitScript((email) => {
    window.sessionStorage.setItem("axor-app", JSON.stringify({ version: 0, state: {
      apiToken: "acc-1", refreshToken: "ref-1", identityEmail: email,
      vaultSigningToken: "", vaultCredsToken: "", guestTokens: [] } }));
  }, email);
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: true, authenticated: true, scopes: ["read", "ingest", "operate"], accounts: true } }));
  await page.route("**/identity/v1/me", (r) => r.fulfill({ json: {
    user: { user_id: "u1", email }, active_org: "org_1", role,
    memberships: [{ org_id: "org_1", role, name: "Acme", tier: "business" }] } }));
  await page.route("**/identity/v1/orgs/org_1/members", (r) => r.fulfill({ json: { members: [
    { user_id: "u1", email: "lead@acme.io", role: "admin", since: NOW },
    { user_id: "u2", email: "ann@acme.io", role: "member", since: NOW },
    { user_id: "u3", email: "bob@acme.io", role: "member", since: NOW },
    { user_id: "u4", email: "vic@acme.io", role: "viewer", since: NOW }] } }));
  // a paid plan: any number of runners, and the admins pick who is on call
  await page.route("**/v1/license/entitlements", (r) => r.fulfill({ json: {
    tier: "business", free: false, developers: null, agent_families: null, agent_family: null,
    locked: {}, locked_trees: {}, reasons: {} } }));
}

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [name, viewport] of [["phone", { width: 390, height: 844 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("Settings → runners lists the runners, adds one with its install command, removes one", async ({ page }) => {
      let runners = [
        { key_id: "ak_run1", created_ts: NOW,
          machines: [{ machine_id: "m-runner", host: "ci-box", platform: "linux", last_seen: NOW, online: true,
                       responders: [] as string[] }] },
      ];
      const removed: string[] = [];
      await signedIn(page);
      await page.route("**/v1/runners", async (r) => {
        if (r.request().method() === "POST") {
          runners = [...runners, { key_id: "ak_run2", created_ts: NOW, machines: [] }];
          await r.fulfill({ status: 201, json: { key_id: "ak_run2", secret: "ak_run2.runner-secret-shown-once-xyz" } });
        } else {
          await r.fulfill({ json: { runners, admins: ["lead@acme.io"] } });
        }
      });
      await page.route("**/v1/runners/machines/m-runner/responders", async (r) => {
        const people = (r.request().postDataJSON() as { people: string[] }).people;
        runners = runners.map((x) => ({ ...x, machines: x.machines.map((m) => ({ ...m, responders: people })) }));
        await r.fulfill({ json: { machine_id: "m-runner", responders: people } });
      });
      await page.route("**/v1/runners/ak_*", async (r) => {
        const id = r.request().url().split("/").pop()!;
        removed.push(id);
        runners = runners.filter((x) => x.key_id !== id);
        await r.fulfill({ json: { revoked: id, machines: ["m-runner"] } });
      });
      await goHash(page, "settings?tab=runners");
      await expect(page.getByTestId("settings-tab-runners")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("runner")).toHaveCount(1);
      await expect(page.getByTestId("runner-name")).toHaveText("ci-box");

      // on call: nobody named is the admins; people are picked, never typed
      await expect(page.getByTestId("runner-oncall-admins")).toHaveText("the workspace's admins (lead@acme.io)");
      const add = page.getByTestId("runner-oncall-add");
      await expect(add.locator("option")).toHaveText(["+ a person…", "lead@acme.io", "ann@acme.io", "bob@acme.io"]);
      await add.selectOption("ann@acme.io");
      await expect(page.getByTestId("runner-responder")).toHaveText(["ann@acme.io×"]);
      await page.getByTestId("runner-oncall-add").selectOption("bob@acme.io");
      await expect(page.getByTestId("runner-responder")).toHaveText(["ann@acme.io×", "bob@acme.io×"]);
      await expect(page.getByTestId("runner-oncall-admins")).toHaveCount(0);
      await page.getByRole("button", { name: "take ann@acme.io off call" }).click();
      await expect(page.getByTestId("runner-responder")).toHaveText(["bob@acme.io×"]);
      await fits(page, viewport.width);

      await page.getByTestId("runner-add").click();
      await expect(page.getByTestId("runner-install")).toBeVisible();
      await page.getByTestId("runner-where-linux").click();
      const cmd = page.getByTestId("runner-cmd");
      await expect(cmd).toContainText("curl -LsSf https://useaxor.net/install.sh | sh -s --");
      await page.getByTestId("runner-where-windows").click();
      await expect(cmd).toContainText("install.ps1");
      // the key goes into the command (shortened on the page, copied whole)
      await expect(cmd).toContainText("ak_run2.runner-s");
      await expect(page.getByTestId("runner")).toHaveCount(2);
      await expect(page.getByTestId("runner-name").nth(1)).toHaveText("waiting for it to connect");
      await expect(page.getByTestId("runner-oncall")).toHaveCount(1);   // a runner not connected yet: none
      await fits(page, viewport.width);

      await page.getByTestId("runner-remove").first().click();
      await page.getByTestId("ask").getByRole("button", { name: "ok" }).click();
      await expect.poll(() => removed).toEqual(["ak_run1"]);
      await expect(page.getByTestId("runner")).toHaveCount(1);
    });

    test("on the free plan: one runner, on call to the admins — more, or picking people, is Coding", async ({ page }) => {
      const runners = [
        { key_id: "ak_run1", created_ts: NOW,
          machines: [{ machine_id: "m-runner", host: "ci-box", platform: "linux", last_seen: NOW, online: true,
                       responders: [] as string[] }] },
      ];
      let posted = 0;
      await signedIn(page);
      await page.route("**/v1/license/entitlements", (r) => r.fulfill({ json: {
        tier: "community", free: true, developers: 3, agent_families: 1, agent_family: null,
        locked: {}, locked_trees: {}, reasons: {} } }));
      await page.route("**/v1/runners", async (r) => {
        if (r.request().method() === "POST") posted += 1;
        await r.fulfill({ json: { runners, admins: ["lead@acme.io"] } });
      });
      await goHash(page, "settings?tab=runners");
      await expect(page.getByTestId("runner")).toHaveCount(1);
      await expect(page.getByTestId("runner-oncall-admins")).toHaveText("the workspace's admins (lead@acme.io)");
      await expect(page.getByTestId("runner-oncall-add")).toBeDisabled();
      await expect(page.getByTestId("runner-oncall-plan")).toContainText("Coding plan");
      await expect(page.getByTestId("runner-add")).toBeDisabled();
      await expect(page.getByTestId("runner-add-plan")).toContainText("the free plan has 1 runner — more are on the Coding plan");
      expect(posted).toBe(0);
      await fits(page, viewport.width);
      await page.getByTestId("runner-add-plan").click();
      await expect(page).toHaveURL(/#\/pricing\?for=coding/);
    });

    test("New tree run offers a team runner, labelled, to whoever may use it", async ({ page }) => {
      const queued: { machine_id: string }[] = [];
      let machines = [RUNNER, { ...RUNNER, machine_id: "m-other", host: "locked-box", usable: false }];
      await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
      await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
      await page.route("**/v1/machine-jobs", async (r) => {
        queued.push(r.request().postDataJSON());
        await r.fulfill({ status: 201, json: { job_id: "job-r", machine_id: "m-runner", kind: "tree_run",
          state: "queued", spec: { task: "t", nodes: {} }, cancel_requested: false, progress: {}, error: "",
          created_by: "dev@acme.io", lease_until: null, eval_id: null, created_ts: NOW, updated_ts: NOW } });
      });
      await goHash(page, "govern?build=1");
      const runner = page.getByTestId("tree-machine-m-runner");
      await expect(runner).toContainText("ci-box · team runner");
      // one the workspace does not let this person use is not offered
      await expect(page.getByTestId("tree-machine-m-other")).toHaveCount(0);
      await fits(page, viewport.width);
      await page.getByTestId("tree-task").fill("Fix the failing test");
      await page.getByTestId("tree-folder").selectOption({ label: "acme/api" });
      await page.getByTestId("tree-run").click();
      await expect.poll(() => queued.length).toBe(1);
      expect(queued[0].machine_id).toBe("m-runner");

      // with a laptop of their own too, both are offered, the runner said as the team's
      machines = [LAPTOP, RUNNER];
      await page.reload();
      await expect(page.getByTestId("tree-machine-m-ada")).not.toContainText("team runner");
      await expect(page.getByTestId("tree-machine-m-runner")).toContainText("team runner");
    });
  });
}

test("a runner's command names this browser: once it answers, New session chats with it, no code to scan", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const M = "m-runner";
  let host: Record<string, unknown> | null = null;
  let box = "";
  let seq = 0;
  const feed: unknown[] = [];
  const sent: { type: string; from: string; n: number; nonce: string; ct: string }[] = [];
  await signedIn(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: host ? [{ ...RUNNER, chat: true }] : [] } }));
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: host ? [host] : [] } }));
  await page.route("**/v1/remote/feed*", async (r) => {
    await new Promise((ok) => setTimeout(ok, 300));
    const items = feed.splice(0).map((frame) => ({ seq: ++seq, machine_id: M, frame }));
    await r.fulfill({ json: { items, next: seq } }).catch(() => undefined);
  });
  await page.route("**/v1/remote/hosts/*/send", (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ status: 202, json: { seq: sent.length } });
  });
  await page.route("**/v1/runners", (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ json: { runners: [], admins: [] } });
    box = r.request().postDataJSON().box;
    // without it the plane refuses the body (422)
    expect(r.request().headers()["content-type"]).toBe("application/json");
    return r.fulfill({ status: 201, json: { key_id: "ak_run2", secret: "ak_run2.runner-secret-shown-once-xyz" } });
  });

  await goHash(page, "settings?tab=runners");
  await page.getByTestId("runner-add").click();
  await expect(page.getByTestId("runner-knows")).toContainText("It will know this device");
  await page.getByTestId("runner-where-linux").click();
  await page.getByTestId("runner-install").getByRole("button", { name: "copy" }).first().click();
  const cmd = await page.evaluate(() => navigator.clipboard.readText());
  const code = /ak_run2\.runner-secret-shown-once-xyz\+([A-HJ-NP-Z2-9]{26})/.exec(cmd)![1];
  expect(box).not.toContain(code);

  // the runner: opens the box with the code of its command…
  const raw = Buffer.from(box, "base64url");
  const key = Buffer.from(hkdfSync("sha256", code, "axor-invite-v1", "box", 32));
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  d.setAAD(Buffer.from("axor-invite-v1"));
  d.setAuthTag(raw.subarray(-16));
  const { devices } = JSON.parse(Buffer.concat([d.update(raw.subarray(12, -16)), d.final()]).toString());
  expect(devices).toHaveLength(1);
  const me = devices[0] as { id: string; pub: string; label: string };
  // …and answers with its own key, proved with the same code
  const pair = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = Buffer.from(await webcrypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url");
  const proof = (of: string) => createHmac("sha256", code).update(`axor-invite-v1|${M}|${me.id}|${me.pub}|${of}`).digest("hex");
  const answer = (p: string) => ({ machine_id: M, host: "ci-box", online: true, last_seen: NOW, terminals: ["tmux"],
    sealed: true, sessions: [], devices: [{ id: me.id, label: me.label, rights: "control", allow_spawn: true,
      welcome: { host_pub: pub, proof: p } }] });

  // a key the code does not prove (the plane's own, say) is not taken
  host = answer("0".repeat(64));
  // the same page goes on, never loaded anew: it became a device just now
  await page.evaluate((m) => { window.location.hash = `#/sessions/new?runner=${m}`; }, M);
  await expect(page.getByTestId("new-session-blocked")).toContainText("does not know this device");
  expect(sent).toHaveLength(0);

  host = answer(proof(pub));
  feed.push({ type: "devices", sealed: true, devices: host.devices });
  await expect(page.getByTestId("new-session")).toContainText("ci-box · team runner");
  await expect(page.getByTestId("new-session-blocked")).toHaveCount(0);
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  for (const s of sent) expect(s).toMatchObject({ type: "sealed", from: me.id });
});

test("an open plane (no sign-in) has no runners to manage; the old address lands on Settings → Runners", async ({ page }) => {
  await page.route("**/v1/auth/status", (r) => r.fulfill({ json: {
    auth_enabled: false, authenticated: true, scopes: ["read", "ingest", "operate", "admin"], operator: true } }));
  await goHash(page, "runners");
  await expect(page).toHaveURL(/#\/settings\?tab=runners$/);
  await expect(page.getByTestId("runners-not-here")).toContainText("no sign-in");
  await expect(page.getByTestId("runners")).toHaveCount(0);
});

test("a machine's accounts and the team's runners are two Settings tabs, not a Sessions page", async ({ page }) => {
  await signedIn(page);
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [
    { ...LAPTOP, accounts: [{ id: "personal", agent: "claude-code", name: "personal" }] }, RUNNER] } }));
  await page.route("**/v1/runners", (r) => r.fulfill({ json: { runners: [], admins: ["lead@acme.io"] } }));
  await goHash(page, "sessions");
  await expect(page.getByTestId("side-sessions")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("section-tab-runners")).toHaveCount(0);
  await goHash(page, "settings?tab=machines");
  await expect(page.getByTestId("machine-accounts-m-ada")).toBeVisible();
  await expect(page.getByTestId("runners")).toHaveCount(0);
  await page.getByTestId("settings-tab-runners").click();
  await expect(page.getByTestId("runners")).toBeVisible();
  await expect(page.getByTestId("machine-accounts-m-ada")).toHaveCount(0);
});

test.describe("on call, on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a runner's ask answered by another responder says who, and its buttons go", async ({ page }) => {
    const ask = { id: 9, node_id: "codex-runner-1", ts: NOW, tool: "read", args_hash: "a".repeat(64),
      detail: "cat ~/.aws/credentials", rule: "secrets", rule_what: "reads a secret", sources: [],
      status: "asked", answered_ts: null, answered_by: null, expires_ts: null, agent: "codex",
      title: "", where: "acme/api", hold: { paused: false, desired_version: 1, confirmed: true },
      runner: "ci-box", asked_for: "dev@acme.io" };
    let card: Record<string, unknown> = ask;
    await signedIn(page, "bob@acme.io", "member");
    await page.route("**/v1/coding/asks/9", (r) => r.fulfill({ json: card }));
    await page.route("**/v1/coding/asks/9/answer", async (r) => {
      // ann was quicker
      card = { ...ask, status: "allowed", answered_by: "ann@acme.io", answered_ts: NOW,
               expires_ts: new Date(Date.now() + 15 * 60_000).toISOString() };
      await r.fulfill({ status: 409, json: { detail: { code: "answered", by: "ann@acme.io",
        detail: "already answered by ann@acme.io: allowed" } } });
    });
    await goHash(page, "ask/9");
    await expect(page.getByTestId("ask-runner")).toHaveText("team runner ci-box · a job for dev@acme.io");
    await page.getByTestId("ask-allow").click();
    await expect(page.getByTestId("ask-answered")).toContainText("already answered by ann@acme.io: allowed once until");
    await expect(page.getByTestId("ask-allow")).toHaveCount(0);
    await expect(page.getByTestId("ask-error")).toHaveCount(0);
    await fits(page, 390);
  });
});

test("Run on a runner opens New tree run with that runner picked; with none, an admin is sent to add one", async ({ page }) => {
  await signedIn(page);
  // both kinds shown: the coding menu starts its trees from New session
  await page.addInitScript(() => {
    const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
    Object.assign(d.state, { journey: "both", menuAll: true });
    localStorage.setItem("axor-app", JSON.stringify(d));
  });
  let machines: unknown[] = [LAPTOP, RUNNER];
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
  await goHash(page, "govern");
  await page.getByTestId("agents-run-on-runner").click();
  await expect(page).toHaveURL(/#\/govern\?build=1&runner=m-runner$/);
  await expect(page.getByTestId("tree-machine-m-runner")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("tree-machine-m-ada")).toHaveAttribute("aria-pressed", "false");

  machines = [LAPTOP];
  await goHash(page, "govern");
  await page.reload();
  await expect(page.getByTestId("agents-run-on-runner")).toHaveText("Add a runner");
  await page.getByTestId("agents-run-on-runner").click();
  await expect(page).toHaveURL(/#\/settings\?tab=runners$/);
});

test.describe("a coding menu: a recipe on a team runner, from New session", () => {
  const nodes = { plan: { agent: "claude-code", access: "read", out: "plan" }, build: { agent: "claude-code" } };
  test.beforeEach(async ({ page }) => {
    await signedIn(page, "dev@acme.io", "member");
    await page.addInitScript(() => {
      const d = JSON.parse(localStorage.getItem("axor-app") ?? '{"state":{},"version":0}');
      Object.assign(d.state, { journey: "coding", menuAll: false });
      localStorage.setItem("axor-app", JSON.stringify(d));
    });
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [RUNNER] } }));
    await page.route("**/v1/machine-jobs?limit=10", (r) => r.fulfill({ json: { jobs: [] } }));
    await page.route("**/v1/tree-recipes", (r) => r.fulfill({ json: { default: "plan-build", mixed_ok: true, recipes: [
      { id: "plan-build", name: "plan → build", about: "plans, then builds", nodes, builtin: true, mixed: false }] } }));
  });

  test("Runners → Run on a runner: the runner picked, a recipe queued on it with no laptop paired", async ({ page }) => {
    const queued: { machine_id: string; kind: string; spec: Record<string, unknown> }[] = [];
    await page.route("**/v1/machine-jobs", (r) => {
      queued.push(JSON.parse(r.request().postData()!));
      return r.fulfill({ status: 201, json: { job_id: "j1", machine_id: "m-runner", kind: "tree_run", state: "queued", spec: {} } });
    });
    await goHash(page, "settings?tab=runners");
    await page.getByTestId("runners-run").click();
    await expect(page).toHaveURL(/#\/sessions\/new\?runner=m-runner$/);
    const where = page.getByTestId("new-session").getByRole("combobox").first();
    await expect(where).toHaveValue("m-runner");
    await expect(where.locator("option:checked")).toContainText("ci-box · team runner");
    // one agent to chat with needs a paired laptop: said, and Start waits
    await expect(page.getByTestId("new-session-blocked")).toContainText("runs recipes");
    await page.getByTestId("new-session-recipe").nth(1).click();
    await expect(page.getByTestId("new-session-blocked")).toHaveCount(0);
    // the runner's repositories, as the plane gives them to whoever may use it
    await page.getByTestId("new-session-folder").first().click();
    await page.getByTestId("new-session-prompt").fill("fix the flaky test");
    await page.getByTestId("new-session-submit").click();
    await expect.poll(() => queued.length).toBe(1);
    expect(queued[0]).toMatchObject({ machine_id: "m-runner", kind: "tree_run",
      spec: { task: "fix the flaky test", recipe: "plan-build", repo: "/srv/acme/api" } });
  });

  test("a runner it may not use is not offered", async ({ page }) => {
    await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [{ ...RUNNER, usable: false }] } }));
    await goHash(page, "sessions/new");
    await expect(page.getByTestId("new-session")).toBeVisible();
    await expect(page.getByText("ci-box")).toHaveCount(0);
    await goHash(page, "settings?tab=runners");
    await expect(page.getByTestId("runners-run")).toHaveCount(0);
  });
});
