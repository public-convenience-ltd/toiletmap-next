import { PROPORTION_BAR_LAYOUT, segmentGeometry } from "@toiletmap/viz";

/**
 * What a segment stands for, which sets its colour: `yes` (navy) and `no` (grey) for the two
 * answers to a question, `part` (navy) for the one counted part of a meter.
 */
export type ProportionRole = "yes" | "no" | "part";

export interface ProportionSegment {
  role: ProportionRole;
  value: number;
}

export interface ProportionBarProps {
  /** Drawn from the left, in order. A zero value is not drawn. */
  segments: readonly ProportionSegment[];
  /**
   * The whole the segments are parts of. Above their sum, the rest is drawn as an empty,
   * outlined track ("we don't have it"); missing, the segments fill the bar.
   */
  total?: number;
  /**
   * The bar's text equivalent, when it has to stand on its own (`role="img"`). Usually leave
   * it out: the bar is then hidden from assistive technology and the caller's text says it.
   */
  label?: string;
  class?: string;
}

const percent = (value: number) => `${Number(value.toFixed(3))}%`;

/**
 * A horizontal bar of proportions, as server-rendered SVG: every position and width is an SVG
 * attribute (a percentage), never an inline style, so the markup passes a strict
 * Content-Security-Policy, and no script runs. Its height follows the text
 * (`--chart-bar-height`).
 *
 * Two shapes: a yes/no bar that fills the whole (two segments, no `total`), and a meter of one
 * `part` with the rest of `total` left as an empty track. Colour never carries the meaning
 * alone: the caller writes the figures beside it, and a `ChartLegend` names the colours.
 */
const ProportionBar = ({ segments, total, label, class: className }: ProportionBarProps) => {
  const layout = segmentGeometry(
    segments.map((segment) => segment.value),
    { ...PROPORTION_BAR_LAYOUT, total },
  );
  const drawn = segments.filter((_segment, i) => layout.segments[i].width > 0).length;
  const drawing = (
    <>
      {layout.remainder.width > 0 ? (
        <rect class="chart-bar__track" width="100%" height="100%" />
      ) : (
        drawn > 1 && <rect class="chart-bar__gap" width="100%" height="100%" />
      )}
      {segments.map((segment, i) => {
        const box = layout.segments[i];
        if (box.width <= 0) return null;
        return (
          <rect
            class={`chart-bar__segment chart-bar__segment--${segment.role}`}
            x={percent(box.x)}
            width={percent(box.width)}
            height="100%"
          />
        );
      })}
    </>
  );
  const classes = `chart-bar${className ? ` ${className}` : ""}`;

  return label ? (
    <svg class={classes} focusable="false" role="img" aria-label={label}>
      <title>{label}</title>
      {drawing}
    </svg>
  ) : (
    <svg class={classes} focusable="false" aria-hidden="true">
      {drawing}
    </svg>
  );
};

export default ProportionBar;
