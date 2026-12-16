import { describe, expect, it } from "vitest";
import {
  blockRows,
  categoryLabel,
  changedDays,
  changedSinceSubmission,
  changedSinceText,
  changeKind,
  compassDirection,
  conflictText,
  createValues,
  distanceText,
  editChanges,
  FIELD_LABELS,
  formatValue,
  issueSummary,
  mapViewPath,
  moveText,
  nearbyText,
  unchangedLabel,
} from "../../src/admin/pages/pending/format";
import { formatDateTime, relativeTime } from "../../src/admin/utils/time";
import type { LooResponse } from "../../src/services/loo/types";
import type { PendingChangeType } from "../../src/services/pending-change/pending-change.service";
import { pendingChange } from "../helpers/pending-change";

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
    const kind = (type: PendingChangeType, payload: unknown) =>
      changeKind(pendingChange({ type, payload }));
    expect(kind("create", { name: "New" })).toBe("create");
    expect(kind("update", { notes: "x" })).toBe("edit");
    expect(kind("update", { active: false })).toBe("removal");
    expect(kind("remove", { reason: "other" })).toBe("removal");
    expect(kind("restore", {})).toBe("restore");
    // An unreadable edit is listed as an edit, not as the removal it might be.
    expect(kind("update", { active: false, extra: 1 })).toBe("edit");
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

  it("says where an unreadable payload failed, naming fields but never stored keys", () => {
    expect(
      issueSummary([
        { path: "location.lat", code: "too_big" },
        { path: "", code: "unrecognized_keys" },
        { path: "", code: "unrecognized_keys" },
      ]),
    ).toBe("location.lat (too_big), the change (unrecognized_keys)");
  });

  it("knows when the toilet changed after the change was sent", () => {
    const base = new Date("2026-12-01T10:00:00.000Z");
    expect(changedSinceSubmission(base, "2026-12-01T10:00:00.000Z")).toBe(false);
    expect(changedSinceSubmission(base, "2026-12-02T09:00:00.000Z")).toBe(true);
    expect(changedSinceSubmission(null, "2026-12-02T09:00:00.000Z")).toBe(false);
    expect(changedSinceSubmission(base, undefined)).toBe(false);
  });
});

describe("pending format: several changes to one toilet", () => {
  it("has a row per field any edit would change, and a cell per edit", () => {
    const rows = blockRows(
      [
        { position: 1, fields: { name: "First name", notes: "Old notes" } },
        { position: 3, fields: { radar: true } },
      ],
      loo(),
    );
    expect(rows.map(({ label }) => label)).toEqual(["Name", "RADAR key"]);
    const [name, radar] = rows;
    expect(name?.now).toBe("Park loo");
    expect(name?.cells).toEqual([
      { sets: true, value: "First name", unchanged: false, conflictsWith: [] },
      { sets: false },
    ]);
    expect(radar?.cells).toEqual([
      { sets: false },
      { sets: true, value: true, unchanged: false, conflictsWith: [] },
    ]);
  });

  it("marks cells where two edits set a field differently, and a value already there", () => {
    const rows = blockRows(
      [
        { position: 1, fields: { notes: "Mine" } },
        { position: 2, fields: { notes: "Old notes", name: "Same" } },
        { position: 3, fields: { notes: "Theirs", name: "Same" } },
      ],
      loo(),
    );
    const notes = rows.find(({ key }) => key === "notes");
    expect(notes?.cells).toEqual([
      { sets: true, value: "Mine", unchanged: false, conflictsWith: [2, 3] },
      { sets: true, value: "Old notes", unchanged: true, conflictsWith: [1, 3] },
      { sets: true, value: "Theirs", unchanged: false, conflictsWith: [1, 2] },
    ]);
    // Two edits that agree do not conflict.
    const name = rows.find(({ key }) => key === "name");
    expect(name?.cells.map((cell) => cell.sets && cell.conflictsWith)).toEqual([false, [], []]);
    // Locations within approval's tolerance, and the same week in other words, agree too.
    const near = blockRows(
      [
        { position: 1, fields: { location: { lat: 51.6, lng: -0.1 } } },
        { position: 2, fields: { location: { lat: 51.6000001, lng: -0.1 } } },
      ],
      loo(),
    );
    expect(near[0]?.cells.map((cell) => cell.sets && cell.conflictsWith)).toEqual([[], []]);
  });

  it("says what approving every edit in order leaves, as approval diffs each one", () => {
    const rows = blockRows(
      [
        { position: 1, fields: { notes: "First", name: "Renamed" } },
        { position: 2, fields: { notes: "Second" } },
        // Sets the name back: the result is the name as it is now.
        { position: 3, fields: { name: "Park loo" } },
      ],
      loo(),
    );
    expect(rows.map(({ key, result }) => [key, result])).toEqual([
      ["name", "Park loo"],
      ["notes", "Second"],
    ]);
  });

  it("shows areas by name in the result", () => {
    const camden = "c".repeat(24);
    const islington = "d".repeat(24);
    const areas = {
      currentAreaId: camden,
      areaNames: new Map([
        [camden, "Camden"],
        [islington, "Islington"],
      ]),
    };
    const moved = blockRows([{ position: 1, fields: { areaId: islington } }], loo(), areas);
    expect(moved.map(({ now, result }) => [now, result])).toEqual([["Camden", "Islington"]]);
    const back = blockRows(
      [
        { position: 1, fields: { areaId: islington } },
        { position: 2, fields: { areaId: camden } },
      ],
      loo(),
      areas,
    );
    expect(back[0]?.result).toBe("Camden");
  });

  it("names the changes a cell conflicts with", () => {
    expect(conflictText([2])).toBe("Conflicts with change 2");
    expect(conflictText([1, 3])).toBe("Conflicts with changes 1 and 3");
    expect(conflictText([1, 2, 4])).toBe("Conflicts with changes 1, 2 and 4");
  });
});

