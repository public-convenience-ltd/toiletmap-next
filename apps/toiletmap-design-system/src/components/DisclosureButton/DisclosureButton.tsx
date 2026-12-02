import type { ComponentChildren, JSX } from "preact";
import { forwardRef } from "preact/compat";
import Icon from "../Icon/Icon";

export interface DisclosureButtonProps
  extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "ref" | "onToggle"> {
  children: ComponentChildren;
  /** Whether what it controls is shown. */
  expanded: boolean;
  /** The id of what it shows and hides (set while that is in the page). */
  controls?: string;
  /** Called with the new state when pressed. */
  onToggle?: (expanded: boolean) => void;
  /** "tertiary" (the default) reads as a link; "secondary" is an outlined pill. */
  variant?: "tertiary" | "secondary";
}

/**
 * A button that shows or hides something below it ("Show more", "Show every day", "Details"):
 * `aria-expanded` says which, and the chevron turns to match. Tap-sized in both variants.
 * The ref is the `<button>`, so focus can be moved to it.
 */
const DisclosureButton = forwardRef<HTMLButtonElement, DisclosureButtonProps>(
  (
    { children, expanded, controls, onToggle, onClick, variant = "tertiary", class: cls, ...props },
    ref,
  ) => (
    <button
      type="button"
      ref={ref}
      class={["button", `button--${variant}`, "disclosure-button", cls]
        .filter((c): c is string => typeof c === "string" && c !== "")
        .join(" ")}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onToggle?.(!expanded);
      }}
      {...props}
    >
      {children}
      <Icon icon="chevron-down" size="small" class="disclosure-button__chevron" />
    </button>
  ),
);

DisclosureButton.displayName = "DisclosureButton";
export default DisclosureButton;
