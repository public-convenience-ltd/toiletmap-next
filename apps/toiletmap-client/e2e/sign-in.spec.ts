import type { Page } from "@playwright/test";
import { CLIENT_URL } from "./support/env";
import { expect, test } from "./support/fixtures";
import { detailsPanelHeading, waitForMap } from "./support/map";

/** The header's menu (the visible one: on desktop, the larger-devices list). */
const mainMenu = (page: Page) => page.getByRole("navigation", { name: "Main menu" });

/**
 * Signing in comes back to the page it started on (returnTo, kept through the Auth0 round
 * trip in a short-lived cookie), and sign-in errors get a proper page.
 */
test.describe("sign-in", () => {
  test("Sign in on a toilet's page comes back to that toilet", async ({ page, loos }) => {
    // The real sign-in flow, so desktop Chromium only (playwright.config.ts, fixtures.ts).
    const loo = await loos.create({}, "return-to");
    await page.goto(`/loos/${loo.id}`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    const signIn = page.getByRole("link", { name: "Sign in", exact: true }).first();
    await expect(signIn).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${loo.id}`)}`,
    );
    await signIn.click();
    await page.getByRole("button", { name: /^Continue as / }).click();
    await page.waitForURL(`${CLIENT_URL}/loos/${loo.id}`);
    await expect(page.getByRole("link", { name: "Sign out" }).first()).toBeAttached();
  });

  test("an admin gets an Admin link in the menu, server-rendered and prerendered pages alike", async ({
    page,
  }) => {
    await page.goto("/auth/login");
    // The mock's "Continue as Test User" has access:admin.
    await page.getByRole("button", { name: /^Continue as / }).click();
    await page.waitForURL(`${CLIENT_URL}/`);
    await expect(page.getByRole("link", { name: "Sign out" }).first()).toBeAttached();
    await expect(mainMenu(page).getByRole("link", { name: "Admin", exact: true })).toHaveAttribute(
      "href",
      "/admin",
    );
    // /about is prerendered: the header reads the flag in the browser.
    await page.goto("/about");
    await expect(mainMenu(page).getByRole("link", { name: "Admin", exact: true })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  test("a contributor without access:admin gets no Admin link", async ({ page }) => {
    await page.goto("/auth/login");
    await page.getByRole("button", { name: /^Sign in as Test Contributor/ }).click();
    await page.waitForURL(`${CLIENT_URL}/`);
    await expect(mainMenu(page).getByRole("link", { name: "Sign out" })).toBeVisible();
    await expect(mainMenu(page).getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
    await page.goto("/about");
    await expect(mainMenu(page).getByRole("link", { name: "Sign out" })).toBeVisible();
    await expect(mainMenu(page).getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
  });

  test("a signed-out visitor gets no Admin link", async ({ page }) => {
    await page.goto("/about");
    await expect(mainMenu(page).getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
  });

  test("a callback Auth0 refused shows a friendly page, without text from the URL", async ({
    page,
  }) => {
    const response = await page.goto(
      "/auth/callback?error=access_denied&error_description=Call%20this%20number&state=forged",
    );
    expect(response?.status()).toBe(403);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign-in didn't go through");
    await expect(page.getByText("Call this number")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Try signing in again" })).toHaveAttribute(
      "href",
      "/auth/login",
    );
  });

  test("a callback with no sign-in in progress says it expired", async ({ page }) => {
    const response = await page.goto("/auth/callback?code=abc&state=xyz");
    expect(response?.status()).toBe(400);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your sign-in expired");
  });
});
