import type { JSX } from "preact";
import { forwardRef } from "preact/compat";
import type { IconName } from "../Icon/Icon";
import Icon from "../Icon/Icon";

export interface IconButtonProps
  extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "ref"> {
  icon: IconName;
  "aria-label": string;
  size?: "small" | "medium" | "large" | "x-large";
  /**
   * - "ghost" (the default): no fill until hovered;
   * - "filled": a turquoise square, for a map control;
   * - "subtle": a light grey circle drawn at 2.25rem, for a panel's Close or collapse button;
   *   its hit area is still at least --tap-min (44px on touch screens).
   */
  variant?: "ghost" | "filled" | "subtle";
}

/** The ref is the underlying `<button>`, so callers can move focus to it. */
const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ icon, size = "medium", variant = "ghost", class: cls, className, ...props }, ref) => (
    <button
      type="button"
      ref={ref}
      class={["icon-button", `icon-button--${variant}`, cls, className]
        .filter((c): c is string => typeof c === "string" && c !== "")
        .join(" ")}
      {...props}
    >
      <Icon icon={icon} size={size} />
    </button>
  ),
);

IconButton.displayName = "IconButton";
export default IconButton;
