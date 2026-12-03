// Pair a phone from the laptop's own Sessions page — no terminal. The laptop's
// Axor (axor-wrap's loopback API, 127.0.0.1:47821…) is played by page.route,
// with the CORS answers the real one gives this origin; the plane's routes are
// mocked too, and must never see the pairing code.
import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

const LOCAL = /^http:\/\/127\.0\.0\.1:4782[1-3]\//;
const ORIGIN = "http://localhost:5173";
const CODE = "QX7Z2M9K4T";
const LINK = `${ORIGIN}/#/sessions/pair?m=h-lap&k=HOSTKEY&c=${CODE}`;
const PHONE = { id: "d-00112233aabbccdd", label: "Ada's iPhone", rights: "control", allow_spawn: true, kind: "phone" };

const machine = (id: string, yours = true, platform = "linux") => ({
  machine_id: id, host: id === "h-lap" ? "ada-laptop" : id, repo_label: "", agents: ["claude-code"], yours,
  online: true, last_seen: new Date().toISOString(), jobs: ["tree_run"], repos: [], platform,
  capabilities: ["remote_sessions"] });

const host = (id: string, name: string) => ({ machine_id: id, host: name, online: true,
  last_seen: new Date().toISOString(), terminals: [], sealed: true, devices: [], sessions: [] });

