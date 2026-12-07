import { describe, expect, it } from "vitest";
import {
  asPayload,
  categoryLabel,
  changedDays,
  changedSinceSubmission,
  changeKind,
  createValues,
  editChanges,
  FIELD_LABELS,
  formatValue,
  parseRemovePayload,
  parseRestorePayload,
  unchangedLabel,
} from "../../src/admin/pages/pending/format";
import { formatDateTime, relativeTime } from "../../src/admin/utils/time";
import type { LooResponse } from "../../src/services/loo/types";

const nineToFive = Array.from({ length: 7 }, () => ["09:00", "17:00"]);

/** A toilet as the queue reads it: only the fields the diff and labels use matter. */
const loo = (fields: Partial<LooResponse> = {}): LooResponse =>
  ({
    id: "a".repeat(24),
    name: "Park loo",
    active: true,
    accessible: null,
    radar: false,
    notes: "Old notes",
    openingTimes: nineToFive,
    location: { lat: 51.5, lng: -0.1 },
    area: [{ name: "Camden", type: "district" }],
    removalCategory: null,
    removalReason: null,
    duplicateOf: null,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...fields,
  }) as LooResponse;

describe("pending format: values", () => {
  it("shows tri-state fields as Yes, No or Not known", () => {
    expect(formatValue("accessible", true)).toEqual({ kind: "text", text: "Yes" });
    expect(formatValue("accessible", false)).toEqual({ kind: "text", text: "No" });
    expect(formatValue("accessible", null)).toEqual({ kind: "text", text: "Not known" });
  });

  it("shows a location as coordinates", () => {
    expect(formatValue("location", { lat: 51.507351, lng: -0.127758 })).toEqual({
      kind: "text",
      text: "51.50735, -0.12776",
    });
    expect(formatValue("location", null)).toEqual({ kind: "text", text: "None" });
  });

  it("shows opening hours one line per day, with 24 hours and closed days", () => {
    const week = [
      ["09:00", "17:00"],
      ["00:00", "00:00"],
      [],
      ["22:00", "06:00"],
      ["09:00", "17:00"],
      ["09:00", "17:00"],
      [],
    ];
    const value = formatValue("openingTimes", week);
    expect(value).toEqual({
      kind: "week",
      days: [
        { day: "Mon", hours: "9am–5pm" },
        { day: "Tue", hours: "Open 24 hours" },
        { day: "Wed", hours: "Closed" },
        { day: "Thu", hours: "10pm–6am" },
        { day: "Fri", hours: "9am–5pm" },
        { day: "Sat", hours: "9am–5pm" },
        { day: "Sun", hours: "Closed" },
      ],
    });
    expect(formatValue("openingTimes", null)).toEqual({ kind: "text", text: "Not known" });
  });

  it("shows empty text as None, and removal categories by name", () => {
    expect(formatValue("notes", "")).toEqual({ kind: "text", text: "None" });
    expect(formatValue("notes", "Round the back")).toEqual({
      kind: "text",
      text: "Round the back",
    });
    expect(formatValue("removalCategory", "not_public")).toEqual({
      kind: "text",
      text: "Not open to the public",
    });
  });

  it("marks only the days whose hours change", () => {
    const after = nineToFive.map((day, index) => (index === 6 ? [] : day));
    expect(changedDays(nineToFive, after)).toEqual([6]);
    // 00:00–00:00 and 00:00–24:00 both mean open 24 hours.
    const allDay = Array.from({ length: 7 }, () => ["00:00", "00:00"]);
    const allDay24 = Array.from({ length: 7 }, () => ["00:00", "24:00"]);
    expect(changedDays(allDay, allDay24)).toEqual([]);
    expect(changedDays(null, nineToFive)).toEqual([]);
  });
});

describe("pending format: labels and kinds", () => {
  it("names every field", () => {
    expect(FIELD_LABELS.noPayment).toBe("Free to use");
    expect(FIELD_LABELS.openingTimes).toBe("Opening hours");
    expect(Object.values(FIELD_LABELS).every((label) => label.length > 0)).toBe(true);
  });

  it("labels known removal categories only", () => {
    expect(categoryLabel("permanently_closed")).toBe("Permanently closed");
    expect(categoryLabel("toString")).toBeNull();
    expect(categoryLabel(null)).toBeNull();
  });

  it("tells new toilets, edits, removals and restores apart", () => {
    expect(changeKind({ type: "create", payload: { name: "New" } })).toBe("create");
    expect(changeKind({ type: "update", payload: { notes: "x" } })).toBe("edit");
    expect(changeKind({ type: "update", payload: { active: false } })).toBe("removal");
    expect(changeKind({ type: "remove", payload: { reason: "other" } })).toBe("removal");
    expect(changeKind({ type: "restore", payload: {} })).toBe("restore");
  });

  it("counts unchanged fields in words", () => {
    expect(unchangedLabel(0)).toBeNull();
    expect(unchangedLabel(1)).toBe("1 field unchanged");
    expect(unchangedLabel(3)).toBe("3 fields unchanged");
  });
});

