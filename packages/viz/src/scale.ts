/** Scales, ticks and line paths for SVG charts. */

/** A [start, end] pair: a domain of data values or a range of SVG coordinates. */
export type Interval = readonly [number, number];

/**
 * Maps `domain` onto `range` in a straight line (either may run backwards: an SVG y range is
 * usually `[height, 0]`). A domain of one value maps everything to the middle of the range.
 */
export const scaleLinear = (domain: Interval, range: Interval): ((value: number) => number) => {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0 || !Number.isFinite(span)) {
    const middle = (r0 + r1) / 2;
    return () => middle;
  }
  return (value) => r0 + ((value - d0) / span) * (r1 - r0);
};

/** A step of 1, 2 or 5 times a power of ten, close to `rough`. */
const niceStep = (rough: number): number => {
  const power = 10 ** Math.floor(Math.log10(rough));
  const scaled = rough / power;
  const factor = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return factor * power;
};

/** Rounds away binary noise (0.1 + 0.2), keeping the step's own precision. */
const tidy = (value: number, step: number): number => {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  const rounded = Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * About `count` evenly spaced "nice" values (steps of 1, 2 or 5 times a power of ten) from at
 * or below `min` to at or above `max`, for an axis. The ends may be swapped. One value gives
 * that value alone; a missing or infinite end, or a count below 1, gives none.
 */
export const niceTicks = (min: number, max: number, count = 5): number[] => {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(count >= 1)) return [];
  const [low, high] = min <= max ? [min, max] : [max, min];
  if (low === high) return [low];
  const step = niceStep((high - low) / Math.max(1, Math.round(count)));
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  const ticks: number[] = [];
  for (let i = first; i <= last; i++) ticks.push(tidy(i * step, step));
  return ticks;
};

/** A point of a line; a `y` of `null` (or not a number) is a gap, such as a day not recorded. */
export interface LinePoint {
  x: number;
  y: number | null;
}

/** A coordinate with at most two decimals and no trailing zeros. */
const coordinate = (value: number) => String(Number(value.toFixed(2)) || 0);

/**
 * An SVG path `d` through the points in order, broken where `y` is missing: each run of
 * points starts a new subpath (`M`). A point on its own between gaps is drawn as `h0`, a
 * zero-length line that shows as a dot with a round line cap. Points whose `x` is not a
 * number are skipped. No points give an empty string.
 */
export const linePath = (points: readonly LinePoint[]): string => {
  const parts: string[] = [];
  let run = 0;
  const closeRun = () => {
    if (run === 1) parts.push("h0");
    run = 0;
  };
  for (const { x, y } of points) {
    if (!Number.isFinite(x)) continue;
    if (y == null || !Number.isFinite(y)) {
      closeRun();
      continue;
    }
    parts.push(`${run === 0 ? "M" : "L"}${coordinate(x)} ${coordinate(y)}`);
    run += 1;
  }
  closeRun();
  return parts.join(" ");
};
