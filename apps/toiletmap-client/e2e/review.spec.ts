import { e2eName, getLoo } from "./support/api";
import { contributorTest, expect, authedTest as test } from "./support/fixtures";
import {
  enterCoordinates,
  jsonBody,
  nextSave,
  openEditForm,
  QUESTIONS,
  waitForSaved,
} from "./support/form";

/** Every save goes through a "Check your changes" sheet that lists exactly what changed. */
test.describe("review sheet", () => {
  test("lists exactly the changed fields; Back to editing keeps the changes", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create(
      { notes: "Round the back", accessible: true, radar: false, babyChange: false },
      "review",
    );
    const form = await openEditForm(page, loo.id);

    const newName = e2eName("review renamed");
    await form.name.fill(newName);
    await form.facility(QUESTIONS.accessible, "No").click();
    await form.notes.fill("By the car park entrance");
    await expect(form.save).toHaveText("Save 3 changes");

    await form.save.click();
    await expect(form.review).toBeVisible();
    await expect(form.review.getByRole("heading", { name: "Check your changes" })).toBeFocused();
    await expect(form.review.getByText("You're changing 3 things:")).toBeVisible();
    const items = form.reviewItems;
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveText(`Name: ${loo.name} → changes to ${newName}`);
    await expect(items.filter({ hasText: /^Wheelchair accessible:/ })).toHaveText(
      "Wheelchair accessible: Yes → changes to No",
    );
    await expect(items.filter({ hasText: /^Notes:/ })).toHaveText(
      "Notes: Round the back → changes to By the car park entrance",
    );
    await expect(items.filter({ hasText: /RADAR|Baby/ })).toHaveCount(0);

    await form.backToEditing.click();
    await expect(form.review).toBeHidden();
    await expect(form.save).toBeFocused();
    await expect(form.name).toHaveValue(newName);
    await expect(form.notes).toHaveValue("By the car park entrance");
    await expect(
      page
        .getByRole("group", { name: QUESTIONS.accessible })
        .getByRole("radio", { name: "No", exact: true }),
    ).toBeChecked();
    await expect(form.save).toHaveText("Save 3 changes");

    // Escape also goes back without saving.
    await form.save.click();
    await expect(form.review).toBeVisible();
    // The sheet moves focus in after it renders; Escape is handled inside it.
    await expect(form.review.getByRole("heading", { name: "Check your changes" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form.review).toBeHidden();
    expect((await getLoo(loo.id)).name).toBe(loo.name);

    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["accessible", "baseUpdatedAt", "name", "notes"]);
    await waitForSaved(page, loo.id);
    expect(await getLoo(loo.id)).toMatchObject({
      name: newName,
      accessible: false,
      notes: "By the car park entrance",
      radar: false,
      babyChange: false,
    });
  });

  // A contributor (no permissions): the server queues their move over 50 m. The default e2e
  // user is an admin, whose big moves go live (see the next test).
  contributorTest(
    "is the one confirmation for a move; a move over 50 m says a moderator checks it",
    async ({ page, loos }) => {
      const loo = await loos.create({}, "review move");
      const origin = loo.location ?? { lat: 0, lng: 0 };
      const form = await openEditForm(page, loo.id);
      const newName = e2eName("review moved");
      await form.name.fill(newName);

      // A small move (about 22 m) and a new name: one Save press reaches the sheet.
      await enterCoordinates(page, {
        lat: Number((origin.lat + 0.0002).toFixed(6)),
        lng: origin.lng,
      });
      await expect(form.save).toHaveText("Save 2 changes");
      await form.save.click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(form.review).toBeVisible();
      await expect(form.reviewItems.filter({ hasText: /^Location:/ })).toHaveText(
        /^Location: Moved 2\d m north$/,
      );
      await expect(form.review.getByText("Your change will go live straight away.")).toBeVisible();
      await form.backToEditing.click();

      // A move over 50 m (about 220 m) with a new name: the sheet says a moderator checks both
      // (the server queues the whole edit), not "live".
      await form.picker.changeLocation.click();
      await enterCoordinates(page, {
        lat: Number((origin.lat + 0.002).toFixed(6)),
        lng: origin.lng,
      });
      await form.save.click();
      await expect(form.review).toBeVisible();
      await expect(form.reviewItems.filter({ hasText: /^Location:/ })).toHaveText(
        /^Location: Moved 2\d\d m north$/,
      );
      await expect(form.review.getByText("Your change will go live straight away.")).toHaveCount(0);
      await expect(
        form.review.getByText(
          "A moderator will check your changes, including the new location, before they appear on the map.",
        ),
      ).toBeVisible();
      await expect(form.review.getByRole("button", { name: "Send for review" })).toBeVisible();
      await form.backToEditing.click();
      expect((await getLoo(loo.id)).name).toBe(loo.name);
    },
  );

  test("a move over 50 m by someone whose big moves go live says so", async ({ page, loos }) => {
    // The default e2e user is an admin: the server applies their big moves directly
    // (largeMovesDirect), so nothing may say a moderator checks one.
    const loo = await loos.create({}, "review admin move");
    const origin = loo.location ?? { lat: 0, lng: 0 };
    const form = await openEditForm(page, loo.id);
    await enterCoordinates(page, { lat: Number((origin.lat + 0.002).toFixed(6)), lng: origin.lng });
    await expect(page.locator("#location-line")).toHaveText(/^Moved 2\d\d m north\.$/);
    await form.save.click();
    await expect(form.review).toBeVisible();
    await expect(form.review.getByText("Your change will go live straight away.")).toBeVisible();
    await expect(form.review.getByText(/moderator/)).toHaveCount(0);
    await expect(form.review.getByRole("button", { name: "Confirm and save" })).toBeVisible();
    await form.backToEditing.click();
  });
});
