import { getLoo } from "./support/api";
import { expect, test } from "./support/fixtures";
import { toasts } from "./support/form";
import { detailsPanelHeading, expectDetailsExpanded } from "./support/map";

/**
 * "Is this information correct? Yes" (POST /api/loos/:id/verify) works for anyone, signed out
 * too (no account is needed to verify, though one is needed to edit), and bumps verified_at
 * only.
 */

const VERIFY_LABEL = "Yes, this information is correct";

/** The panel's date, "dd/MM/yyyy" in London (the time after it isn't checked). */
const formatDate = (date: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);

test.describe("verify", () => {
  test("a signed-out 'Yes' updates Last verified", async ({ page, context, loos }) => {
    const loo = await loos.create({}, "verify signed out");
    const before = await getLoo(loo.id);
    expect(before.verifiedAt ?? null).toBeNull();

    await page.goto(`/loos/${loo.id}`);
    expect((await context.cookies()).map((c) => c.name)).not.toContain("access_token");
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    // The deep link opens the panel expanded: the verify prompt is in its details.
    await expectDetailsExpanded(page);
    await expect(page.getByText(/^Last updated: /)).toBeVisible();

    const sent = page.waitForResponse(
      (res) => res.request().method() === "POST" && new URL(res.url()).pathname.endsWith("/verify"),
    );
    await expect(page.getByText("Is this information correct?")).toBeVisible();
    await page.getByRole("button", { name: VERIFY_LABEL }).click();
    expect((await sent).status()).toBe(200);
    // The thanks is a toast; the question and "Yes" stay (banners.spec.ts checks where).
    await expect(toasts(page)).toContainText("Thanks!");
    await expect(page.getByText(`Last verified: ${formatDate(new Date())}, `)).toBeVisible();
    await expect(page.getByRole("button", { name: VERIFY_LABEL })).toBeVisible();

    const after = await getLoo(loo.id);
    expect(Date.now() - Date.parse(String(after.verifiedAt))).toBeLessThan(5 * 60_000);
    // Only verified_at moves: the record itself is unchanged.
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.name).toBe(before.name);

    // A fresh load shows the stored date too.
    await page.reload();
    await expectDetailsExpanded(page);
    await expect(page.getByText(`Last verified: ${formatDate(new Date())}, `)).toBeVisible();
  });
});
