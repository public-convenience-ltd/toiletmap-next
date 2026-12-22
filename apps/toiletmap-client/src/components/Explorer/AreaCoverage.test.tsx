import { render, screen, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { ExplorerArea, ExplorerCounts } from "../../api/explorer";
import AreaCoverage, { AREAS_SHOWN } from "./AreaCoverage";

const counts = (active: number, change: Partial<ExplorerCounts> = {}): ExplorerCounts => ({
  active,
  removed: 1,
  accessible: Math.floor(active / 2),
  noPayment: active,
  babyChange: 0,
  radar: 0,
  allGender: 0,
  verifiedRecently: 0,
  ...change,
});

// Area 1 has 1 toilet, area 30 has 30, plus an empty one. From an older response: no answers.
const areas: ExplorerArea[] = [
  ...Array.from({ length: 30 }, (_, n) => ({
    name: `Area ${String(n + 1).padStart(2, "0")}`,
    ...counts(n + 1),
    answered: null,
  })),
  { name: "Empty Isle", ...counts(0, { removed: 0 }), answered: null },
];

const setup = (initialShowAll = false, list = areas) => {
  const user = userEvent.setup();
  render(
    <AreaCoverage
      areas={list}
      unassigned={counts(3)}
      verifiedWindowDays={365}
      initialShowAll={initialShowAll}
      showAllHref="/explorer?areas=all#areas"
    />,
  );
  return user;
};

const areaNames = () =>
  within(screen.getByRole("table"))
    .getAllByRole("rowheader")
    .map((cell) => cell.textContent);

describe("AreaCoverage", () => {
  it("shows the areas with most toilets first, then the rest on request", async () => {
    const user = setup();
    expect(areaNames()).toHaveLength(AREAS_SHOWN);
    expect(areaNames()[0]).toBe("Area 30");
    expect(screen.getByText(`Showing ${AREAS_SHOWN} of 31 areas.`)).toBeInTheDocument();
    const showAll = screen.getByRole("link", { name: "Show all 31 areas" });
    expect(showAll).toHaveAttribute("href", "/explorer?areas=all#areas");
    await user.click(showAll);
    expect(areaNames()).toHaveLength(31);
    expect(screen.queryByRole("link", { name: /Show all/ })).not.toBeInTheDocument();
  });

  it("starts with every area for ?areas=all", () => {
    setup(true);
    expect(areaNames()).toHaveLength(31);
  });

  it("without per-area answers, gives counts and shares of each area's toilets", () => {
    setup();
    const row = screen.getByRole("rowheader", { name: "Area 20" }).closest("tr");
    // Toilets, Accessible, Free, Baby changing, Verified, Removed.
    expect(
      within(row as HTMLElement)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["20", "50%", "100%", "0%", "0%", "1"]);
  });

  it("without per-area answers, says Verified and that its shares are of all the area's toilets", () => {
    setup();
    expect(screen.getByRole("columnheader", { name: /Verified/ })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Checked/ })).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "% of all toilets" })).toHaveAttribute(
      "colspan",
      "3",
    );
    expect(document.querySelector("[data-explorer-area-note]")).toHaveTextContent(
      /^Percentages include toilets for which we have no data\. Verified means someone confirmed the details in the last 12 months\. 3 toilets are outside every area we know\.$/,
    );
  });

  it("names what the shares are of in a row above the column headers", () => {
    setup(true, [
      { name: "Big", ...counts(10), answered: { accessible: 4, noPayment: 10, babyChange: 0 } },
    ]);
    const [groups, columns] = within(screen.getByRole("table")).getAllByRole("row");
    const features = within(groups).getByRole("columnheader", {
      name: "% yes, of toilets with data",
    });
    expect(features).toHaveAttribute("scope", "colgroup");
    expect(features).toHaveAttribute("colspan", "3");
    const verified = within(groups).getByRole("columnheader", { name: "% of all" });
    expect(verified).toHaveAttribute("scope", "colgroup");
    // Over Accessible, Free and Baby changing, then Verified: three column groups after Area and Toilets.
    expect(
      [...document.querySelectorAll("colgroup")].map((group) => group.getAttribute("span")),
    ).toEqual(["2", "3", "1", "1"]);
    // The sortable headers are still the columns' own, each a button.
    expect(
      within(columns)
        .getAllByRole("columnheader")
        .map((header) => within(header).getByRole("button").textContent),
    ).toEqual([
      "Area↕",
      "Toilets↓",
      "Accessible↕",
      "Free↕",
      "Baby changing↕",
      "Verified↕",
      "Removed↕",
    ]);
  });

  describe("with per-area answers", () => {
    // Big: 100 toilets, 80 answered on accessible (60 yes). Small: 11 answered (9 yes).
    // None: no answers. Tied: the same share as Big. One: a single answer, yes. Few: 29
    // answers, none yes. Rare and Most: shares under 1% and over 99%.
    const answered = (accessible: number) => ({ accessible, noPayment: 0, babyChange: 0 });
    const withAnswers: ExplorerArea[] = [
      { name: "Big", ...counts(100, { accessible: 60 }), answered: answered(80) },
      { name: "Small", ...counts(351, { accessible: 9 }), answered: answered(11) },
      { name: "None", ...counts(50, { accessible: 0 }), answered: answered(0) },
      { name: "Tied", ...counts(40, { accessible: 30 }), answered: answered(40) },
      { name: "Low", ...counts(60, { accessible: 3 }), answered: answered(30) },
      { name: "One", ...counts(5, { accessible: 1 }), answered: answered(1) },
      { name: "Few", ...counts(29, { accessible: 0 }), answered: answered(29) },
      { name: "Rare", ...counts(1000, { accessible: 1 }), answered: answered(1000) },
      { name: "Most", ...counts(1000, { accessible: 999 }), answered: answered(1000) },
    ];
    // Equal shares on different numbers of answers: 50% of 2, 50% of 40, 50% of 10.
    const tied: ExplorerArea[] = [
      { name: "Pair", ...counts(5, { accessible: 1 }), answered: answered(2) },
      { name: "Forty", ...counts(60, { accessible: 20 }), answered: answered(40) },
      { name: "Ten", ...counts(10, { accessible: 5 }), answered: answered(10) },
      { name: "Also ten", ...counts(12, { accessible: 5 }), answered: answered(10) },
      { name: "Higher", ...counts(4, { accessible: 3 }), answered: answered(4) },
      { name: "Nothing", ...counts(9, { accessible: 0 }), answered: answered(0) },
    ];
    const accessibleCell = (name: string) =>
      within(screen.getByRole("rowheader", { name }).closest("tr") as HTMLElement).getAllByRole(
        "cell",
      )[1].textContent;

    it("gives each feature as a share of the answered toilets, however few", () => {
      setup(true, withAnswers);
      expect(accessibleCell("Big")).toBe("75%");
      expect(accessibleCell("Small")).toBe("82%");
      expect(accessibleCell("Low")).toBe("10%");
      expect(accessibleCell("One")).toBe("100%");
      expect(accessibleCell("Few")).toBe("0%");
      // "<1%" and ">99%" on screen, in words for screen readers.
      expect(accessibleCell("Rare")).toBe("<1%less than 1%");
      expect(accessibleCell("Most")).toBe(">99%more than 99%");
    });

    it("gives a quiet dash, labelled for screen readers, when there are no answers", () => {
      setup(true, withAnswers);
      expect(accessibleCell("None")).toBe("–No data");
      const cell = within(
        screen.getByRole("rowheader", { name: "None" }).closest("tr") as HTMLElement,
      ).getAllByRole("cell")[1];
      expect(within(cell).getByText("–")).toHaveAttribute("aria-hidden", "true");
      expect(within(cell).getByText("No data")).toHaveClass("visually-hidden");
    });

    it("sorts by the share shown, only no answers last either way", async () => {
      const user = setup(true, withAnswers);
      const header = screen.getByRole("columnheader", { name: /Accessible/ });
      await user.click(within(header).getByRole("button"));
      expect(header).toHaveAttribute("aria-sort", "descending");
      expect(areaNames()).toEqual([
        "One",
        "Most",
        "Small",
        "Big",
        "Tied",
        "Low",
        "Rare",
        "Few",
        "None",
      ]);
      await user.click(within(header).getByRole("button"));
      expect(areaNames()).toEqual([
        "Few",
        "Rare",
        "Low",
        "Big",
        "Tied",
        "Small",
        "Most",
        "One",
        "None",
      ]);
    });

    it("breaks a tie on share by more answers first, then by name, either way", async () => {
      const user = setup(true, tied);
      const header = screen.getByRole("columnheader", { name: /Accessible/ });
      await user.click(within(header).getByRole("button"));
      expect(header).toHaveAttribute("aria-sort", "descending");
      expect(areaNames()).toEqual(["Higher", "Forty", "Also ten", "Ten", "Pair", "Nothing"]);
      await user.click(within(header).getByRole("button"));
      expect(header).toHaveAttribute("aria-sort", "ascending");
      expect(areaNames()).toEqual(["Forty", "Also ten", "Ten", "Pair", "Higher", "Nothing"]);
    });

    it("says what the dash means, leaving what the shares are of to the header", () => {
      setup(true, withAnswers);
      expect(document.querySelector("[data-explorer-area-note]")).toHaveTextContent(
        /^"–" means no data yet\. Verified means someone confirmed the details in the last 12 months\. 3 toilets/,
      );
      expect(screen.queryByText(/count instead/)).toBeNull();
      expect(screen.queryByText(/lower than the Overview/)).toBeNull();
    });
  });

  it("sorts by any column, with aria-sort on the header", async () => {
    const user = setup(true);
    const areaHeader = screen.getByRole("columnheader", { name: /Area/ });
    const toiletsHeader = screen.getByRole("columnheader", { name: /Toilets/ });
    expect(toiletsHeader).toHaveAttribute("aria-sort", "descending");
    await user.click(within(areaHeader).getByRole("button"));
    expect(areaHeader).toHaveAttribute("aria-sort", "ascending");
    expect(toiletsHeader).not.toHaveAttribute("aria-sort");
    expect(areaNames()[0]).toBe("Area 01");
    await user.click(within(areaHeader).getByRole("button"));
    expect(areaNames()[0]).toBe("Empty Isle");
    await user.click(within(toiletsHeader).getByRole("button"));
    expect(areaNames()[0]).toBe("Area 30");
    await user.click(within(toiletsHeader).getByRole("button"));
    expect(areaNames()[0]).toBe("Empty Isle");
  });

  it("finds an area by name", async () => {
    const user = setup();
    await user.type(screen.getByRole("searchbox", { name: "Find an area" }), "isle");
    expect(areaNames()).toEqual(["Empty Isle"]);
    expect(screen.getByText("1 area matches.")).toBeInTheDocument();
  });

  it("links each area with toilets to the list, filtered to it", () => {
    setup(true);
    expect(screen.getByRole("link", { name: "Area 05" })).toHaveAttribute(
      "href",
      "/explorer?area=Area+05#toilets",
    );
    // Nothing to list for an area without toilets.
    expect(screen.queryByRole("link", { name: "Empty Isle" })).not.toBeInTheDocument();
    const empty = screen.getByRole("rowheader", { name: "Empty Isle" }).closest("tr");
    // No share of nothing.
    expect(within(empty as HTMLElement).getAllByRole("cell")[1]).toHaveTextContent("–");
  });

  it("links an area whose toilets were all removed to its removed toilets", () => {
    render(
      <AreaCoverage
        areas={[{ name: "Ghost Town", ...counts(0, { removed: 2 }), answered: null }]}
        unassigned={counts(0, { removed: 0 })}
        verifiedWindowDays={365}
        initialShowAll={false}
        showAllHref="/explorer?areas=all#areas"
      />,
    );
    const link = screen.getByRole("link", { name: "Ghost Town" });
    expect(link).toHaveAttribute("href", "/explorer?area=Ghost+Town&status=removed#toilets");
    expect(link).toHaveAttribute("rel", "nofollow");
  });

  it("counts toilets outside every area", () => {
    setup();
    expect(screen.getByText(/3 toilets are outside every area we know/)).toBeInTheDocument();
  });

  it("lets keyboard users scroll the table", () => {
    setup();
    expect(screen.getByRole("region", { name: /Coverage by area/ })).toHaveAttribute(
      "tabindex",
      "0",
    );
  });
});
