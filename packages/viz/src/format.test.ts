import { describe, expect, it } from "vitest";
import { formatChange, formatCount, formatShare, splitShares } from "./index";

describe("formatCount", () => {
  it.each([
    [0, "0"],
    [7, "7"],
    [1896, "1,896"],
    [16176, "16,176"],
    [1234567, "1,234,567"],
    [-37, "-37"],
    [2.6, "3"],
  ])("%d is %s", (value, expected) => {
    expect(formatCount(value)).toBe(expected);
  });

  it("says nothing for a value that is not a number", () => {
    expect(formatCount(Number.NaN)).toBe("–");
    expect(formatCount(Number.POSITIVE_INFINITY)).toBe("–");
  });
});

describe("formatShare", () => {
  it.each([
    [1, 3, "33%"],
    [2, 3, "67%"],
    [1896, 4164, "46%"],
    [1467, 16176, "9%"],
    [1, 100, "1%"],
    [99, 100, "99%"],
    [50, 100, "50%"],
  ])("%d of %d is %s", (part, whole, expected) => {
    expect(formatShare(part, whole)).toBe(expected);
  });

  it("never says 0% for a part that exists", () => {
    expect(formatShare(1, 1000)).toBe("under 1%");
    expect(formatShare(4, 1000)).toBe("under 1%");
    expect(formatShare(9, 1000)).toBe("under 1%");
    expect(formatShare(1, 16176)).toBe("under 1%");
  });

  it("never says 100% for a part short of the whole", () => {
    expect(formatShare(999, 1000)).toBe("over 99%");
    expect(formatShare(995, 1000)).toBe("over 99%");
    expect(formatShare(16175, 16176)).toBe("over 99%");
  });

  it("says 0% of nothing and 100% of everything", () => {
    expect(formatShare(0, 10)).toBe("0%");
    expect(formatShare(10, 10)).toBe("100%");
  });

  it("clamps a part outside the whole", () => {
    expect(formatShare(-3, 10)).toBe("0%");
    expect(formatShare(12, 10)).toBe("100%");
  });

  it("has no share without a whole", () => {
    expect(formatShare(0, 0)).toBe("–");
    expect(formatShare(5, 0)).toBe("–");
    expect(formatShare(5, -1)).toBe("–");
    expect(formatShare(5, Number.NaN)).toBe("–");
    expect(formatShare(Number.NaN, 10)).toBe("–");
  });

  it("uses words, not symbols", () => {
    for (const [part, whole] of [
      [1, 1000],
      [999, 1000],
    ]) {
      expect(formatShare(part, whole)).not.toMatch(/[<>]/);
    }
  });
});

describe("splitShares", () => {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  it("rounds the parts of one whole so they add up to 100", () => {
    // Gender neutral: yes, no and not known, of 16,176.
    const shares = splitShares([1896, 2268, 12012]);
    expect(shares).toEqual([12, 14, 74]);
    expect(sum(shares)).toBe(100);
  });

  it("gives the leftover points to the largest fractions", () => {
    // 33.33 each: plain rounding says 99.
    expect(splitShares([1, 1, 1])).toEqual([34, 33, 33]);
    // 16.67, 16.67, 66.67: plain rounding says 101.
    expect(splitShares([1, 1, 4])).toEqual([17, 16, 67]);
  });

  it("breaks a tie on the fraction by the larger part, then the earlier one", () => {
    // 12.5 and 87.5: both .5, the larger part gets the point.
    expect(splitShares([1, 7])).toEqual([12, 88]);
    expect(splitShares([7, 1])).toEqual([88, 12]);
  });

  it("keeps exact shares exact", () => {
    expect(splitShares([25, 25, 50])).toEqual([25, 25, 50]);
    expect(splitShares([0, 10])).toEqual([0, 100]);
  });

  it("always adds up to 100 when there is something to share", () => {
    const cases = [
      [1, 2, 3, 4, 5, 6, 7],
      [999, 1, 0],
      [1, 1, 1, 1, 1, 1],
      [3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      [0.1, 0.2, 0.3],
    ];
    for (const parts of cases) expect(sum(splitShares(parts)), String(parts)).toBe(100);
  });

  it("never gives a point to a zero part", () => {
    expect(splitShares([0, 1, 1, 1])).toEqual([0, 34, 33, 33]);
  });

  it("gives every part 0 when there is nothing to share", () => {
    expect(splitShares([])).toEqual([]);
    expect(splitShares([0, 0])).toEqual([0, 0]);
    expect(splitShares([-1, Number.NaN])).toEqual([0, 0]);
  });
});

describe("formatChange", () => {
  it.each([
    [100, 1304, "+1,204"],
    [40, 3, "\u221237"],
    [12, 12, "0"],
    [12, 12.4, "0"],
    [0, 1, "+1"],
  ])("from %d to %d is %s", (previous, current, expected) => {
    expect(formatChange(previous, current)).toBe(expected);
  });

  it("uses a real minus sign, not a hyphen", () => {
    expect(formatChange(5, 2)).toBe("−3");
    expect(formatChange(5, 2)).not.toContain("-");
  });

  it("says nothing when a value is missing", () => {
    expect(formatChange(null, 3)).toBe("–");
    expect(formatChange(3, undefined)).toBe("–");
    expect(formatChange(Number.NaN, 3)).toBe("–");
  });
});
