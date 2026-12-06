import { describe, expect, it } from "vitest";
import { clusterRadiusForZoom, MAP_MAX_ZOOM, STACKED_PIN_RADIUS } from "./clustering";
import { LOO_ICON_SIZE } from "./looIcon";

describe("clusterRadiusForZoom", () => {
  it("follows the legacy map's radius from zoom 11 to 17, except 40px at 16", () => {
    const expected: Record<number, number> = {
      11: 100,
      12: 100,
      13: 100,
      14: 60,
      15: 60,
      16: 40,
      17: 20,
    };
    for (const [zoom, radius] of Object.entries(expected)) {
      expect(clusterRadiusForZoom(Number(zoom)), `zoom ${zoom}`).toBe(radius);
    }
  });

  it("keeps 100px below zoom 8, where legacy used 200px, so the country view shows where toilets are", () => {
    for (let zoom = 0; zoom <= 13; zoom++) expect(clusterRadiusForZoom(zoom)).toBe(100);
  });

  it("only folds pins that would sit on top of each other at the closest zoom", () => {
    expect(MAP_MAX_ZOOM).toBe(18);
    expect(clusterRadiusForZoom(MAP_MAX_ZOOM)).toBe(STACKED_PIN_RADIUS);
    expect(clusterRadiusForZoom(MAP_MAX_ZOOM + 1)).toBe(STACKED_PIN_RADIUS);
    // Under half a pin's width: pins further apart may overlap in part, but each shows enough
    // of itself to be tapped.
    expect(STACKED_PIN_RADIUS).toBeGreaterThan(0);
    expect(STACKED_PIN_RADIUS).toBeLessThan(LOO_ICON_SIZE.default[0] / 2);
  });

  it("only folds overlapping pins one zoom out", () => {
    expect(clusterRadiusForZoom(MAP_MAX_ZOOM - 1)).toBeLessThan(LOO_ICON_SIZE.default[0]);
  });

  it("never grows as the map zooms in", () => {
    for (let zoom = 0; zoom < 20; zoom++) {
      expect(clusterRadiusForZoom(zoom + 1)).toBeLessThanOrEqual(clusterRadiusForZoom(zoom));
    }
  });
});
