// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  declarationsFor,
  readCss,
  resolveToken,
} from "../../../../toiletmap-design-system/src/css.testutil";

const rules = readCss(join(import.meta.dirname, "ToiletDetailsPanel.module.css"));
const rule = (selector: string, at: string[] = []) => declarationsFor(rules, selector, at);

const mapRules = readCss(join(import.meta.dirname, "../LooMap/LooMap.css"));
const mapRule = (selector: string, at: string[] = []) => declarationsFor(mapRules, selector, at);

describe("ToiletDetailsPanel.module.css (the original site's panel)", () => {
  it("is one white strip along the bottom of the map, its top corners rounded", () => {
    const panel = rule(".panel");
    expect(panel.position).toBe("absolute");
    expect([panel.left, panel.right, panel.bottom]).toEqual(["0", "0", "0"]);
    expect(panel.top).toBeUndefined();
    expect(panel.width).toBeUndefined();
    expect(panel["border-radius"]).toBe("17px 17px 0 0");
    expect(panel.background).toBe("var(--color-base-white)");
    // No shadow: the original had none.
    expect(panel["box-shadow"]).toBeUndefined();
  });

  it("keeps its content clear of the home indicator and the side safe areas", () => {
    const panel = rule(".panel");
    expect(panel["padding-block"]).toBe(
      "calc(var(--toilet-gutter) / 2) calc(var(--space-s) + var(--safe-bottom, 0px))",
    );
    expect(panel["padding-inline"]).toBe("var(--safe-left, 0px) var(--safe-right, 0px)");
    // Where the footer is below the map, the panel ends on it, as the original did.
    expect(rule(".panel", ["@media (min-width: 768px) and (min-height: 500.02px)"])).toEqual({
      "padding-block-end": "0",
    });
  });

  it("underlines its anchor buttons (Directions, Edit), as the original did", () => {
    expect(rule(".panel a:global(.button)")["text-decoration"]).toBe("underline");
  });

  it("drops a removed toilet's empty column places where the columns stack", () => {
    expect(rule(".placeholder", ["@media (max-width: 767.98px)"])).toEqual({ display: "none" });
  });

  it("lays the details out in 250px columns, scrolling inside at most 350px", () => {
    const container = rule(".container");
    expect(container.display).toBe("grid");
    expect(container["grid-template-columns"]).toBe(
      "repeat(auto-fit, minmax(min(250px, 100%), 1fr))",
    );
    // Less on a short map (LooMap's panel layer is a size container).
    expect(container["max-height"]).toBe("min(350px, max(6rem, 100cqh - 12rem))");
    expect(container["overflow-y"]).toBe("auto");
    expect(mapRule(".toilet-panel-layer")["container-type"]).toBe("size");
  });

  it("only scrolls smoothly for people who haven't asked for less motion", () => {
    expect(rule(".container")["scroll-behavior"]).toBeUndefined();
    expect(rule(".container", ["@media (prefers-reduced-motion: no-preference)"])).toEqual({
      "scroll-behavior": "smooth",
    });
  });

  it("makes the collapsed panel's buttons up to 250px wide, wrapping", () => {
    expect(rule(".actions")["flex-wrap"]).toBe("wrap");
    expect(rule(".actions :global(.button)").width).toBe("min(100%, 250px)");
    // Close wraps above the name on a narrow screen.
    expect(rule(".collapsedTitle")["flex-wrap"]).toBe("wrap-reverse");
    expect(rule(".closeButton")["margin-inline-start"]).toBe("auto");
  });

  it("puts the collapsed panel on one row on a short screen", () => {
    const short = ["@media (max-height: 500px)"];
    expect(rule(".collapsed", short).display).toBe("grid");
    expect(rule(".collapsedTitle", short).display).toBe("contents");
    expect(rule(".collapsed .actions", short)["grid-row"]).toBe("1");
    expect(rule(".collapsed .closeButton", short)["grid-row"]).toBe("1");
    expect(rule(".collapsed .name", short)["font-size"]).toBe("var(--text-1)");
    expect(rule(".collapsed .name", short)["white-space"]).toBe("nowrap");
  });

  it("puts the expanded panel's Close top right", () => {
    expect(rule(".collapseButton")["align-self"]).toBe("flex-end");
  });

  it("highlights today's hours in frost ice", () => {
    expect(rule(".today")["background-color"]).toBe("var(--color-frost-ice)");
  });

  it("shows Back to top on phones only", () => {
    expect(rule(".backToTop").display).toBe("inline-flex");
    expect(rule(".backToTop", ["@media (min-width: 768px)"])).toEqual({ display: "none" });
  });

  it("draws unavailable answers in pink, at least 3:1 on white", () => {
    const pink = rules.find((r) => r.selectors.includes('.featureValue[data-value="no"]'));
    // Unknown answers have no row, so no style.
    expect(rules.some((r) => r.selectors.some((s) => s.includes('"unknown"')))).toBe(false);
    const colour = resolveToken(pink?.declarations.color ?? "");
    expect(contrastRatio(colour, "#ffffff")).toBeGreaterThanOrEqual(3);
  });

  it("follows the original type scale", () => {
    expect(rule(".name")["font-size"]).toBe("var(--text-3)");
    expect(rule(".sectionHeading")["font-size"]).toBe("var(--text-1)");
    expect(rule(".panel")["font-size"]).toBe("1rem");
    expect(rule(".hoursWarning")["font-size"]).toBe("var(--text--2)");
  });

  it("steps a long name down a size and spaces stacked sections", () => {
    expect(rule(".name[data-long]")["font-size"]).toBe("var(--text-2)");
    expect(rule(".column > :not(:first-child).sectionHeading")["margin-block-start"]).toBe(
      "var(--space-m)",
    );
  });

  it("keeps the line breaks in notes", () => {
    expect(rule(".notes")["white-space"]).toBe("pre-line");
  });

  it("lets a long removal reason wrap in its badge", () => {
    expect(rule(".removalBadge")["white-space"]).toBe("normal");
  });

  it("gives an error from Yes the column's width, as the notices have", () => {
    expect(rule(".verifyStatus")["align-self"]).toBe("stretch");
    expect(rule(".notices")["align-self"]).toBe("stretch");
  });

  it("keeps Yes as wide with no icon as with its spinner or tick", () => {
    const ds = join(import.meta.dirname, "../../../../toiletmap-design-system/src/components");
    const button = declarationsFor(readCss(join(ds, "Button/Button.css")), ".button");
    const icon = declarationsFor(readCss(join(ds, "Icon/Icon.css")), ".small");
    // The sums below hold only while Button.css and Icon.css say this.
    expect(button.padding).toBe("0 var(--space-s)");
    expect(button.gap).toBe("var(--space-2xs)");
    expect(icon.width).toBe("1cap");
    expect(rule(".verifyButtons .yesWithoutIcon")["padding-inline"]).toBe(
      "calc(var(--space-s) + (var(--space-2xs) + 1cap) / 2)",
    );
  });
});

