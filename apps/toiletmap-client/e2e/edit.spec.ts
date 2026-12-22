import { e2eName, getLoo, type OpeningTimes, stable } from "./support/api";
import { expect, authedTest as test } from "./support/fixtures";
import { jsonBody, looForm, nextSave, openEditForm, QUESTIONS, waitForSaved } from "./support/form";
import { detailsPanelHeading, expectDetailsExpanded } from "./support/map";

/**
 * Signed-in editing (legacy cypress/e2e/{desktop,mobile}/edit.cy.ts), and that the form sends
 * only what the user changed.
 */

const HOURS: OpeningTimes = [
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  [],
  ["00:00", "00:00"],
  ["09:00", "17:00"],
  ["10:00", "16:00"],
  [],
];

test.describe("edit (signed in)", () => {
  test("changing only the name saves only the name", async ({ page, loos }) => {
    const loo = await loos.create(
      {
        notes: "Key from the café",
        paymentDetails: "20p",
        noPayment: false,
        accessible: true,
        babyChange: false,
        openingTimes: HOURS,
      },
      "edit name",
    );
    const before = await getLoo(loo.id);
    const form = await openEditForm(page, loo.id);
    await expect(form.save).toBeDisabled();

    const newName = e2eName("edit name renamed");
    await form.name.fill(newName);
    await expect(form.save).toHaveText("Save 1 change");

    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["baseUpdatedAt", "name"]);
    expect(body.name).toBe(newName);
    expect(body.baseUpdatedAt).toBe(before.updatedAt);

    await waitForSaved(page, loo.id);
    await expect(detailsPanelHeading(page)).toHaveText(newName);

    const after = await getLoo(loo.id);
    expect(after.name).toBe(newName);
    expect(stable(after, "name")).toEqual(stable(before, "name"));
  });

  test("Children's toilet and Gender neutral are asked with the facilities, and save as before", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ children: null, allGender: false }, "edit facilities");
    const form = await openEditForm(page, loo.id);
    const legends = (section: string) =>
      page.getByRole("region", { name: section }).locator("legend").allTextContents();
    expect(await legends("Who can use it?")).toEqual(["Women", "Men"]);
    expect(await legends("Accessibility and facilities")).toEqual([
      "Is there a wheelchair-accessible toilet?",
      "Baby changing",
      "Children's toilet",
      "Gender neutral",
      "Urinal only",
    ]);
    await expect(
      page
        .getByRole("region", { name: "Payment" })
        .getByRole("group", { name: "Is it free to use?" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "For example: how to find it, if it's part of a community toilet scheme, if there's a Changing Places toilet, or if it's closed for repairs.",
      ),
    ).toBeVisible();

    await form.facility(QUESTIONS.children, "Yes").click();
    await form.facility(QUESTIONS.allGender, "Yes").click();
    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["allGender", "baseUpdatedAt", "children"]);
    expect(body).toMatchObject({ children: true, allGender: true });

    await waitForSaved(page, loo.id);
    await expect(page.getByText("Children's toilet", { exact: true })).toBeVisible();
  });

  test("RADAR key is asked once the toilet is accessible, and cleared when it is not", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ accessible: true, radar: true }, "edit radar");
    const form = await openEditForm(page, loo.id);
    const radar = page.getByRole("group", { name: QUESTIONS.radar, exact: true });
    await expect(radar).toBeVisible();

    await form.facility(QUESTIONS.accessible, "No").click();
    await expect(radar).toHaveCount(0);
    const put = nextSave(page, "PUT");
    await form.submit();
    expect(jsonBody(await put)).toMatchObject({ accessible: false, radar: null });
    await waitForSaved(page, loo.id);
    expect(await getLoo(loo.id)).toMatchObject({ accessible: false, radar: null });
  });

  test("Automatic is neither asked nor shown, and an edit keeps its stored value", async ({
    page,
    loos,
  }) => {
    // Baby changing is set so the panel has a feature row whatever else it hides.
    const loo = await loos.create({ automatic: true, babyChange: true }, "edit automatic");
    const form = await openEditForm(page, loo.id);
    await expect(page.getByText(/automatic/i)).toHaveCount(0);

    await form.name.fill(e2eName("edit automatic renamed"));
    const put = nextSave(page, "PUT");
    await form.submit();
    expect(Object.keys(jsonBody(await put)).sort()).toEqual(["baseUpdatedAt", "name"]);
    await waitForSaved(page, loo.id);

    // The details panel lists the features, but not this one.
    await expect(page.getByText("Baby changing", { exact: true })).toBeVisible();
    await expect(page.getByText("Automatic", { exact: true })).toHaveCount(0);
    expect((await getLoo(loo.id)).automatic).toBe(true);
  });

  test("clearing the notes clears them", async ({ page, loos }) => {
    const loo = await loos.create({ notes: "Closed Sundays" }, "edit clear notes");
    const form = await openEditForm(page, loo.id);
    await expect(form.notes).toHaveValue("Closed Sundays");

    await form.notes.fill("");
    const put = nextSave(page, "PUT");
    await form.submit();
    expect(jsonBody(await put)).toMatchObject({ notes: null });
    await waitForSaved(page, loo.id);

    expect((await getLoo(loo.id)).notes).toBeNull();
  });

  test("Back after a save does not return to the finished form", async ({ page, loos }) => {
    const loo = await loos.create({}, "edit back after save");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    const form = await openEditForm(page, loo.id);
    const newName = e2eName("edit back after save renamed");
    await form.name.fill(newName);
    await form.submit();
    await waitForSaved(page, loo.id);

    // The form replaced itself in history, so Back goes to the page before it: never to a
    // review sheet left busy, with every button disabled.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
    await expect(detailsPanelHeading(page)).toHaveText(newName);
    // The map page has a heading of its own (the toilet's name), so check the form's is gone.
    await expect(form.heading).not.toHaveText("Edit toilet");
    await expect(form.save).toHaveCount(0);
  });

  test("the edit page never contains the access token", async ({ page, context, loos }) => {
    const loo = await loos.create({}, "edit token");
    const token = (await context.cookies()).find((c) => c.name === "access_token")?.value;
    expect(token, "signed-in context should carry an access_token cookie").toBeTruthy();

    const html = await (await page.request.get(`/loos/${loo.id}/edit`)).text();
    expect(html).toContain(loo.id); // the SSR'd page, with the toilet as island props
    expect(html).not.toContain(token as string);

    await openEditForm(page, loo.id);
    expect(await page.content()).not.toContain(token as string);
    // The token cookie must stay out of reach of page scripts.
    expect(await page.evaluate(() => document.cookie)).not.toContain("access_token");
  });

  test("an unknown toilet id gives a 404", async ({ page }) => {
    const response = await page.goto("/loos/ffffffffffffffffffffffff/edit");
    expect(response?.status()).toBe(404);
  });

  test("Report a problem at the end of the edit form opens the report page", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "edit report link");
    await openEditForm(page, loo.id);
    await expect(
      page.getByText("Has it closed, or is it a duplicate?", { exact: false }),
    ).toBeVisible();
    await page.getByRole("main").getByRole("link", { name: "Report a problem" }).click();
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}/remove$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      `Report a problem with ${loo.name}`,
    );
  });

  test("edits made from the details panel show up straight after saving", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "edit from panel");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    // The panel opens expanded: "No? Edit" is in its details straight away.
    await expectDetailsExpanded(page);
    await page.locator(".toilet-panel").getByRole("link", { name: "Edit", exact: true }).click();
    const form = looForm(page);
    await expect(form.heading).toHaveText("Edit toilet");
    const newName = e2eName("edit from panel renamed");
    await form.name.fill(newName);
    await form.submit();

    await waitForSaved(page, loo.id);
    await expect(detailsPanelHeading(page)).toHaveText(newName);
  });
});
