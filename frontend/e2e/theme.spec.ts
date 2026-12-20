// The theme: light by default, dark from Settings, kept across a reload;
// "as the device" follows the device; the colours actually resolve.
import { expect, test } from "@playwright/test";
import { goHash } from "./helpers";

test("light by default; dark from Settings stays after a reload", async ({ page }) => {
  await goHash(page, "settings");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(245, 243, 239)");
  await page.getByTestId("theme-choice").getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(15, 17, 21)");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#0F1115");
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]'))
    .toHaveAttribute("content", "black-translucent");
});

test("as the device: follows the device's light or dark, as it changes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await goHash(page, "settings");
  await page.getByTestId("theme-choice").getByRole("button", { name: "As the device" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("the mark's light half is the text colour, in either theme", async ({ page }) => {
  await goHash(page, "settings");
  const half = page.getByTestId("brand-mark").first().locator("path").first();
  await expect(half).toHaveCSS("fill", "rgb(32, 42, 53)");
  await page.getByTestId("theme-choice").getByRole("button", { name: "Dark" }).click();
  await expect(half).toHaveCSS("fill", "rgb(232, 234, 240)");
});
