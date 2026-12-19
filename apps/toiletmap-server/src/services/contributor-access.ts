import type { ErrorResponse } from "../common/responses";

/**
 * Adding, editing, reporting or restoring a toilet needs an account. A caller who is not signed
 * in is refused before anything is queued (`contributorRefusal` in
 * services/loo-write/write-pipeline.ts decides, `refuseWithoutAccount` in
 * src/middleware/contributor-access.ts answers). Verifying a toilet and sending feedback need
 * none. See docs/write-safety.md.
 *
 * Why the caller was refused:
 * - `sign_in_required`: no credentials were sent (401);
 * - `session_expired`: a cookie session was sent whose access token no longer verifies, so it
 *   was cleared (401);
 * - `sign_in_unavailable`: credentials were sent, but Auth0's signing keys could not be
 *   fetched to check them (503 with `Retry-After`), so a signed-in person is not told to sign
 *   in again during an Auth0 outage.
 */
export type ContributorRefusal = "sign_in_required" | "session_expired" | "sign_in_unavailable";

/** `Retry-After` (seconds) on a `sign_in_unavailable` refusal. */
export const SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS = 60;

/** The body of each refusal: the code is the refusal itself. */
export const contributorRefusalBody = {
  sign_in_required: {
    error: "sign_in_required",
    message: "Sign in to add or change toilets on the Toilet Map. An account is free.",
  },
  session_expired: {
    error: "session_expired",
    message: "Your sign-in has expired. Sign in again to add or change toilets.",
  },
  sign_in_unavailable: {
    error: "sign_in_unavailable",
    message:
      "We can't check your sign-in just now, so nothing was saved. Please try again in a few minutes.",
  },
} as const satisfies Record<ContributorRefusal, ErrorResponse & { error: ContributorRefusal }>;

/** The HTTP status of each refusal. */
export const contributorRefusalStatus = {
  sign_in_required: 401,
  session_expired: 401,
  sign_in_unavailable: 503,
} as const satisfies Record<ContributorRefusal, 401 | 503>;
