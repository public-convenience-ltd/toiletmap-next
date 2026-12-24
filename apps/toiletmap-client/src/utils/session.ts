/**
 * The name a sign-in cookie has in this build: `__Host-<name>`, which a browser accepts only
 * from this exact host (Secure, Path=/, no Domain), so no other subdomain can plant one.
 * `astro dev` serves http://localhost, where browsers refuse the prefix, and keeps the plain
 * name. Fixed at build time, so the worker and page scripts always agree, and a deployed build
 * never reads the plain name. Setting or deleting one needs `secure: true` and `path: "/"`.
 */
export const hostCookieName = (name: string): string =>
  import.meta.env.DEV ? name : `__Host-${name}`;

/** The Auth0 access token (httpOnly): the session's only credential. */
export const ACCESS_TOKEN_COOKIE = hostCookieName("access_token");

/** The sign-in's `state` and `nonce` (short-lived, httpOnly), between /auth/login and /auth/callback. */
export const AUTH_STATE_COOKIE = hostCookieName("auth_state");
export const AUTH_NONCE_COOKIE = hostCookieName("auth_nonce");

/**
 * The signed-in flag cookie. Sign-in (src/pages/auth/callback.ts) sets it next to the httpOnly
 * token cookies so pages, including prerendered ones read in the browser, can show "Sign out"
 * instead of "Sign in". It holds no data (always {@link SIGNED_IN_VALUE}): no name, email or
 * sub is ever readable by page JavaScript. It decides nothing about access; the API checks the
 * token on every request.
 *
 * Safe to import from both the worker and browser islands.
 */
export const SIGNED_IN_COOKIE = hostCookieName("signed_in");
export const SIGNED_IN_VALUE = "1";

/**
 * The admin-link flag cookie: set at sign-in, like {@link SIGNED_IN_COOKIE} and with the same
 * options, only when the access token carries the admin permission (hasAdminPermission in
 * src/utils/permissions.ts); deleted otherwise. It holds no data (always
 * {@link SIGNED_IN_VALUE}) and only shows an "Admin" link in the menu (siteNavLinks). It decides
 * nothing about access: the admin tool checks every request itself, with Auth0.
 */
export const ADMIN_LINK_COOKIE = hostCookieName("admin_link");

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
