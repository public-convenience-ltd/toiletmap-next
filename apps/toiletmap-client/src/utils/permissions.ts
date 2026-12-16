import { jwtExpiry, jwtPermissions } from "./returnTo";

/**
 * The permission that opens the admin tool. Mirrors `ADMIN_PERMISSION` in the server's
 * src/common/permissions.ts (client code never imports server code).
 */
const ADMIN_PERMISSION = "access:admin";

/**
 * Whether an access token's holder can expect their changes to go live straight away, when the
 * server can't say (`loadWriteAccess` in src/server/writeAccess.ts asks it first, and falls
 * back to this when it can't answer): a readable JWT whose `exp` is still in the future, so the
 * API will see them as signed in.
 *
 * The token cannot show an Auth0 block, an unconfirmed block status or the kill switch's queue
 * mode; the server's answer does. The token is decoded WITHOUT verifying it: this only chooses
 * the copy ("Your change will go live straight away" or "A moderator will check your change"),
 * never whether a write is allowed (the API decides that on every request, and may still queue
 * it).
 */
export function canWriteDirectlyFromToken(
  accessToken: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const exp = jwtExpiry(accessToken);
  return exp !== null && exp * 1000 > nowMs;
}

/**
 * Whether an access token carries the admin permission, for the admin-link flag set at sign-in
 * (ADMIN_LINK_COOKIE, src/utils/session.ts). Decoded WITHOUT verifying it, and false for a token
 * that can't be read: this only shows a link in the menu, never opens the admin tool, which
 * checks every request itself with Auth0.
 */
export function hasAdminPermission(accessToken: string | null | undefined): boolean {
  return jwtPermissions(accessToken).includes(ADMIN_PERMISSION);
}
