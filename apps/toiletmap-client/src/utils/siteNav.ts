/**
 * The site's main navigation: the one list every page's header shows (via SiteChrome).
 * Safe to import from both the worker and browser islands.
 */
import { defaultFooterLinks, type FooterLink, type NavLink } from "toiletmap-design-system";
import { ADMIN_LINK_COOKIE, SIGNED_IN_COOKIE } from "./session";

export interface SiteNavOptions {
  isAuthenticated: boolean;
  /**
   * The visitor has the admin-link flag (ADMIN_LINK_COOKIE): adds "Admin" when signed in. It
   * only shows the link; the admin tool checks access itself.
   */
  isAdmin?: boolean;
  /** Where "Sign in" goes: `/auth/login`, with a returnTo when the page wants one (loginHref). */
  signInHref: string;
}

/** The signed-in visitor's private contributions page (src/pages/contributions.astro). */
export const CONTRIBUTIONS_PATH = "/contributions";

/** The site's way into the admin tool: a redirect to the server's /admin (src/pages/admin.ts). */
export const ADMIN_PATH = "/admin";

/** The blog lives at /posts; "Blog" is the label people know. */
export const BLOG_PATH = "/posts";

export function siteNavLinks({
  isAuthenticated,
  isAdmin = false,
  signInHref,
}: SiteNavOptions): NavLink[] {
  return [
    { href: "/about", label: "About" },
    { href: BLOG_PATH, label: "Blog" },
    { href: "/contact", label: "Contact" },
    { href: "/feedback", label: "Feedback" },
    // Signed in: their own contributions, with the plain links rather than beside the button.
    ...(isAuthenticated ? [{ href: CONTRIBUTIONS_PATH, label: "Contributions" }] : []),
    // Signed-in admins: the admin tool, next to it. The flag alone, signed out, shows nothing.
    ...(isAuthenticated && isAdmin ? [{ href: ADMIN_PATH, label: "Admin" }] : []),
    { href: "/loos/add", label: "Add a toilet", button: true },
    isAuthenticated
      ? { href: "/auth/logout", label: "Sign out" }
      : { href: signInHref, label: "Sign in" },
  ];
}

/** The feedback page (src/pages/feedback.astro). */
export const FEEDBACK_LINK: FooterLink = { href: "/feedback", label: "Feedback" };

/**
 * The footer's links: the design system's defaults with Feedback after the privacy policy.
 * (Map pages' small-screen menu gets the plain defaults: Feedback is already in the nav.)
 */
export function siteFooterLinks(): FooterLink[] {
  const links = defaultFooterLinks.filter((link) => link.href !== FEEDBACK_LINK.href);
  const privacy = links.findIndex((link) => link.href === "/privacy");
  links.splice(privacy + 1, 0, FEEDBACK_LINK);
  return links;
}

/**
 * Whether a `document.cookie` string holds the cookie `name` with a non-empty value. For the
 * value-less, non-httpOnly flags set at sign-in (see src/utils/session.ts), which the header
 * reads on prerendered pages; they decide nothing about access.
 */
function hasFlagCookie(cookieString: string | null | undefined, name: string): boolean {
  if (!cookieString) return false;
  return cookieString.split(";").some((part) => {
    const [cookieName, ...rest] = part.trim().split("=");
    return cookieName === name && rest.join("=").trim().length > 0;
  });
}

/**
 * Whether a `document.cookie` string holds a signed-in session: the `signed_in` flag. For the
 * header's Sign in / Sign out link on prerendered pages, and {@link sessionEndedSinceLoad}.
 */
export function hasSessionCookie(cookieString: string | null | undefined): boolean {
  return hasFlagCookie(cookieString, SIGNED_IN_COOKIE);
}

/** Whether a `document.cookie` string holds the admin-link flag, for the header's "Admin" link. */
export function hasAdminLinkCookie(cookieString: string | null | undefined): boolean {
  return hasFlagCookie(cookieString, ADMIN_LINK_COOKIE);
}

/**
 * Whether a visitor who was signed in when the page loaded has lost their session since: the
 * `signed_in` flag expires with the access token, and there is no refresh. A write sent now
 * would go without a token and be queued as anonymous, so contribution forms ask the visitor to
 * sign in again instead of sending it.
 */
export function sessionEndedSinceLoad(signedInAtLoad: boolean): boolean {
  return signedInAtLoad && typeof document !== "undefined" && !hasSessionCookie(document.cookie);
}
