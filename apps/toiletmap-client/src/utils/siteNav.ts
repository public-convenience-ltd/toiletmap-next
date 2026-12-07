/**
 * The site's main navigation: the one list every page's header shows (via SiteChrome).
 * Safe to import from both the worker and browser islands.
 */
import { defaultFooterLinks, type FooterLink, type NavLink } from "toiletmap-design-system";
import { SIGNED_IN_COOKIE_NAMES } from "./session";

export interface SiteNavOptions {
  isAuthenticated: boolean;
  /** Where "Sign in" goes: `/auth/login`, with a returnTo when the page wants one (loginHref). */
  signInHref: string;
}

/** The blog lives at /posts (Phase 5 decision); "Blog" is the label people know. */
export const BLOG_PATH = "/posts";

export function siteNavLinks({ isAuthenticated, signInHref }: SiteNavOptions): NavLink[] {
  return [
    { href: "/about", label: "About" },
    { href: BLOG_PATH, label: "Blog" },
    { href: CONTACT_LINK.href, label: CONTACT_LINK.label },
    { href: "/loos/add", label: "Add a toilet", button: true },
    isAuthenticated
      ? { href: "/auth/logout", label: "Sign out" }
      : { href: signInHref, label: "Sign in" },
  ];
}

/**
 * The contact page (src/pages/contact.astro): the CMS text, the email address and the
 * feedback form, in one place. In the header and the footer.
 */
export const CONTACT_LINK: FooterLink = { href: "/contact", label: "Contact us" };

/**
 * The footer's links: the design system's defaults with Contact us after the privacy policy.
 * (Map pages' small-screen menu gets the plain defaults: Contact us is already in the nav.)
 */
export function siteFooterLinks(): FooterLink[] {
  const links = defaultFooterLinks.filter((link) => link.href !== CONTACT_LINK.href);
  const privacy = links.findIndex((link) => link.href === "/privacy");
  links.splice(privacy + 1, 0, CONTACT_LINK);
  return links;
}

/**
 * Whether a `document.cookie` string holds a signed-in session: the value-less, non-httpOnly
 * `signed_in` flag set at sign-in, or a pre-flag session's `user_info` cookie (presence only;
 * see SIGNED_IN_COOKIE_NAMES in src/utils/session.ts). Only for the header's Sign in /
 * Sign out link on prerendered pages; it decides nothing else.
 */
export function hasSessionCookie(cookieString: string | null | undefined): boolean {
  if (!cookieString) return false;
  return cookieString.split(";").some((part) => {
    const [name, ...rest] = part.trim().split("=");
    return SIGNED_IN_COOKIE_NAMES.includes(name ?? "") && rest.join("=").trim().length > 0;
  });
}
