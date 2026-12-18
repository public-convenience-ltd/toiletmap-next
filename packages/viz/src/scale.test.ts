import { describe, expect, it } from "vitest";
import { linePath, niceTicks, scaleLinear } from "./index";

describe("scaleLinear", () => {
  it("maps the domain onto the range in a straight line", () => {
    const x = scaleLinear([0, 100], [0, 400]);
    expect(x(0)).toBe(0);
    expect(x(25)).toBe(100);
    expect(x(100)).toBe(400);
    // Outside the domain it carries on: no clamping.
    expect(x(150)).toBe(600);
  });

  it("runs backwards, as an SVG y axis does", () => {
    const y = scaleLinear([0, 50], [200, 0]);
    expect(y(0)).toBe(200);
    expect(y(50)).toBe(0);
    expect(y(10)).toBe(160);
  });

  it("maps a domain of one value to the middle of the range", () => {
    const y = scaleLinear([7, 7], [100, 0]);
    expect(y(7)).toBe(50);
    expect(y(1000)).toBe(50);
  });
});

describe("niceTicks", () => {
  it.each([
    [0, 100, 5, [0, 20, 40, 60, 80, 100]],
    [0, 16176, 4, [0, 5000, 10000, 15000, 20000]],
    [1467, 1530, 5, [1460, 1480, 1500, 1520, 1540]],
    [0, 1, 5, [0, 0.2, 0.4, 0.6, 0.8, 1]],
    [-30, 30, 3, [-40, -20, 0, 20, 40]],
  ])("from %d to %d (about %d) is %j", (min, max, count, expected) => {
    expect(niceTicks(min, max, count)).toEqual(expected);
  });

  it("covers the data: the first tick is at or below the minimum, the last at or above the maximum", () => {
    for (const [min, max] of [
      [3, 97],
      [0.013, 0.92],
      [11800, 12100],
      [-7, 3],
    ]) {
      const ticks = niceTicks(min, max);
      expect(ticks[0]).toBeLessThanOrEqual(min);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
    }
  });

  it("steps by 1, 2 or 5 times a power of ten, without binary noise", () => {
    const ticks = niceTicks(0, 0.3, 3);
    expect(ticks).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it("accepts the ends swapped", () => {
    expect(niceTicks(100, 0, 5)).toEqual(niceTicks(0, 100, 5));
  });

  it("gives one value alone, and nothing for missing ends or no count", () => {
    expect(niceTicks(5, 5)).toEqual([5]);
    expect(niceTicks(Number.NaN, 5)).toEqual([]);
    expect(niceTicks(0, Number.POSITIVE_INFINITY)).toEqual([]);
    expect(niceTicks(0, 10, 0)).toEqual([]);
  });

  it("never says -0", () => {
    expect(Object.is(niceTicks(-1, 1, 2)[1], -0)).toBe(false);
  });
});

describe("linePath", () => {
  it("draws through the points in order", () => {
    expect(
      linePath([
        { x: 0, y: 10 },
        { x: 5, y: 20 },
        { x: 10, y: 15 },
      ]),
    ).toBe("M0 10 L5 20 L10 15");
  });

  it("breaks the line where a value is missing", () => {
    expect(
      linePath([
        { x: 0, y: 10 },
        { x: 1, y: 12 },
        { x: 2, y: null },
        { x: 3, y: 14 },
        { x: 4, y: 16 },
      ]),
    ).toBe("M0 10 L1 12 M3 14 L4 16");
  });

  it("draws a point on its own as a dot", () => {
    expect(
      linePath([
        { x: 0, y: null },
        { x: 1, y: 5 },
        { x: 2, y: Number.NaN },
        { x: 3, y: 6 },
      ]),
    ).toBe("M1 5 h0 M3 6 h0");
  });

  it("rounds to two decimals without trailing zeros", () => {
    expect(
      linePath([
        { x: 0.333333, y: 1.5 },
        { x: 2.005, y: -0.001 },
      ]),
    ).toBe("M0.33 1.5 L2 0");
  });

  it("skips points with no x, and draws nothing from nothing", () => {
    expect(linePath([])).toBe("");
    expect(linePath([{ x: 0, y: null }])).toBe("");
    expect(
      linePath([
        { x: 0, y: 1 },
        { x: Number.NaN, y: 2 },
        { x: 2, y: 3 },
      ]),
    ).toBe("M0 1 L2 3");
  });
});
