import type { ComponentChildren, JSX, Ref } from "preact";
import { forwardRef } from "preact/compat";

// Shared visual props — separate from element-specific attrs
interface ButtonBaseProps {
  /** "destructive" is a primary action that deletes or discards something (white on red). */
  variant: "primary" | "secondary" | "destructive";
  children: ComponentChildren;
}

/** Without `href`: a `<button>`. */
export interface ButtonElementProps
  extends ButtonBaseProps,
    Omit<JSX.IntrinsicElements["button"], "children" | "ref" | "className"> {
  href?: never;
  ref?: Ref<HTMLButtonElement>;
}

/** With `href`: an `<a>`. It takes no `type`, so a link cannot pose as a submit button. */
export interface AnchorElementProps
  extends ButtonBaseProps,
    Omit<JSX.IntrinsicElements["a"], "children" | "ref" | "className" | "type"> {
  href: string;
  type?: never;
  ref?: Ref<HTMLAnchorElement>;
}

export type ButtonProps = ButtonElementProps | AnchorElementProps;

/** The button classes, plus any `class` the caller passed. */
const buttonClass = (variant: string, extra: unknown) =>
  [
    "button",
    variant === "secondary" || variant === "destructive" ? `button--${variant}` : "",
    typeof extra === "string" ? extra : "",
  ]
    .filter(Boolean)
    .join(" ");

const renderButton = (props: ButtonProps, ref: Ref<HTMLButtonElement | HTMLAnchorElement>) => {
  if (props.href !== undefined) {
    const { variant, children, class: cls, ...rest } = props;
    return (
      <a ref={ref as Ref<HTMLAnchorElement>} class={buttonClass(variant, cls)} {...rest}>
        {children}
      </a>
    );
  }

  const { variant, children, class: cls, ...rest } = props;
  return (
    <button ref={ref as Ref<HTMLButtonElement>} class={buttonClass(variant, cls)} {...rest}>
      {children}
    </button>
  );
};

/**
 * A link when it has `href`, otherwise a `<button>`. The ref is the rendered `<button>` or
 * `<a>`, so callers can move focus to it (e.g. back to the control that opened a panel).
 */
const Button = forwardRef(renderButton as never) as unknown as {
  (props: ButtonProps): JSX.Element;
  displayName?: string;
};

Button.displayName = "Button";
export default Button;
