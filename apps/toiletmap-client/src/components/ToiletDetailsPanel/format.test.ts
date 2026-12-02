import { describe, expect, it } from "vitest";
import type { LooDetail } from "../../api/loos";
import {
  areaName,
  directionsUrl,
  distanceText,
  essentials,
  facilityItems,
  formatDistance,
  freshness,
  haversineMetres,
  hoursOnlyStatus,
  isApplePlatform,
  openStatus,
  paymentText,
  relativeAge,
  removalDetails,
  usesLondonClock,
  whereText,
} from "./format";

describe("haversineMetres", () => {
  it("is zero for the same point and symmetric", () => {
    const a = { lat: 51.5, lng: -0.14 };
    const b = { lat: 51.51, lng: -0.12 };
    expect(haversineMetres(a, a)).toBe(0);
    expect(haversineMetres(a, b)).toBeCloseTo(haversineMetres(b, a), 6);
  });

  it("matches known distances", () => {
    // One degree of latitude is about 111.2 km.
    expect(haversineMetres({ lat: 51, lng: 0 }, { lat: 52, lng: 0 })).toBeCloseTo(111_195, -2);
    // London to Edinburgh, about 534 km.
    const km =
      haversineMetres({ lat: 51.5074, lng: -0.1278 }, { lat: 55.9533, lng: -3.1883 }) / 1000;
    expect(km).toBeGreaterThan(530);
    expect(km).toBeLessThan(538);
  });
});

describe("formatDistance", () => {
  it.each([
    [0, "10 m"],
    [4, "10 m"],
    [44, "40 m"],
    [349, "350 m"],
    [994, "990 m"],
    [995, "1.0 km"],
    [1_249, "1.2 km"],
    [9_940, "9.9 km"],
    [9_960, "10 km"],
    [14_400, "14 km"],
  ])("%d m → %s", (metres, text) => {
    expect(formatDistance(metres)).toBe(text);
  });

  it("is empty for nonsense", () => {
    expect(formatDistance(Number.NaN)).toBe("");
    expect(formatDistance(-1)).toBe("");
  });
});

