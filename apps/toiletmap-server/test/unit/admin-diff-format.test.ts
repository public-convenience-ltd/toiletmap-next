import { describe, expect, it } from "vitest";
import { formatDiffLabel, formatDiffValue } from "../../src/admin/utils/diff-format";

describe("admin history: diff labels and values", () => {
  it("names fields in plain words", () => {
    expect(formatDiffLabel("babyChange")).toBe("Baby change");
    expect(formatDiffLabel("noPayment")).toBe("Free to use");
    expect(formatDiffLabel("openingTimes")).toBe("Opening hours");
    expect(formatDiffLabel("allGender")).toBe("All gender");
    expect(formatDiffLabel("urinal_only")).toBe("Urinal only");
  });

  it("shows a location as its coordinates, not [object Object]", () => {
    expect(formatDiffValue({ lat: 51.507351, lng: -0.127758 })).toBe("51.50735, -0.12776");
    expect(formatDiffValue({ type: "Point", coordinates: [-0.1, 51.5] })).toBe("51.5, -0.1");
  });

  it("summarises opening hours", () => {
    const allDay = Array.from({ length: 7 }, () => ["00:00", "00:00"]);
    expect(formatDiffValue(allDay)).toBe("Open 24 hours, every day");
    expect(formatDiffValue(Array.from({ length: 7 }, () => []))).toBe("Closed every day");
  });

  it("formats plain values", () => {
    expect(formatDiffValue(true)).toBe("Yes");
    expect(formatDiffValue(false)).toBe("No");
    expect(formatDiffValue(null)).toBe("—");
    expect(formatDiffValue(undefined)).toBe("—");
    expect(formatDiffValue("Behind the library")).toBe("Behind the library");
    expect(formatDiffValue(["Alice", "Bob"])).toBe("Alice, Bob");
  });
});
