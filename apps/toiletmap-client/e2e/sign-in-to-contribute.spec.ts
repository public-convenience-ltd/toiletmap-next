import type { Page } from "@playwright/test";
import { getLoo, reportLooViaApi, stable } from "./support/api";
import { getPendingChangesForLoo } from "./support/db";
import { CLIENT_URL } from "./support/env";
import { expect, test } from "./support/fixtures";
import { looForm } from "./support/form";
import { expectNoHorizontalOverflow } from "./support/layout";
import { detailsPanel, detailsPanelHeading, expectDetailsExpanded } from "./support/map";

/**
 * Contributing (add, edit, report, restore) needs an account: signed out, /loos/add,
 * /loos/:id/edit and /loos/:id/remove show "Want to contribute toilet data?" at the same URL,
 * and signing in from there comes back to exactly that URL, query and all. The details panel's
 * actions lead there too, and "Yes" still works without an account (verify.spec.ts), as does
 * feedback (feedback.spec.ts).
 */

const PROMPT_HEADING = "Want to contribute toilet data?";
const SIGN_IN_BUTTON = "Sign in or create an account";

/** The mock Auth0 page: continue as the default "Test User". */
async function continueAsTestUser(page: Page) {
  await page.getByRole("button", { name: /^Continue as / }).click();
}

async function expectPrompt(page: Page, lead: string) {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(PROMPT_HEADING);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByText(lead)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  // No form, and nothing that saves.
  await expect(page.locator("main form")).toHaveCount(0);
}

test.describe("signed out", () => {
  test("add: the prompt at the same URL; signing in returns to the form with the query intact", async ({
    page,
  }) => {
    const path = "/loos/add?lat=52.4862&lng=-1.8904&zoom=17";
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expectPrompt(page, "To add a toilet to the map, sign in or create an account.");
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);
    await expect(page.getByRole("link", { name: "feedback form" })).toHaveAttribute(
      "href",
      "/feedback",
    );
    await expect(page.getByRole("link", { name: "contact us" })).toHaveAttribute(
      "href",
      "/contact",
    );

    await page.getByRole("link", { name: SIGN_IN_BUTTON }).click();
    await continueAsTestUser(page);
    await page.waitForURL((url) => url.pathname + url.search === path);
    await expect(looForm(page).heading).toHaveText("Add a toilet");
  });

  test("edit: the prompt names the toilet and its Yes; signing in returns to the edit form", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "prompt edit");
    const path = `/loos/${loo.id}/edit`;
    await page.goto(path);
    await expectPrompt(page, `To edit ${loo.name}, sign in or create an account.`);
    await expect(page.getByRole("link", { name: `Back to ${loo.name}` })).toHaveAttribute(
      "href",
      `/loos/${loo.id}`,
    );
    await expect(page.getByRole("link", { name: "feedback form" })).toHaveAttribute(
      "href",
      `/feedback?loo=${loo.id}`,
    );
    await expect(page.getByText(/you can confirm them by choosing “Yes” there\./)).toBeVisible();

    await page.getByRole("link", { name: SIGN_IN_BUTTON }).click();
    await continueAsTestUser(page);
    await page.waitForURL((url) => url.pathname === path);
    await expect(looForm(page).heading).toHaveText("Edit toilet");
  });

  test("report: the prompt in place of the report form", async ({ page, loos }) => {
    const loo = await loos.create({}, "prompt report");
    await page.goto(`/loos/${loo.id}/remove`);
    await expectPrompt(page, `To report a problem with ${loo.name}, sign in or create an account.`);
    await expect(page.getByRole("group", { name: "What's wrong with this toilet?" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("link", { name: SIGN_IN_BUTTON })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${loo.id}/remove`)}`,
    );
  });

  test("the prompt fits a 360px phone", { tag: "@not-landscape" }, async ({ page, loos }) => {
    const loo = await loos.create({}, "prompt phone");
    await page.setViewportSize({ width: 360, height: 740 });
    for (const path of ["/loos/add", `/loos/${loo.id}/edit`]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(PROMPT_HEADING);
      await expect(page.getByRole("link", { name: SIGN_IN_BUTTON })).toBeInViewport();
      await expectNoHorizontalOverflow(page);
    }
  });

  test("the panel's Edit and Report a problem lead to the prompt", async ({ page, loos }) => {
    const loo = await loos.create({}, "prompt panel");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    await detailsPanel(page).getByRole("link", { name: "Edit", exact: true }).click();
    await expectPrompt(page, `To edit ${loo.name}, sign in or create an account.`);

    await page.goto(`/loos/${loo.id}`);
    await expectDetailsExpanded(page);
    await detailsPanel(page).getByRole("link", { name: "Report a problem" }).click();
    await expectPrompt(page, `To report a problem with ${loo.name}, sign in or create an account.`);
  });

  test("a removed toilet's restore leads to sign in, then back with the restore prompt open", async ({
    page,
    apiToken,
    loos,
  }) => {
    const loo = await loos.create({}, "prompt restore");
    await reportLooViaApi(apiToken, loo.id, { reason: "permanently_closed" });

    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expect(page.getByRole("button", { name: /^It's still here/ })).toHaveCount(0);
    const signIn = page.getByRole("link", { name: "It's still here — sign in to restore it" });
    await expect(signIn).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${loo.id}?restore=1`)}`,
    );
    await signIn.click();
    await continueAsTestUser(page);
    await page.waitForURL((url) => url.pathname === `/loos/${loo.id}`);
    // Signed in now: the restore prompt opens (and ?restore=1 is taken off the address).
    await expect(page.getByRole("heading", { name: "Is it still here?" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore it" })).toBeVisible();
    expect(await getPendingChangesForLoo(loo.id)).toEqual([]);
  });

  test("an add, edit, report or restore sent without signing in is refused, and nothing is queued", async ({
    request,
    loos,
  }) => {
    // Through the site's own /api proxy, as a page would send it (its Origin, no session).
    const loo = await loos.create({}, "prompt refused");
    const before = await getLoo(loo.id);
    const headers = { origin: new URL(CLIENT_URL).origin };
    const writes = [
      request.post("/api/loos", { headers, data: { name: "Never saved" } }),
      request.put(`/api/loos/${loo.id}`, {
        headers,
        data: { notes: "Never saved", baseUpdatedAt: before.updatedAt },
      }),
      request.post(`/api/loos/${loo.id}/report`, { headers, data: { reason: "not_public" } }),
      request.post(`/api/loos/${loo.id}/restore`, { headers, data: {} }),
    ];
    for (const res of await Promise.all(writes)) {
      expect(res.status(), res.url()).toBe(401);
      expect(await res.json()).toMatchObject({ error: "sign_in_required" });
    }
    expect(await getPendingChangesForLoo(loo.id)).toEqual([]);
    expect(stable(await getLoo(loo.id))).toEqual(stable(before));
  });
});
