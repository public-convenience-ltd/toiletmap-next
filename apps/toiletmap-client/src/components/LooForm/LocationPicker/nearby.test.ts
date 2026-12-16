import { describe, expect, it } from "vitest";
import { proximityUrl, readNearbyLoos } from "../../../api/nearby";
import {
  DUPLICATE_RADIUS_METERS,
  findNearbyMatch,
  matchName,
  type PlacedNearbyLoo,
  pickerNearbyQuery,
  placedNearbyLoos,
  questionText,
} from "./nearby";

/** What the picker reads from a lookup's body. */
const pickerRows = (body: unknown) => placedNearbyLoos(readNearbyLoos(body));

const SPOT = { lat: 51.5, lng: -0.12 };
const M_PER_DEG_LAT = 111_195;
const loo = (id: string, north: number, active = true): PlacedNearbyLoo => ({
  id,
  name: id,
  location: { lat: SPOT.lat + north / M_PER_DEG_LAT, lng: SPOT.lng },
  active,
});

describe("the picker's lookup URL", () => {
  it("asks for removed toilets too, within 150 m, excluding the toilet being edited", () => {
    const url = new URL(
      proximityUrl({ lat: 51.5000001234, lng: -0.12 }, pickerNearbyQuery("abc")),
      "http://localhost",
    );
    expect(url.pathname).toBe("/api/loos/proximity");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lat: "51.5",
      lng: "-0.12",
      radius: "150",
      includeInactive: "true",
      exclude: "abc",
    });
  });

  it("is same-origin and omits exclude when adding", () => {
    const url = proximityUrl(SPOT, pickerNearbyQuery());
    expect(url.startsWith("/api/loos/proximity?")).toBe(true);
    expect(url).not.toContain("exclude");
  });
});

describe("the rows the picker reads", () => {
  it("keeps usable rows and defaults active to true", () => {
    expect(
      pickerRows({
        data: [
          {
            id: "a",
            name: " Station ",
            location: { lat: 51.5, lng: -0.12 },
            active: true,
            distance: 3,
          },
          { id: "b", name: "", location: { lat: 51.5, lng: -0.12 } },
          { id: "c", name: "Gone", location: { lat: 51.5, lng: -0.12 }, active: false },
          { id: "d", location: null },
          { id: 5, location: { lat: 51.5, lng: -0.12 } },
          { id: "e", location: { lat: 200, lng: 0 } },
          null,
        ],
      }),
    ).toEqual([
      { id: "a", name: "Station", location: { lat: 51.5, lng: -0.12 }, active: true },
      { id: "b", name: null, location: { lat: 51.5, lng: -0.12 }, active: true },
      { id: "c", name: "Gone", location: { lat: 51.5, lng: -0.12 }, active: false },
    ]);
  });

  it.each([null, undefined, "nope", {}, { data: "x" }])("treats %j as no toilets", (body) => {
    expect(pickerRows(body)).toEqual([]);
  });
});

describe("findNearbyMatch", () => {
  it(`matches an active toilet within ${DUPLICATE_RADIUS_METERS} m`, () => {
    const match = findNearbyMatch(SPOT, [loo("a", 8)]);
    expect(match?.kind).toBe("active");
    expect(match?.loo.id).toBe("a");
    expect(match?.distance).toBeCloseTo(8, 0);
  });

  it("uses an inclusive 30 m threshold", () => {
    expect(findNearbyMatch(SPOT, [loo("a", 29.9)])).not.toBeNull();
    expect(findNearbyMatch(SPOT, [loo("a", 30.1)])).toBeNull();
  });

  it("picks the nearest active toilet", () => {
    expect(findNearbyMatch(SPOT, [loo("far", 25), loo("near", 10), loo("mid", 15)])?.loo.id).toBe(
      "near",
    );
  });

  it("prefers any active match over a nearer removed one", () => {
    const match = findNearbyMatch(SPOT, [loo("gone", 2, false), loo("live", 28)]);
    expect(match).toMatchObject({ kind: "active", loo: { id: "live" } });
  });

  it("falls back to the nearest removed toilet", () => {
    const match = findNearbyMatch(SPOT, [
      loo("gone-far", 20, false),
      loo("gone", 5, false),
      loo("live-far", 60),
    ]);
    expect(match).toMatchObject({ kind: "removed", loo: { id: "gone" } });
  });

  it("never matches the excluded toilet", () => {
    expect(findNearbyMatch(SPOT, [loo("self", 0)], "self")).toBeNull();
    expect(findNearbyMatch(SPOT, [loo("self", 0), loo("other", 12)], "self")?.loo.id).toBe("other");
  });

  it("honours a custom radius", () => {
    expect(findNearbyMatch(SPOT, [loo("a", 40)], null, 50)?.loo.id).toBe("a");
  });
});

describe("findNearbyMatch when moving an existing toilet", () => {
  const at = (north: number) => ({ lat: SPOT.lat + north / M_PER_DEG_LAT, lng: SPOT.lng });

  it("ignores a neighbour the pin hasn't been moved towards", () => {
    // The toilet is at SPOT with a neighbour 10 m north; nudging the pin 3 m south asks nothing.
    expect(
      findNearbyMatch(at(-3), [loo("next door", 10)], null, undefined, { original: SPOT }),
    ).toBeNull();
    // Unmoved, too.
    expect(
      findNearbyMatch(SPOT, [loo("next door", 10)], null, undefined, { original: SPOT }),
    ).toBeNull();
  });

  it("asks about a toilet the pin has been moved onto", () => {
    const match = findNearbyMatch(at(9), [loo("next door", 10)], null, undefined, {
      original: SPOT,
    });
    expect(match).toMatchObject({ kind: "active", loo: { id: "next door" } });
  });

  it("can leave removed toilets out", () => {
    const gone = [loo("gone", 10, false)];
    expect(findNearbyMatch(at(9), gone, null, undefined, { includeRemoved: false })).toBeNull();
    expect(findNearbyMatch(at(9), gone)).toMatchObject({ kind: "removed" });
  });
});

describe("the duplicate question's words", () => {
  it("names an active toilet (or says it has no name), and the removed one", () => {
    const named = { kind: "active" as const, loo: loo("Station toilets", 12), distance: 12 };
    const unnamed = { ...named, loo: { ...named.loo, name: null } };
    const removed = { kind: "removed" as const, loo: loo("gone", 8, false), distance: 8 };
    expect(matchName(named)).toBe("Station toilets");
    expect(matchName(unnamed)).toBe("an unnamed toilet");
    expect(matchName(removed)).toBe("the removed toilet nearby");
    expect(questionText(named)).toBe(
      "There's already a toilet 12 m away: Station toilets. Is it the same one?",
    );
    expect(questionText(removed)).toBe(
      "A removed toilet was recorded 8 m away. Is this the same toilet, back again?",
    );
  });
});
