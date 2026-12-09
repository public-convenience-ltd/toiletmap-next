import { expect, type Page } from "@playwright/test";

/**
 * Waits until the Astro island holding `inner` (a CSS selector) has hydrated: `<astro-island>`
 * drops its `ssr` attribute once its component has mounted. Until then a click can land on the
 * server-rendered markup with no handler behind it.
 */
export async function waitForIsland(page: Page, inner: string): Promise<void> {
  await expect(page.locator(`astro-island:has(${inner})`)).not.toHaveAttribute("ssr", "");
}
