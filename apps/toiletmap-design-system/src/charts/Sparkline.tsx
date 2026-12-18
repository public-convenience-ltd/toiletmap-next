import { linePath, scaleLinear } from "@toiletmap/viz";

interface SparklineProps {
  /** Oldest first, one per step (a day). `null` is a gap, such as a day not recorded. */
  values: readonly (number | null)[];
  /** The bottom of the scale. Default: the smallest value. */
  min?: number;
  /** The top of the scale. Default: the largest value. */
  max?: number;
  /** The text equivalent, when the line has to stand on its own (`role="img"`). */
  label?: string;
  class?: string;
}

/** The drawing's own coordinates; CSS sizes it (`.chart-sparkline`). */
const WIDTH = 100;
const HEIGHT = 24;
/** Room above and below the line, so its stroke is not cut off at the extremes. */
const PAD = 2;

/**
 * A small line of a trend with no axes, beside a figure that says the latest value. Missing
 * values break the line rather than being joined over. Server-rendered SVG, no inline styles;
 * the stroke keeps its width however the line is stretched.
 */
const Sparkline = ({ values, min, max, label, class: className }: SparklineProps) => {
  const known = values.filter((value): value is number => value != null && Number.isFinite(value));
  const low = min ?? (known.length ? Math.min(...known) : 0);
  const high = max ?? (known.length ? Math.max(...known) : 0);
  const x = scaleLinear([0, Math.max(1, values.length - 1)], [0, WIDTH]);
  const y = scaleLinear([low, high], [HEIGHT - PAD, PAD]);
  const d = linePath(
    values.map((value, i) => ({
      x: values.length === 1 ? WIDTH / 2 : x(i),
      y: value == null ? null : y(value),
    })),
  );
  const shared = {
    class: `chart-sparkline${className ? ` ${className}` : ""}`,
    viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
    preserveAspectRatio: "none",
    focusable: "false",
  } as const;
  const line = d ? <path class="chart-sparkline__line" d={d} /> : null;

  return label ? (
    <svg {...shared} role="img" aria-label={label}>
      <title>{label}</title>
      {line}
    </svg>
  ) : (
    <svg {...shared} aria-hidden="true">
      {line}
    </svg>
  );
};

export default Sparkline;
