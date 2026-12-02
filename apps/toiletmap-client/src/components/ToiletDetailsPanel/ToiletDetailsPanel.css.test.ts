// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, declarationsFor, parseCss, resolveToken } from "./css.testutil";

const rules = parseCss(
  readFileSync(join(import.meta.dirname, "ToiletDetailsPanel.module.css"), "utf8"),
);
const rule = (selector: string, at: string[] = []) => declarationsFor(rules, selector, at);

const SHORT_LANDSCAPE = "@media (max-height: 560px)";

describe("ToiletDetailsPanel.module.css", () => {
  it("lets the card scroll as a whole on a short (landscape phone) screen", () => {
    const card = rule(".panel.card", [SHORT_LANDSCAPE]);
    expect(card["overflow-y"]).toBe("auto");
    const body = rule(".panel.card .cardBody", [SHORT_LANDSCAPE]);
    expect(body.overflow).toBe("visible");
    expect(body.flex).toBe("none");
    // The footer below the map pads the safe area from 768px: the card doesn't again.
    expect(rule(".panel.card")["max-height"]).not.toContain("--safe-bottom");
    // On a tall screen the summary stays put above its own scroller.
    expect(rule(".panel.card").overflow).toBe("hidden");
    expect(rule(".cardBody")["overflow-y"]).toBe("auto");
  });

  it("pins the compact header (name, status, Details, X) in the expanded sheet, except on short screens", () => {
    const sticky = rule('.sheet[data-state="expanded"] .summary');
    expect(sticky.position).toBe("sticky");
    expect(sticky.top).toBe("0");
    expect(sticky.background).toBe("var(--color-base-white)");
    expect(rule('.sheet[data-state="expanded"] .summary', ["@media (max-height: 560px)"])).toEqual({
      position: "static",
    });
    // Nothing is pinned inside the short card; a focused result keeps room above it.
    expect(rule(".panel.card .summaryHeader", [SHORT_LANDSCAPE])).toEqual({});
    expect(rule(".panel.card .focusTarget", [SHORT_LANDSCAPE])["scroll-margin-top"]).toBe("6rem");
  });

  it("keeps focused elements clear of the pinned summary (scroll padding by its height)", () => {
    expect(rule('.sheet[data-state="expanded"] :global(.bottom-sheet__body)')).toEqual({
      "scroll-padding-top": "var(--panel-summary-height, 0px)",
    });
    // Where the summary isn't pinned (short screens), there's nothing to clear.
    expect(
      rule('.sheet[data-state="expanded"] :global(.bottom-sheet__body)', [
        "@media (max-height: 560px)",
      ]),
    ).toEqual({ "scroll-padding-top": "0" });
  });

  it("leaves the sheet's bottom padding to the sheet (no doubled padding at peek)", () => {
    expect(rule(".sheet .summary").padding).toMatch(/^0 \S.* 0 /);
    expect(rule(".sheet .details").padding).toMatch(/^var\(--panel-section-gap\) \S.* 0 /);
    expect(rule(".panel.sheet")["--bottom-sheet-padding-bottom"]).toBe("var(--space-s)");
  });

  it("keeps the sheet's content clear of the left and right safe areas", () => {
    for (const selector of [".sheet .summary", ".sheet .details", ".summaryExtras"]) {
      // top right bottom left
      expect(rule(selector).padding, selector).toMatch(
        /^\S+ calc\(var\(--space-s\) \+ var\(--safe-right, 0px\)\) \S+ calc\(var\(--space-s\) \+ var\(--safe-left, 0px\)\)$/,
      );
    }
  });

  it("uses the design system's muted text colour (at least 4.5:1 on white) for secondary text", () => {
    const muted = resolveToken("var(--color-text-muted)");
    expect(contrastRatio(muted, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    // The design system's neutral grey (#807f7f, about 4:1) isn't used for text.
    const greyText = rules.filter((r) => r.declarations.color === "var(--color-neutral-grey)");
    expect(greyText).toEqual([]);
    for (const selector of [".where", ".freshness"]) {
      expect(rule(selector).color, selector).toBe("var(--color-text-muted)");
    }
  });

  it("takes its type sizes from the design system's tokens, with no private scale", () => {
    expect(rule(".panel")["font-size"]).toBe("var(--text-compact-body)");
    const custom = Object.keys(rule(".panel")).filter((name) => name.startsWith("--panel-text"));
    expect(custom).toEqual([]);
    const allowed = new Set([
      "var(--text-1)",
      "var(--text-compact-body)",
      "var(--text-compact-small)",
    ]);
    for (const r of rules) {
      const size = r.declarations["font-size"];
      if (size) expect(allowed.has(size), `${r.selectors.join(", ")}: ${size}`).toBe(true);
    }
    expect(rule(".name")["font-size"]).toBe("var(--text-1)");
  });

  it("has no bespoke pills, icon buttons, link buttons, headings or visually hidden text", () => {
    const selectors = rules.flatMap((r) => r.selectors).join(" ");
    for (const gone of [
      ".statusChip",
      ".paymentChip",
      ".keyFeature",
      ".iconButton",
      ".linkButton",
      ".textAction",
      ".sectionHeading",
      ".visuallyHidden",
      ".hoursTable",
      ".facility",
    ]) {
      expect(selectors, gone).not.toContain(gone);
    }
  });

  it("spaces the sections evenly with the design system's spacing steps", () => {
    expect(rule(".panel")["--panel-section-gap"]).toBe("var(--space-s)");
    expect(rule(".details").gap).toBe("var(--panel-section-gap)");
  });

  it("cuts long notes to three lines until they are shown in full", () => {
    expect(rule(".notes[data-clamped]")).toMatchObject({
      "-webkit-line-clamp": "3",
      "line-clamp": "3",
      overflow: "hidden",
    });
    expect(rule(".notes")["white-space"]).toBe("pre-line");
  });

  describe("the expanded sheet's compact header", () => {
    it("caps the sheet at 70% of the map, leaving room above it for the search bar and marker", () => {
      expect(rule(".panel.sheet")["--bottom-sheet-max-height"]).toBe("min(70%, 100% - 10rem)");
    });

    it("clamps the name to three lines and keeps where and open now on one", () => {
      expect(rule(".compactHeader .name")).toMatchObject({
        "-webkit-line-clamp": "3",
        "line-clamp": "3",
        overflow: "hidden",
      });
      expect(rule(".compactHeader .meta")["flex-wrap"]).toBe("nowrap");
      expect(rule(".compactHeader .where")["text-overflow"]).toBe("ellipsis");
      expect(rule(".compactHeader .status").flex).toBe("none");
    });

    it("keeps its buttons clear of the handle by their extra hit area", () => {
      expect(rule('.sheet[data-state="expanded"] .compactHeader')["padding-top"]).toBe(
        "var(--space-3xs)",
      );
    });
  });

  it("only applies hover styles where hovering is possible", () => {
    const hovers = rules.filter((r) => r.selectors.some((s) => s.includes(":hover")));
    for (const r of hovers) expect(r.at, r.selectors.join(", ")).toEqual(["@media (hover: hover)"]);
  });
});
