import { describe, expect, it } from "vitest";
import { MAX_DIRECT_MOVE_METRES } from "../../src/common/constants";
import {
  createMutationSchema,
  idsQuerySchema,
  looIdParamSchema,
  looIdSchema,
  proximitySchema,
  updateMutationSchema,
} from "../../src/routes/loos/schemas";
import {
  checkNonAdminFields,
  checkNonAdminLocation,
  isLargeMove,
  isNullIsland,
} from "../../src/routes/loos/write-guards";

describe("isNullIsland", () => {
  it("is true only for exactly 0,0", () => {
    expect(isNullIsland({ lat: 0, lng: 0 })).toBe(true);
    expect(isNullIsland({ lat: -0, lng: 0 })).toBe(true);
    expect(isNullIsland({ lat: 0, lng: 0.0001 })).toBe(false);
    expect(isNullIsland({ lat: 0.0001, lng: 0 })).toBe(false);
    expect(isNullIsland({ lat: 51.4779, lng: 0 })).toBe(false); // Greenwich meridian
    expect(isNullIsland({ lat: 0, lng: 32.58 })).toBe(false); // the equator, Uganda
  });
});

describe("checkNonAdminFields", () => {
  it("allows ordinary edits", () => {
    expect(checkNonAdminFields({ name: "Park", notes: null, location: { lat: 51, lng: 0 } })).toBe(
      null,
    );
  });

  it.each([
    ["active", { active: false }],
    ["active even when true", { active: true }],
    ["removalReason", { removalReason: "Gone" }],
    ["removalReason null", { removalReason: null }],
  ])("refuses %s with admin_only_fields", (_label, mutation) => {
    const refusal = checkNonAdminFields(mutation);
    expect(refusal?.error).toBe("admin_only_fields");
    const field = Object.keys(mutation)[0] ?? "";
    expect(refusal?.issues[field]).toEqual({ _errors: [`${field} can only be set by an admin`] });
  });

  it("refuses clearing the location with location_required", () => {
    expect(checkNonAdminFields({ location: null })?.error).toBe("location_required");
  });
});

describe("checkNonAdminLocation (the map is worldwide)", () => {
  it.each([
    ["no location", undefined],
    ["Manchester", { lat: 53.48, lng: -2.24 }],
    ["Paris", { lat: 48.8566, lng: 2.3522 }],
    ["Sydney", { lat: -33.8688, lng: 151.2093 }],
    ["Anchorage", { lat: 61.2181, lng: -149.9003 }],
    ["the antimeridian", { lat: -16.5, lng: 180 }],
    ["the South Pole", { lat: -90, lng: 0 }],
  ])("allows %s", (_place, location) => {
    expect(checkNonAdminLocation(location)).toBe(null);
  });

  it("refuses exactly 0,0 with location_invalid, keyed to the location field", () => {
    const refusal = checkNonAdminLocation({ lat: 0, lng: 0 });
    expect(refusal?.error).toBe("location_invalid");
    expect(refusal?.issues.location).toEqual({ _errors: ["location cannot be 0,0"] });
  });
});

describe("isLargeMove", () => {
  const from = { lat: 51.5, lng: -0.12 };
  // One degree of latitude is about 111 km, so 0.0001° is about 11 m.
  const north = (metres: number) => ({ lat: from.lat + metres / 111_195, lng: from.lng });

  it(`is false up to ${MAX_DIRECT_MOVE_METRES} m and true beyond`, () => {
    expect(isLargeMove(from, north(10))).toBe(false);
    expect(isLargeMove(from, north(MAX_DIRECT_MOVE_METRES - 1))).toBe(false);
    expect(isLargeMove(from, north(MAX_DIRECT_MOVE_METRES + 1))).toBe(true);
    expect(isLargeMove(from, north(5000))).toBe(true);
  });

  it("does not count placing an unlocated toilet, or no change, as a move", () => {
    expect(isLargeMove(null, north(5000))).toBe(false);
    expect(isLargeMove(from, undefined)).toBe(false);
  });
});

describe("the shared loo id schema", () => {
  const id = "0123456789abcdef01234567";

  it("accepts 24 hex characters and lowercases them", () => {
    expect(looIdSchema.parse(id)).toBe(id);
    expect(looIdSchema.parse(` ${id.toUpperCase()} `)).toBe(id);
  });

  it.each([
    ["23 characters", id.slice(1)],
    ["25 characters", `${id}0`],
    ["a non-hex character", `${id.slice(0, 23)}g`],
    ["a LIKE wildcard", `${id.slice(0, 23)}%`],
  ])("refuses %s", (_label, value) => {
    expect(looIdSchema.safeParse(value).success).toBe(false);
  });

  it("is used for path ids, ?ids=, exclude, body ids, areaId and duplicateOf", () => {
    const bad = "zzzzzzzzzzzzzzzzzzzzzzzz";
    expect(looIdParamSchema.safeParse({ id: bad }).success).toBe(false);
    expect(idsQuerySchema.safeParse({ ids: `${id},${bad}` }).success).toBe(false);
    expect(idsQuerySchema.parse({ ids: id.toUpperCase() }).ids).toEqual([id]);
    expect(proximitySchema.safeParse({ lat: "51", lng: "0", exclude: bad }).success).toBe(false);
    expect(createMutationSchema.safeParse({ id: bad }).success).toBe(false);
    expect(updateMutationSchema.safeParse({ areaId: bad }).success).toBe(false);
  });
});

describe("mutation coordinates", () => {
  it("must be finite and within the WGS84 ranges", () => {
    expect(updateMutationSchema.safeParse({ location: { lat: 51, lng: 0 } }).success).toBe(true);
    for (const location of [
      { lat: 91, lng: 0 },
      { lat: 51, lng: -181 },
      { lat: Number.POSITIVE_INFINITY, lng: 0 },
      { lat: 51, lng: Number.NaN },
    ]) {
      expect(updateMutationSchema.safeParse({ location }).success).toBe(false);
    }
  });

  it("refuses removalCategory and duplicateOf from every caller (report and restore set them)", () => {
    expect(updateMutationSchema.safeParse({ removalCategory: "other" }).success).toBe(false);
    expect(createMutationSchema.safeParse({ duplicateOf: "0".repeat(24) }).success).toBe(false);
  });
});
