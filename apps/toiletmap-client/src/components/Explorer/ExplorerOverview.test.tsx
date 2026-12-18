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

  it("gives each feature's share as text, with the bar hidden from screen readers", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", { name: "Toilets on the map with each feature" });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Accessible50% (6,000)",
      "Free75% (9,000)",
      "Baby changing25% (3,000)",
      "RADAR key10% (1,200)",
      "Gender neutral<1% (5)",
      "Checked in the last year20% (2,400)",
    ]);
    for (const track of list.querySelectorAll("[aria-hidden='true']")) {
      expect(track.textContent).toBe("");
    }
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
