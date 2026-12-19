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
    { name: "Bath", ...counts({ active: 3 }), answered: null },
    { name: "Leeds", ...counts({ active: 9 }), answered: null },
    { name: "Empty", ...counts(), answered: null },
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

  it("gives each feature's share of the answered toilets, then its counts and coverage", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", {
      name: "Toilets on the map: features and verification",
    });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows).toEqual([
      "Accessible75% of toilets we have an answer for6,000 yes · 2,000 no · answers for 67% of toilets (8,000 of 12,000)",
      "Free90% of toilets we have an answer for9,000 yes · 1,000 no · answers for 83% of toilets (10,000 of 12,000)",
      "Baby changing100% of toilets we have an answer for3,000 yes · 0 no · answers for 25% of toilets (3,000 of 12,000)",
      "RADAR key17% of toilets we have an answer for1,200 yes · 6,000 no · answers for 60% of toilets (7,200 of 12,000)",
      // "<1%" on screen, "less than 1%" to screen readers.
      "Gender neutral82% of toilets we have an answer for9 yes · 2 no · answers for <1%less than 1% of toilets (11 of 12,000)",
      "Verified in the last year20% of all toilets2,400 verified · 9,600 not verified · share of all toilets",
    ]);
    // Hidden from screen readers: the bars, and "<1%" (read out as "less than 1%" instead).
    const hiddenText = [...list.querySelectorAll("span[aria-hidden='true']")]
      .map((hidden) => hidden.textContent)
      .filter(Boolean);
    expect(hiddenText).toEqual(["<1%"]);
  });

  it("says once what the figures are of, beside the key", () => {
    render(<ExplorerOverview statistics={statistics} />);
    expect(screen.getByText("Share of the toilets we have an answer for")).toBeInTheDocument();
    // The words after each figure are for screen readers only.
    const hidden = document.querySelectorAll("[data-explorer-meter='feature'] .visually-hidden");
    expect(hidden[0]).toHaveTextContent("of toilets we have an answer for");
  });

  it("bolds low coverage, and asks once for answers", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const [babyChange] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Baby changing"));
    expect([...babyChange.querySelectorAll("strong")].map((bold) => bold.textContent)).toEqual([
      "100%",
      "25%",
    ]);
    const [accessible] = screen
      .getAllByRole("listitem")
      .filter((item) => item.textContent?.startsWith("Accessible"));
    expect(accessible.querySelectorAll("strong")).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "Find the toilet" })).toHaveLength(1);
    expect(document.querySelector("[data-explorer-contribute]")).toHaveTextContent(
      "Know an answer we're missing? Find the toilet and add it on its page.",
    );
    expect(screen.getByRole("link", { name: "Find the toilet" })).toHaveAttribute("href", "#find");
  });

  it("leaves out the prompt when every feature has answers for half the toilets", () => {
    const answers = { yes: 50, no: 50, unknown: 100 };
    render(
      <ExplorerOverview
        statistics={{
          ...statistics,
          featureAnswers: {
            accessible: answers,
            noPayment: answers,
            babyChange: answers,
            radar: answers,
            allGender: answers,
          },
        }}
      />,
    );
    expect(document.querySelector("[data-explorer-contribute]")).toBeNull();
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

  const withAnswers = (
    change: Partial<NonNullable<ExplorerStatistics["featureAnswers"]>>,
  ): ExplorerStatistics => ({
    ...statistics,
    featureAnswers: {
      ...(statistics.featureAnswers as NonNullable<ExplorerStatistics["featureAnswers"]>),
      ...change,
    },
  });
  const rowFor = (label: string) =>
    screen.getAllByRole("listitem").filter((item) => item.textContent?.startsWith(label))[0];

  it("gives a share and a bar however few the answers", () => {
    render(
      <ExplorerOverview
        statistics={withAnswers({
          accessible: { yes: 1, no: 0, unknown: 11999 },
          noPayment: { yes: 9, no: 20, unknown: 11971 },
        })}
      />,
    );
    const one = rowFor("Accessible");
    expect(one.querySelector("strong")).toHaveTextContent("100%");
    expect(one.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(1);
    expect(one).toHaveTextContent(
      "1 yes · 0 no · answers for <1%less than 1% of toilets (1 of 12,000)",
    );
    const few = rowFor("Free");
    expect(few.querySelector("strong")).toHaveTextContent("31%");
    expect(few.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(2);
    expect(screen.queryByText(/few answers/i)).toBeNull();
  });

  it("writes extreme shares as figures, in words only for screen readers", () => {
    render(
      <ExplorerOverview
        statistics={withAnswers({
          accessible: { yes: 1, no: 999, unknown: 0 },
          noPayment: { yes: 999, no: 1, unknown: 0 },
          babyChange: { yes: 0, no: 40, unknown: 0 },
          radar: { yes: 40, no: 0, unknown: 0 },
        })}
      />,
    );
    const figure = (label: string) => rowFor(label).querySelector("strong [aria-hidden='true']");
    expect(rowFor("Accessible").querySelector("strong")).toHaveTextContent("<1%less than 1%");
    expect(figure("Accessible")).toHaveTextContent(/^<1%$/);
    expect(rowFor("Free").querySelector("strong")).toHaveTextContent(">99%more than 99%");
    expect(figure("Free")).toHaveTextContent(/^>99%$/);
    expect(rowFor("Baby changing").querySelector("strong")).toHaveTextContent(/^0%$/);
    expect(rowFor("RADAR key").querySelector("strong")).toHaveTextContent(/^100%$/);
    expect(screen.queryByText(/under 1%|over 99%/)).toBeNull();
  });

  it("gives a quiet dash, not a share or a bar, when there are no answers", () => {
    render(
      <ExplorerOverview statistics={withAnswers({ radar: { yes: 0, no: 0, unknown: 12000 } })} />,
    );
    const radar = rowFor("RADAR key");
    expect(radar).toHaveTextContent("RADAR key–No answersAnswers for 0% of toilets (0 of 12,000)");
    // No bold figure: the only bold is the low coverage under it.
    expect([...radar.querySelectorAll("strong")].map((bold) => bold.textContent)).toEqual(["0%"]);
    expect(radar.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(0);
    expect(within(radar).getByText("No answers")).toHaveClass("visually-hidden");
  });

  it("ends the list with Verified, a share of all toilets on an empty track", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const rows = within(
      screen.getByRole("list", { name: "Toilets on the map: features and verification" }),
    ).getAllByRole("listitem");
    const verified = rows[rows.length - 1];
    expect(verified).toHaveAttribute("data-explorer-meter", "all");
    // Navy only: the unverified rest is the track, not the grey of No.
    const segments = verified.querySelectorAll<HTMLElement>("[aria-hidden='true'] > span");
    expect(segments).toHaveLength(1);
    expect(Number.parseFloat(segments[0].style.width)).toBe(20);
  });

  it("explains the figures and Verified, without saying edits count", () => {
    render(<ExplorerOverview statistics={statistics} />);
    expect(screen.getByText("How to read these figures").tagName).toBe("SUMMARY");
    const note = document.querySelector("[data-explorer-overview-note]");
    expect(note).toHaveTextContent(
      "Feature shares count only toilets where someone has told us the answer. Verified means someone confirmed a toilet's details in the last year.",
    );
    expect(note?.textContent).not.toMatch(/edit|change|update/i);
  });

  it("falls back to shares of all toilets for a response without answers", () => {
    render(<ExplorerOverview statistics={{ ...statistics, featureAnswers: null }} />);
    const list = screen.getByRole("list", {
      name: "Toilets on the map: features and verification",
    });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(rows.slice(0, 5)).toEqual([
      "Accessible50% of all toilets6,000 toilets",
      "Free75% of all toilets9,000 toilets",
      "Baby changing25% of all toilets3,000 toilets",
      "RADAR key10% of all toilets1,200 toilets",
      "Gender neutral<1%less than 1% of all toilets5 toilets",
    ]);
    // One segment per feature bar, and no key to yes and no.
    const first = within(list).getAllByRole("listitem")[0];
    expect(first.querySelectorAll("[aria-hidden='true'] > span")).toHaveLength(1);
    expect(screen.queryByText("Yes")).toBeNull();
    expect(screen.getByText("Share of all toilets")).toBeInTheDocument();
    expect(document.querySelector("[data-explorer-contribute]")).toBeNull();
    expect(document.querySelector("[data-explorer-overview-note]")).toHaveTextContent(
      /^Verified means someone confirmed a toilet's details in the last year\.$/,
    );
  });

  it("draws each feature with its shared icon", () => {
    render(<ExplorerOverview statistics={statistics} />);
    const list = screen.getByRole("list", {
      name: "Toilets on the map: features and verification",
    });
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
