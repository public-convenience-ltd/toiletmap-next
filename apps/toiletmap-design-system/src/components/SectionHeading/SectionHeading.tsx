import type { ComponentChildren, JSX } from "preact";

export interface SectionHeadingProps extends Omit<JSX.HTMLAttributes<HTMLHeadingElement>, "level"> {
  children: ComponentChildren;
  /** The heading level in the page outline; the look is the same at every level. Default 3. */
  level?: 2 | 3 | 4 | 5 | 6;
}

/**
 * A section label inside a panel or card ("Opening hours", "Facilities"): small, bold,
 * uppercase and tracked, so it stands apart from the body by style rather than size.
 */
const SectionHeading = ({
  children,
  level = 3,
  class: className,
  ...props
}: SectionHeadingProps) => {
  const Tag = `h${level}` as const;
  return (
    <Tag
      class={`section-heading${typeof className === "string" && className ? ` ${className}` : ""}`}
      {...props}
    >
      {children}
    </Tag>
  );
};

export default SectionHeading;
