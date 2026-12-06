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
    preset: (label: "Same every day" | "Weekdays + weekends" | "Different each day") =>
      section.getByText(label, { exact: true }),
    row,
    status: (rowName: string, label: "Closed" | "Open" | "24 hours") =>
      row(rowName).getByText(label, { exact: true }),
    opens: (rowName: string) => section.getByLabel(`${rowName} opening time`, { exact: true }),
    closes: (rowName: string) => section.getByLabel(`${rowName} closing time`, { exact: true }),
  };
}

test.describe("opening hours", () => {
  test("Don't know → Set the hours → Weekdays + weekends saves the right openingTimes", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "hours weekdays");
    expect(loo.openingTimes).toBeNull();
    const form = await openEditForm(page, loo.id);
    const h = hours(page);

    await expect(h.summary).toHaveText("Opening hours not known");
    await expect(h.section.getByRole("radio", { name: "Don't know" })).toBeChecked();

    await h.choice("Set the hours").click();
    await expect(h.summary).toHaveText("Every day 9am–5pm");
    await h.preset("Weekdays + weekends").click();
    await expect(h.row("Monday to Friday")).toBeVisible();
    await expect(h.row("Saturday and Sunday")).toBeVisible();

    await h.opens("Monday to Friday").fill("08:30");
    await h.closes("Monday to Friday").fill("18:00");
    await h.opens("Saturday and Sunday").fill("10:00");
    await h.closes("Saturday and Sunday").fill("16:00");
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

  test("a closed weekend and Open 24/7 read back in the summary", async ({ page, loos }) => {
    const loo = await loos.create({}, "hours closed weekend");
    await openEditForm(page, loo.id);
    const h = hours(page);

    await h.choice("Set the hours").click();
    await h.preset("Weekdays + weekends").click();
    await h.status("Saturday and Sunday", "Closed").click();
    await expect(h.opens("Saturday and Sunday")).toHaveCount(0);
    await expect(h.summary).toHaveText("Mon–Fri 9am–5pm · Sat–Sun closed");

    await h.choice("Open 24/7").click();
    await expect(h.summary).toHaveText("Open 24 hours, every day");
    await h.choice("Don't know").click();
    await expect(h.summary).toHaveText("Opening hours not known");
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

    await expect(h.section.getByRole("radio", { name: "Different each day" })).toBeChecked();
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
    await expect(h.section.getByRole("radio", { name: "Different each day" })).toBeChecked();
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
