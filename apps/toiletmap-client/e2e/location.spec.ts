import type { Page } from "@playwright/test";
import { e2eName, getLoo, randomFixtureLocation } from "./support/api";
import { expect, authedTest as test } from "./support/fixtures";
import {
  box,
  jsonBody,
  looForm,
  nextSave,
  openEditForm,
  locationPicker as picker,
  waitForSaved,
} from "./support/form";
import { drag, waitForMapToSettle } from "./support/map";

/**
 * The location picker (src/components/LooForm/LocationPicker.tsx). Editing opens a locked
 * preview; "Change location" (or, with a mouse, dragging the map) lets the map pan under a
 * fixed centre pin. "Use this location" keeps a move (a small one is also kept, silently, when
 * the user carries on with the form or saves); the review sheet is the one confirmation for a
 * move; a click on the locked map never moves the toilet. Adding works like the old map: pan, fill in, save.
 * Desktop only — these use mouse drags.
 */

/** The picker's Leaflet map (locked or moving). */
const pickerMap = (page: Page) => picker(page).map;

/** The confirmed location, as the "Enter coordinates" box shows it. */
async function shownCoordinates(page: Page) {
  const p = picker(page);
  if (!(await p.coords.isVisible())) await p.coordsToggle.click();
  const [lat, lng] = (await p.coords.inputValue()).split(",").map((v) => Number(v.trim()));
  return { lat, lng };
}

