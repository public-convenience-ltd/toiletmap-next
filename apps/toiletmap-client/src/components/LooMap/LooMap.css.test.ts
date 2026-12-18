// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, readCss } from "../../../../toiletmap-design-system/src/css.testutil";

const mapRules = readCss(join(import.meta.dirname, "LooMap.css"));
const headerRules = readCss(
  join(import.meta.dirname, "../../../../toiletmap-design-system/src/components/Header/Header.css"),
);

describe("LooMap.css", () => {
  it("hides 'Add a toilet here' exactly where the header shows its own 'Add a toilet'", () => {
    // The header's full navigation (with its "Add a toilet" button) shows under one media query.
    const fullHeader = headerRules.find(
      (rule) =>
        rule.selectors.includes(".header__larger-devices") && rule.declarations.display === "flex",
    );
    expect(fullHeader?.at).toHaveLength(1);
    const at = fullHeader?.at ?? [];
    expect(declarationsFor(mapRules, ".add-toilet-here", at)).toEqual({ display: "none" });
    // Nowhere else: below it (the header's menu collapsed) the map keeps its button.
    expect(declarationsFor(mapRules, ".add-toilet-here")).toEqual({});
  });

  it("puts the search bar top left from 768px, at --map-search-width, and leaves phones alone", () => {
    const desktop = ["@media (min-width: 768px)"];
    expect(declarationsFor(mapRules, ".map-chrome-top", desktop)).toMatchObject({
      "--map-search-width": "400px",
      "justify-content": "space-between",
    });
    expect(declarationsFor(mapRules, ".map-chrome-top > search", desktop)).toEqual({
      "flex-basis": "var(--map-search-width)",
    });
    // The developer tools button stays in the bar's flex row (it can't overlap the bar).
    expect(declarationsFor(mapRules, ".map-chrome-utilities", desktop)).toEqual({});
    // Phones: the bar takes the row, up to 520px.
    expect(declarationsFor(mapRules, ".map-chrome-top")).toMatchObject({
      "justify-content": "center",
    });
    expect(declarationsFor(mapRules, ".map-chrome-top > search")).toMatchObject({
      flex: "0 1 520px",
    });
  });
});
