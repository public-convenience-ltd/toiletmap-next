import type { ErrorResponse } from "../common/responses";
import type { Env } from "../types";
import { errorForLog, logger } from "../utils/logger";

/**
 * Who may suggest changes to the map: the contributor-access setting, which an operator
 * changes without a deploy. It is read from the `SETTINGS` KV namespace, key
 * {@link CONTRIBUTOR_ACCESS_KEY}, beside the write kill switch (`write_mode`,
 * services/write-mode.ts):
 *
 * - `account` (the default): an add, edit, report or restore needs an account. Without one
 *   it is refused (401 `sign_in_required`) before anything is queued. Verifying a toilet
 *   stays open to everyone.
 * - `anonymous`: anyone may suggest a change; one from a caller who is not signed in is
 *   queued for moderation (202).
 *
 * Unlike `write_mode` it fails closed: no binding, no key, an unrecognised value or a KV
 * read that fails all mean `account`. Signed-in callers are treated the same in both
 * modes. `decideWrite` (services/loo-write/write-pipeline.ts) applies it. See
 * docs/write-safety.md and docs/runbooks/kill-switch.md.
 */
export type ContributorAccess = "account" | "anonymous";

export const CONTRIBUTOR_ACCESS_KEY = "contributor_access";

/** The mode when nothing (or nothing readable) says otherwise. */
export const DEFAULT_CONTRIBUTOR_ACCESS: ContributorAccess = "account";

/** How long an isolate keeps the value it read, as for `write_mode`. */
export const CONTRIBUTOR_ACCESS_CACHE_MS = 10_000;

/** The part of a KV binding this module uses. */
type SettingsStore = Pick<KVNamespace, "get">;

const VALUES: Record<string, ContributorAccess> = {
  account: "account",
  anonymous: "anonymous",
};

/**
 * Parses a stored value. A missing or empty value is `account`; so is an unrecognised one,
 * which is logged (an operator who mistyped `anonymous` keeps the safer mode).
 */
export const parseContributorAccess = (value: string | null | undefined): ContributorAccess => {
  const normalised = value?.trim().toLowerCase() ?? "";
  if (normalised === "") return DEFAULT_CONTRIBUTOR_ACCESS;
  const access = VALUES[normalised];
  if (access) return access;
  logger.error("Unrecognised contributor_access in SETTINGS; treating it as account", {
    value: normalised.slice(0, 40),
  });
  return DEFAULT_CONTRIBUTOR_ACCESS;
};

type CacheEntry = { store: SettingsStore; access: ContributorAccess; at: number };

/** One slot per isolate; a different binding object (a test's fake) misses it. */
let cache: CacheEntry | null = null;

/**
 * The current contributor access. No `SETTINGS` binding (previews) means `account`. The value
 * is cached per isolate for {@link CONTRIBUTOR_ACCESS_CACHE_MS}. If KV cannot be read the
 * answer is `account` (logged), whatever was read before: a KV outage never opens the map to
 * anonymous changes.
 */
export const getContributorAccess = async (
  env: Pick<Env, "SETTINGS">,
  now: () => number = Date.now,
): Promise<ContributorAccess> => {
  const store = env.SETTINGS;
  if (!store) return DEFAULT_CONTRIBUTOR_ACCESS;
  const at = now();
  if (cache && cache.store === store && at - cache.at < CONTRIBUTOR_ACCESS_CACHE_MS) {
    return cache.access;
  }

  try {
    const access = parseContributorAccess(await store.get(CONTRIBUTOR_ACCESS_KEY));
    cache = { store, access, at };
    return access;
  } catch (error) {
    logger.error("Could not read contributor_access from SETTINGS; treating it as account", {
      error: errorForLog(error),
    });
    return DEFAULT_CONTRIBUTOR_ACCESS;
  }
};

/**
 * Why a write from a caller who is not signed in was refused in `account` mode
 * (`contributorRefusal` in services/loo-write/write-pipeline.ts):
 * - `sign_in_required`: no credentials were sent (401);
 * - `session_expired`: a cookie session was sent whose access token no longer verifies, so
 *   it was cleared (401);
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

export const __contributorAccessTestUtils = {
  reset: () => {
    cache = null;
  },
};