/** The plane: these hosts and machines; every request it gets, kept. */
async function plane(page: Page, hosts: unknown[], machines: unknown[]): Promise<string[]> {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith(ORIGIN)) seen.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`);
  });
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts } }));
  await page.route("**/v1/remote/feed*", (r) => r.fulfill({ json: { items: [], next: 0 } }));
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines } }));
  return seen;
}

interface Laptop { state: string; devices: unknown[]; answers: unknown[]; pairs: number }

/** The laptop's Axor on loopback, answering this origin only as the real one does. */
async function laptop(page: Page, machineId = "h-lap"): Promise<Laptop> {
  const l: Laptop = { state: "waiting", devices: [], answers: [], pairs: 0 };
  const cors = { "Access-Control-Allow-Origin": ORIGIN, Vary: "Origin" };
  await page.route(LOCAL, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Private-Network": "true" } });
    }
    if (url.port !== "47821") return route.abort("connectionrefused");
    const json = (body: unknown, status = 200) => route.fulfill({ status, headers: cors, json: body });
    if (url.pathname === "/v1/local/hello") {
      return json({ axor: "axor-wrap", version: "0.5.1", machine_id: machineId, host: "ada-laptop",
        plane: ORIGIN, devices: l.devices });
    }
    if (url.pathname === "/v1/local/pair" && req.method() === "POST") {
      l.pairs += 1;
      l.state = "waiting";
      return json({ pairing: "tok-0123456789abcdef", link: LINK, machine_id: machineId, expires_in: 300 }, 201);
    }
    if (url.pathname === "/v1/local/pair/tok-0123456789abcdef/confirm") {
      const yes = JSON.parse(req.postData() ?? "{}").yes;
      l.answers.push(yes);
      if (yes) { l.state = "paired"; l.devices = [PHONE]; } else l.state = "waiting";
      return json({ state: l.state, expires_in: 250, device_id: yes ? PHONE.id : undefined, label: PHONE.label });
    }
    if (url.pathname === "/v1/local/pair/tok-0123456789abcdef") {
      return json({ state: l.state, expires_in: 280,
        ...(l.state === "confirm" ? { sas: "48-15-16", label: PHONE.label } : {}),
        ...(l.state === "paired" ? { device_id: PHONE.id, label: PHONE.label } : {}) });
    }
    return json({ error: "not found" }, 404);
  });
  return l;
}

test.describe("pair a phone from the laptop's console", () => {
  test("the QR comes from the laptop's own Axor; the phone's code is confirmed here; the phone is listed", async ({ page }) => {
    const seen = await plane(page, [host("h-lap", "ada-laptop")], [machine("h-lap")]);
    const l = await laptop(page);
    await page.goto("/#/sessions");
    await page.getByTestId("sessions-pair-phone").click();

    const pair = page.getByTestId("pair-phone");
    await expect(pair.getByTestId("pair-phone-qr")).toBeVisible();
    expect(await pair.getByTestId("pair-phone-qr").locator("path").getAttribute("d")).toMatch(/^M\d+ \d+h1/);
    const steps = pair.getByTestId("pair-phone-steps").locator("li");
    await expect(steps).toHaveText([
      "On your phone open localhost:5173 and sign in to the same account",
      "Scan this code with the camera",
      "Done — the phone can watch and type into this laptop's agents",
    ]);
    await expect(pair.getByTestId("pair-phone-status")).toContainText("waiting for your phone");

    // the phone scanned and answered: the short code both screens show, and the person's yes
    l.state = "confirm";
    await expect(pair.getByTestId("pair-phone-sas")).toHaveText("48-15-16");
    await expect(pair.getByTestId("pair-phone-confirm")).toContainText("Ada's iPhone");
    await pair.getByTestId("pair-phone-yes").click();
    await expect(pair.getByTestId("pair-phone-done")).toContainText(
      "Done — Ada's iPhone can watch and type into this laptop's agents");
    expect(l.answers).toEqual([true]);
    await expect(pair.getByTestId(`pair-phone-device-${PHONE.id}`)).toContainText("Ada's iPhone · control + start");

    // the code and the laptop's key went from loopback to this page, never to the plane
    expect(seen.filter((s) => s.includes(CODE) || s.includes("HOSTKEY"))).toEqual([]);
    expect(l.pairs).toBe(1);
  });

  test("a different code on the phone is refused, and the page waits for the right one", async ({ page }) => {
    await plane(page, [host("h-lap", "ada-laptop")], [machine("h-lap")]);
    const l = await laptop(page);
    await page.goto("/#/sessions/pair-phone");
    await expect(page.getByTestId("pair-phone-qr")).toBeVisible();
    l.state = "confirm";
    await page.getByTestId("pair-phone-no").click();
    expect(l.answers).toEqual([false]);
    await expect(page.getByTestId("pair-phone-status")).toContainText("waiting for your phone");
    await expect(page.getByTestId("pair-phone-devices")).toHaveCount(0);
  });

  test("on a computer that is not the laptop: open this page on the laptop itself — no command", async ({ page }) => {
    await plane(page, [host("h-lap", "ada-laptop")], [machine("h-lap")]);
    await page.route(LOCAL, (r) => r.abort("connectionrefused"));
    await page.goto("/#/sessions");
    await page.getByTestId("sessions-pair-phone").click();
    const here = page.getByTestId("pair-phone-not-here");
    await expect(here).toContainText("Open this page on the laptop itself");
    await expect(page.getByTestId("pair-phone-qr")).toHaveCount(0);
    await expect(page.getByTestId("sessions")).not.toContainText("axor-wrap");
  });

  test("a laptop connected to another workspace is said so, with the way to reconnect it here", async ({ page }) => {
    // the plane lists no machine of this workspace; the laptop's Axor reports h-lap
    await plane(page, [], []);
    await laptop(page);
    await page.goto("/#/sessions");
    const wrong = page.getByTestId("laptop-elsewhere");
    await expect(wrong).toContainText("This laptop (ada-laptop) is connected to another workspace");
    await expect(page.getByTestId("sessions-empty")).toContainText("No laptop is connected to this workspace yet");
    // the laptop picker says it too
    await page.goto("/#/sessions/new");
    await expect(page.getByTestId("new-session-elsewhere")).toContainText("connected to another workspace");
    // and pairing is not offered for a laptop whose sessions go elsewhere
    await page.goto("/#/sessions/pair-phone");
    await expect(page.getByTestId("pair-phone").getByTestId("laptop-elsewhere")).toBeVisible();
    await expect(page.getByTestId("pair-phone-qr")).toHaveCount(0);
    await page.getByTestId("pair-phone").getByTestId("laptop-elsewhere-connect").click();
    await expect(page).toHaveURL(/#\/connect/);
  });

  test("a laptop connected with another person's key is said so", async ({ page }) => {
    await plane(page, [], [machine("h-lap", false)]);
    await laptop(page);
    await page.goto("/#/sessions");
    await expect(page.getByTestId("laptop-elsewhere")).toContainText(
      "This laptop (ada-laptop) is connected with another person's key");
  });

  test("on a phone with no laptop in the workspace: said plainly, and no command", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await plane(page, [], []);
    let asked = 0;
    await page.route(LOCAL, (r) => { asked += 1; return r.abort("connectionrefused"); });
    await page.goto("/#/sessions");
    await expect(page.getByTestId("sessions-empty")).toContainText("No laptop is connected to this workspace yet");
    await expect(page.getByTestId("sessions-empty-elsewhere")).toContainText("reports to another workspace");
    await expect(page.getByTestId("sessions-pair-phone")).toHaveCount(0);
    await expect(page.getByTestId("sessions")).not.toContainText("axor-wrap");
    expect(asked).toBe(0);                 // a phone has no laptop's Axor to ask
  });

  test("no `axor-wrap host pair` is left anywhere a person reads, on Linux or Windows laptops", async ({ page }) => {
    await plane(page, [host("h-win", "WIN-DESK"), host("h-lin", "devbox")],
      [machine("h-win", true, "windows"), machine("h-lin", true, "linux")]);
    await page.route(LOCAL, (r) => r.abort("connectionrefused"));
    await page.goto("/#/sessions");
    for (const id of ["h-win", "h-lin"]) {
      const unpaired = page.getByTestId(`sessions-host-${id}`).getByTestId("host-unpaired");
      await expect(unpaired).toContainText("on the laptop, open Sessions and press Pair a phone");
    }
    const text = await page.locator("body").innerText();
    expect(text).not.toContain("host pair");
    expect(text).not.toContain("PowerShell");
  });
});
