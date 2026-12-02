import { expect, test } from "./support/fixtures";

/**
 * The details panel's fixture page (/dev/panel) on the narrowest phone we support (320px): no
 * sheet scrolls sideways, the open-now badge in its pinned header is whole, and the where line
 * beside it keeps room. Covers toilets outside UK time, whose badge once held the whole week.
 */

test.use({ viewport: { width: 320, height: 640 } });

test("every sheet fits a 320px screen, its pinned header included", async ({ page }) => {
  await page.goto("/dev/panel");
  const sheets = page.locator('[data-mode="sheet"]');
  await expect(sheets.first().locator(".toilet-panel h2")).toBeVisible();
  expect(await sheets.count()).toBeGreaterThanOrEqual(4);

  for (const frame of await sheets.all()) {
    const id = await frame.getAttribute("data-fixture");
    const body = frame.locator(".bottom-sheet__body");
    // The sheet's body scrolls (overflow-y: auto, so x is auto too): nothing in it may be wider.
    const sideways = await body.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(sideways, `${id}: the sheet doesn't scroll sideways`).toBeLessThanOrEqual(1);
    const badge = frame.getByTestId("open-now");
    if ((await badge.count()) === 0) continue;
    const bodyBox = await body.boundingBox();
    const badgeBox = await badge.boundingBox();
    expect(bodyBox && badgeBox, `${id}: laid out`).toBeTruthy();
    if (!bodyBox || !badgeBox) continue;
    expect(
      badgeBox.x + badgeBox.width,
      `${id}: the badge ends inside the sheet`,
    ).toBeLessThanOrEqual(bodyBox.x + bodyBox.width + 0.5);
    // The badge is whole: not cut off by its own box.
    const cut = await badge.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, `${id}: the badge's words fit`).toBe(false);
    // The where line beside it keeps room for its words (it may shorten with an ellipsis).
    const where = badge.locator("xpath=preceding-sibling::p");
    if ((await where.count()) > 0) {
      const whereBox = await where.boundingBox();
      expect(whereBox?.width ?? 0, `${id}: the where line has room`).toBeGreaterThan(40);
    }
  }
});
