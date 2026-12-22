import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { isPublicEnvironment } from "../utils/environment";

/**
 * Admin session: the Auth0 tokens from the sign-in, each in its own httpOnly
 * cookie. Nothing else is stored: the profile (name, email) comes from the
 * verified id_token on every request (see `auth-context.ts`), so no cookie
 * the browser could edit ever feeds the contributor name.
 */
export interface SessionData {
  /** The API access token: the session's only credential. */
  accessToken: string;
  /** The OIDC id_token, used only for profile claims; never a credential. */
  idToken?: string;
}

/**
 * The name a sign-in cookie has in this environment: `__Host-<name>`, which a browser accepts
 * only from this exact host (Secure, Path=/, no Domain), so no other subdomain can plant one.
 * Development runs on http://localhost, where browsers refuse the prefix, and keeps the plain
 * name. Read a cookie by this name only: the plain one is worth nothing outside development.
 */
export const hostCookieName = (c: Context, name: string): string =>
  isPublicEnvironment(c.env) ? `__Host-${name}` : name;

/** The session's cookies, before {@link hostCookieName}. */
const SESSION_COOKIES = ["id_token", "access_token"] as const;

const baseCookieOptions = {
  path: "/",
  httpOnly: true,
  secure: true, // Always true in production/workers
  sameSite: "Lax" as const,
};

/** Seconds until `exp` (a JWT `exp`, in seconds), never negative. */
const secondsUntil = (exp: number, nowMs: number = Date.now()): number =>
  Math.max(0, Math.floor(exp - nowMs / 1000));

export interface SessionCookieInput {
  accessToken: string;
  /** The access token's verified `exp` claim. */
  accessTokenExp: number;
  idToken: string;
  /** The id_token's verified `exp` claim. */
  idTokenExp: number;
}

/**
 * Sets the session cookies. Each lasts no longer than its token: the
 * access_token cookie until the access token expires, the id_token cookie
 * until the earlier of the two (it is no use once the session has ended).
 * Call this only after every step that can fail, so a failure never leaves a
 * half-written session behind.
 */
export function setSessionCookies(
  c: Context,
  data: SessionCookieInput,
  nowMs: number = Date.now(),
) {
  const accessMaxAge = secondsUntil(data.accessTokenExp, nowMs);
  const idMaxAge = Math.min(accessMaxAge, secondsUntil(data.idTokenExp, nowMs));

  setCookie(c, hostCookieName(c, "access_token"), data.accessToken, {
    ...baseCookieOptions,
    maxAge: accessMaxAge,
  });
  setCookie(c, hostCookieName(c, "id_token"), data.idToken, {
    ...baseCookieOptions,
    maxAge: idMaxAge,
  });
}

/**
 * Clears all session cookies, by their plain names too: sessions from before the `__Host-`
 * prefix had those.
 */
export function clearSessionCookies(c: Context) {
  for (const name of SESSION_COOKIES) {
    for (const each of new Set([hostCookieName(c, name), name])) {
      deleteCookie(c, each, baseCookieOptions);
    }
  }
}

/**
 * Gets session data from request cookies: `null` without an access token.
 */
export function getSession(c: Context): SessionData | null {
  const accessToken = getCookie(c, hostCookieName(c, "access_token"));
  if (!accessToken) {
    return null;
  }
  const idToken = getCookie(c, hostCookieName(c, "id_token"));
  return idToken ? { accessToken, idToken } : { accessToken };
}

/** Whether the request carries any session cookie (used by the CSRF check). */
export function hasSessionCookie(c: Context): boolean {
  return SESSION_COOKIES.some((name) => Boolean(getCookie(c, hostCookieName(c, name))));
}
