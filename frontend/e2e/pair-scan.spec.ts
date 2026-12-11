// Pairing the phone from inside the console: "Scan the laptop's code" opens
// the camera in the page, reads the laptop's QR and runs the pairing route
// here, so the device key lands in THIS page's storage (on an iPhone, the
// home-screen app's — the camera app would have paired Safari instead).
//
// The camera is Chromium's fake one, fed a Y4M video of a QR drawn here
// (qrcode-generator, the same library the laptop's panel draws with); a
// browser launch takes one such file, so the foreign code is shown through a
// canvas stream instead. The plane's routes are mocked and must never see the code.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import qrcode from "qrcode-generator";

const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../test-vectors/remote-e2e-v1.json"), "utf8"));
const M = v.machine_id as string;
const ORIGIN = "http://localhost:5173";
const CODE = "QX7Z2M9K4T";
const LINK = `${ORIGIN}/#/sessions/pair?m=${M}&k=${v.host_pub}&c=${CODE}`;
const FOREIGN = `https://axor-login.example/#/sessions/pair?m=${M}&k=${v.host_pub}&c=${CODE}`;

function modules(text: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** A Y4M video (two frames, mono 4:2:0) of `text` as a QR, for --use-file-for-fake-video-capture. */
function qrVideo(name: string, text: string): string {
  const W = 640, H = 480, cell = 6;
  const qr = modules(text);
  const n = qr.length;
  const x0 = Math.floor((W - n * cell) / 2), y0 = Math.floor((H - n * cell) / 2);
  const y = Buffer.alloc(W * H, 235);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr[r][c]) continue;
    for (let dy = 0; dy < cell; dy++) y.fill(16, (y0 + r * cell + dy) * W + x0 + c * cell, (y0 + r * cell + dy) * W + x0 + (c + 1) * cell);
  }
  const uv = Buffer.alloc((W / 2) * (H / 2) * 2, 128);
  const frame = Buffer.concat([Buffer.from("FRAME\n"), y, uv]);
  const path = `${tmpdir()}/axor-e2e-scan-${name}.y4m`;
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  return path;
}

// as playwright.config.ts: the image's pre-installed Chromium when there is one
const PREINSTALLED = "/opt/pw-browsers/chromium-1194/chrome-linux/chrome";
const executablePath = process.env.AXOR_CHROMIUM || (existsSync(PREINSTALLED) ? PREINSTALLED : undefined);
test.use({ launchOptions: { executablePath, args: [
  "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
  `--use-file-for-fake-video-capture=${qrVideo("ok", LINK)}`,
] } });

/** The camera shows `text` as a QR, drawn on a canvas and streamed from it. */
async function cameraShows(page: Page, text: string) {
  await page.addInitScript((qr: boolean[][]) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const cell = 6, size = (qr.length + 8) * cell;
      const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
      const ctx = canvas.getContext("2d")!;
      const draw = () => {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "#000";
        qr.forEach((row, r) => row.forEach((dark, c) => { if (dark) ctx.fillRect((c + 4) * cell, (r + 4) * cell, cell, cell); }));
      };
      draw();
      setInterval(draw, 100);
      const s = canvas.captureStream(10);
      (window as unknown as { __streams?: MediaStream[] }).__streams?.push(s);
      return s;
    };
  }, modules(text));
}

const host = { machine_id: M, host: "ada-laptop", online: true, last_seen: new Date().toISOString(),
  terminals: ["tmux"], sealed: true, devices: [], sessions: [] };

interface Plane { seen: string[]; pairs: { device_id: string }[] }

