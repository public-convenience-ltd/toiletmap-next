import type { Page } from "@playwright/test";
import { getLoo } from "./support/api";
import { expect, authedTest as test } from "./support/fixtures";
import { jsonBody, nextSave, openEditForm, waitForSaved } from "./support/form";
import { detailsPanel, expectDetailsExpanded } from "./support/map";

/**
 * The opening hours question (design-system OpeningHoursInput): Don't know / Open 24/7 /
 * Set the hours, presets, per-row Closed / Open / 24 hours, and a live plain-English summary.
 */

function hours(page: Page) {
  const section = page.getByRole("region", { name: "When is it open?" });
  const row = (name: string) => section.getByRole("group", { name, exact: true });
  return {
    section,
    summary: section.getByRole("status").first(),
    choice: (label: "Don't know" | "Open 24/7" | "Set the hours") =>
      section.getByText(label, { exact: true }),
    preset: (label: "Same every day" | "Different on some days") =>
      section.getByText(label, { exact: true }),
    row,
    status: (rowName: string, label: "Closed" | "Open" | "24 hours") =>
      row(rowName).getByText(label, { exact: true }),
    opens: (rowName: string) => section.getByLabel(`${rowName} opening time`, { exact: true }),
    closes: (rowName: string) => section.getByLabel(`${rowName} closing time`, { exact: true }),
  };
}

test.describe("opening hours", () => {
  test("Don't know → Set the hours → fill every day, then change some days, saves the right openingTimes", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "hours fill then change");
    expect(loo.openingTimes).toBeNull();
    const form = await openEditForm(page, loo.id);
    const h = hours(page);

    await expect(h.summary).toHaveText("Opening hours not known");
    await expect(h.section.getByRole("radio", { name: "Don't know" })).toBeChecked();

    await h.choice("Set the hours").click();
    await expect(h.summary).toHaveText("Every day 9am–5pm");
    await h.opens("Every day").fill("08:30");
    await h.closes("Every day").fill("18:00");

    // Every day keeps the usual hours; only the weekend is changed.
    await h.preset("Different on some days").click();
    await expect(h.opens("Monday")).toHaveValue("08:30");
    for (const day of ["Saturday", "Sunday"]) {
      await h.opens(day).fill("10:00");
      await h.closes(day).fill("16:00");
    }
    await expect(h.summary).toHaveText("Mon–Fri 8:30am–6pm · Sat–Sun 10am–4pm");

    await expect(form.save).toHaveText("Save 1 change");
    const put = nextSave(page, "PUT");
    await form.save.click();
    await expect(form.reviewItems).toHaveCount(1);
    await expect(form.reviewItems.first()).toContainText("Opening hours: Opening hours not known");
    await expect(form.reviewItems.first()).toContainText("Mon–Fri 8:30am–6pm · Sat–Sun 10am–4pm");
    await form.confirm.click();

    const expected = [
      ...Array.from({ length: 5 }, () => ["08:30", "18:00"]),
      ["10:00", "16:00"],
      ["10:00", "16:00"],
    ];
    const body = jsonBody(await put);
    expect(Object.keys(body).sort()).toEqual(["baseUpdatedAt", "openingTimes"]);
    expect(body.openingTimes).toEqual(expected);
    await waitForSaved(page, loo.id);
    expect((await getLoo(loo.id)).openingTimes).toEqual(expected);
    // The details panel reads the saved hours back as Monday-to-Sunday rows with the original
    // site's labels (in its details, which the panel opens with).
    await expectDetailsExpanded(page);
    const hoursColumn = detailsPanel(page)
      .getByRole("heading", { name: "Opening Hours" })
      .locator("xpath=..");
    const rows = hoursColumn.getByRole("listitem");
    await expect(rows).toHaveCount(7);
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    for (const [i, day] of days.entries()) {
      await expect(rows.nth(i)).toHaveText(`${day}${i < 5 ? "08:30 - 18:00" : "10:00 - 16:00"}`);
    }
  });

  test("copy one day's hours to all open days, leaving closed days closed", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create(
      {
        openingTimes: [
          ["09:00", "17:00"],
          ["08:00", "18:00"],
          ["10:00", "16:00"],
          ["07:00", "19:00"],
          ["09:30", "17:30"],
          ["10:00", "14:00"],
          [],
        ],
      },
      "hours copy to open days",
    );
    const form = await openEditForm(page, loo.id);
    const h = hours(page);
    const copy = h.section.getByRole("button", { name: "Copy to all open days" });

    await expect(h.section.getByRole("radio", { name: "Different on some days" })).toBeChecked();
    // Quiet until a row is edited.
    await expect(copy).toHaveCount(0);
    await h.opens("Monday").fill("08:30");
    await expect(copy).toHaveCount(1);
    await expect(
      h.row("Monday").getByRole("button", { name: "Copy to all open days" }),
    ).toBeVisible();

    await copy.click();
    const undo = h.row("Monday").getByRole("button", { name: "Undo" });
    await expect(h.row("Monday").getByText("Copied to 5 other days.")).toBeVisible();
    await expect(undo).toBeFocused();
    await expect(h.summary).toHaveText("Mon–Sat 8:30am–5pm · Sun closed");
    await expect(h.section.getByRole("radio", { name: "Different on some days" })).toBeChecked();
    await expect(h.row("Sunday").getByRole("radio", { name: "Closed" })).toBeChecked();

    const put = nextSave(page, "PUT");
    await form.submit();
    const expected = [...Array.from({ length: 6 }, () => ["08:30", "17:00"]), []];
    const body = jsonBody(await put);
    expect(body.openingTimes).toEqual(expected);
    await waitForSaved(page, loo.id);
    expect((await getLoo(loo.id)).openingTimes).toEqual(expected);
  });

  test("unknown hours stay unknown (null) when another field is edited", async ({ page, loos }) => {
    const loo = await loos.create({ notes: "Old notes" }, "hours stay null");
    const form = await openEditForm(page, loo.id);
    await form.notes.fill("New notes");
    const put = nextSave(page, "PUT");
    await form.submit();
    const body = jsonBody(await put);
    expect(body).not.toHaveProperty("openingTimes");
    await waitForSaved(page, loo.id);

    const after = await getLoo(loo.id);
    expect(after.notes).toBe("New notes");
    expect(after.openingTimes).toBeNull();
  });
});
