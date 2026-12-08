/**
 * `mapAuditRecordToReport` reads `record_version` snapshots of `toilets` rows. The
 * `contributors` column allows null, so a snapshot may hold null there: that reads as no
 * contributors, not as a failure that would take down the toilet's whole history.
 */
import { describe, expect, it } from "vitest";
import { mapAuditRecordToReport } from "../../src/services/loo/mappers";

const snapshot = {
  id: "0123456789abcdef01234567",
  name: "Victoria Park",
  active: true,
  contributors: ["jane"],
  created_at: "2026-01-01T10:00:00+00:00",
  updated_at: "2026-01-01T10:00:00+00:00",
  verified_at: null,
};

describe("mapAuditRecordToReport", () => {
  it("credits the last contributor", () => {
    const report = mapAuditRecordToReport({ id: 1n, record: snapshot, old_record: null });
    expect(report.contributor).toBe("jane");
  });

  it("reads null contributors as none, in the record and the old record", () => {
    const renamed = { ...snapshot, name: "Victoria Park East", contributors: null };
    const report = mapAuditRecordToReport({
      id: 2n,
      record: renamed,
      old_record: { ...snapshot, contributors: null },
    });
    expect(report.contributor).toBe("Anonymous");
    expect(report.diff).toEqual({
      name: { previous: "Victoria Park", current: "Victoria Park East" },
    });
  });
});
