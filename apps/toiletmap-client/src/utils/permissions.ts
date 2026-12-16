import { jwtExpiry } from "./returnTo";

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
