import { e2eName, getLoo, randomFixtureLocation } from "./support/api";
import { expect, authedTest as test } from "./support/fixtures";
import {
  enterCoordinates,
  jsonBody,
  looForm,
  nextSave,
  QUESTIONS,
  waitForSaved,
} from "./support/form";
import { detailsPanelHeading, waitForMap } from "./support/map";

/** Signed-in "Add a toilet" (legacy cypress/e2e/{desktop,mobile}/add.cy.ts). */
test.describe("add (signed in)", () => {
  test("adds a toilet with a name, a confirmed pin and one facility", async ({ page, loos }) => {
    await page.goto("/loos/add");
    const form = looForm(page);
    await expect(form.heading).toHaveText("Add a toilet");
    // Add mode opens moving: a fixed centre pin, not placed yet. The default view is too far
    // out to place it, so the button under the pin is "Zoom in to place the pin".
    await expect(form.picker.zoomIn).toBeVisible();
    await expect(form.save).toBeDisabled();

    // Saving with the map zoomed out too far is refused, with a link that fixes it.
    const name = e2eName("added");
    await form.name.fill(name);
    await expect(form.save).toBeEnabled();
    await form.save.click();
    await expect(page.getByText("There's a problem")).toBeVisible();
    await expect(page.getByRole("link", { name: "Zoom in to place the pin." })).toBeVisible();
    await expect(form.review).toBeHidden();

    // Somewhere off the default (London) view so it never shows up in the map tests.
    const target = randomFixtureLocation();
    await enterCoordinates(page, target);

    await form.facility(QUESTIONS.babyChange, "Yes").click();

    const post = nextSave(page, "POST");
    await form.save.click();
    await expect(form.review).toBeVisible();
    await expect(form.review.getByRole("heading")).toHaveText("Check the new toilet");
    await form.confirm.click();
    const body = jsonBody(await post);
    expect(body).toMatchObject({ name, babyChange: true, location: target });

    const id = await waitForSaved(page);
    loos.track(id);
    await expect(detailsPanelHeading(page)).toHaveText(name);

    const saved = await getLoo(id);
    expect(saved).toMatchObject({
      name,
      babyChange: true,
      accessible: null,
      notes: null,
      openingTimes: null,
      active: true,
    });
    expect(saved.location?.lat).toBeCloseTo(target.lat, 5);
    expect(saved.location?.lng).toBeCloseTo(target.lng, 5);
  });

  test("on a wide screen the header's 'Add a toilet' opens the add form at the map's view", {
    tag: "@desktop",
  }, async ({ page }) => {
    const target = randomFixtureLocation();
    // The map opened at a view (as a moved map would be): nothing carries it to the link.
    await page.goto(`/?lat=${target.lat}&lng=${target.lng}&zoom=18`);
    await waitForMap(page);
    // The header shows its full navigation here, so the map has no button of its own.
    await expect(page.getByRole("link", { name: "Add a toilet here" })).toBeHidden();
    const headerAdd = page
      .locator("header")
      .getByRole("link", { name: "Add a toilet", exact: true });
    await expect(headerAdd).toHaveAttribute("href", "/loos/add");
    await headerAdd.click();

    const form = looForm(page);
    await expect(form.heading).toHaveText("Add a toilet");
    await expect(form.picker.useLocation).toBeEnabled();
    await form.picker.useLocation.click();
    await expect(form.picker.changeLocation).toBeVisible();
    await form.picker.coordsToggle.click();
    const [lat, lng] = (await form.picker.coords.inputValue()).split(",").map(Number);
    expect(lat).toBeCloseTo(target.lat, 4);
    expect(lng).toBeCloseTo(target.lng, 4);
  });

  test("the map's 'Add a toilet here' opens the add form at that view", async ({ page }) => {
    const target = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${target.lat}&lng=${target.lng}&zoom=18`);
    const form = looForm(page);
    await expect(form.picker.useLocation).toBeEnabled();
    await form.picker.useLocation.click();
    await expect(form.picker.changeLocation).toBeVisible();
    await form.picker.coordsToggle.click();
    const [lat, lng] = (await form.picker.coords.inputValue()).split(",").map(Number);
    expect(lat).toBeCloseTo(target.lat, 4);
    expect(lng).toBeCloseTo(target.lng, 4);
  });
});
