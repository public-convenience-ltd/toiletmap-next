import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAP_VIEW, MAP_VIEW_STORAGE_KEY } from "../../LooMap/mapView";
import { hasValidLocation, metersPerPixel, resolveStartView, round6, toLatLng } from "./view";

describe("the picker's map centre as data", () => {
  it("rounds to six decimal places", () => {
    expect(round6(51.50012345678)).toBe(51.500123);
    expect(round6(-0.0000004)).toBe(-0);
  });

  it("wraps a centre on another copy of the world", () => {
    expect(toLatLng({ lat: 51.5, lng: 185 })).toEqual({ lat: 51.5, lng: -175 });
    expect(toLatLng({ lat: 51.5, lng: -0.12 })).toEqual({ lat: 51.5, lng: -0.12 });
  });

  it("accepts only a location inside WGS84 bounds", () => {
    expect(hasValidLocation({ lat: 51.5, lng: -0.12 })).toBe(true);
    expect(hasValidLocation({ lat: 91, lng: 0 })).toBe(false);
    expect(hasValidLocation(null)).toBe(false);
    expect(hasValidLocation(undefined)).toBe(false);
  });

  it("measures metres per pixel (Web Mercator)", () => {
    expect(metersPerPixel(0, 0)).toBeCloseTo(156_543.034, 3);
    expect(metersPerPixel(60, 1)).toBeCloseTo(156_543.034 / 4, 3);
  });
});

describe("resolveStartView", () => {
  // Node's own (non-functional) localStorage shadows happy-dom's here, so use a memory one.
  const stored = new Map<string, string>();
  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });
  afterEach(() => {
    stored.clear();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("uses the view it is given, opened close enough to place a pin", () => {
    expect(resolveStartView("edit", { lat: 52, lng: 1, zoom: 16 })).toEqual({
      lat: 52,
      lng: 1,
      zoom: 17,
    });
    expect(resolveStartView("add", { lat: 52, lng: 1, zoom: 12 })).toEqual({
      lat: 52,
      lng: 1,
      zoom: 12,
    });
  });

  it("ignores an unusable view and clamps its zoom", () => {
    expect(resolveStartView("add", { lat: Number.NaN, lng: 0, zoom: 17 })).toEqual(
      DEFAULT_MAP_VIEW,
    );
    // Clamped to 19, which (like any view at 15 or closer) opens at 17.
    expect(resolveStartView("add", { lat: 51.5, lng: -0.12, zoom: 42 }).zoom).toBe(17);
  });

  it("adding: then the page URL, then the main map's last view, then the default", () => {
    window.history.replaceState(null, "", "/loos/add?lat=53&lng=-2&zoom=14");
    expect(resolveStartView("add")).toEqual({ lat: 53, lng: -2, zoom: 14 });
    window.history.replaceState(null, "", "/loos/add");
    stored.set(MAP_VIEW_STORAGE_KEY, JSON.stringify({ lat: 54, lng: -3, zoom: 10 }));
    expect(resolveStartView("add")).toEqual({ lat: 54, lng: -3, zoom: 10 });
    stored.clear();
    expect(resolveStartView("add")).toEqual(DEFAULT_MAP_VIEW);
  });

  it("editing never reads the page URL", () => {
    window.history.replaceState(null, "", "/loos/x/edit?lat=53&lng=-2&zoom=14");
    expect(resolveStartView("edit")).toEqual(DEFAULT_MAP_VIEW);
  });
});