describe("distanceText", () => {
  it("needs both ends", () => {
    expect(distanceText(null, { lat: 51.5, lng: 0 })).toBeNull();
    expect(distanceText({ lat: 51.5, lng: 0 }, null)).toBeNull();
    expect(distanceText({ lat: Number.NaN, lng: 0 }, { lat: 51.5, lng: 0 })).toBeNull();
    expect(distanceText({ lat: 51.5, lng: -0.145 }, { lat: 51.5, lng: -0.14 })).toBe("350 m away");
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

describe("openStatus", () => {
  const every = (day: [string, string] | []) =>
    Array.from({ length: 7 }, () => day) as LooDetail["openingTimes"];
  // Tuesday 17 Nov 2026, London = UTC (GMT).
  const tuesday = (time: string) => new Date(`2026-11-17T${time}:00Z`);

  it.each([
    [
      "open with a close time",
      every(["09:00", "18:00"]),
      tuesday("12:00"),
      "open",
      "Open · closes 6pm",
    ],
    [
      "closed, opens later today",
      every(["09:00", "18:00"]),
      tuesday("07:00"),
      "closed",
      "Closed · opens 9am",
    ],
    [
      "closed, opens tomorrow",
      every(["09:00", "18:00"]),
      tuesday("19:00"),
      "closed",
      "Closed · opens 9am tomorrow",
    ],
    [
      "open 24 hours every day",
      every(["00:00", "00:00"]),
      tuesday("03:00"),
      "open",
      "Open 24 hours",
    ],
    [
      "overnight, before midnight",
      every(["20:00", "04:00"]),
      tuesday("23:00"),
      "open",
      "Open · closes 4am",
    ],
    [
      "overnight, after midnight",
      every(["20:00", "04:00"]),
      tuesday("02:00"),
      "open",
      "Open · closes 4am",
    ],
    ["closed every day", every([]), tuesday("12:00"), "closed", "Closed"],
    ["unknown", null, tuesday("12:00"), "unknown", "Hours not known"],
  ] as const)("%s", (_name, hours, now, tone, text) => {
    expect(openStatus(hours as LooDetail["openingTimes"], now)).toEqual({ tone, text });
  });

  it("uses London time in summer (BST)", () => {
    // 08:30 UTC on 7 July 2026 is 09:30 in London.
    expect(openStatus(every(["09:00", "17:00"]), new Date("2026-07-07T08:30:00Z")).text).toBe(
      "Open · closes 5pm",
    );
  });
});

const base: LooDetail = {
  id: "x",
  name: null,
  location: null,
  accessible: null,
  allGender: null,
  men: null,
  women: null,
  children: null,
  babyChange: null,
  radar: null,
  automatic: null,
  noPayment: null,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: null,
};

describe("paymentText", () => {
  it.each([
    [{ noPayment: true, paymentDetails: "ignored" }, "Free"],
    [{ noPayment: false, paymentDetails: null }, "Paid"],
    [{ noPayment: false, paymentDetails: "  " }, "Paid"],
    [{ noPayment: false, paymentDetails: " 20p " }, "Paid: 20p"],
    [{ noPayment: null, paymentDetails: "20p" }, null],
  ] as const)("%j → %s", (fields, text) => {
    expect(paymentText(fields)).toBe(text);
  });
});

describe("usesLondonClock", () => {
  it.each([
    ["London", 51.5, -0.12, true],
    ["Belfast", 54.6, -5.93, true],
    ["Shetland", 60.15, -1.15, true],
    ["Jersey", 49.19, -2.11, true],
    ["Dover", 51.13, 1.31, true],
    ["Dublin (same clocks)", 53.35, -6.26, true],
    ["Calais", 50.95, 1.85, false],
    ["Boulogne", 50.72, 1.61, false],
    ["Cherbourg", 49.64, -1.62, false],
    ["Paris", 48.86, 2.35, false],
    ["New York", 40.71, -74.0, false],
  ] as const)("%s", (_name, lat, lng, expected) => {
    expect(usesLondonClock({ lat, lng })).toBe(expected);
  });

  it("assumes UK time when the location isn't known", () => {
    expect(usesLondonClock(null)).toBe(true);
  });
});

describe("hoursOnlyStatus", () => {
  type Day = [string, string] | [];
  const week = (day: Day): Day[] => Array.from({ length: 7 }, () => day);

  it("gives no verdict, and leaves the week to the Opening hours section", () => {
    const weekdays: Day[] = [...week(["09:00", "17:00"]).slice(0, 5), [], []];
    for (const hours of [week(["09:00", "17:00"]), weekdays]) {
      expect(hoursOnlyStatus(hours)).toEqual({ tone: "unknown", text: "Hours in local time" });
    }
    expect(hoursOnlyStatus(null)).toEqual({ tone: "unknown", text: "Hours not known" });
  });

  it("still says open 24 hours or closed, which hold in any time zone", () => {
    expect(hoursOnlyStatus(week(["00:00", "00:00"]))).toEqual({
      tone: "open",
      text: "Open 24 hours",
    });
    expect(hoursOnlyStatus(week([]))).toEqual({ tone: "closed", text: "Closed" });
  });
});

describe("where", () => {
  it("joins the area and the distance", () => {
    expect(areaName({ area: [{ name: " Hackney ", type: "borough" }] })).toBe("Hackney");
    expect(areaName({ area: [] })).toBeNull();
    expect(areaName({ area: null })).toBeNull();
    expect(whereText("Hackney", "350 m away")).toBe("Hackney · 350 m away");
    expect(whereText(null, "350 m away")).toBe("350 m away");
    expect(whereText(null, null)).toBeNull();
  });
});

describe("freshness", () => {
  const now = new Date("2026-12-02T12:00:00Z");

  it.each([
    [0, "today"],
    [1, "yesterday"],
    [5, "5 days ago"],
    [45, "1 month ago"],
    [200, "6 months ago"],
    [400, "1 year ago"],
    [800, "2 years ago"],
  ])("%i days → %s", (days, text) => {
    expect(relativeAge(now.getTime() - days * 86_400_000, now.getTime())).toBe(text);
  });

  it("says Checked for a verification and Updated for an edit, whichever is newer", () => {
    expect(freshness("2026-11-30T12:00:00Z", "2026-10-01T12:00:00Z", now)).toMatchObject({
      text: "Checked 2 days ago",
      date: "30 November 2026",
      stale: false,
    });
    expect(freshness("2026-10-01T12:00:00Z", "2026-11-30T12:00:00Z", now).text).toBe(
      "Updated 2 days ago",
    );
  });

  it("turns stale after 12 months, and when never checked", () => {
    expect(freshness(null, "2024-11-01T12:00:00Z", now)).toMatchObject({
      text: "Updated 2 years ago",
      stale: true,
    });
    expect(freshness(null, null, now)).toEqual({
      text: "Not checked yet",
      date: null,
      iso: null,
      stale: true,
    });
  });
});

describe("removalDetails", () => {
  it("gives the category and the reason, dropping a reason that restates the category", () => {
    expect(
      removalDetails({
        ...base,
        removalCategory: "permanently_closed",
        removalReason: " Knocked down ",
      }),
    ).toEqual({ category: "Permanently closed or demolished", reason: "Knocked down" });
    expect(
      removalDetails({
        ...base,
        removalCategory: "not_public",
        removalReason: "Reported as not open to the public.",
      }),
    ).toEqual({ category: "Not open to the public", reason: null });
    expect(removalDetails(base)).toEqual({ category: null, reason: null });
  });
});

describe("essentials", () => {
  it("always has cost and access, saying when they aren't known", () => {
    expect(essentials(base).map((e) => [e.key, e.text, e.tone])).toEqual([
      ["cost", "Cost not known", "neutral"],
      ["access", "Accessibility not known", "neutral"],
    ]);
    expect(
      essentials({ ...base, noPayment: true, accessible: true }).map((e) => [e.text, e.tone]),
    ).toEqual([
      ["Free", "success"],
      ["Wheelchair accessible", "success"],
    ]);
    expect(essentials({ ...base, accessible: false })[1].text).toBe("Not accessible");
  });

  it("adds the limits in the warning tone, only when true", () => {
    expect(essentials({ ...base, radar: false, urinalOnly: false })).toHaveLength(2);
    const limits = essentials({ ...base, radar: true, urinalOnly: true }).slice(2);
    expect(limits.map((e) => [e.text, e.tone])).toEqual([
      ["Needs a RADAR key", "warning"],
      ["Urinals only, no cubicles", "warning"],
    ]);
  });
});

describe("facilityItems", () => {
  it("lists every facility in the fixed order, without what the essentials say", () => {
    expect(facilityItems(base).map((f) => f.key)).toEqual([
      "radar",
      "urinalOnly",
      "allGender",
      "women",
      "men",
      "children",
      "babyChange",
      "attended",
      "automatic",
    ]);
    const items = facilityItems({ ...base, radar: true, urinalOnly: true, babyChange: false });
    expect(items.map((f) => f.key)).not.toContain("radar");
    expect(items.map((f) => f.key)).not.toContain("urinalOnly");
    expect(items.find((f) => f.key === "babyChange")?.value).toBe(false);
    expect(items.find((f) => f.key === "men")?.value).toBeNull();
  });
});
