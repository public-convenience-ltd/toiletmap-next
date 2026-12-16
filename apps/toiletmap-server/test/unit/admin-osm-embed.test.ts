/** The OpenStreetMap embed the admin shows a toilet's spot in: its bounds and URL. */
import { describe, expect, it } from "vitest";
import { boundsAround, osmEmbedUrl } from "../../src/admin/utils/osm-embed";

const params = (url: string) => new URL(url).searchParams;

describe("boundsAround", () => {
  it("shows one point as the toilet page always has: 0.002 degrees each way", () => {
    expect(boundsAround([{ lat: 51.5, lng: -0.1 }])).toEqual({
      west: -0.102,
      south: 51.498,
      east: -0.098,
      north: 51.502,
    });
  });

  it("covers two far-apart points with room around both", () => {
    const now = { lat: 51.5, lng: -0.1 };
    const proposed = { lat: 51.51, lng: -0.08 };
    const bounds = boundsAround([now, proposed]);
    for (const { lat, lng } of [now, proposed]) {
      expect(lat).toBeGreaterThan(bounds.south);
      expect(lat).toBeLessThan(bounds.north);
      expect(lng).toBeGreaterThan(bounds.west);
      expect(lng).toBeLessThan(bounds.east);
    }
    // A fifth of the span is left on each side.
    expect(bounds).toEqual({ west: -0.104, south: 51.498, east: -0.076, north: 51.512 });
  });

  it("never shows less than the toilet page, for points close together", () => {
    const bounds = boundsAround([
      { lat: 51.5, lng: -0.1 },
      { lat: 51.5001, lng: -0.1001 },
    ]);
    expect(bounds.north - bounds.south).toBeCloseTo(0.004, 6);
    expect(bounds.east - bounds.west).toBeCloseTo(0.004, 6);
  });

  it("keeps the minimum on one axis and grows the other", () => {
    const bounds = boundsAround([
      { lat: 51.5, lng: -0.1 },
      { lat: 51.52, lng: -0.1 },
    ]);
    expect(bounds.east - bounds.west).toBeCloseTo(0.004, 6);
    expect(bounds.north - bounds.south).toBeCloseTo(0.028, 6);
  });
});

describe("osmEmbedUrl", () => {
  it("puts the bounds in OpenStreetMap's west,south,east,north order and the marker as lat,lng", () => {
    const url = osmEmbedUrl(
      { west: -0.102, south: 51.498, east: -0.098, north: 51.502 },
      { lat: 51.5, lng: -0.1 },
    );
    expect(url.startsWith("https://www.openstreetmap.org/export/embed.html?")).toBe(true);
    expect(params(url).get("bbox")).toBe("-0.102,51.498,-0.098,51.502");
    expect(params(url).get("marker")).toBe("51.5,-0.1");
    expect(params(url).get("layer")).toBe("mapnik");
    expect(url).toContain("bbox=-0.102%2C51.498%2C-0.098%2C51.502");
  });
});
