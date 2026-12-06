// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, declarationsFor, parseCss, resolveToken } from "./css.testutil";

const rules = parseCss(
  readFileSync(join(import.meta.dirname, "ToiletDetailsPanel.module.css"), "utf8"),
);
const rule = (selector: string, at: string[] = []) => declarationsFor(rules, selector, at);

const mapRules = parseCss(readFileSync(join(import.meta.dirname, "../LooMap/LooMap.css"), "utf8"));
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
  });

  it("keeps its content clear of the home indicator and the side safe areas", () => {
    const panel = rule(".panel");
    expect(panel["padding-block"]).toBe(
      "calc(var(--toilet-gutter) / 2) calc(var(--space-s) + var(--safe-bottom, 0px))",
    );
    expect(panel["padding-inline"]).toBe("var(--safe-left, 0px) var(--safe-right, 0px)");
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

  it("draws unavailable and unknown answers in pink, at least 3:1 on white", () => {
    const pink = rules.find((r) => r.selectors.includes('.featureValue[data-value="no"]'));
    expect(pink?.selectors).toContain('.featureValue[data-value="unknown"]');
    const colour = resolveToken(pink?.declarations.color ?? "");
    expect(contrastRatio(colour, "#ffffff")).toBeGreaterThanOrEqual(3);
  });

  it("follows the original type scale", () => {
    expect(rule(".name")["font-size"]).toBe("var(--text-3)");
    expect(rule(".sectionHeading")["font-size"]).toBe("var(--text-1)");
    expect(rule(".panel")["font-size"]).toBe("1rem");
    expect(rule(".hoursWarning")["font-size"]).toBe("var(--text--2)");
  });

  it("keeps the line breaks in notes", () => {
    expect(rule(".notes")["white-space"]).toBe("pre-line");
  });

  it("lets a long removal reason wrap in its badge", () => {
    expect(rule(".removalBadge")["white-space"]).toBe("normal");
  });
});

describe("LooMap.css with the panel open", () => {
  it("lifts the bottom-right buttons above the panel", () => {
    expect(mapRule(".map-chrome-bottom-right").bottom).toBe(
      "max(var(--map-safe-bottom) + var(--space-l, 32px), var(--toilet-panel-cover, 0px) + var(--space-s, 12px))",
    );
  });

  it("hides them on a short screen, where there is no room above the panel", () => {
    expect(
      mapRule(".loo-map-container:has(.toilet-panel) .map-chrome-bottom-right", [
        "@media (max-height: 500px)",
      ]),
    ).toEqual({ display: "none" });
  });

  it("lifts Leaflet's attribution above the panel", () => {
    expect(mapRule(".loo-map-container .leaflet-bottom").bottom).toBe(
      "var(--toilet-panel-cover, 0px)",
    );
  });
});
