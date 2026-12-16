import { describe, expect, it } from "vitest";
import {
  bearingDegrees,
  compassPoint,
  distanceMeters,
  formatDistance,
  isValidLatLng,
  NEARBY_LIST_DISTANCE,
  PANEL_DISTANCE,
  PICKER_DISTANCE,
} from "./geometry";

const ORIGIN = { lat: 51.5, lng: -0.12 };
const M_PER_DEG_LAT = 111_195;
const offset = (north: number, east: number) => ({
  lat: ORIGIN.lat + north / M_PER_DEG_LAT,
  lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
});

describe("distanceMeters", () => {
  it("is zero for identical points", () => {
    expect(distanceMeters({ lat: 51.5, lng: -0.12 }, { lat: 51.5, lng: -0.12 })).toBe(0);
  });

  it("measures roughly 111 km per degree of latitude", () => {
    const d = distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it("matches a known city distance (London to Manchester ≈ 262 km)", () => {
    const d = distanceMeters({ lat: 51.5074, lng: -0.1278 }, { lat: 53.4808, lng: -2.2426 });
    expect(d / 1000).toBeGreaterThan(255);
    expect(d / 1000).toBeLessThan(268);
  });

  it("resolves sub-metre differences", () => {
    const a = { lat: 51.5, lng: -0.12 };
    const b = { lat: 51.5 + 0.1 / 111_195, lng: -0.12 };
    expect(distanceMeters(a, b)).toBeCloseTo(0.1, 2);
  });

  it("is symmetric", () => {
    const a = { lat: 50.1, lng: -5.5 };
    const b = { lat: 58.6, lng: -3.1 };
    expect(distanceMeters(a, b)).toBeCloseTo(distanceMeters(b, a), 6);
  });

  it("matches known distances", () => {
    // One degree of latitude is about 111.2 km.
    expect(distanceMeters({ lat: 51, lng: 0 }, { lat: 52, lng: 0 })).toBeCloseTo(111_195, -2);
    // London to Edinburgh, about 534 km.
    const km =
      distanceMeters({ lat: 51.5074, lng: -0.1278 }, { lat: 55.9533, lng: -3.1883 }) / 1000;
    expect(km).toBeGreaterThan(530);
    expect(km).toBeLessThan(538);
  });
});

describe("isValidLatLng", () => {
  it("accepts in-range finite values", () => {
    expect(isValidLatLng(51.5, -0.12)).toBe(true);
    expect(isValidLatLng(-90, 180)).toBe(true);
  });

  it("rejects NaN, infinities and out-of-range values", () => {
    expect(isValidLatLng(Number.NaN, 0)).toBe(false);
    expect(isValidLatLng(0, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(0, -181)).toBe(false);
  });

  it("includes the edges and nothing beyond them", () => {
    expect(isValidLatLng(90, 180)).toBe(true);
    expect(isValidLatLng(-90, -180)).toBe(true);
    expect(isValidLatLng(90.0001, 0)).toBe(false);
    expect(isValidLatLng(0, -180.0001)).toBe(false);
  });
});

describe("bearingDegrees", () => {
  it.each([
    ["north", offset(100, 0), 0],
    ["east", offset(0, 100), 90],
    ["south", offset(-100, 0), 180],
    ["west", offset(0, -100), 270],
    ["north-east", offset(100, 100), 45],
  ])("points %s", (_label, to, expected) => {
    expect(bearingDegrees(ORIGIN, to)).toBeCloseTo(expected, 0);
  });
});

describe("compassPoint", () => {
  it.each([
    [0, "north"],
    [22.4, "north"],
    [22.6, "north-east"],
    [45, "north-east"],
    [90, "east"],
    [135, "south-east"],
    [180, "south"],
    [225, "south-west"],
    [270, "west"],
    [315, "north-west"],
    [337.6, "north"],
    [359.9, "north"],
    [-90, "west"],
    [450, "east"],
  ])("%s° is %s", (bearing, expected) => {
    expect(compassPoint(bearing)).toBe(expected);
  });
});

describe("formatDistance in the picker's style", () => {
  it.each([
    [0.4, "under 1 m"],
    [1, "1 m"],
    [8.4, "8 m"],
    [23.5, "24 m"],
    [999.4, "999 m"],
    [1000, "1 km"],
    [1240, "1.2 km"],
    [9960, "10 km"],
    [12_400, "12 km"],
  ])("%s m reads %s", (meters, expected) => {
    expect(formatDistance(meters, PICKER_DISTANCE)).toBe(expected);
  });

  it("is empty for nonsense", () => {
    expect(formatDistance(Number.NaN, PICKER_DISTANCE)).toBe("");
    expect(formatDistance(-1, PICKER_DISTANCE)).toBe("");
  });
});

describe("formatDistance in the panel's style", () => {
  it.each([
    [0, "0m"],
    [4.4, "4m"],
    [349.6, "350m"],
    [999, "999m"],
    [1_000, "1km"],
    [1_249, "1.2km"],
    [1_250, "1.3km"],
    [14_400, "14.4km"],
  ])("%d m → %s (the legacy panel's style)", (metres, text) => {
    expect(formatDistance(metres, PANEL_DISTANCE)).toBe(text);
  });

  it("is empty for nonsense", () => {
    expect(formatDistance(Number.NaN, PANEL_DISTANCE)).toBe("");
    expect(formatDistance(-1, PANEL_DISTANCE)).toBe("");
  });
});

describe("formatDistance in the nearby list's style", () => {
  it("formats distances", () => {
    expect(formatDistance(7.6, NEARBY_LIST_DISTANCE)).toBe("8 m away");
    expect(formatDistance(1234, NEARBY_LIST_DISTANCE)).toBe("1.2 km away");
    expect(formatDistance(Number.NaN, NEARBY_LIST_DISTANCE)).toBe("");
  });
});

describe("formatDistance: the three styles side by side", () => {
  // Where they differ: a space before the unit, the kilometre rounding, under a metre, and
  // negative distances. Each caller keeps its own style.
  it.each([
    // metres, picker, panel, nearby list
    [-1, "", "", "0 m away"],
    [0, "under 1 m", "0m", "0 m away"],
    [0.6, "under 1 m", "1m", "1 m away"],
    [8.4, "8 m", "8m", "8 m away"],
    [999.6, "1000 m", "1000m", "1000 m away"],
    [1000, "1 km", "1km", "1.0 km away"],
    [1150, "1.1 km", "1.2km", "1.1 km away"],
    [1250, "1.3 km", "1.3km", "1.3 km away"],
    [9960, "10 km", "10km", "10.0 km away"],
    [12_400, "12 km", "12.4km", "12.4 km away"],
  ])("%s m: %j, %j, %j", (metres, picker, panel, nearby) => {
    expect(formatDistance(metres, PICKER_DISTANCE)).toBe(picker);
    expect(formatDistance(metres, PANEL_DISTANCE)).toBe(panel);
    expect(formatDistance(metres, NEARBY_LIST_DISTANCE)).toBe(nearby);
  });
});
