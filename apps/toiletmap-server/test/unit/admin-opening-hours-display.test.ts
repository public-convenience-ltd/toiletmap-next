import { describe, expect, it } from "vitest";
import { OpeningHours } from "../../src/admin/components/OpeningHours";
import type { OpeningTimes } from "../../src/services/loo/types";

// The toilet page's opening-hours display. The opening-hours rules themselves
// are tested in packages/opening-hours.

type OpeningWeek = NonNullable<OpeningTimes>;

const weekdayHours: OpeningWeek = [
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["10:00", "16:00"],
  [],
];

const renderHtml = async (openingTimes: OpeningTimes, now?: Date) =>
  String(await OpeningHours({ openingTimes, now }).toString());

describe("admin <OpeningHours>", () => {
  it("shows Unknown for null and Closed when every day is closed", async () => {
    expect(await renderHtml(null)).toContain("Unknown");
    expect(await renderHtml(Array.from({ length: 7 }, () => []) as OpeningWeek)).toContain(
      "Closed",
    );
  });

  it("shows the summary and plain-English ranges, with 24 hours spelled out", async () => {
    const hours = [...weekdayHours] as OpeningWeek;
    hours[6] = ["00:00", "00:00"];
    const html = await renderHtml(hours, new Date("2026-11-16T12:00:00Z"));
    expect(html).toContain("Mon–Fri 9am–5pm · Sat 10am–4pm · Sun open 24 hours");
    expect(html).toContain("9am–5pm");
    expect(html).toContain("Open 24 hours");
    expect(html).not.toContain("00:00");
  });

  it("highlights today in Europe/London time, not UTC", async () => {
    // 23:30 UTC on Sunday 5 July 2026 is 00:30 on Monday in London (BST).
    const html = await renderHtml(weekdayHours, new Date("2026-07-05T23:30:00Z"));
    const monday = html.slice(html.indexOf("<li"), html.indexOf("</li>"));
    expect(monday).toContain("Monday");
    expect(monday).toContain('class="admin-hours__today"');
    const sunday = html.slice(html.lastIndexOf("<li"));
    expect(sunday).toContain("Sunday");
    expect(sunday).not.toContain("admin-hours__today");
  });
});
