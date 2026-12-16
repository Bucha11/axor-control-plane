// A phone's first look before Connect's way in: three slides, Next or a
// swipe, Skip at any one; seen once. A desktop goes straight to the way in.
import { expect, test } from "@playwright/test";
import { goHash } from "./helpers";

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Next steps through, a swipe moves too, the last one starts — and it is not shown again", async ({ page }) => {
    await goHash(page, "connect");
    const slides = page.getByTestId("intro-slide");
    await expect(slides).toHaveCount(3);
    await expect(page.getByRole("button", { name: "slide 1" })).toHaveAttribute("aria-current", "step");
    await page.getByTestId("intro-next").click();
    await expect(page.getByRole("button", { name: "slide 2" })).toHaveAttribute("aria-current", "step");
    // a swipe: the track scrolled a page sideways
    await expect(slides.nth(1)).toBeInViewport({ ratio: 0.9 });
    await page.getByTestId("intro-track").evaluate((el) => el.scrollTo({ left: el.clientWidth * 2 }));
    await expect(page.getByRole("button", { name: "slide 3" })).toHaveAttribute("aria-current", "step");
    await expect(slides.nth(2)).toBeInViewport({ ratio: 0.9 });
    await expect(page.getByTestId("intro-next")).toHaveText("Get started");
    await page.getByTestId("intro-next").click();
    await expect(page.getByTestId("journey-chooser")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("journey-chooser")).toBeVisible();
    await expect(page.getByTestId("intro")).toHaveCount(0);
  });

  test("Skip, on the first slide, goes to the way in", async ({ page }) => {
    await goHash(page, "connect");
    await page.getByTestId("intro-skip").click();
    await expect(page.getByTestId("journey-chooser")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("intro")).toHaveCount(0);
  });

  test("a way in already in the address skips the intro", async ({ page }) => {
    await goHash(page, "connect?for=coding");
    await expect(page.getByTestId("intro")).toHaveCount(0);
  });
});

test("a desktop goes straight to the way in", async ({ page }) => {
  await goHash(page, "connect");
  await expect(page.getByTestId("journey-chooser")).toBeVisible();
  await expect(page.getByTestId("intro")).toHaveCount(0);
});