describe("LooMap.css with the panel open", () => {
  it("lifts the bottom-right buttons above the panel", () => {
    expect(mapRule(".map-chrome-bottom-right").bottom).toBe(
      "max(var(--map-safe-bottom) + var(--space-l, 32px), var(--toilet-panel-cover, 0px) + var(--space-s, 12px))",
    );
  });

  it("hides the buttons on a short screen, where there is no room above the panel", () => {
    const short = ["@media (max-height: 500px)"];
    for (const control of [".map-zoom-controls", ".add-toilet-here"]) {
      expect(mapRule(`.loo-map-container:has(.toilet-panel) ${control}`, short)).toEqual({
        display: "none",
      });
    }
  });

  it("hides the buttons on a phone while the panel is expanded", () => {
    const narrow = ["@media (max-width: 767.98px)"];
    for (const control of [".map-zoom-controls", ".add-toilet-here"]) {
      expect(
        mapRule(`.loo-map-container:has(.toilet-panel[data-state="expanded"]) ${control}`, narrow),
      ).toEqual({ display: "none" });
    }
  });

  it("hides the buttons, still laid out, where LooMap finds no room for them", () => {
    for (const control of [".map-zoom-controls", ".add-toilet-here"]) {
      expect(mapRule(`.loo-map-container[data-controls-crowded] ${control}`)).toEqual({
        visibility: "hidden",
      });
    }
  });

  it("never hides the column's notices, which hold the map's live regions", () => {
    // Whatever the screen: the panel's copy of the freshness notice is aria-hidden.
    const hides = mapRules.filter(
      (r) =>
        r.selectors.some((s) =>
          /map-chrome-bottom-right$|map-notices|map-freshness-notice/.test(s),
        ) &&
        (r.declarations.display === "none" || r.declarations.visibility === "hidden"),
    );
    expect(hides).toEqual([]);
  });

  it("lifts the search bar above the panel while it is in use", () => {
    const lifted = "calc(var(--z-sheet, 1500) + 1)";
    expect(mapRule(".map-chrome-top:focus-within")["z-index"]).toBe(lifted);
    expect(
      mapRule('.map-chrome-top:has(ul[aria-label="Location suggestions"], [aria-expanded="true"])')[
        "z-index"
      ],
    ).toBe(lifted);
  });

  it("centres the toasts under the search bar when no card is open beside them", () => {
    // Without --map-toast-left (no card), the left edge mirrors the right-hand buttons' column.
    expect(mapRule(".map-toasts .map-toast-region").left).toContain(
      "var(--map-toast-left, max(var(--map-toast-right, 0px), var(--safe-left, 0px)))",
    );
  });

  it("lifts Leaflet's attribution above the panel", () => {
    expect(mapRule(".loo-map-container .leaflet-bottom").bottom).toBe(
      "var(--toilet-panel-cover, 0px)",
    );
  });
});
