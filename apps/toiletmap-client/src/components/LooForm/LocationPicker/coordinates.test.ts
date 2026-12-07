import { describe, expect, it } from "vitest";
import {
  formatCoordinates,
  isInUk,
  isNullIsland,
  isValidLatLng,
  parseCoordinates,
} from "./coordinates";

const ok = (lat: number, lng: number) => ({ ok: true, lat, lng });

describe("parseCoordinates", () => {
  it.each([
    ["51.5034, -0.1276", ok(51.5034, -0.1276)],
    ["51.5034,-0.1276", ok(51.5034, -0.1276)],
    ["  51.5034 , -0.1276  ", ok(51.5034, -0.1276)],
    ["51.5034 -0.1276", ok(51.5034, -0.1276)],
    ["51.5034; -0.1276", ok(51.5034, -0.1276)],
    ["(51.5034, -0.1276)", ok(51.5034, -0.1276)],
    ["[51.5034, -0.1276]", ok(51.5034, -0.1276)],
    ["+51.5034, +0.1276", ok(51.5034, 0.1276)],
    ["51.5034, −0.1276", ok(51.5034, -0.1276)], // Unicode minus, as some sites copy it
    ["51.5034° N, 0.1276° W", ok(51.5034, -0.1276)],
    ["51.5034N 0.1276W", ok(51.5034, -0.1276)],
    ["0.1276° W, 51.5034° N", ok(51.5034, -0.1276)],
    ["55, -3", ok(55, -3)],
  ])("reads %j", (input, expected) => {
    expect(parseCoordinates(input)).toEqual(expected);
  });

  it.each([
    ["https://www.google.com/maps/@51.5007292,-0.1246254,17z", ok(51.5007292, -0.1246254)],
    [
      "https://www.google.com/maps/place/Big+Ben/@51.5007292,-0.1268141,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d51.5007292!4d-0.1246254",
      ok(51.5007292, -0.1246254),
    ],
    ["https://maps.google.com/?q=51.5034,-0.1276", ok(51.5034, -0.1276)],
    ["https://www.google.com/maps/search/?api=1&query=51.5034%2C-0.1276", ok(51.5034, -0.1276)],
    ["https://www.google.co.uk/maps?ll=53.4808,-2.2426&z=15", ok(53.4808, -2.2426)],
    ["www.google.com/maps/@51.5007,-0.1246,18z", ok(51.5007, -0.1246)],
  ])("reads the Google Maps link %s", (input, expected) => {
    expect(parseCoordinates(input)).toEqual(expected);
  });

  it("prefers the place (!3d!4d) over the view centre (@) in a place link", () => {
    const result = parseCoordinates(
      "https://www.google.com/maps/place/X/@51.6,-0.2,17z/data=!3d51.5!4d-0.1",
    );
    expect(result).toEqual(ok(51.5, -0.1));
  });

  it("asks for something when empty", () => {
    expect(parseCoordinates("   ")).toEqual({
      ok: false,
      error: "Enter a latitude and longitude.",
    });
  });

  it.each(["hello", "51.5", "51.5, -0.12, 3", "51.5, abc", "1,2,3,4", "51.5,,-0.1"])(
    "rejects the unreadable %j",
    (input) => {
      expect(parseCoordinates(input)).toEqual({
        ok: false,
        error: "Enter the latitude, then the longitude, separated by a comma.",
      });
    },
  );

  it("rejects a link without coordinates", () => {
    expect(parseCoordinates("https://www.google.com/maps/place/Big+Ben")).toEqual({
      ok: false,
      error: expect.stringMatching(/couldn't find coordinates in that link/),
    });
  });

  it.each([
    ["48.8566, 2.3522", ok(48.8566, 2.3522)], // Paris
    ["40.7128, -74.006", ok(40.7128, -74.006)], // New York
    ["-33.8688, 151.2093", ok(-33.8688, 151.2093)], // Sydney
    ["33.8688° S, 151.2093° E", ok(-33.8688, 151.2093)],
    ["61.1, -0.5", ok(61.1, -0.5)], // north of Shetland
    ["51.5, 2.6", ok(51.5, 2.6)], // the North Sea off Belgium
    ["90, 180", ok(90, 180)],
    ["-90, -180", ok(-90, -180)],
    ["0, 32.58", ok(0, 32.58)], // the equator
    ["51.4779, 0", ok(51.4779, 0)], // the Greenwich meridian
    ["https://www.google.com/maps/@-33.8568,151.2153,17z", ok(-33.8568, 151.2153)],
  ])("accepts %j anywhere in the world", (input, expected) => {
    expect(parseCoordinates(input)).toEqual(expected);
  });

  it.each([
    ["151.2093, -33.8688"], // Sydney, longitude first: a latitude over 90
    ["-122.4194, 37.7749"], // San Francisco, longitude first
  ])("spots longitude-first %j (it only works swapped)", (input) => {
    expect(parseCoordinates(input)).toEqual({
      ok: false,
      error: expect.stringMatching(/^Those look the wrong way round\. Enter the latitude first\.$/),
    });
    // A latitude over 90 is never usable as typed.
    expect(parseCoordinates(input, { acceptAsTyped: true })).toEqual({
      ok: false,
      error: expect.stringMatching(/wrong way round/),
    });
  });

  it.each([
    ["-0.1276, 51.5034", ok(-0.1276, 51.5034)], // London, longitude first
    ["-3.1883, 55.9533", ok(-3.1883, 55.9533)], // Edinburgh, longitude first
  ])("guesses plain %j is UK longitude-first, but lets the user insist", (input, asTyped) => {
    expect(parseCoordinates(input)).toEqual({
      ok: false,
      error: expect.stringMatching(
        /^Those look the wrong way round\. Enter the latitude first, or choose Show on map again to use them as typed\.$/,
      ),
      usableAsTyped: true,
    });
    expect(parseCoordinates(input, { acceptAsTyped: true })).toEqual(asTyped);
  });

  it.each([
    ["4.6167° S, 55.45° E", ok(-4.6167, 55.45)], // Victoria, Mahé, Seychelles
    ["4.62 S, 55.45 E", ok(-4.62, 55.45)],
    ["55.45 E, 4.6167 S", ok(-4.6167, 55.45)],
    ["https://www.google.com/maps/place/x/@-4.62,55.45,17z", ok(-4.62, 55.45)],
    ["https://www.google.com/maps/place/x/@-4.6,55.4,17z/data=!3d-4.62!4d55.45", ok(-4.62, 55.45)],
    ["https://maps.google.com/?q=-4.62,55.45", ok(-4.62, 55.45)],
  ])(
    "trusts the order of %j (letters or a map link), even where swapped is the UK",
    (input, expected) => {
      expect(parseCoordinates(input)).toEqual(expected);
    },
  );

  it("never lets acceptAsTyped past the range or 0, 0 checks", () => {
    expect(parseCoordinates("51.5, 181", { acceptAsTyped: true })).toEqual({
      ok: false,
      error: expect.stringMatching(/aren't valid/),
    });
    expect(parseCoordinates("0, 0", { acceptAsTyped: true })).toEqual({
      ok: false,
      error: expect.stringMatching(/^0, 0 isn't/),
    });
  });

  it.each([["51.5, 181"], ["91, 181"], ["-200, 10"], ["12, -180.5"]])(
    "rejects %j as out of range",
    (input) => {
      expect(parseCoordinates(input)).toEqual({
        ok: false,
        error: expect.stringMatching(/aren't valid/),
      });
    },
  );

  it.each([["0, 0"], ["0.0, -0"], ["https://maps.google.com/?q=0,0"]])(
    "rejects %j (0, 0 is an unset location, not a toilet)",
    (input) => {
      expect(parseCoordinates(input)).toEqual({
        ok: false,
        error: expect.stringMatching(/^0, 0 isn't a toilet's location/),
      });
    },
  );
});

describe("isValidLatLng", () => {
  it("accepts finite WGS84 degrees, edges included", () => {
    expect(isValidLatLng(90, 180)).toBe(true);
    expect(isValidLatLng(-90, -180)).toBe(true);
    expect(isValidLatLng(90.0001, 0)).toBe(false);
    expect(isValidLatLng(0, -180.0001)).toBe(false);
    expect(isValidLatLng(Number.NaN, 0)).toBe(false);
    expect(isValidLatLng(0, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("isNullIsland", () => {
  it("is true only for exactly 0, 0", () => {
    expect(isNullIsland(0, 0)).toBe(true);
    expect(isNullIsland(-0, 0)).toBe(true);
    expect(isNullIsland(0, 0.0001)).toBe(false);
    expect(isNullIsland(51.4779, 0)).toBe(false);
  });
});

describe("isInUk", () => {
  it("covers the corners of the box and nothing beyond", () => {
    expect(isInUk(49, -9)).toBe(true);
    expect(isInUk(61, 2.5)).toBe(true);
    expect(isInUk(60.15, -1.15)).toBe(true); // Lerwick
    expect(isInUk(49.91, -6.31)).toBe(true); // Isles of Scilly
    expect(isInUk(54.6, -5.93)).toBe(true); // Belfast
    expect(isInUk(48.99, 0)).toBe(false);
    expect(isInUk(55, -9.01)).toBe(false);
    expect(isInUk(Number.NaN, 0)).toBe(false);
  });
});

describe("formatCoordinates", () => {
  it("rounds to 6 dp without trailing zeros", () => {
    expect(formatCoordinates({ lat: 51.501234567, lng: -0.1 })).toBe("51.501235, -0.1");
    expect(formatCoordinates(null)).toBe("");
  });

  it("round-trips through parseCoordinates", () => {
    const text = formatCoordinates({ lat: 53.4808, lng: -2.2426 });
    expect(parseCoordinates(text)).toEqual(ok(53.4808, -2.2426));
  });
});