describe("pending format: moves, nearby toilets and changes since", () => {
  const here = { lat: 51.5, lng: -0.1 };

  it("writes distances as the site's location picker does", () => {
    expect(distanceText(0.6)).toBe("under 1 m");
    expect(distanceText(23.4)).toBe("23 m");
    expect(distanceText(1000)).toBe("1 km");
    expect(distanceText(1200)).toBe("1.2 km");
    expect(distanceText(12_400)).toBe("12 km");
  });

  it("names the nearest of eight compass points", () => {
    expect(compassDirection(here, { lat: 51.501, lng: -0.1 })).toBe("north");
    expect(compassDirection(here, { lat: 51.5002, lng: -0.0997 })).toBe("north-east");
    expect(compassDirection(here, { lat: 51.5, lng: -0.099 })).toBe("east");
    expect(compassDirection(here, { lat: 51.4995, lng: -0.1008 })).toBe("south-west");
    expect(compassDirection(here, { lat: 51.5, lng: -0.1001 })).toBe("west");
    expect(compassDirection(here, { lat: 51.499, lng: -0.1 })).toBe("south");
  });

  it("says how far and which way a move goes", () => {
    expect(moveText(here, { lat: 51.5002, lng: -0.0997 })).toBe("Moved 30 m north-east");
    expect(moveText(here, { lat: 51.51, lng: -0.1 })).toBe("Moved 1.1 km north");
  });

  it("counts the toilets near a new one", () => {
    expect(nearbyText(0)).toBe("No toilets on the map within 30 m.");
    expect(nearbyText(1)).toBe("1 toilet on the map within 30 m:");
    expect(nearbyText(3)).toBe("3 toilets on the map within 30 m:");
  });

  it("names what changed on the toilet since a change was sent, marking what it sets too", () => {
    expect(changedSinceText(undefined, ["name"])).toBe(
      "This toilet has changed since this was sent. Check before approving.",
    );
    expect(changedSinceText([], [])).toBe(
      "This toilet was saved again since this was sent, but its details are as they were then.",
    );
    expect(changedSinceText(["notes", "name"], ["name", "radar"])).toBe(
      "Changed on the toilet since this was sent: Name (this change sets it too), Notes. Check before approving.",
    );
  });

  it("links to the site's map centred on a point", () => {
    expect(mapViewPath({ lat: 51.50735123, lng: -0.12775834 })).toBe(
      "/?lat=51.507351&lng=-0.127758&zoom=18",
    );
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
