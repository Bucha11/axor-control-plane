// Sessions: a pair a teammate let you into is under your own, "Shared with me",
// marked as shared, and opens the pair; the pills show one or the other.
import { expect, test } from "@playwright/test";
import { goHash, setConnection } from "./helpers";

const PAIR = (token: string, yours: boolean) => ({ token, node_id: `claude-code-${token}`, created_by: yours ? "me" : "sam@acme.io",
  created_ts: "2026-12-15T10:00:00Z", expires_ts: "2099-01-01T00:00:00Z", outside: false, guests: [], invited: ["ada@acme.io"],
  title: yours ? "my own pair" : "fix the login flow", agent: "claude-code", developer: yours ? "ada@acme.io" : "sam@acme.io", yours });

test("a pair you were let into is Shared with me, and opens the pair", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/pair", (r) => r.fulfill({ json: { pairs: [PAIR("tok-mine", true), PAIR("tok-sam", false)] } }));
  await goHash(page, "sessions");
  const shared = page.getByTestId("sessions-shared");
  await expect(shared.getByTestId("sessions-shared-pair")).toHaveCount(1);
  await expect(shared).toContainText("fix the login flow");
  await expect(shared).toContainText("sam@acme.io's session");
  await expect(shared.getByTestId("visibility-collaborative")).toBeVisible();
  await page.getByTestId("sessions-scope-mine").click();
  await expect(shared).toHaveCount(0);
  await page.getByTestId("sessions-scope-shared").click();
  await shared.getByTestId("sessions-shared-pair").click();
  await expect(page).toHaveURL(/#\/pair\/tok-sam$/);
});

test("none shared: no group, no Shared pill", async ({ page }) => {
  await setConnection(page, { mode: "adapter" });
  await page.route("**/v1/pair", (r) => r.fulfill({ json: { pairs: [PAIR("tok-mine", true)] } }));
  await goHash(page, "sessions");
  await expect(page.getByTestId("sessions-list")).toBeVisible();
  await expect(page.getByTestId("sessions-shared")).toHaveCount(0);
  await expect(page.getByTestId("sessions-scope-shared")).toHaveCount(0);
});
