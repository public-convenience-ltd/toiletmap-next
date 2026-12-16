import type { ComponentChildren } from "preact";
import VisuallyHidden from "../../utilities/VisuallyHidden/VisuallyHidden";
import Button from "../Button/Button";
import type { FooterLink } from "../Footer/Footer";
import { externalLinkProps } from "../Footer/Footer";
import Icon from "../Icon/Icon";

export interface NavLink {
  href: string;
  label: string;
  /** Renders as a primary Button instead of a plain link */
  button?: boolean;
  /**
   * Shows a small dot after the label, for something new behind the link. This text is its
   * meaning for screen readers (read after the label, in brackets); the dot itself is hidden
   * from them.
   */
  dot?: string;
}

/** A link's label, with its dot when it has one. */
const linkLabel = ({ label, dot }: NavLink) =>
  dot ? (
    <>
      {label}
      <span class="header__dot" aria-hidden="true" />
      <VisuallyHidden as="span"> ({dot})</VisuallyHidden>
    </>
  ) : (
    label
  );

interface MainMenuProps {
  links?: NavLink[];
  /**
   * Smaller links listed under the main ones, e.g. the footer's links on
   * pages that hide the footer on small screens.
   */
  secondaryLinks?: FooterLink[];
  onLinkClick?: () => void;
  children?: ComponentChildren;
}

const defaultLinks: NavLink[] = [
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
  { href: "/posts", label: "Blog" },
  { href: "/loos/add", label: "Add a toilet" },
];

const MainMenu = ({
  links = defaultLinks,
  secondaryLinks,
  onLinkClick,
  children,
}: MainMenuProps) => (
  <div class="header__nav-wrapper">
    <ul class="header__nav">
      {links.map((link) => (
        <li key={link.href}>
          {link.button ? (
            <Button variant="primary" href={link.href} onClick={onLinkClick}>
              {linkLabel(link)}
            </Button>
          ) : (
            <a class="header__link" href={link.href} onClick={onLinkClick}>
              {linkLabel(link)}
            </a>
          )}
        </li>
      ))}
    </ul>
    {secondaryLinks && secondaryLinks.length > 0 && (
      <ul class="header__nav header__nav--secondary">
        {secondaryLinks.map(({ href, label, external, icon }) => (
          <li key={href}>
            <a
              class="header__link"
              href={href}
              onClick={onLinkClick}
              {...externalLinkProps(external)}
            >
              <span>{label}</span>
              {icon && <Icon icon={icon} size="medium" />}
            </a>
          </li>
        ))}
      </ul>
    )}
    {children}
  </div>
);

export default MainMenu;
