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
    allGender: { yes: 9, no: 2, unknown: 11989 },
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

  it("gives each feature's share of the answered toilets, then how many those are", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", { name: "Toilets on the map with each feature" });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Accessible75% of toilets we have an answer for6,000 yes · 2,000 noWe have an answer for 67% of toilets (8,000 of 12,000).",
      "Free90% of toilets we have an answer for9,000 yes · 1,000 noWe have an answer for 83% of toilets (10,000 of 12,000).",
      "Baby changing100% of toilets we have an answer for3,000 yes · 0 noWe have an answer for 25% of toilets (3,000 of 12,000). Know one? Find the toilet and add the answer on its page.",
      "RADAR key17% of toilets we have an answer for1,200 yes · 6,000 noWe have an answer for 60% of toilets (7,200 of 12,000).",
      "Gender neutral9 of 11 answers say yesWe have an answer for under 1% of toilets (11 of 12,000). Know one? Find the toilet and add the answer on its page.",
    ]);
    for (const track of list.querySelectorAll("[aria-hidden='true']")) {
      expect(track.textContent).toBe("");
    }
  });

  it("weights low coverage with a bold share and a link to find the toilet", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const low = [...document.querySelectorAll("[data-explorer-coverage='low']")];
    expect(low).toHaveLength(2);
    expect(low[0].querySelector("strong")).toHaveTextContent("25%");
    expect(
      within(low[0] as HTMLElement).getByRole("link", { name: "Find the toilet" }),
    ).toHaveAttribute("href", "#find");
    const [accessible] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Accessible"));
    expect(accessible.querySelector("[data-explorer-coverage]")).toBeNull();
    expect(within(accessible).queryByRole("link")).toBeNull();
  });

  it("draws yes and no as two parts of the answered toilets, yes as wide as the figure", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const [accessible] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Accessible"));
    const segments = [...accessible.querySelectorAll<HTMLElement>("[aria-hidden='true'] > span")];
    expect(segments).toHaveLength(2);
    expect(Number.parseFloat(segments[0].style.width)).toBe(75);
    // No fills the rest of the bar.
    expect(segments[1].style.width).toBe("");
  });

  it("gives counts, not a share or a bar, under 30 answers", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const [allGender] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Gender neutral"));
    expect(allGender.querySelector("span[aria-hidden='true']")).toBeNull();
    expect(allGender.textContent).not.toMatch(/%.*of toilets we have/);
  });

  it("says when there are no answers, without dividing by zero", () => {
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
      "RADAR keyNo answers yet.We have an answer for 0% of toilets (0 of 12,000). Know one? Find the toilet and add the answer on its page.",
    );
  });

  it("shows Verified on its own, as a share of all toilets on an empty track", () => {
    render(<ExplorerOverview statistics={statistics} />);
    expect(screen.getByRole("heading", { level: 3, name: "How up to date" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "How up to date" });
    const [verified] = within(list).getAllByRole("listitem");
    expect(verified).toHaveTextContent(
      "Verified in the last year20% of all toilets2,400 verified · 9,600 not verified",
    );
    // Navy only: the unverified rest is the track, not the grey of No.
    const segments = verified.querySelectorAll<HTMLElement>("[aria-hidden='true'] > span");
    expect(segments).toHaveLength(1);
    expect(Number.parseFloat(segments[0].style.width)).toBe(20);
  });

  it("explains the figures and Verified, without saying edits count", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const note = document.querySelector("[data-explorer-overview-note]");
    expect(note).toHaveTextContent(
      "Each feature's figure is a share of the toilets where someone has told us the answer, not of all toilets. The line under each bar says how many that is. Verified means someone confirmed a toilet's details in the last year.",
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
      "Gender neutralunder 1% of all toilets5 toilets",
    ]);
    // One segment per feature bar, and no key to yes and no.
    const first = within(list).getAllByRole("listitem")[0];
    expect(first.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(1);
    expect(screen.queryByText("Yes")).toBeNull();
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
    ]);
  });
});
