import type { JSX } from "preact";
import { forwardRef } from "preact/compat";

const TextArea = forwardRef<
  HTMLTextAreaElement,
  Omit<JSX.IntrinsicElements["textarea"], "className">
>(({ class: className, ...props }, ref) => (
  <textarea class={`text-area${className ? ` ${className}` : ""}`} ref={ref} {...props} />
));

TextArea.displayName = "TextArea";
export default TextArea;
