import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { expectNoHorizontalOverflow } from "./support/layout";
import { waitForMap } from "./support/map";

/**
 * The developer tools on the map. The e2e stack runs `astro dev` with ENVIRONMENT=development,
 * so they show here. Production hides them; that is checked against the built worker in
 * src/developerTools.render.test.ts and in LooMap.devcontrols.test.tsx, as this stack can't
 * run a production build.
 */

const toolsButton = (page: Page) => page.getByRole("button", { name: "Developer tools" });
const toolsPanel = (page: Page) => page.getByRole("dialog", { name: "Developer tools" });

async function openMap(page: Page) {
  await page.goto("/");
  await waitForMap(page);
  await expect(toolsButton(page)).toBeVisible();
}

test.describe("developer tools", () => {
  test("one button opens them; Escape closes them and gives focus back", async ({ page }) => {
    await openMap(page);
    // The only developer control on the map: the old gear and asterisk are gone.
    await expect(page.getByRole("button", { name: "Open settings" })).toHaveCount(0);
    await expect(page.locator(".map-chrome-utilities button")).toHaveCount(1);

    await toolsButton(page).click();
    const panel = toolsPanel(page);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("aria-modal", "true");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Developer tools");
    await expect(page.locator("#developer-tools")).toContainText("Developer tools");
    expect(await panel.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    for (const name of ["Environment", "Data and cache", "Map", "Links"]) {
      await expect(panel.getByRole("heading", { name, level: 3 })).toBeVisible();
    }
    await expect(panel.getByRole("region", { name: "Environment" })).toContainText(
      "Environmentdevelopment",
    );
    await expect(panel.getByRole("region", { name: "Map" })).toContainText("Cluster radius");

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(toolsButton(page)).toBeFocused();
  });

  test("Shift+D opens and closes them, but not while typing in a field", async ({ page }) => {
    await openMap(page);
    const search = page.getByRole("searchbox", { name: "Search for a location" });
    await search.focus();
    await page.keyboard.press("Shift+D");
    await expect(search).toHaveValue("D");
    await expect(toolsPanel(page)).toBeHidden();
    await search.fill("");

    await page.locator("body").click({ position: { x: 5, y: 400 } });
    await search.blur();
    await page.keyboard.press("Shift+D");
    await expect(toolsPanel(page)).toBeVisible();
    await expect(toolsPanel(page)).toContainText("Shift+D");
    await page.keyboard.press("Shift+D");
    await expect(toolsPanel(page)).toBeHidden();
  });

  test("clearing the cache asks first, in a dialog", async ({ page }) => {
    await openMap(page);
    await toolsButton(page).click();
    const panel = toolsPanel(page);
    await panel.getByRole("button", { name: "Clear cache and reload" }).click();
    const ask = page.getByRole("alertdialog", { name: "Clear the cache and reload?" });
    await expect(ask).toBeVisible();
    await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(ask).toBeHidden();
    // Only the question closed.
    await expect(panel).toBeVisible();
  });

  test("links to the kitchen sink, the API docs and the admin", async ({ page }) => {
    await openMap(page);
    await toolsButton(page).click();
    const links = toolsPanel(page).getByRole("region", { name: "Links" });
    const sink = links.getByRole("link", { name: "Design system components" });
    await expect(sink).toHaveAttribute("href", "/dev/components");
    await expect(sink).toHaveAttribute("target", "_blank");
    await expect(links.getByRole("link", { name: "API docs (Swagger)" })).toHaveAttribute(
      "href",
      /\/api\/docs$/,
    );
    await expect(links.getByRole("link", { name: "Admin" })).toHaveAttribute("href", /\/admin$/);
    expect((await page.request.get("/dev/components")).status()).toBe(200);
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
  });
});
