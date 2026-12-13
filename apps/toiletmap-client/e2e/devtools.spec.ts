import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { expectNoHorizontalOverflow } from "./support/layout";
import { drag, waitForMap } from "./support/map";

/**
 * The developer tools on the map, where only a browser can tell: the shortcut as the page
 * starts, the panel beside a real map, and a 320px screen. The panel itself (dialog roles,
 * focus, sections, links, the cache question) is DeveloperTools.test.tsx.
 *
 * The e2e stack runs `astro dev` with ENVIRONMENT=development, so they show here. Production
 * hides them; that is checked against the built worker in src/developerTools.render.test.ts
 * and in LooMap.devcontrols.test.tsx, as this stack can't run a production build.
 */

const toolsButton = (page: Page) => page.getByRole("button", { name: "Developer tools" });
const toolsPanel = (page: Page) => page.getByRole("dialog", { name: "Developer tools" });

async function openMap(page: Page) {
  await page.goto("/");
  await waitForMap(page);
  await expect(toolsButton(page)).toBeVisible();
}

test.describe("developer tools", () => {
  // Shift+D as soon as the button shows (before the next frame: DeveloperTools/index.tsx).
  test("Shift+D with nothing focused: closing gives focus to the button", async ({ page }) => {
    await openMap(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Shift+D");
    const panel = toolsPanel(page);
    await expect(panel).toBeVisible();
    // The page's own data reaches the panel.
    await expect(panel.getByRole("region", { name: "Environment" })).toContainText(
      "Deploymentdevelopment",
    );
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // Not left on <body>, from where the next Tab would leave the page.
    await expect(toolsButton(page)).toBeFocused();
  });

  // From 768px the panel sits beside the map; on a phone it covers the map.
  test("beside the map on a wide screen, which can still be moved", {
    tag: "@desktop",
  }, async ({ page }) => {
    await openMap(page);
    await toolsButton(page).click();
    const panel = toolsPanel(page);
    await expect(panel).toBeVisible();
    const mapSection = panel.getByRole("region", { name: "Map" });
    const before = await mapSection.textContent();
    // Drag the map to the left of the panel; the Map section follows.
    const map = await page.locator(".leaflet-container").boundingBox();
    if (!map) throw new Error("no map");
    await drag(page, { x: map.x + 150, y: map.y + map.height / 2 }, { x: 120, y: 80 });
    await expect.poll(() => mapSection.textContent()).not.toBe(before);
    await expect(panel).toBeVisible();
  });

  test("fits a 320px screen", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openMap(page);
    await toolsButton(page).click();
    const panel = toolsPanel(page);
    await expect(panel).toBeVisible();
    // Once it has finished sliding in, it fills the screen and no further.
    await expect
      .poll(async () => {
        const box = await panel.boundingBox();
        return box ? [Math.round(box.x), Math.round(box.width)] : null;
      })
      .toEqual([0, 320]);
    await expectNoHorizontalOverflow(page);
    // The last section and the close button are reachable.
    await panel.getByRole("link", { name: "Design system components" }).scrollIntoViewIfNeeded();
    await expect(panel.getByRole("link", { name: "Design system components" })).toBeInViewport();
    await panel.getByRole("button", { name: "Close developer tools" }).click();
    await expect(panel).toBeHidden();

    // Opened again, it starts at the top, not where it was scrolled to.
    await toolsButton(page).click();
    await expect(panel).toBeVisible();
    expect(await panel.locator(".developer-tools__body").evaluate((el) => el.scrollTop)).toBe(0);
    await expect(panel.getByRole("heading", { name: "Environment", level: 3 })).toBeInViewport();
  });
});
