import { render, screen, within } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import type { ExplorerCounts, ExplorerStatistics } from "../../api/explorer";
import { FEATURE_ICONS } from "../../api/looFeatures";
import ExplorerOverview from "./ExplorerOverview";

const counts = (change: Partial<ExplorerCounts> = {}): ExplorerCounts => ({
  active: 0,
  removed: 0,
  accessible: 0,
  noPayment: 0,
  babyChange: 0,
  radar: 0,
  allGender: 0,
  verifiedRecently: 0,
  ...change,
});

const statistics: ExplorerStatistics = {
  generatedAt: "2026-12-01T00:00:00.000Z",
  verifiedWindowDays: 365,
  totals: counts({
    active: 12000,
    removed: 3456,
    accessible: 6000,
    noPayment: 9000,
    babyChange: 3000,
    radar: 1200,
    allGender: 5,
    verifiedRecently: 2400,
  }),
  featureAnswers: {
    accessible: { yes: 6000, no: 2000, unknown: 4000 },
    noPayment: { yes: 9000, no: 1000, unknown: 2000 },
    babyChange: { yes: 3000, no: 0, unknown: 9000 },
    radar: { yes: 1200, no: 6000, unknown: 4800 },
    allGender: { yes: 5, no: 0, unknown: 11995 },
  },
  areas: [
    { name: "Bath", ...counts({ active: 3 }) },
    { name: "Leeds", ...counts({ active: 9 }) },
    { name: "Empty", ...counts() },
  ],
  unassigned: counts(),
};

describe("ExplorerOverview", () => {
  it("leads with the toilets on the map", () => {
    render(<ExplorerOverview statistics={statistics} />);
    expect(screen.getByText("12,000")).toBeInTheDocument();
    expect(screen.getByText("toilets on the map")).toBeInTheDocument();
    expect(screen.getByText(/of 3 areas/)).toHaveTextContent("In 2 of 3 areas");
    expect(screen.getByText(/removed from the map/)).toHaveTextContent(
      "3,456 removed from the map",
    );
  });

  it("gives each feature's shares and counts as text, with the bar hidden from screen readers", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", { name: "Toilets on the map with each feature" });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Accessible75% where known50% of all toilets. 6,000 yes, 2,000 no, 4,000 not known",
      "Free90% where known75% of all toilets. 9,000 yes, 1,000 no, 2,000 not known",
      "Baby changing100% where known25% of all toilets. 3,000 yes, 0 no, 9,000 not known",
      "RADAR key17% where known10% of all toilets. 1,200 yes, 6,000 no, 4,800 not known",
      "Gender neutral100% where known<1% of all toilets. 5 yes, 0 no, 11,995 not known",
      "Verified in the last year20% of all toilets2,400 verified, 9,600 not verified",
    ]);
    for (const track of list.querySelectorAll("[aria-hidden='true']")) {
      expect(track.textContent).toBe("");
    }
  });

  it("draws yes, no and not known as segments of all toilets", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const [accessible] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Accessible"));
    const widths = [...accessible.querySelectorAll<HTMLElement>("[aria-hidden='true'] > span")].map(
      (segment) => segment.style.width,
    );
    // Yes and no; the rest of the track is not known.
    expect(widths.map((width) => Math.round(Number.parseFloat(width)))).toEqual([50, 17]);
  });

  it("says when no answer is known, without dividing by zero", () => {
    render(
      <ExplorerOverview
        statistics={{
          ...statistics,
          featureAnswers: {
            ...(statistics.featureAnswers as NonNullable<ExplorerStatistics["featureAnswers"]>),
            radar: { yes: 0, no: 0, unknown: 12000 },
          },
        }}
      />,
    );
    const [radar] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("RADAR key"));
    expect(radar).toHaveTextContent(
      "RADAR keyNone known0% of all toilets. 0 yes, 0 no, 12,000 not known",
    );
  });

  it("explains Verified and the figures, without saying edits count", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const note = document.querySelector("[data-explorer-overview-note]");
    expect(note).toHaveTextContent(
      "Each feature's figure is a share of the toilets where we know the answer. Verified means someone confirmed a toilet's details in the last year.",
    );
    expect(note?.textContent).not.toMatch(/edit|change|update/i);
  });

  it("falls back to shares of all toilets for a response without answers", () => {
    render(<ExplorerOverview statistics={{ ...statistics, featureAnswers: null }} />);
    const list = screen.getByRole("list", { name: "Toilets on the map with each feature" });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Accessible50% of all toilets6,000 toilets",
      "Free75% of all toilets9,000 toilets",
      "Baby changing25% of all toilets3,000 toilets",
      "RADAR key10% of all toilets1,200 toilets",
      "Gender neutral<1% of all toilets5 toilets",
      "Verified in the last year20% of all toilets2,400 verified, 9,600 not verified",
    ]);
    // One segment per feature bar, as before.
    const first = within(list).getAllByRole("listitem")[0];
    expect(first.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(1);
    expect(document.querySelector("[data-explorer-overview-note]")).toHaveTextContent(
      /^Verified means someone confirmed a toilet's details in the last year\.$/,
    );
  });

  it("draws each feature with its shared icon", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", { name: "Toilets on the map with each feature" });
    const icons = within(list)
      .getAllByRole("listitem")
      .map((item) => item.querySelector("use")?.getAttribute("href")?.split("#")[1]);
    expect(icons).toEqual([
      FEATURE_ICONS.accessible,
      FEATURE_ICONS.noPayment,
      FEATURE_ICONS.babyChange,
      FEATURE_ICONS.radar,
      FEATURE_ICONS.allGender,
      "check",
    ]);
  });
});
