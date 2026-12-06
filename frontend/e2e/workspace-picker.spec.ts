// Someone in two workspaces signs in: identity answers ``choose_workspace``
// (only after the password checked out) and the app asks which, by name — no
// workspace id to type. Then the account menu switches to the other one
// through identity's /v1/switch, without the password again. Identity is
// stubbed, as in identity-login.spec.ts.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const WORKSPACES = [
  { org_id: "org_7e75820ba431", name: "Acme", role: "owner" },
  { org_id: "org_9a2df5bf5336", name: "bob-own", role: "member" },
];

function session(org: { org_id: string; role: string }, n: number) {
  return {
    access_token: `acc-${org.org_id}-${n}`, refresh_token: `ref-${org.org_id}-${n}`,
    token_type: "Bearer", expires_in: 900,
    user: { user_id: "usr_1", email: "bob@acme.io" },
    org: { org_id: org.org_id, role: org.role, tier: "community" },
  };
}

function json(status: number, body: unknown) {
  return (route: import("@playwright/test").Route) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

test.beforeEach(async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
});

test("in two workspaces: sign-in asks which by name, and finishes without the password again", async ({ page }) => {
  const logins: Record<string, unknown>[] = [];
  await page.route("**/identity/v1/login", async (route) => {
    const body = route.request().postDataJSON();
    logins.push(body);
    if (!body.org_id) {
      await json(400, { detail: { code: "choose_workspace",
        detail: "you are in more than one workspace — choose which to sign in to",
        workspaces: WORKSPACES } })(route);
    } else {
      const w = WORKSPACES.find((x) => x.org_id === body.org_id)!;
      await json(200, session(w, 1))(route);
    }
  });
  await page.route("**/identity/v1/me", json(200, {
    user: { user_id: "usr_1", email: "bob@acme.io" }, active_org: WORKSPACES[1].org_id, role: "member",
    memberships: WORKSPACES.map((w) => ({ ...w, tier: "community" })),
  }));
  await goHash(page, "settings");
  // no id field on the form
  await expect(page.getByLabel("organization id")).toHaveCount(0);
  await page.getByLabel("email", { exact: true }).fill("bob@acme.io");
  await page.getByLabel("password").fill("correct horse");
  await page.getByRole("button", { name: "log in", exact: true }).click();

  const picker = page.getByTestId("workspace-picker");
  await expect(picker).toBeVisible();
  await expect(picker).not.toContainText("org_");          // names, not ids
  await expect(page.getByText(/multiple organizations|specify org_id/)).toHaveCount(0);
  await expect(picker.getByRole("button", { name: /Acme\s*owner/ })).toBeVisible();
  await picker.getByRole("button", { name: /bob-own\s*member/ }).click();

  await expect(page.getByText("signed in as bob@acme.io")).toBeVisible();
  expect(logins).toHaveLength(2);
  expect(logins[1]).toEqual({ email: "bob@acme.io", password: "correct horse", org_id: WORKSPACES[1].org_id });
});

test("back from the picker returns to the form with the password cleared", async ({ page }) => {
  await page.route("**/identity/v1/login", json(400, { detail: { code: "choose_workspace",
    detail: "you are in more than one workspace — choose which to sign in to", workspaces: WORKSPACES } }));
  await goHash(page, "settings");
  await page.getByLabel("email", { exact: true }).fill("bob@acme.io");
  await page.getByLabel("password").fill("correct horse");
  await page.getByRole("button", { name: "log in", exact: true }).click();
  await page.getByTestId("workspace-picker").getByRole("button", { name: "back to log in" }).click();
  await expect(page.getByLabel("password")).toHaveValue("");
  await expect(page.getByLabel("email", { exact: true })).toHaveValue("bob@acme.io");
});

test("the account menu switches to the other workspace, no password asked", async ({ page }) => {
  let active = WORKSPACES[0];
  await page.route("**/identity/v1/login", json(200, session(active, 1)));
  await page.route("**/identity/v1/me", (route) => json(200, {
    user: { user_id: "usr_1", email: "bob@acme.io" }, active_org: active.org_id, role: active.role,
    memberships: WORKSPACES.map((w) => ({ ...w, tier: "community" })),
  })(route));
  for (const w of WORKSPACES) {
    await page.route(`**/identity/v1/orgs/${w.org_id}/**`, json(200, { members: [], invites: [] }));
  }
  const switched: Record<string, unknown>[] = [];
  await page.route("**/identity/v1/switch", async (route) => {
    const body = route.request().postDataJSON();
    switched.push(body);
    active = WORKSPACES.find((w) => w.org_id === body.org_id)!;
    await json(200, session(active, 2))(route);
  });
  await goHash(page, "settings");
  await page.getByLabel("email", { exact: true }).fill("bob@acme.io");
  await page.getByLabel("password").fill("correct horse");
  await page.getByRole("button", { name: "log in", exact: true }).click();
  await expect(page.getByText("signed in as bob@acme.io")).toBeVisible();

  await goHash(page, "govern");
  await page.getByRole("button", { name: "bob@acme.io" }).click();
  const menu = page.getByRole("dialog", { name: "account" });
  await expect(menu.getByText("workspace Acme")).toBeVisible();
  await expect(menu.getByText("sign in with that workspace's id")).toHaveCount(0);
  await menu.getByTestId("workspace-switch").getByRole("button", { name: /switch to bob-own/ }).click();

  await expect.poll(() => switched).toEqual([{ refresh_token: `ref-${WORKSPACES[0].org_id}-1`, org_id: WORKSPACES[1].org_id }]);
  await expect(menu).toHaveCount(0);
  // the new session is the one held, and what is shown is the other workspace's
  await page.getByRole("button", { name: "bob@acme.io" }).click();
  await expect(menu.getByText("workspace bob-own")).toBeVisible();
  await expect(menu.getByTestId("workspace-switch").getByRole("button", { name: /switch to Acme/ })).toBeVisible();
  const held = await page.evaluate(() => JSON.parse(sessionStorage.getItem("axor-app") ?? "{}")?.state?.refreshToken);
  expect(held).toBe(`ref-${WORKSPACES[1].org_id}-2`);
});
