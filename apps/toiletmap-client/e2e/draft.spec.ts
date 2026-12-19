import { e2eName } from "./support/api";
import { CLIENT_URL } from "./support/env";
import { authedTest, expect } from "./support/fixtures";
import { openEditForm } from "./support/form";

/**
 * An edit survives a session that ends while the form is open: Save sends nothing and offers
 * "Sign in again" (with returnTo), the form keeps a sessionStorage draft, and the callback lands
 * back on the edit page, which restores the draft. (Signed out from the start, the edit page is
 * the sign-in prompt: sign-in-to-contribute.spec.ts.) Desktop Chromium only
 * (playwright.config.ts): WebKit drops the `Secure` auth cookies on http://localhost, so the
 * real sign-in flow can't complete there (see fixtures.ts). The unsafe returnTo values are
 * src/pages/auth/_auth.test.ts.
 */
authedTest.describe("drafts across sign-in", () => {
  authedTest(
    "an edit is kept when the session ends, and restored on the edit page after signing in again",
    async ({ page, context, loos }) => {
      const loo = await loos.create({ notes: "Original" }, "draft");
      const form = await openEditForm(page, loo.id);
      const newName = e2eName("draft renamed");
      await form.name.fill(newName);
      await form.notes.fill("Typed before signing in again");

      // The session ends while the form is open (its cookies expire with the access token).
      await context.clearCookies();
      const writes: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "PUT") writes.push(new URL(request.url()).pathname);
      });
      await form.submit();
      await expect(page.getByText("Your sign-in has expired")).toBeVisible();
      await expect(page.getByText(/your changes are kept/)).toBeVisible();
      // Nothing was sent: it would only have been refused.
      expect(writes).toEqual([]);

      // The form's own link (the header's "Sign in" is another).
      const signIn = page.getByRole("link", { name: "Sign in again" });
      const href = (await signIn.getAttribute("href")) ?? "";
      const loginUrl = new URL(href, CLIENT_URL);
      expect(loginUrl.pathname).toBe("/auth/login");
      expect(loginUrl.searchParams.get("returnTo")).toBe(`/loos/${loo.id}/edit`);

      await signIn.click();
      await page.getByRole("button", { name: /^Continue as / }).click();
      await page.waitForURL(`${CLIENT_URL}/loos/${loo.id}/edit`);
      expect((await context.cookies(CLIENT_URL)).map((c) => c.name)).toContain("access_token");

      await expect(page.getByText("Restored your unsaved changes.")).toBeVisible();
      await expect(form.name).toHaveValue(newName);
      await expect(form.notes).toHaveValue("Typed before signing in again");
      await expect(form.save).toHaveText("Save 2 changes");
      // Signed in again: the save goes live.
      await expect(page.getByText("Your change will go live straight away.")).toBeVisible();
      await expect(page.getByText("Your sign-in has expired")).toHaveCount(0);

      // Discard puts the saved values back.
      await page.getByRole("button", { name: "Discard", exact: true }).click();
      await expect(form.name).toHaveValue(loo.name ?? "");
      await expect(form.notes).toHaveValue("Original");
      await expect(form.save).toBeDisabled();
    },
  );
});
