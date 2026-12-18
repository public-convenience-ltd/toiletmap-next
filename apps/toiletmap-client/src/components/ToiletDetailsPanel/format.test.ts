import { describe, expect, it } from "vitest";
import type { LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import {
  directionsUrl,
  distanceText,
  formatDateTime,
  freshnessLine,
  getFeatures,
  isApplePlatform,
  lastChecked,
  maskFeatures,
  timeRangeLabel,
  WEEKDAYS,
} from "./format";

describe("distanceText", () => {
  it("needs both ends", () => {
    expect(distanceText(null, { lat: 51.5, lng: 0 })).toBeNull();
    expect(distanceText({ lat: 51.5, lng: 0 }, null)).toBeNull();
    expect(distanceText({ lat: Number.NaN, lng: 0 }, { lat: 51.5, lng: 0 })).toBeNull();
    expect(distanceText({ lat: 51.5, lng: -0.145 }, { lat: 51.5, lng: -0.14 })).toBe("346m");
  });
});

describe("directionsUrl", () => {
  const at = { lat: 51.5, lng: -0.14 };
  const apple = "https://maps.apple.com/?daddr=51.5,-0.14&dirflg=w";
  const google = "https://www.google.com/maps/dir/?api=1&destination=51.5,-0.14&travelmode=walking";

  it.each([
    [
      "iPhone",
      { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", platform: "iPhone" },
      apple,
    ],
    [
      "iPadOS (reports a Mac)",
      { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel" },
      apple,
    ],
    ["macOS by platform only", { userAgent: "", platform: "MacIntel" }, apple],
    [
      "Android",
      { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 7)", platform: "Linux armv81" },
      google,
    ],
    [
      "Windows",
      { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32" },
      google,
    ],
    ["unknown", {}, google],
  ])("%s", (_name, info, url) => {
    expect(directionsUrl(at, info)).toBe(url);
  });

  it("detects Apple platforms", () => {
    expect(isApplePlatform({ platform: "iPad" })).toBe(true);
    expect(isApplePlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(false);
  });
});

describe("timeRangeLabel", () => {
  it.each([
    [["07:30", "20:30"], "07:30 - 20:30"],
    [["00:00", "00:00"], "24 Hours"],
    [["09:00", "09:00"], "24 Hours"],
    [[], "Closed"],
    [null, "Unknown"],
    [undefined, "Unknown"],
    [["09:00"], "Unknown"],
  ])("%j → %s", (range, label) => {
    expect(timeRangeLabel(range as string[] | null | undefined)).toBe(label);
  });

  it("names the days Monday first", () => {
    expect(WEEKDAYS[0]).toBe("Monday");
    expect(WEEKDAYS[6]).toBe("Sunday");
  });
});

describe("formatDateTime", () => {
  it("formats as dd/MM/yyyy, hh:mm AM/PM", () => {
    expect(formatDateTime("2026-11-16T22:31:00.000Z")).toBe("16/11/2026, 10:31 PM");
    expect(formatDateTime("2026-01-05T09:05:00.000Z")).toBe("05/01/2026, 09:05 AM");
  });

  it("shows midnight and noon as 12", () => {
    expect(formatDateTime("2026-11-16T00:15:00.000Z")).toBe("16/11/2026, 12:15 AM");
    expect(formatDateTime("2026-11-16T12:00:00.000Z")).toBe("16/11/2026, 12:00 PM");
  });

  it("uses London time (BST in summer)", () => {
    // 23:30 UTC on 30 June is 00:30 on 1 July in London.
    expect(formatDateTime("2026-06-30T23:30:00.000Z")).toBe("01/07/2026, 12:30 AM");
  });

  it("is null for a missing or invalid date", () => {
    expect(formatDateTime(null)).toBeNull();
    expect(formatDateTime("not a date")).toBeNull();
  });
});

describe("lastChecked and freshnessLine (the legacy rule)", () => {
  const updated = "2026-11-01T10:00:00.000Z";

  it("shows the last update when never verified", () => {
    expect(lastChecked(null, updated)).toEqual({ label: "updated", iso: updated });
    expect(freshnessLine(undefined, updated)).toBe("Last updated: 01/11/2026, 10:00 AM");
  });

  it("shows the verification when it is later than the update", () => {
    const verified = "2026-11-05T10:00:00.000Z";
    expect(lastChecked(verified, updated)).toEqual({ label: "verified", iso: verified });
    expect(freshnessLine(verified, updated)).toBe("Last verified: 05/11/2026, 10:00 AM");
  });

  it("still counts as verified when updated less than a minute after it", () => {
    const verified = "2026-11-01T09:59:01.000Z";
    expect(lastChecked(verified, updated).label).toBe("verified");
    expect(lastChecked("2026-11-01T09:59:00.000Z", updated).label).toBe("updated");
  });

  it("shows a later edit instead of an older verification", () => {
    expect(freshnessLine("2025-10-05T10:00:00.000Z", updated)).toBe(
      "Last updated: 01/11/2026, 10:00 AM",
    );
  });

  it("copes with missing dates", () => {
    expect(freshnessLine("2026-11-05T10:00:00.000Z", null)).toBe(
      "Last verified: 05/11/2026, 10:00 AM",
    );
    expect(freshnessLine(null, null)).toBe("Last updated: Unknown");
  });
});

describe("getFeatures", () => {
  const base = {
    ...blankLoo("x"),
    name: null,
    location: null,
    accessible: true,
    allGender: false,
    men: true,
    women: true,
    children: null,
    babyChange: true,
    radar: true,
    automatic: false,
    noPayment: false,
    paymentDetails: "20p",
    openingTimes: null,
    updatedAt: null,
    urinalOnly: false,
  } satisfies LooDetail;

  it("lists the legacy rows in order, with RADAR key for an accessible toilet", () => {
    expect(getFeatures(base).map((f) => [f.label, f.icon, f.value])).toEqual([
      ["Women", "person-dress", true],
      ["Men", "person", true],
      ["Accessible", "wheelchair-move", true],
      ["RADAR key", "key", true],
      ["Gender neutral", "toilet", false],
      ["Children's toilet", "child", null],
      ["Baby changing", "baby", true],
      ["Urinal only", "toilet", false],
      ["Free", "sterling-sign", false],
    ]);
  });

  it("never lists Automatic from a map row's mask, though its bit is set", () => {
    // Every FILTER_BITS bit set (0b111111), AUTOMATIC (0b000100) among them.
    expect(maskFeatures(0b111111).map((f) => f.label)).toEqual([
      "Accessible",
      "RADAR key",
      "Gender neutral",
      "Baby changing",
      "Free",
    ]);
  });

  it("never shows Automatic, whatever its value", () => {
    for (const automatic of [true, false, null]) {
      expect(getFeatures({ ...base, automatic }).map((f) => f.label)).not.toContain("Automatic");
    }
  });

  it("leaves RADAR key out unless the toilet is accessible", () => {
    const labels = (toilet: LooDetail) => getFeatures(toilet).map((f) => f.label);
    expect(labels({ ...base, accessible: false })).not.toContain("RADAR key");
    expect(labels({ ...base, accessible: null })).not.toContain("RADAR key");
  });

  it("treats a missing answer as unknown", () => {
    // Off the contract (the API always sends the field), as an older server might answer.
    const { urinalOnly: _omitted, ...older } = base;
    const urinal = getFeatures(older as LooDetail).find((f) => f.label === "Urinal only");
    expect(urinal?.value).toBeNull();
  });
});
