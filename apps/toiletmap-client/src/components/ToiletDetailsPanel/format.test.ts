import { FILTER_BITS } from "@toiletmap/api-contract/limits";
import { describe, expect, it } from "vitest";
import type { LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import {
  directionsUrl,
  distanceText,
  formatDateTime,
  freshnessLine,
  getFeatureGroups,
  isApplePlatform,
  lastChecked,
  maskFeatureGroups,
  timeRangeLabel,
  WEEKDAYS,
  whoFor,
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

describe("whoFor", () => {
  const Y = true;
  const N = false;
  const U = null;
  // women, men, allGender, urinalOnly → phrase, Urinal only folded into it
  it.each([
    // Everyone: Gender neutral, or women and men both yes.
    [U, U, Y, U, "Everyone", false],
    [N, N, Y, N, "Everyone", false],
    [Y, Y, U, U, "Everyone", false],
    [Y, Y, N, N, "Everyone", false],
    // One side yes, the other no.
    [Y, N, U, U, "Women only", false],
    [N, Y, U, U, "Men only", false],
    // One side yes, the other unknown.
    [Y, U, U, U, "Women", false],
    [U, Y, U, U, "Men", false],
    // Nothing to say: both unknown, both no, one no and the other unknown.
    [U, U, U, U, null, false],
    [U, U, N, N, null, false],
    [N, N, U, U, null, false],
    [N, N, N, N, null, false],
    [N, U, U, U, null, false],
    [U, N, U, U, null, false],
    // Urinal only folds in unless another answer contradicts it.
    [N, Y, U, Y, "Men (urinal only)", true],
    [U, Y, U, Y, "Men (urinal only)", true],
    [U, U, U, Y, "Men (urinal only)", true],
    [U, U, N, Y, "Men (urinal only)", true],
    [N, U, U, Y, "Men (urinal only)", true],
    // Urinal only no or unknown: the table as it is.
    [N, Y, U, N, "Men only", false],
    [U, Y, U, N, "Men", false],
    [U, U, U, N, null, false],
    // Contradictory: urinal only alongside Everyone or women, or with men no. The
    // phrase follows the table and Urinal only keeps its own row.
    [Y, Y, U, Y, "Everyone", false],
    [U, U, Y, Y, "Everyone", false],
    [Y, N, U, Y, "Women only", false],
    [Y, U, U, Y, "Women", false],
    [N, N, U, Y, null, false],
    [U, N, U, Y, null, false],
  ] as const)(
    "women %s, men %s, gender neutral %s, urinal only %s: %s",
    (women, men, allGender, urinalOnly, phrase, foldsUrinal) => {
      expect(whoFor({ women, men, allGender, urinalOnly })).toEqual({ phrase, foldsUrinal });
    },
  );
});

describe("getFeatureGroups", () => {
  const base = {
    ...blankLoo("x"),
    name: null,
    location: null,
    accessible: true,
    allGender: false,
    men: true,
    women: true,
    children: false,
    babyChange: true,
    radar: true,
    automatic: false,
    noPayment: false,
    paymentDetails: "20p",
    openingTimes: null,
    updatedAt: null,
    urinalOnly: false,
  } satisfies LooDetail;
  const labels = (toilet: LooDetail) => getFeatureGroups(toilet).features.map((f) => f.label);

  it("says who it is for, then lists the legacy rows in order, with RADAR key for an accessible toilet", () => {
    const groups = getFeatureGroups(base);
    expect(groups.whoFor).toBe("Everyone");
    expect(groups.features.map((f) => [f.label, f.icon, f.value])).toEqual([
      ["Accessible", "wheelchair-move", true],
      ["RADAR key", "key", true],
      ["Gender neutral", "toilet", false],
      ["Children's toilet", "child", false],
      ["Baby changing", "baby", true],
      ["Free", "sterling-sign", false],
    ]);
    // Every answer known: nothing to ask for.
    expect(groups.incomplete).toBe(false);
  });

  it("leaves Women and Men out of the features", () => {
    expect(labels(base)).not.toContain("Women");
    expect(labels(base)).not.toContain("Men");
  });

  it("never lists Automatic from a map row's mask, though its bit is set", () => {
    // Every FILTER_BITS bit set (0b111111), AUTOMATIC (0b000100) among them.
    expect(maskFeatureGroups(0b111111)).toEqual({
      whoFor: "Everyone",
      features: [
        expect.objectContaining({ label: "Accessible", value: true }),
        expect.objectContaining({ label: "RADAR key", value: true }),
        expect.objectContaining({ label: "Gender neutral", value: true }),
        expect.objectContaining({ label: "Baby changing", value: true }),
        expect.objectContaining({ label: "Free", value: true }),
      ],
    });
  });

  it("says who a basic toilet is for only when its mask says Gender neutral", () => {
    expect(maskFeatureGroups(FILTER_BITS.ALL_GENDER).whoFor).toBe("Everyone");
    expect(maskFeatureGroups(FILTER_BITS.ACCESSIBLE).whoFor).toBeNull();
    expect(maskFeatureGroups(0)).toEqual({ whoFor: null, features: [] });
  });

  it("never shows Automatic, whatever its value", () => {
    for (const automatic of [true, false, null]) {
      expect(labels({ ...base, automatic })).not.toContain("Automatic");
    }
  });

  // Deliberate: RADAR key is asked only of an accessible toilet, so it is shown only for one.
  it("leaves RADAR key out unless the toilet is accessible, and its answer is known", () => {
    expect(labels({ ...base, accessible: false })).not.toContain("RADAR key");
    expect(labels({ ...base, accessible: null })).not.toContain("RADAR key");
    expect(labels({ ...base, radar: null })).not.toContain("RADAR key");
    expect(getFeatureGroups({ ...base, radar: null }).incomplete).toBe(true);
    // Not accessible: an unknown RADAR answer isn't shown, so it isn't asked for.
    expect(getFeatureGroups({ ...base, accessible: false, radar: null }).incomplete).toBe(false);
  });

  it("gives an unknown answer (null or missing) no row, and asks for it", () => {
    // Off the contract (the API always sends the field), as an older server might answer.
    const { urinalOnly: _omitted, ...older } = base;
    const groups = getFeatureGroups({ ...older, children: null } as LooDetail);
    expect(groups.features.map((f) => f.label)).not.toContain("Urinal only");
    expect(groups.features.map((f) => f.label)).not.toContain("Children's toilet");
    expect(groups.features.map((f) => f.label)).toContain("Baby changing");
    expect(groups.incomplete).toBe(true);
  });

  it("keeps known no answers, except Urinal only", () => {
    const groups = getFeatureGroups({ ...base, accessible: false, babyChange: false });
    expect(groups.features.filter((f) => !f.value).map((f) => f.label)).toEqual([
      "Accessible",
      "Gender neutral",
      "Children's toilet",
      "Baby changing",
      "Free",
    ]);
  });

  it("folds Urinal only into Men (urinal only)", () => {
    const groups = getFeatureGroups({ ...base, women: false, urinalOnly: true });
    expect(groups.whoFor).toBe("Men (urinal only)");
    expect(groups.features.map((f) => f.label)).toEqual(["Accessible", "RADAR key", "Free"]);
    expect(groups.incomplete).toBe(false);
  });

  it.each([true, false, null])(
    "leaves out Gender neutral, Children's toilet and Baby changing (all %s) when Urinal only",
    (value) => {
      const groups = getFeatureGroups({
        ...base,
        urinalOnly: true,
        allGender: value,
        children: value,
        babyChange: value,
      });
      expect(groups.features.map((f) => f.label)).toEqual([
        "Accessible",
        "RADAR key",
        "Urinal only",
        "Free",
      ]);
      // Not shown, so not asked for.
      expect(groups.incomplete).toBe(false);
    },
  );

  it("gives Urinal only no row when it is no, and asks for it when unknown", () => {
    expect(labels({ ...base, urinalOnly: false })).not.toContain("Urinal only");
    expect(getFeatureGroups({ ...base, urinalOnly: false }).incomplete).toBe(false);
    expect(getFeatureGroups({ ...base, urinalOnly: null }).incomplete).toBe(true);
  });

  it("keeps a contradictory Urinal only as its own row", () => {
    const groups = getFeatureGroups({ ...base, urinalOnly: true });
    expect(groups.whoFor).toBe("Everyone");
    expect(groups.features).toContainEqual(
      expect.objectContaining({ label: "Urinal only", value: true }),
    );
  });

  it.each([
    // An unknown side who the toilets are for leaves a gap...
    [{ men: null }, "Women", true],
    [{ women: null }, "Men", true],
    [{ women: null, men: null }, null, true],
    [{ women: false, men: null }, null, true],
    // ...a known one doesn't, even when it says nothing.
    [{ men: false }, "Women only", false],
    [{ women: false, men: false }, null, false],
    [{ women: null, men: null, allGender: true }, "Everyone", false],
    [{ women: null, men: null, urinalOnly: true }, "Men (urinal only)", false],
    [{ women: false, men: null, urinalOnly: true }, "Men (urinal only)", false],
  ] as const)("%o: %s, incomplete %s", (change, phrase, incomplete) => {
    const groups = getFeatureGroups({ ...base, ...change });
    expect(groups.whoFor).toBe(phrase);
    expect(groups.incomplete).toBe(incomplete);
  });
});
