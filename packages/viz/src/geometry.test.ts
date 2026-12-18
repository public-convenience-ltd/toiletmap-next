import { describe, expect, it } from "vitest";
import { type SegmentGeometry, segmentGeometry } from "./index";

/** Segments, gaps and remainder: what the layout covers, which must be the whole width. */
const covered = ({ segments, remainder }: SegmentGeometry, gap = 0) => {
  const drawn = segments.filter((segment) => segment.width > 0);
  return (
    drawn.reduce((total, segment) => total + segment.width, 0) +
    Math.max(0, drawn.length - 1) * gap +
    remainder.width
  );
};

const rounded = ({ segments, remainder }: SegmentGeometry) => ({
  segments: segments.map(({ x, width }) => ({ x: +x.toFixed(3), width: +width.toFixed(3) })),
  remainder: { x: +remainder.x.toFixed(3), width: +remainder.width.toFixed(3) },
});

describe("segmentGeometry", () => {
  it("fills the bar when there is no total: a two-part yes/no bar", () => {
    // Gender neutral, among toilets with an answer: 1,896 yes and 2,268 no.
    expect(rounded(segmentGeometry([1896, 2268]))).toEqual({
      segments: [
        { x: 0, width: 45.533 },
        { x: 45.533, width: 54.467 },
      ],
      remainder: { x: 100, width: 0 },
    });
  });

  it("leaves the rest of the total as the remainder: a one-part meter", () => {
    // Verified in the last year: 1,467 of 16,176.
    expect(rounded(segmentGeometry([1467], { total: 16176 }))).toEqual({
      segments: [{ x: 0, width: 9.069 }],
      remainder: { x: 9.069, width: 90.931 },
    });
  });

  it("puts the gap between drawn neighbours only, inside the width", () => {
    const layout = segmentGeometry([50, 50], { gap: 2 });
    expect(rounded(layout).segments).toEqual([
      { x: 0, width: 49 },
      { x: 51, width: 49 },
    ]);
    expect(covered(layout, 2)).toBeCloseTo(100, 9);
    // No gap before the remainder, nor around a zero segment.
    const meter = segmentGeometry([0, 30, 0], { total: 60, gap: 2 });
    expect(rounded(meter)).toEqual({
      segments: [
        { x: 0, width: 0 },
        { x: 0, width: 50 },
        { x: 50, width: 0 },
      ],
      remainder: { x: 50, width: 50 },
    });
  });

  it("works in the caller's unit", () => {
    const layout = segmentGeometry([1, 3], { width: 400, gap: 4 });
    expect(rounded(layout).segments).toEqual([
      { x: 0, width: 99 },
      { x: 103, width: 297 },
    ]);
  });

  it("keeps a tiny value visible, taking the room from the remainder first", () => {
    // 1 of 16,176 would be 0.006 wide.
    const layout = segmentGeometry([1], { total: 16176, minWidth: 1 });
    expect(rounded(layout)).toEqual({
      segments: [{ x: 0, width: 1 }],
      remainder: { x: 1, width: 99 },
    });
  });

  it("takes the room from the widest segments when there is no remainder", () => {
    const layout = segmentGeometry([1, 9999], { minWidth: 2, gap: 1 });
    expect(layout.segments[0].width).toBe(2);
    expect(layout.segments[1].width).toBeCloseTo(97, 9);
    expect(layout.segments[1].x).toBeCloseTo(3, 9);
    expect(covered(layout, 1)).toBeCloseTo(100, 9);
  });

  it("shares the shortfall between the wider segments by what they have above the minimum", () => {
    const layout = segmentGeometry([1, 5000, 5000], { minWidth: 4 });
    expect(layout.segments[0].width).toBe(4);
    expect(layout.segments[1].width).toBeCloseTo(48, 9);
    expect(layout.segments[2].width).toBeCloseTo(48, 9);
    expect(covered(layout)).toBeCloseTo(100, 9);
  });

  it("shrinks the gaps, then the minimum, on a bar too narrow for them", () => {
    const tight = segmentGeometry([1, 1, 1], { width: 10, gap: 4, minWidth: 3 });
    for (const segment of tight.segments) expect(segment.width).toBeGreaterThanOrEqual(3);
    expect(covered(tight, 0.5)).toBeCloseTo(10, 9);
    expect(tight.segments[1].x).toBeCloseTo(3.5, 9);

    const tiny = segmentGeometry([1, 1, 1, 1], { width: 2, gap: 1, minWidth: 1 });
    for (const segment of tiny.segments) {
      expect(segment.width).toBeCloseTo(0.5, 9);
      expect(segment.x).toBeGreaterThanOrEqual(0);
    }
    expect(tiny.remainder.width).toBe(0);
  });

  it("is never negative, and always covers the width exactly", () => {
    const cases: [number[], Parameters<typeof segmentGeometry>[1]][] = [
      [[1, 2, 3], { total: 10, gap: 1, minWidth: 1 }],
      [[0.001, 0.001, 1000], { gap: 0.6, minWidth: 0.75 }],
      [[1896, 2268, 12012], { gap: 0.6, minWidth: 0.75 }],
      [[3, 0, 0, 2], { total: 5, gap: 50, minWidth: 40 }],
      [[1], { total: 1, gap: 3, minWidth: 0.5 }],
      [[7, 7], { width: 1, gap: 2, minWidth: 2 }],
    ];
    for (const [values, options] of cases) {
      const layout = segmentGeometry(values, options);
      const width = options?.width ?? 100;
      for (const segment of [...layout.segments, layout.remainder]) {
        expect(segment.width, String(values)).toBeGreaterThanOrEqual(0);
        expect(segment.x, String(values)).toBeGreaterThanOrEqual(0);
        expect(segment.x + segment.width).toBeLessThanOrEqual(width + 1e-9);
      }
      const drawn = layout.segments.filter((segment) => segment.width > 0);
      const last = drawn.at(-1);
      expect((last?.x ?? 0) + (last?.width ?? 0) + layout.remainder.width).toBeCloseTo(width, 9);
      // In order, never overlapping.
      for (let i = 1; i < drawn.length; i++) {
        expect(drawn[i].x).toBeGreaterThanOrEqual(drawn[i - 1].x + drawn[i - 1].width - 1e-9);
      }
      // Every non-zero value is drawn.
      values.forEach((value, i) => {
        if (value > 0) expect(layout.segments[i].width, `${values}[${i}]`).toBeGreaterThan(0);
      });
    }
  });

  it("treats a total below the sum as no total", () => {
    expect(segmentGeometry([30, 70], { total: 50 })).toEqual(segmentGeometry([30, 70]));
  });

  it("draws nothing for nothing", () => {
    expect(segmentGeometry([])).toEqual({ segments: [], remainder: { x: 0, width: 100 } });
    expect(segmentGeometry([0, 0], { total: 10 })).toEqual({
      segments: [
        { x: 0, width: 0 },
        { x: 0, width: 0 },
      ],
      remainder: { x: 0, width: 100 },
    });
    expect(segmentGeometry([-4, Number.NaN])).toEqual({
      segments: [
        { x: 0, width: 0 },
        { x: 0, width: 0 },
      ],
      remainder: { x: 0, width: 100 },
    });
    expect(segmentGeometry([5], { width: 0 }).segments).toEqual([{ x: 0, width: 0 }]);
  });
});
