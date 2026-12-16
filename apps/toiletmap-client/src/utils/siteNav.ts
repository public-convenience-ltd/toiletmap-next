/**
 * The site's main navigation: the one list every page's header shows (via SiteChrome).
 * Safe to import from both the worker and browser islands.
 */
import { defaultFooterLinks, type FooterLink, type NavLink } from "toiletmap-design-system";
import { SIGNED_IN_COOKIE } from "./session";

export interface SiteNavOptions {
  isAuthenticated: boolean;
  /** Where "Sign in" goes: `/auth/login`, with a returnTo when the page wants one (loginHref). */
  signInHref: string;
  /**
   * A change the visitor queued has been accepted since they last opened their contributions
   * page (src/api/pendingChanges.ts): "Contributions" shows a dot, read as "new".
   */
  contributionsDot?: boolean;
}

/** What the "Contributions" link's dot says to screen readers. */
const CONTRIBUTIONS_DOT_TEXT = "new";

/** The signed-in visitor's private contributions page (src/pages/contributions.astro). */
export const CONTRIBUTIONS_PATH = "/contributions";

/** The blog lives at /posts; "Blog" is the label people know. */
export const BLOG_PATH = "/posts";

export function siteNavLinks({
  isAuthenticated,
  signInHref,
  contributionsDot = false,
}: SiteNavOptions): NavLink[] {
  return [
    { href: "/about", label: "About" },
    { href: BLOG_PATH, label: "Blog" },
    { href: "/contact", label: "Contact" },
    { href: "/feedback", label: "Feedback" },
    // Signed in: their own contributions, with the plain links rather than beside the button.
    ...(isAuthenticated
      ? [
          {
            href: CONTRIBUTIONS_PATH,
            label: "Contributions",
            ...(contributionsDot ? { dot: CONTRIBUTIONS_DOT_TEXT } : {}),
          },
        ]
      : []),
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
 * Whether a `document.cookie` string holds a signed-in session: the value-less, non-httpOnly
 * `signed_in` flag set at sign-in (see src/utils/session.ts). For the header's Sign in /
 * Sign out link on prerendered pages, and {@link sessionEndedSinceLoad}; it decides nothing
 * about access.
 */
export function hasSessionCookie(cookieString: string | null | undefined): boolean {
  if (!cookieString) return false;
  return cookieString.split(";").some((part) => {
    const [name, ...rest] = part.trim().split("=");
    return name === SIGNED_IN_COOKIE && rest.join("=").trim().length > 0;
  });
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
