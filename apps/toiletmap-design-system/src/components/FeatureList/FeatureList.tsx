import type { ComponentChildren } from "preact";
import Icon, { type IconName } from "../Icon/Icon";

export interface FeatureItem {
  key: string;
  /** The fact as a plain statement: "Baby changing", "Women's toilets". */
  label: ComponentChildren;
  /** true: yes; false: no; null or undefined: not known. */
  value: boolean | null | undefined;
  /** A decorative icon before the label. */
  icon?: IconName;
}

export interface FeatureListProps {
  items: readonly FeatureItem[];
  /** Names the list for screen readers when there is no visible heading for it. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  class?: string;
}

const ANSWERS = {
  yes: { glyph: "check", text: "Yes" },
  no: { glyph: "xmark", text: "No" },
  unknown: { glyph: "question", text: "Not known" },
} as const satisfies Record<string, { glyph: IconName; text: string }>;

const answerOf = (value: FeatureItem["value"]) =>
  value === true ? "yes" : value === false ? "no" : "unknown";

/**
 * A list of yes / no / not-known facts, one row each, in the order given.
 *
 * Each row is a term and its answer, so a screen reader reads "Baby changing, Yes",
 * "…, No" or "…, Not known". Yes is a tick; no is a neutral grey cross (never red: "no baby
 * changing" is a fact, not an error); not known is a grey "?" with the words "Not known"
 * shown, so it can't be mistaken for no.
 */
export default function FeatureList({
  items,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  class: className,
}: FeatureListProps) {
  return (
    <dl
      class={`feature-list${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
    >
      {items.map((item) => {
        const answer = answerOf(item.value);
        const { glyph, text } = ANSWERS[answer];
        return (
          <div key={item.key} class="feature-list__row" data-answer={answer}>
            <dt class="feature-list__term">
              {item.icon && <Icon icon={item.icon} size="small" class="feature-list__icon" />}
              <span class="feature-list__label">{item.label}</span>
            </dt>
            <dd class="feature-list__answer">
              <Icon icon={glyph} size="small" class="feature-list__glyph" />
              <span class={answer === "unknown" ? undefined : "visually-hidden"}>{text}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
