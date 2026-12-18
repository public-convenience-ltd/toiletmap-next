/** Geometry of a proportion bar: where each segment starts and how wide it is. */

export interface SegmentGeometryOptions {
  /** The bar's width, in whatever unit the caller draws in (100 for percentages). Default 100. */
  width?: number;
  /**
   * The whole the values are parts of. Above their sum, the rest is the bar's remainder (drawn
   * as an empty track); missing or below the sum, the segments fill the bar.
   */
  total?: number;
  /** Space between two neighbouring drawn segments, in the bar's unit. Default 0. */
  gap?: number;
  /**
   * The narrowest a non-zero segment may be, in the bar's unit, so a tiny value stays
   * visible. Taken from the remainder first, then from the widest segments. Default 0.
   */
  minWidth?: number;
}

/** One segment's place on the bar. A zero value has a width of 0 and is not drawn. */
export interface SegmentBox {
  x: number;
  width: number;
}

export interface SegmentGeometry {
  /** One box per value, in the order given. */
  segments: SegmentBox[];
  /** What is left of the whole after the segments, at the end of the bar (width 0 when none). */
  remainder: SegmentBox;
}

/**
 * The layout of a proportion bar drawn in percentages of its width (the design system's
 * `ProportionBar` and the admin's copy): a gap of 0.6% between neighbouring segments (about
 * 2px on a 320px bar) and at least 1% for any non-zero value, so it stays visible.
 */
export const PROPORTION_BAR_LAYOUT = { width: 100, gap: 0.6, minWidth: 1 } as const;

const positive = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Lays out the segments of a proportion bar from the left, in proportion to their values, with
 * `gap` between drawn neighbours and every non-zero value at least `minWidth` wide. The
 * segments, the gaps and the remainder add up to `width` exactly. Never negative: when the bar
 * is too narrow for every segment's minimum and gap, the gaps shrink first, then the minimum.
 * Negative or non-numeric values count as zero.
 */
export const segmentGeometry = (
  values: readonly number[],
  options: SegmentGeometryOptions = {},
): SegmentGeometry => {
  const width = options.width === undefined ? 100 : positive(options.width);
  const clean = values.map((value) => positive(value));
  const sum = clean.reduce((total, value) => total + value, 0);
  const whole = Math.max(sum, positive(options.total));
  const drawn = clean.filter((value) => value > 0).length;

  if (whole <= 0 || width <= 0 || drawn === 0) {
    return {
      segments: clean.map(() => ({ x: 0, width: 0 })),
      remainder: { x: 0, width },
    };
  }

  // Shrink the minimum, then the gaps, until every drawn segment fits.
  const minWidth = Math.min(positive(options.minWidth), width / drawn);
  const gaps = drawn - 1;
  const gap = gaps > 0 ? Math.min(positive(options.gap), (width - drawn * minWidth) / gaps) : 0;
  const room = width - gaps * gap;

  const widths = clean.map((value) => (value / whole) * room);
  let remainder = ((whole - sum) / whole) * room;

  // Raise tiny segments to the minimum; take the difference from the remainder, then from the
  // segments wider than the minimum in proportion to what they have above it.
  let owed = 0;
  for (let i = 0; i < widths.length; i++) {
    if (clean[i] > 0 && widths[i] < minWidth) {
      owed += minWidth - widths[i];
      widths[i] = minWidth;
    }
  }
  const fromRemainder = Math.min(owed, remainder);
  remainder -= fromRemainder;
  owed -= fromRemainder;
  if (owed > 0) {
    const spare = widths.reduce((total, w, i) => total + (clean[i] > 0 ? w - minWidth : 0), 0);
    if (spare > 0) {
      const scale = Math.max(0, 1 - owed / spare);
      for (let i = 0; i < widths.length; i++) {
        if (clean[i] > 0) widths[i] = minWidth + (widths[i] - minWidth) * scale;
      }
    }
  }

  const segments: SegmentBox[] = [];
  let x = 0;
  let placed = 0;
  for (let i = 0; i < widths.length; i++) {
    if (clean[i] <= 0) {
      segments.push({ x, width: 0 });
      continue;
    }
    segments.push({ x, width: widths[i] });
    x += widths[i];
    placed += 1;
    if (placed < drawn) x += gap;
  }
  // Whatever floating-point error is left belongs to the remainder, or to the last segment
  // when there is no remainder, so the parts add up to the width exactly.
  const rest = Math.max(0, width - x);
  if (remainder > 0 || rest > 0) {
    if (whole > sum) {
      remainder = rest;
    } else {
      for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i].width > 0) {
          segments[i].width += rest;
          break;
        }
      }
      remainder = 0;
    }
  }
  return { segments, remainder: { x: width - remainder, width: remainder } };
};
