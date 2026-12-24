import { jwtSubject } from "../utils/returnTo";
import { ACCESS_TOKEN_COOKIE, type CookieReader } from "../utils/session";

/** Hashed with the `sub`, so the key is only ever this site's, not a plain hash of the sub. */
const KEY_PREFIX = "toiletmap-pending-notice:";

/**
 * Whose "You suggested a change" notices the visitor sees (`readPendingChange` in
 * src/api/reports.ts): the first 16 hex characters of SHA-256 over a fixed prefix and the
 * access token's `sub`, or null when there is no token or it has no `sub` (signed out). The
 * token is decoded WITHOUT verifying it, as `jwtExpiry` does: the key only matches notices
 * on one device. It is not a credential, and is never sent to the API or logged.
 */
export async function pendingAccountKey(cookies: CookieReader): Promise<string | null> {
  const sub = jwtSubject(cookies.get(ACCESS_TOKEN_COOKIE)?.value);
  if (!sub) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY_PREFIX + sub));
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
