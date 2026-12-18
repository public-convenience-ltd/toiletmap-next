import { describe, expect, it } from "vitest";
import { areaExplorerHref, formatChange, OverviewView } from "../../src/admin/pages/insights";
import type { InsightsOverview } from "../../src/services/insights/insights.service";

// The Overview's markup (src/admin/pages/insights): figures as text beside decorative bars,
// plain labels, links into the review queues and the explorer, and no script.

const now = new Date("2026-12-07T12:00:00.000Z");

const overview: InsightsOverview = {
  generatedAt: now.toISOString(),
  todo: { waiting: 12, oldestWaitingAt: "2026-12-04T12:00:00.000Z", feedback: 3 },
  health: {
    active: 1200,
    removed: 40,
    confirmedRecently: 300,
    mayBeOutOfDate: 450,
    openingHours: 600,
    accessible: 900,
    radar: 5,
    noPayment: 1000,
    babyChange: 0,
  },
  activity: {
    added: { current: 4, previous: 1 },
    edits: { current: 20, previous: 22 },
    removals: { current: 2, previous: 2 },
    restores: { current: 0, previous: 1 },
    confirmations: { current: 1500, previous: 30 },
    approved: { current: 6, previous: 3 },
    rejected: { current: 1, previous: 0 },
  },
  areas: [
    { name: "Camden", active: 300, outOfDate: 150 },
    { name: "King's Lynn & West Norfolk", active: 10, outOfDate: 1 },
  ],
};

const render = async (props: Parameters<typeof OverviewView>[0]) =>
  String(await (OverviewView(props) as { toString(): unknown }).toString());

describe("Overview helpers", () => {
  it("describes the change against the window before in words", () => {
    expect(formatChange({ current: 4, previous: 1 })).toBe("Up 3");
    expect(formatChange({ current: 1, previous: 1500 })).toBe("Down 1,499");
    expect(formatChange({ current: 2, previous: 2 })).toBe("Same");
  });

  it("links an area to the explorer, on-the-map toilets only, least recently updated first", () => {
    expect(areaExplorerHref("King's Lynn & West Norfolk")).toBe(
      "/admin/loos?status=active&area=King%27s+Lynn+%26+West+Norfolk&sortBy=updated_at&sortOrder=asc",
    );
  });
});

describe("OverviewView", () => {
  const html = render({ overview, now });

  it("shows the four sections", async () => {
    const text = await html;
    for (const heading of ["To do", "Map health", "Activity", "Areas needing attention"]) {
      expect(text).toMatch(
        new RegExp(`<h2 class="admin-overview__title" id="[^"]+">${heading}</h2>`),
      );
    }
  });

  it("shows the to-do numbers with links to the queues", async () => {
    const text = await html;
    expect(text).toMatch(/Waiting for review<\/p><p class="admin-stat__value">12</);
    expect(text).toContain("3 days ago");
    expect(text).toContain('<a href="/admin/pending">Review changes</a>');
    expect(text).toMatch(/Feedback in the last 30 days<\/p><p class="admin-stat__value">3</);
    expect(text).toContain('<a href="/admin/feedback">Read feedback</a>');
  });

  it("gives every bar a text figure, and hides the bar itself", async () => {
    const text = await html;
    const meters = [...text.matchAll(/<li class="admin-meter">([\s\S]*?)<\/li>/g)].map(
      (match) => match[1],
    );
    expect(meters).toHaveLength(5);
    for (const meter of meters) {
      // Shares as @toiletmap/viz words them (formatShare), as on the site.
      expect(meter).toMatch(
        /<span class="admin-meter__figure"><strong>(?:under 1|over 99|\d+)%<\/strong>/,
      );
      // The design system's ProportionBar: a meter with the rest as an empty track.
      expect(meter).toContain('<svg class="chart-bar" focusable="false" aria-hidden="true">');
      expect(meter).toContain('<rect class="chart-bar__track" width="100%" height="100%">');
    }
    expect(text).toContain("Opening hours known");
    expect(text).toContain("<strong>50%</strong>"); // 600 of 1,200
    expect(text).toContain(
      '<rect class="chart-bar__segment chart-bar__segment--part" x="0%" width="50%" height="100%">',
    );
    expect(text).toContain("<strong>under 1%</strong>"); // RADAR: 5 of 1,200
    // RADAR's 0.4% is drawn at the bar's minimum (PROPORTION_BAR_LAYOUT.minWidth), so it shows.
    expect(text).toContain('chart-bar__segment--part" x="0%" width="1%"');
    // Baby change: none, so only the empty track.
    const babyChange = meters.find((meter) => meter.includes("Baby change")) ?? "";
    expect(babyChange).toContain("<strong>0%</strong>");
    expect(babyChange).not.toContain("chart-bar__segment");
    // The admin's Content-Security-Policy allows no inline styles.
    expect(text).not.toMatch(/\sstyle=/);
    expect(text).toMatch(/Checked in the last 12 months<\/p><p class="admin-stat__value">25%/);
    expect(text).toContain("300 of 1,200");
    expect(text).toMatch(/May be out of date<\/p><p class="admin-stat__value">450</);
  });

  it("compares each activity with the 30 days before", async () => {
    const text = await html;
    const row = (key: string) =>
      new RegExp(`<tr data-overview="activity-${key}">([\\s\\S]*?)</tr>`).exec(text)?.[1] ?? "";
    expect(row("added")).toContain("Toilets added");
    expect(row("added")).toContain(">4<");
    expect(row("added")).toContain("Up 3");
    expect(row("confirmations")).toContain(">1,500<");
    expect(row("restores")).toContain("Down 1");
    expect(row("removals")).toContain("Same");
  });

  it("links each area to the explorer, with its share as text", async () => {
    const text = await html;
    expect(text).toContain(
      '<a href="/admin/loos?status=active&amp;area=Camden&amp;sortBy=updated_at&amp;sortOrder=asc">Camden</a>',
    );
    expect(text).toContain(
      'href="/admin/loos?status=active&amp;area=King%27s+Lynn+%26+West+Norfolk&amp;sortBy=updated_at&amp;sortOrder=asc"',
    );
    expect(text).toMatch(/<span class="admin-meter__figure">50%<\/span>/);
  });

  it("says when no area needs attention", async () => {
    const text = await render({ overview: { ...overview, areas: [] }, now });
    expect(text).toContain("No area has toilets that may be out of date.");
    expect(text).not.toContain(
      '<table class="admin-table admin-overview__table"><caption class="visually-hidden">Areas',
    );
  });

  it("says when nothing is waiting", async () => {
    const text = await render({
      overview: { ...overview, todo: { waiting: 0, oldestWaitingAt: null, feedback: 0 } },
      now,
    });
    expect(text).toContain("Nothing waiting.");
    expect(text).not.toContain("Review changes");
  });

  it("needs no script", async () => {
    expect(await html).not.toContain("<script");
  });
});
