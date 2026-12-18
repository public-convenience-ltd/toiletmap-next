import type { ComponentChildren, JSX } from "preact";
import ProportionBar, { type ProportionSegment } from "./ProportionBar";

export interface ProportionRowProps {
  /** What the row measures, such as a feature's name. */
  name: ComponentChildren;
  /** The headline figure, beside the name (such as "46%"). The caller words it. */
  figure?: ComponentChildren;
  segments: readonly ProportionSegment[];
  /** The whole, when the segments leave a remainder (see `ProportionBar`). */
  total?: number;
  /** Detail lines under the bar: the counts in words, coverage, a link. */
  children?: ComponentChildren;
  /** `li` inside a `ProportionList` (the default), `div` on its own. */
  as?: "li" | "div";
  class?: string;
}

/**
 * One labelled bar: the name and the headline figure on one line, the bar under them, then any
 * detail lines. The bar is decoration (hidden from assistive technology): the figure and the
 * details are the text, so they must say everything the bar shows.
 */
export const ProportionRow = ({
  name,
  figure,
  segments,
  total,
  children,
  as: Tag = "li",
  class: className,
}: ProportionRowProps) => (
  <Tag class={`chart-row${className ? ` ${className}` : ""}`}>
    <span class="chart-row__name">{name}</span>
    {figure != null && <span class="chart-row__figure">{figure}</span>}
    <ProportionBar class="chart-row__bar" segments={segments} total={total} />
    {children != null && <div class="chart-row__details">{children}</div>}
  </Tag>
);

interface ProportionListProps extends Omit<JSX.HTMLAttributes<HTMLUListElement>, "className"> {
  children: ComponentChildren;
}

/**
 * A list of `ProportionRow`s, one or two columns depending on the space. Give it an
 * `aria-label` (or `aria-labelledby`) that says what the rows are.
 */
export const ProportionList = ({ children, class: className, ...props }: ProportionListProps) => (
  <ul class={`chart-list${className ? ` ${className}` : ""}`} {...props}>
    {children}
  </ul>
);
