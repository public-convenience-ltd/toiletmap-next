/**
 * The signed-in flag cookie. Sign-in (src/pages/auth/callback.ts) sets it next to the httpOnly
 * token cookies so pages, including prerendered ones read in the browser, can show "Sign out"
 * instead of "Sign in". It holds no data (always {@link SIGNED_IN_VALUE}): no name, email or
 * sub is ever readable by page JavaScript. It decides nothing about access; the API checks the
 * token on every request.
 *
 * Safe to import from both the worker and browser islands.
 */
export const SIGNED_IN_COOKIE = "signed_in";
export const SIGNED_IN_VALUE = "1";

/**
 * The admin-link flag cookie: set at sign-in, like {@link SIGNED_IN_COOKIE} and with the same
 * options, only when the access token carries the admin permission (hasAdminPermission in
 * src/utils/permissions.ts); deleted otherwise. It holds no data (always
 * {@link SIGNED_IN_VALUE}) and only shows an "Admin" link in the menu (siteNavLinks). It decides
 * nothing about access: the admin tool checks every request itself, with Auth0.
 */
export const ADMIN_LINK_COOKIE = "admin_link";

/** The profile cookie sessions used to have (sub, email, name): deleted at sign-in and sign-out. */
export const LEGACY_USER_INFO_COOKIE = "user_info";

/** Reads the cookies an Astro page sees. */
export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

/** For pages: whether the visitor has the signed-in flag. */
export function hasSignedInFlag(cookies: CookieReader): boolean {
  return !!cookies.get(SIGNED_IN_COOKIE)?.value;
}

/** For pages: whether the visitor has the admin-link flag (only meaningful when signed in). */
export function hasAdminLinkFlag(cookies: CookieReader): boolean {
  return !!cookies.get(ADMIN_LINK_COOKIE)?.value;
}
