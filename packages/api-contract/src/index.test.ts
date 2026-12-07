import { describe, expect, it } from "vitest";
import {
  AdminAreaSchema,
  CoordinatesSchema,
  DatasetManifestFileSchema,
  DatasetManifestSchema,
  DayOpeningHoursSchema,
  type LooResponse,
  LooResponseSchema,
  NearbyLooResponseSchema,
  OpeningTimesSchema,
} from "./index";
import { LOO_TEXT_MAX_LENGTH, REMOVAL_CATEGORIES, REPORT_DETAILS_MAX_LENGTH } from "./limits";

const loo: LooResponse = {
  id: "0123456789abcdef01234567",
  name: "Victoria Park",
  area: [{ name: "Tower Hamlets", type: "London Borough" }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-02-01T00:00:00.000Z",
  verifiedAt: null,
  reports: [],
  contributorsCount: 2,
  geohash: "gcpvn",
  accessible: true,
  active: true,
  allGender: null,
  attended: false,
  automatic: null,
  babyChange: true,
  children: null,
  men: true,
  women: true,
  urinalOnly: false,
  notes: null,
  noPayment: true,
  paymentDetails: null,
  removalReason: null,
  removalCategory: null,
  duplicateOf: null,
  radar: false,
  openingTimes: [["09:00", "17:00"], ["22:00", "06:00"], ["00:00", "00:00"], [], [], [], []],
  location: { lat: 51.5, lng: -0.1 },
};

describe("LooResponseSchema", () => {
  it("parses a toilet as the API returns it", () => {
    expect(LooResponseSchema.parse(loo)).toEqual(loo);
    expect(NearbyLooResponseSchema.parse({ ...loo, distance: 12.5 })).toEqual({
      ...loo,
      distance: 12.5,
    });
  });

  it("drops fields it does not know, at every level, instead of refusing them", () => {
    const fromNewerServer = {
      ...loo,
      somethingNew: true,
      area: [{ name: "Tower Hamlets", type: "London Borough", code: "E09000030" }],
      location: { lat: 51.5, lng: -0.1, accuracy: 3 },
    };
    expect(LooResponseSchema.parse(fromNewerServer)).toEqual(loo);
  });

  it("refuses a known field with the wrong type", () => {
    expect(LooResponseSchema.safeParse({ ...loo, active: "yes" }).success).toBe(false);
    expect(LooResponseSchema.safeParse({ ...loo, location: { lat: "51" } }).success).toBe(false);
    const { name: _name, ...withoutName } = loo;
    expect(LooResponseSchema.safeParse(withoutName).success).toBe(false);
  });

  it("reads a missing contributorsCount as 0", () => {
    const { contributorsCount: _count, ...older } = loo;
    expect(LooResponseSchema.parse(older).contributorsCount).toBe(0);
  });

  it("keeps a removal category it does not know", () => {
    expect(LooResponseSchema.parse({ ...loo, removalCategory: "new_reason" }).removalCategory).toBe(
      "new_reason",
    );
  });
});

describe("opening times", () => {
  it("is null or seven days of [open, close] or []", () => {
    expect(OpeningTimesSchema.parse(null)).toBeNull();
    expect(DayOpeningHoursSchema.parse([])).toEqual([]);
    expect(DayOpeningHoursSchema.parse(["00:00", "24:00"])).toEqual(["00:00", "24:00"]);
    expect(DayOpeningHoursSchema.safeParse(["9:00", "17:00"]).success).toBe(false);
    expect(DayOpeningHoursSchema.safeParse(["09:00"]).success).toBe(false);
    expect(OpeningTimesSchema.safeParse([[], [], []]).success).toBe(false);
  });
});

describe("parts", () => {
  it("parses areas and coordinates", () => {
    expect(AdminAreaSchema.parse({ name: null, type: null })).toEqual({ name: null, type: null });
    expect(CoordinatesSchema.safeParse({ lat: Number.POSITIVE_INFINITY, lng: 0 }).success).toBe(
      false,
    );
  });
});

describe("DatasetManifestSchema", () => {
  const file = {
    name: "toilets.csv",
    format: "csv",
    key: "latest/toilets.csv",
    archiveKey: "archive/2026-11-18/toilets.csv",
    contentType: "text/csv; charset=utf-8",
    size: 10,
    sha256: "ab".repeat(32),
  };
  const manifest = {
    schemaVersion: 1,
    generatedAt: "2026-11-18T00:17:00.000Z",
    date: "2026-11-18",
    rowCount: 3,
    licence: "CC-BY-4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
    attribution: "Contains data from the Toilet Map",
    source: "https://www.toiletmap.org.uk/dataset",
    files: [file],
    archives: ["2026-11-18"],
  };

  it("parses a manifest, and a file of a format it has not seen", () => {
    expect(DatasetManifestSchema.parse(manifest)).toEqual(manifest);
    const parquet = { ...file, name: "toilets.parquet", format: "parquet" };
    expect(DatasetManifestFileSchema.parse(parquet)).toEqual(parquet);
  });

  it("refuses another schema version", () => {
    expect(DatasetManifestSchema.safeParse({ ...manifest, schemaVersion: 2 }).success).toBe(false);
  });
});

describe("limits", () => {
  it("are plain values", () => {
    expect(REMOVAL_CATEGORIES).toContain("other");
    // Report details are stored as removalReason.
    expect(REPORT_DETAILS_MAX_LENGTH).toBeLessThanOrEqual(LOO_TEXT_MAX_LENGTH);
  });
});
