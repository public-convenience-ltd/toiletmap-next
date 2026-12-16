import { e2eName } from "./support/api";
import { expect, authedTest as test } from "./support/fixtures";
import { openEditForm, waitForSaved } from "./support/form";

/** The private "Your contributions" page lists a change the signed-in visitor just made. */

test.describe("contributions (signed in)", () => {
  test("an edit shows on the visitor's contributions page", async ({ page, loos }) => {
    const loo = await loos.create({}, "contributions edit");
    const form = await openEditForm(page, loo.id);
    const newName = e2eName("contributions renamed");
    await form.name.fill(newName);
    await form.submit();
    await waitForSaved(page, loo.id);

    // The header links to it for a signed-in visitor (its name gains "(new)" with the dot).
    await expect(page.getByRole("link", { name: /^Contributions/ }).first()).toHaveAttribute(
      "href",
      "/contributions",
    );
    await page.goto("/contributions");
    await expect(page.getByRole("heading", { level: 1, name: "Your contributions" })).toBeVisible();

    // The account may have other changes from other tests: find this one by its new name.
    const onTheMap = page.getByRole("heading", { level: 2, name: "On the map" }).locator("+ ul");
    const entry = onTheMap.getByRole("listitem").filter({ hasText: newName }).first();
    await expect(entry).toContainText("Edited");
    await expect(entry.getByRole("link", { name: newName })).toHaveAttribute(
      "href",
      `/loos/${loo.id}`,
    );
  });
});
