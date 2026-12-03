import type { ComponentChildren } from "preact";
import Icon, { type IconName } from "../Icon/Icon";

export interface KeyValueItem {
  key: string;
  label: ComponentChildren;
  value: ComponentChildren;
  /** A decorative icon before the label. */
  icon?: IconName;
}

export interface KeyValueListProps {
  items: readonly KeyValueItem[];
  /**
   * - "stacked" (the default): the label above its value, for values that run to a sentence
   *   ("Reason: closed for good after the park was sold");
   * - "inline": label and value on one line where they fit, for short values.
   */
  layout?: "stacked" | "inline";
  "aria-label"?: string;
  class?: string;
}

/**
 * Labelled facts: a description list, so each value is read with its label. Items with an
 * empty value (null, undefined, false or "") are left out.
 */
export default function KeyValueList({
  items,
  layout = "stacked",
  "aria-label": ariaLabel,
  class: className,
}: KeyValueListProps) {
  const shown = items.filter(
    (item) =>
      item.value !== null && item.value !== undefined && item.value !== false && item.value !== "",
  );
  if (shown.length === 0) return null;
  return (
    <dl
      class={`key-value-list key-value-list--${layout}${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
    >
      {shown.map((item) => (
        <div key={item.key} class="key-value-list__item">
          <dt class="key-value-list__label">
            {item.icon && <Icon icon={item.icon} size="small" />}
            {item.label}
          </dt>
          <dd class="key-value-list__value">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
