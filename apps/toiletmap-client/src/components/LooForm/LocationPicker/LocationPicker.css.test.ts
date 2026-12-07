// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, parseCss } from "../../ToiletDetailsPanel/css.testutil";

const rules = parseCss(
  readFileSync(join(import.meta.dirname, "LocationPicker.module.css"), "utf8"),
);
const rule = (selector: string, at: string[] = []) => declarationsFor(rules, selector, at);
const COARSE = "@media (pointer: coarse)";

describe("LocationPicker.module.css on the map", () => {
  it("keeps Change location above the OpenStreetMap attribution", () => {
    expect(rule(".mapActions").bottom).toBe("calc(var(--space-xs) + 20px)");
  });

  it("gives Leaflet's +/- a 44px target on touch screens, like Change location", () => {
    const zoom = rule(".map :global(.leaflet-control-zoom a)", [COARSE]);
    expect(zoom.width).toBe("44px");
    expect(zoom.height).toBe("44px");
    expect(rule(".movePin")["min-height"]).toBe("44px");
  });

  it("has no Locked pill, intro banner, distance chip or strip box any more", () => {
    expect(rule(".badge")).toEqual({});
    expect(rule(".intro")).toEqual({});
    expect(rule(".chip")).toEqual({});
    expect(rule(".chipWarning")).toEqual({});
    expect(rule(".strip")).toEqual({});
    expect(rule('.mapKey[data-raised="true"]')).toEqual({});
  });

  it("puts the key to the grey dots bottom-left, above the attribution", () => {
    expect(rule(".mapKey")).toMatchObject({
      position: "absolute",
      left: "var(--space-xs)",
      bottom: "calc(var(--space-xs) + 20px)",
    });
  });

  it("keeps the link buttons (Reset to original location) underlined on touch screens", () => {
    expect(rule(".linkButton", [COARSE])).toMatchObject({
      display: "inline-block",
      "min-height": "44px",
      "text-decoration": "underline",
    });
    // Hover drops the underline only where there is a real hover: on a phone :hover sticks
    // under the last tap, which is where Reset appears after "Show on map".
    expect(rule(".linkButton:hover")).toEqual({});
    expect(rule(".linkButton:hover", ["@media (hover: hover)"])).toEqual({
      "text-decoration": "none",
    });
  });
});

describe("LocationPicker.module.css: the line under the map", () => {
  it("is plain navy text with no box", () => {
    expect(rule(".line")).toMatchObject({ margin: "0" });
    expect(rule(".lineText")).toMatchObject({ color: "var(--color-primary-navy)", margin: "0" });
    expect(rule(".lineText").border).toBeUndefined();
    expect(rule(".lineText").background).toBeUndefined();
  });

  it("is dimmed while the map moves", () => {
    expect(rule('.line[data-busy="true"]').opacity).toBe("0.55");
  });
});

describe("LocationPicker.module.css search results", () => {
  const formRules = parseCss(
    readFileSync(join(import.meta.dirname, "../LooForm.module.css"), "utf8"),
  );

  it("sits under the form's sticky Save bar, so a long list can't cover Cancel on a phone", () => {
    const actionBar = Number(declarationsFor(formRules, ".actionBar")["z-index"]);
    const dropdown = Number(rule(".suggestions")["z-index"]);
    expect(dropdown).toBeGreaterThan(0);
    expect(dropdown).toBeLessThan(actionBar);
  });

  it("scrolls Use this location into view clear of the sticky Save bar", () => {
    expect(rule(".actions")["scroll-margin-bottom"]).toBe("var(--form-action-bar-height, 0px)");
    expect(declarationsFor(formRules, ".page")["--form-action-bar-height"]).toContain("44px");
  });

  it("puts Use my location in the search box's row, the field's height", () => {
    expect(rule(".searchRow").display).toBe("flex");
    expect(rule(".locate")).toMatchObject({ width: "2.875rem", height: "2.875rem" });
  });

  it("scrolls a long list inside the dropdown, keeping it a few results tall", () => {
    const list = rule(".suggestionList");
    expect(list["max-height"]).toBe("min(16rem, 40vh)");
    expect(list["overflow-y"]).toBe("auto");
  });
});

describe("LocationPicker.module.css: the buttons under the map on a phone", () => {
  it("tighten so Use this location and Cancel move share one row", () => {
    const PHONE = "@media (max-width: 30rem)";
    expect(rule(".actions", [PHONE]).gap).toBe("var(--space-2xs)");
    expect(rule(".actions :global(.button)", [PHONE])["padding-inline"]).toBe("var(--space-2xs)");
  });
});
