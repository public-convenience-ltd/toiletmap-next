import type { ComponentChildren } from "preact";

interface StatTileProps {
  /** What the number is, above it. */
  label: ComponentChildren;
  /** The number, already formatted (`formatCount`, `formatShare`). */
  value: ComponentChildren;
  /** A line under the number: its parts in words, or a link. */
  meta?: ComponentChildren;
  /** Anything else under it, such as a small `ProportionBar` or a `Sparkline`. */
  children?: ComponentChildren;
  class?: string;
}

/** One headline number on a card: label, value, then an optional line of context. */
const StatTile = ({ label, value, meta, children, class: className }: StatTileProps) => (
  <div class={`stat-tile${className ? ` ${className}` : ""}`}>
    <p class="stat-tile__label">{label}</p>
    <p class="stat-tile__value">{value}</p>
    {meta != null && <p class="stat-tile__meta">{meta}</p>}
    {children}
  </div>
);

export default StatTile;