test.describe("location picker", () => {
  test("a click on the locked preview explains the lock and moves nothing", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "location locked");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);
    // The form page scrolls as a whole: bring the preview fully on screen, so the click
    // lands on it, and measure the pin against the map.
    await pickerMap(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const pinOnMap = async () => {
      const [pin, on] = [await box(form.pin), await box(pickerMap(page))];
      return { x: pin.x - on.x, y: pin.y - on.y, width: pin.width, height: pin.height };
    };
    const before = await pinOnMap();

    const map = await box(pickerMap(page));
    await page.mouse.click(map.x + map.width * 0.2, map.y + map.height * 0.25);
    await expect(p.lockedMessage).toBeVisible();

    // Negative assertions: let the map and the form react first, then read once.
    await waitForMapToSettle(pickerMap(page));
    expect(await pinOnMap()).toEqual(before);
    expect(await p.reset.isVisible()).toBe(false);
    expect(await p.useLocation.isVisible()).toBe(false);
    expect(await form.save.isDisabled()).toBe(true);
  });

  test("dragging the locked map with a mouse moves it; the review sheet lists the move", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "location desktop drag");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);
    await pickerMap(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const map = await box(pickerMap(page));

    // Like the old map: just drag. Up, so land to the south comes under the centre pin.
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.6 },
      { x: 0, y: -40 },
    );
    await waitForMapToSettle(pickerMap(page));
    await expect(p.line).toHaveText(/^Moved \d+ m south\.$/);
    await expect(p.useLocation).toBeVisible();
    await expect(form.save).toHaveText("Save 1 change");

    const put = nextSave(page, "PUT");
    await form.save.click();
    // No "Save the new location?" dialog: the review sheet is the one confirmation.
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(form.review).toBeVisible();
    await expect(form.reviewItems).toHaveText([/^Location: Moved \d+ m south$/]);
    await form.confirm.click();
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["baseUpdatedAt", "location"]);
    await waitForSaved(page, loo.id);
    const after = await getLoo(loo.id);
    expect(after.location?.lat).toBeLessThan(loo.location?.lat ?? Number.NEGATIVE_INFINITY);
  });

  test("a kept move can be undone with Reset, leaving nothing to save", async ({ page, loos }) => {
    const loo = await loos.create({}, "location keep old");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);
    await p.changeLocation.click();
    const map = await box(pickerMap(page));
    await drag(page, { x: map.x + map.width * 0.25, y: map.y + map.height * 0.5 }, { x: 30, y: 0 });
    await waitForMapToSettle(pickerMap(page));
    // Carrying on with the form keeps the small move (silently) and locks the map again.
    await form.notes.click();
    await expect(p.changeLocation).toBeVisible();
    await expect(p.line).toHaveText(/^Moved \d+ m [a-z-]+\.$/);

    // The review sheet's Back to editing, then Reset: what "No, keep the old location" did.
    await form.save.click();
    await expect(form.review).toBeVisible();
    await form.backToEditing.click();
    await expect(form.review).toBeHidden();
    await p.reset.click();
    await expect(form.save).toHaveText("No changes to save");
    expect(await shownCoordinates(page)).toEqual({
      lat: Number(loo.location?.lat.toFixed(6)),
      lng: Number(loo.location?.lng.toFixed(6)),
    });
  });

  test("move pin, pan, 'Use this location' saves the new location", async ({ page, loos }) => {
    const loo = await loos.create({}, "location move");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);

    await p.changeLocation.click();
    const map = await box(pickerMap(page));
    // Drag the map content up: land further south comes under the centre pin.
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.6 },
      { x: 0, y: -60 },
    );
    await waitForMapToSettle(pickerMap(page));
    await expect(p.line).toHaveText(/^Moved \d+ m south\.$/);
    // The pending move counts as a change, but nothing is kept until it is checked.
    await expect(form.save).toHaveText("Save 1 change");

    await p.useLocation.click();
    await expect(p.changeLocation).toBeVisible();
    await expect(p.reset).toBeVisible();

    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["baseUpdatedAt", "location"]);
    await waitForSaved(page, loo.id);

    const after = await getLoo(loo.id);
    const sent = body.location as { lat: number; lng: number };
    expect(after.location?.lat).toBeCloseTo(sent.lat, 5);
    expect(after.location?.lng).toBeCloseTo(sent.lng, 5);
    expect(after.location?.lat).toBeLessThan(loo.location?.lat ?? Number.NEGATIVE_INFINITY);
  });

  test("Cancel move after panning leaves the location alone", async ({ page, loos }) => {
    const loo = await loos.create({}, "location cancel");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);

    await p.changeLocation.click();
    const map = await box(pickerMap(page));
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.5 },
      { x: 70, y: 40 },
    );
    await expect(p.line).toHaveText(/^Moved /);
    await p.cancel.click();

    await expect(p.changeLocation).toBeVisible();
    await waitForMapToSettle(pickerMap(page));
    expect(await p.reset.isVisible()).toBe(false);
    expect(await form.save.isDisabled()).toBe(true);
    expect(await shownCoordinates(page)).toEqual({
      lat: Number(loo.location?.lat.toFixed(6)),
      lng: Number(loo.location?.lng.toFixed(6)),
    });
  });

  test("saving after a reset sends no location change", async ({ page, loos }) => {
    const loo = await loos.create({}, "location reset save");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);

    await p.changeLocation.click();
    const map = await box(pickerMap(page));
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.5 },
      { x: -60, y: 50 },
    );
    await p.useLocation.click();
    await expect(p.changeLocation).toBeVisible(); // locked again
    await expect(p.reset).toBeVisible();
    await p.reset.click();
    await expect(p.reset).toBeHidden();

    const newName = e2eName("location reset renamed");
    // The name field's label is the form's copy, not the picker's: match either wording.
    await page.getByRole("textbox", { name: /^(Name|What's it called\?)$/ }).fill(newName);
    await expect(form.save).toHaveText("Save 1 change");
    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(body).not.toHaveProperty("location");
    await waitForSaved(page, loo.id);

    const after = await getLoo(loo.id);
    expect(after.name).toBe(newName);
    expect(after.location).toEqual(loo.location);
  });

  test("typed coordinates are saved exactly, with no lat/lng race", async ({ page, loos }) => {
    const loo = await loos.create({}, "location typed");
    const form = await openEditForm(page, loo.id);
    const p = picker(page);
    const target = randomFixtureLocation();

    await p.coordsToggle.click();
    // One box for the pair, committed in one go: nothing can re-sync half of it.
    await p.coords.fill(`${target.lat}, ${target.lng}`);
    await p.coords.press("Enter");
    // Focus stays in the box; the line says how far the map moved (a random spot: far).
    await expect(p.coords).toBeFocused();
    await expect(p.line).toHaveText(/^Moved /);
    await p.useLocation.click();
    await expect(p.changeLocation).toBeVisible();

    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(body.location).toEqual(target);
    await waitForSaved(page, loo.id);
  });

  test("adding works like the old map: pan, name it, Add toilet (no confirm step)", async ({
    page,
    loos,
  }) => {
    const start = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${start.lat}&lng=${start.lng}&zoom=17`);
    const form = looForm(page);
    await expect(form.heading).toHaveText("Add a toilet");
    await pickerMap(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const map = await box(pickerMap(page));
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.6 },
      { x: 0, y: -50 },
    );
    await waitForMapToSettle(pickerMap(page));
    // Placed by panning: the instruction goes away (that is the cue), and nothing replaces it.
    await expect(picker(page).line).toHaveCount(0);

    const name = e2eName("legacy add");
    await form.name.fill(name);
    const post = nextSave(page, "POST");
    await form.save.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(form.review).toBeVisible();
    await form.confirm.click();
    const body = jsonBody(await post);
    const sent = body.location as { lat: number; lng: number };
    expect(body.name).toBe(name);
    // The pin is where the map was panned to, not where it opened.
    expect(sent.lat).toBeLessThan(start.lat);
    const id = await waitForSaved(page);
    loos.track(id);
  });

  test("adding without moving the map asks 'Is the pin on the toilet?'", async ({ page }) => {
    const start = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${start.lat}&lng=${start.lng}&zoom=17`);
    const form = looForm(page);
    await form.name.fill(e2eName("unmoved add"));
    await form.save.click();
    const dialog = page.getByRole("alertdialog", { name: "Is the pin on the toilet?" });
    await expect(dialog.getByRole("button", { name: "Move the map" })).toBeFocused();
    await dialog.getByRole("button", { name: "Move the map" }).click();
    await expect(dialog).toBeHidden();
    await expect(pickerMap(page)).toBeFocused();
    await expect(form.review).toBeHidden();
  });

  test("a rough 'Use my location' fix never replaces a pin that was kept", async ({
    page,
    context,
  }) => {
    const start = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${start.lat}&lng=${start.lng}&zoom=17`);
    const form = looForm(page);
    const p = picker(page);
    await pickerMap(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    const map = await box(pickerMap(page));
    await drag(
      page,
      { x: map.x + map.width * 0.25, y: map.y + map.height * 0.6 },
      { x: 0, y: -50 },
    );
    await waitForMapToSettle(pickerMap(page));
    await form.name.fill(e2eName("rough fix"));
    // Carrying on kept the pin and locked the map.
    await expect(p.changeLocation).toBeVisible();

    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({
      latitude: start.lat + 0.01,
      longitude: start.lng,
      accuracy: 800,
    });
    await p.changeLocation.click();
    await page.getByRole("button", { name: "Use my location" }).click();
    // Said once, in the line under the map (nothing above the map).
    await expect(p.line).toHaveText(
      "Your location is only accurate to about 800 m. Move the map until the pin is on the entrance.",
    );
    await expect(
      page
        .getByText(/only accurate to about/)
        .and(page.locator(":not([role=status], [role=status] *)")),
    ).toHaveCount(1);

    await form.save.click();
    const dialog = page.getByRole("alertdialog", { name: "Is the pin on the toilet?" });
    await expect(dialog).toContainText("The pin is only at your approximate location.");
    await expect(form.review).toBeHidden();
  });

  test("resizing the window (a phone rotating) never places the pin", async ({ page }) => {
    const start = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${start.lat}&lng=${start.lng}&zoom=14`);
    const form = looForm(page);
    const p = picker(page);
    await expect(page.getByRole("button", { name: "Zoom in to place the pin" })).toBeVisible();
    // Odd sizes, so Leaflet's half-size rounding changes on both axes.
    const original = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.setViewportSize({ width: 851, height: 393 });
    await page.setViewportSize({ width: 393, height: 851 });
    await page.setViewportSize(original);
    await waitForMapToSettle(pickerMap(page));
    await page.getByRole("button", { name: "Zoom in to place the pin" }).click();
    await waitForMapToSettle(pickerMap(page));
    await expect(p.line).toHaveText("Move the map until the pin is on the toilet's entrance.");

    await form.name.fill(e2eName("resize add"));
    await form.save.click();
    await expect(
      page.getByRole("alertdialog", { name: "Is the pin on the toilet?" }),
    ).toBeVisible();
    await expect(form.review).toBeHidden();
  });
});