describe("pending format: what a change would do", () => {
  it("lists only the fields an edit changes, in display order", () => {
    const { changes, unchanged } = editChanges(
      { notes: "New notes", radar: false, name: "Park loo", accessible: true },
      loo(),
    );
    expect(changes.map((change) => [change.label, change.before, change.after])).toEqual([
      ["Accessible", null, true],
      ["Notes", "Old notes", "New notes"],
    ]);
    expect(unchanged).toBe(2);
  });

  it("shows the area by name in the Now column", () => {
    const { changes } = editChanges({ areaId: "b".repeat(24) }, loo());
    expect(changes[0]?.before).toBe("Camden");
  });

  it("skips an area that has not changed, and names a proposed one", () => {
    const camden = "c".repeat(24);
    const islington = "d".repeat(24);
    const areaNames = new Map([
      [camden, "Camden"],
      [islington, "Islington"],
    ]);
    const same = editChanges({ areaId: camden }, loo(), { currentAreaId: camden, areaNames });
    expect(same.changes).toEqual([]);
    expect(same.unchanged).toBe(1);
    const moved = editChanges({ areaId: islington }, loo(), { currentAreaId: camden, areaNames });
    expect(moved.changes.map(({ before, after }) => [before, after])).toEqual([
      ["Camden", "Islington"],
    ]);
    expect(createValues({ areaId: islington }, { areaNames })[0]?.after).toBe("Islington");
    // An unknown area keeps its id.
    expect(createValues({ areaId: "e".repeat(24) }, { areaNames })[0]?.after).toBe("e".repeat(24));
  });

  it("lists a new toilet's values, skipping empty ones", () => {
    const values = createValues({ name: "New loo", notes: "", accessible: null, radar: true });
    expect(values.map((value) => value.label)).toEqual(["Name", "RADAR key"]);
  });

  it("reads removal and restore payloads, refusing malformed ones", () => {
    expect(parseRemovePayload({ reason: "duplicate", duplicateOf: "c".repeat(24) })).toEqual({
      reason: "duplicate",
      duplicateOf: "c".repeat(24),
    });
    expect(parseRemovePayload({ reason: "because" })).toBeNull();
    expect(parseRemovePayload({ reason: "duplicate", duplicateOf: "../x" })).toBeNull();
    expect(parseRestorePayload({ details: "Reopened" })).toEqual({ details: "Reopened" });
    expect(parseRestorePayload("nonsense")).toEqual({});
    expect(asPayload(["not", "an", "object"])).toEqual({});
  });

  it("knows when the toilet changed after the change was sent", () => {
    const base = new Date("2026-12-01T10:00:00.000Z");
    expect(changedSinceSubmission(base, "2026-12-01T10:00:00.000Z")).toBe(false);
    expect(changedSinceSubmission(base, "2026-12-02T09:00:00.000Z")).toBe(true);
    expect(changedSinceSubmission(null, "2026-12-02T09:00:00.000Z")).toBe(false);
    expect(changedSinceSubmission(base, undefined)).toBe(false);
  });
});

describe("admin review times", () => {
  const now = new Date("2026-12-07T12:00:00.000Z");
  const earlier = (ms: number) => new Date(now.getTime() - ms);
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  it("says how long ago, in words", () => {
    expect(relativeTime(earlier(10_000), now)).toBe("just now");
    expect(relativeTime(new Date(now.getTime() + HOUR), now)).toBe("just now");
    expect(relativeTime(earlier(MINUTE), now)).toBe("1 minute ago");
    expect(relativeTime(earlier(45 * MINUTE), now)).toBe("45 minutes ago");
    expect(relativeTime(earlier(2 * HOUR), now)).toBe("2 hours ago");
    expect(relativeTime(earlier(DAY), now)).toBe("1 day ago");
    expect(relativeTime(earlier(40 * DAY), now)).toBe("1 month ago");
    expect(relativeTime(earlier(800 * DAY), now)).toBe("2 years ago");
  });

  it("gives the full date in UK time", () => {
    expect(formatDateTime(new Date("2026-07-01T13:05:00.000Z"))).toBe("Wed, 1 Jul 2026, 14:05");
  });
});
