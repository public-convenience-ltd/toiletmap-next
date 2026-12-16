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
});
