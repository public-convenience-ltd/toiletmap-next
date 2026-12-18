import type { ComponentChildren } from "preact";
import type { ProportionRole } from "./ProportionBar";

/** A colour in a chart: a segment's role, or `empty` for the outlined track. */
export type LegendRole = ProportionRole | "empty";

export interface LegendItem {
  role: LegendRole;
  label: ComponentChildren;
}

interface ChartLegendProps {
  items: readonly LegendItem[];
  class?: string;
}

/**
 * Names the colours of the charts near it: a swatch (drawn like the bar's own segment, so the
 * two match in forced-colours mode and in print) and its words. The swatches are decoration;
 * the words carry the meaning.
 */
const ChartLegend = ({ items, class: className }: ChartLegendProps) => (
  <ul class={`chart-legend${className ? ` ${className}` : ""}`}>
    {items.map((item) => (
      <li class="chart-legend__item">
        <svg class="chart-legend__swatch" aria-hidden="true" focusable="false">
          <rect
            class={
              item.role === "empty"
                ? "chart-bar__track"
                : `chart-bar__segment chart-bar__segment--${item.role}`
            }
            width="100%"
            height="100%"
          />
        </svg>
        <span>{item.label}</span>
      </li>
    ))}
  </ul>
);

export default ChartLegend;
