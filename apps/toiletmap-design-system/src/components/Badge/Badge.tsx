import type { ComponentChildren, JSX } from "preact";
import Icon, { type IconName } from "../Icon/Icon";

export type BadgeTone = "neutral" | "info" | "success" | "warning" | "error";

/**
 * - "solid" (the default): a tinted pill with a tone-coloured outline, for a status that should
 *   stand out ("Removed", "Pending").
 * - "subtle": a tint with no visible outline and the tone's darker text, for facts that sit in
 *   a row together ("Open · closes 6pm", "Free", "Wheelchair accessible").
 */
export type BadgeVariant = "solid" | "subtle";

export interface BadgeProps extends JSX.HTMLAttributes<HTMLSpanElement> {
  children: ComponentChildren;
  /** The status colours Notice and Toast use (`neutral`: navy on light grey). */
  tone?: BadgeTone;
  variant?: BadgeVariant;
  /** A decorative icon before the text: the words carry the meaning. */
  icon?: IconName;
}

/** A short status label: a pill in one of the shared status tones. */
const Badge = ({
  children,
  tone = "neutral",
  variant = "solid",
  icon,
  class: className,
  ...props
}: BadgeProps) => (
  <span
    class={[
      "badge",
      `badge--${tone}`,
      variant === "subtle" ? "badge--subtle" : "",
      typeof className === "string" ? className : "",
    ]
      .filter(Boolean)
      .join(" ")}
    {...props}
  >
    {icon && <Icon icon={icon} size="small" class="badge__icon" />}
    {children}
  </span>
);

export default Badge;