/** The plane: one sealed laptop this page is not paired with; a pairing it approves. */
async function plane(page: Page): Promise<Plane> {
  const p: Plane = { seen: [], pairs: [] };
  page.on("request", (r) => {
    if (r.url().startsWith(ORIGIN)) p.seen.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`);
  });
  await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [host] } }));
  await page.route("**/v1/remote/feed*", async (r) => {
    await new Promise((ok) => setTimeout(ok, 300));
    return r.fulfill({ json: { items: [], next: 0 } }).catch(() => undefined);
  });
  await page.route("**/v1/machines", (r) => r.fulfill({ json: { machines: [] } }));
  await page.route(`**/v1/remote/hosts/${M}/pair`, (r) => {
    p.pairs.push(JSON.parse(r.request().postData()!));
    return r.fulfill({ status: 201, json: { pairing_id: "pr-1" } });
  });
  await page.route("**/v1/remote/pairings/pr-1*", (r) => r.fulfill({ json: {
    status: "approved", machine_id: M, device_id: p.pairs[0]?.device_id } }));
  return p;
}

/** Every camera stream the page opened, kept so the test can see them stopped. */
async function keepStreams(page: Page) {
  await page.addInitScript(() => {
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) return;
    const orig = md.getUserMedia.bind(md);
    (window as unknown as { __streams: MediaStream[] }).__streams = [];
    md.getUserMedia = async (c) => {
      const s = await orig(c);
      (window as unknown as { __streams: MediaStream[] }).__streams.push(s);
      return s;
    };
  });
}
const streams = (page: Page) => page.evaluate(() =>
  (window as unknown as { __streams: MediaStream[] }).__streams.map((s) =>
    s.getVideoTracks().map((t) => t.readyState).join(",")));

const pairKeyStored = (page: Page) => page.evaluate((machineId) => new Promise<boolean>((done) => {
  const req = indexedDB.open("axor-remote", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("keys");
  req.onsuccess = () => {
    const g = req.result.transaction("keys").objectStore("keys").get(`machine:${machineId}`);
    g.onsuccess = () => { req.result.close(); done(!!g.result?.key); };
  };
}), M);

test.describe("scan the laptop's code from inside the console", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the scanned code pairs THIS page: the key is in its storage, the camera is off, the plane never sees the code", async ({ page }) => {
    const p = await plane(page);
    await keepStreams(page);
    await page.goto("/#/sessions");
    const unpaired = page.getByTestId("host-unpaired");
    await expect(unpaired).toContainText("on the laptop open Sessions → Pair a phone");
    await expect(unpaired.getByTestId("host-unpaired-scan")).toHaveText("Scan the laptop's code");
    await expect(page.getByTestId("sessions-scan")).toHaveCount(0);     // one scan button, by the machine
    expect(await pairKeyStored(page)).toBe(false);

    await unpaired.getByTestId("host-unpaired-scan").click();
    await expect(page).toHaveURL(new RegExp(`#/sessions/pair\\?m=${M}&k=`));
    await expect(page.getByTestId("pair-scanner")).toHaveCount(0);
    await expect(page.getByTestId("pair-machine")).toHaveText(M);
    await expect(page.getByTestId("pair-sas")).toHaveText(/\d/);
    await page.getByTestId("pair-submit").click();
    await expect(page).toHaveURL(/#\/sessions$/);
    expect(await pairKeyStored(page)).toBe(true);
    await expect(page.getByTestId("host-unpaired")).toHaveCount(0);
    await expect(page.getByTestId("host-no-sessions")).toBeVisible();
    // its only machine is paired now: nothing left to scan
    await expect(page.getByTestId("sessions-scan")).toHaveCount(0);

    expect(await streams(page)).toEqual(["ended"]);
    expect(p.pairs).toHaveLength(1);
    expect(p.seen.filter((s) => s.includes(CODE) || s.includes(v.host_pub))).toEqual([]);
  });

  test("with no machine yet, the header offers the scan", async ({ page }) => {
    await plane(page);
    await page.route("**/v1/remote/hosts", (r) => r.fulfill({ json: { hosts: [] } }));
    await page.goto("/#/sessions");
    await expect(page.getByTestId("sessions-scan")).toHaveText("Scan the laptop's code");
  });

  test("the phone's own Pair a phone page offers the scanner too", async ({ page }) => {
    await plane(page);
    await page.goto("/#/sessions/pair-phone");
    await expect(page.getByTestId("pair-phone-on-phone")).toContainText("scan the code it shows from here");
    await page.getByTestId("pair-phone-scan").click();
    await expect(page).toHaveURL(/#\/sessions\/pair\?m=/);
  });

  test("camera denied: said how to allow it, in plain words", async ({ page }) => {
    await plane(page);
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    await page.goto("/#/sessions");
    await page.getByTestId("host-unpaired-scan").click();
    const problem = page.getByTestId("pair-scanner-problem");
    await expect(problem).toContainText("Axor is not allowed to use the camera");
    await expect(problem).toContainText("Settings → Safari → Camera");
    await page.getByTestId("pair-scanner-close").click();
    await expect(page.getByTestId("pair-scanner")).toHaveCount(0);
  });
});

test.describe("a QR that is not this plane's pairing code", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("is refused, nothing is paired, and closing turns the camera off", async ({ page }) => {
    const p = await plane(page);
    await keepStreams(page);
    await cameraShows(page, FOREIGN);
    await page.goto("/#/sessions");
    await page.getByTestId("host-unpaired-scan").click();
    await expect(page.getByTestId("pair-scanner-foreign")).toContainText("That is not an Axor pairing code");
    await expect(page).toHaveURL(/#\/sessions$/);
    // the page does not scroll sideways at 390px
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId("pair-scanner-close").click();
    await expect(page.getByTestId("pair-scanner")).toHaveCount(0);
    expect(await streams(page)).toEqual(["ended"]);
    expect(p.pairs).toEqual([]);
    expect(await pairKeyStored(page)).toBe(false);
  });
});

test.describe("the pair route in iPhone Safari, not the home-screen app", () => {
  test.use({ viewport: { width: 390, height: 844 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" });

  test("still pairs, and says the app keeps its own keys", async ({ page }) => {
    await plane(page);
    await page.goto(`/#/sessions/pair?m=${M}&k=${v.host_pub}&c=${CODE}`);
    await expect(page.getByTestId("pair-app-own-keys")).toContainText(
      "If you use Axor as an app on your home screen, pair from inside it: Sessions → Scan the laptop's code");
    await expect(page.getByTestId("pair-submit")).toBeVisible();
  });
});
