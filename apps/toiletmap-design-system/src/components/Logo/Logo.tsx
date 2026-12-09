import type { JSX } from "preact";
import { forwardRef } from "preact/compat";

interface LogoProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "className"> {
  src: string;
  alt?: string;
}

const Logo = forwardRef<HTMLDivElement, LogoProps>(
  ({ src, alt = "Toilet Map", class: className, ...props }, ref) => (
    <div class={`logo${className ? ` ${className}` : ""}`} ref={ref} {...props}>
      <img src={src} alt={alt} />
    </div>
  ),
);

Logo.displayName = "Logo";
export default Logo;
