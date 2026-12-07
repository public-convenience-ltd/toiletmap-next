/**
 * What the Auth0 Management API says about a user right now: their
 * permissions and whether they are blocked. The access rules that use these
 * answers are in `access.ts`.
 *
 * Five in-isolate caches:
 * - `permissionCache` and `blockedCache`: answers reused for
 *   `MANAGEMENT_CACHE_TTL_MS` (a failed block lookup for
 *   `FAILED_LOOKUP_CACHE_TTL_MS`);
 * - `lastGoodPermissions` and `lastGoodBlocked`: the last good answers, kept
 *   for `PERMISSION_GRACE_MS` for admin access during an Auth0 outage;
 * - `managementClientCache`: one Management API client per tenant and app.
 */
import { Auth0ManagementClient, hasAuth0ManagementConfig } from "../services/auth0/management";
import type { Env } from "../types";
import { logger } from "../utils/logger";

/** How long one Management API answer about a user (permissions, block status) is reused. */
const MANAGEMENT_CACHE_TTL_MS = 60 * 1000; // 60 seconds

/**
 * How long a failed block lookup is remembered. The user's changes are
 * queued meanwhile; the short wait stops every write during an Auth0 outage
 * or 429 from calling the Management API again.
 */
const FAILED_LOOKUP_CACHE_TTL_MS = 10 * 1000; // 10 seconds

/**
 * How long after the last good Management API answer about a user's
 * permissions it may still be used when a fresh lookup fails (an Auth0 outage
 * or 429). After that, admin access is denied until Auth0 answers again.
 */
const PERMISSION_GRACE_MS = 5 * 60 * 1000; // 5 minutes

type CacheEntry<T> = { value: T; expiresAt: number };

/** The user's current permission names, as the Auth0 Management API reports them. */
const permissionCache = new Map<string, CacheEntry<ReadonlySet<string>>>();

/** Whether Auth0 reports the user as blocked; `null` while a failed lookup is remembered. */
const blockedCache = new Map<string, CacheEntry<boolean | null>>();

/** The last permissions Auth0 confirmed for each user, kept for the grace period. */
const lastGoodPermissions = new Map<string, CacheEntry<ReadonlySet<string>>>();

/**
 * The last block status Auth0 confirmed for each user, kept for the same
 * grace period. Only admin access uses it (see `checkAdminAccess`): whether
 * a write goes live never does, so writes keep failing closed.
 */
const lastGoodBlocked = new Map<string, CacheEntry<boolean>>();

const managementClientCache = new Map<string, Auth0ManagementClient>();

const readCache = <T>(cache: Map<string, CacheEntry<T>>, userId: string): T | undefined => {
  const entry = cache.get(userId);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(userId);
    return undefined;
  }
  return entry.value;
};

const writeCache = <T>(
  cache: Map<string, CacheEntry<T>>,
  userId: string,
  value: T,
  ttlMs = MANAGEMENT_CACHE_TTL_MS,
): void => {
  cache.set(userId, { value, expiresAt: Date.now() + ttlMs });
};

const getCacheKey = (env: Env) => `${env.AUTH0_ISSUER_BASE_URL}|${env.AUTH0_MANAGEMENT_CLIENT_ID}`;

/** The Management API client, or `null` when it is not configured or could not be set up. */
export const getManagementClient = (env: Env): Auth0ManagementClient | null => {
  if (!hasAuth0ManagementConfig(env)) {
    return null;
  }
  const cacheKey = getCacheKey(env);
  const existing = managementClientCache.get(cacheKey);
  if (existing) {
    return existing;
  }
  try {
    const client = Auth0ManagementClient.fromEnv(env);
    if (client) {
      managementClientCache.set(cacheKey, client);
    }
    return client;
  } catch (error) {
    logger.error("Failed to initialize Auth0 management client", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};

/**
 * Whether the Auth0 Management API may be skipped: only in local development
 * (`ENVIRONMENT=development`) without Management credentials. Every other
 * environment, previews included, fails closed: missing credentials or a
 * failed lookup never count as "not blocked" or "still an admin".
 */
export const managementOptional = (env: Env): boolean =>
  env.ENVIRONMENT === "development" && !hasAuth0ManagementConfig(env);

let missingManagementConfigLogged = false;

const logMissingManagementConfig = (env: Env) => {
  if (missingManagementConfigLogged) return;
  missingManagementConfigLogged = true;
  logger.error(
    "Auth0 Management API is not configured outside development; queueing every signed-in change and denying admin access. Set AUTH0_MANAGEMENT_CLIENT_ID and AUTH0_MANAGEMENT_CLIENT_SECRET (previews get them from the PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID and PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET GitHub secrets)",
    { environment: env.ENVIRONMENT ?? null },
  );
};

/**
 * Fetches the user's current permissions from the Auth0 Management API and
 * caches them. `null` when they cannot be confirmed: the API is not
 * configured, or the lookup failed and the last good answer is older than
 * {@link PERMISSION_GRACE_MS}.
 */
const refreshPermissions = async (
  env: Env,
  userId: string,
): Promise<ReadonlySet<string> | null> => {
  const client = getManagementClient(env);
  if (!client) {
    if (!hasAuth0ManagementConfig(env)) logMissingManagementConfig(env);
    return null;
  }
  try {
    const records = await client.getUserPermissions(userId);
    const permissions = new Set(records.map((record) => record.permission_name));
    writeCache(permissionCache, userId, permissions);
    writeCache(lastGoodPermissions, userId, permissions, PERMISSION_GRACE_MS);
    return permissions;
  } catch (error) {
    const fallback = readCache(lastGoodPermissions, userId) ?? null;
    logger.warn("Failed to refresh user permissions", {
      usingLastGoodAnswer: fallback !== null,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
};

/**
 * The user's current permissions: the cached answer, or a fresh lookup (see
 * {@link refreshPermissions}). `null` when they cannot be confirmed.
 */
export const lookUpPermissions = async (
  env: Env,
  userId: string,
): Promise<ReadonlySet<string> | null> =>
  readCache(permissionCache, userId) ?? (await refreshPermissions(env, userId));

/** Drops the cached permissions, so the next check asks Auth0 again. */
export const forgetPermissions = (userId: string): void => {
  permissionCache.delete(userId);
};

/**
 * Whether Auth0 has blocked the user, looked up once per user per 60s.
 * `false` only in local development without Management credentials; `null`
 * when the answer cannot be confirmed, including any other environment
 * (production, preview, or ENVIRONMENT unset) missing its Management API
 * secrets.
 *
 * With `withGrace`, a failed lookup falls back to the last answer Auth0 gave
 * within {@link PERMISSION_GRACE_MS} (admin access only).
 */
export const isBlocked = async (
  env: Env,
  userId: string,
  { withGrace = false }: { withGrace?: boolean } = {},
): Promise<boolean | null> => {
  const blocked = await lookUpBlocked(env, userId);
  if (blocked !== null || !withGrace) return blocked;
  return readCache(lastGoodBlocked, userId) ?? null;
};

const lookUpBlocked = async (env: Env, userId: string): Promise<boolean | null> => {
  if (managementOptional(env)) return false;
  const cached = readCache(blockedCache, userId);
  if (cached !== undefined) return cached;
  if (!hasAuth0ManagementConfig(env)) {
    logMissingManagementConfig(env);
    return null;
  }

  const client = getManagementClient(env);
  if (!client) return null; // Configured but failed to initialise (already logged).
  try {
    const blocked = await client.isUserBlocked(userId);
    writeCache(blockedCache, userId, blocked);
    writeCache(lastGoodBlocked, userId, blocked, PERMISSION_GRACE_MS);
    return blocked;
  } catch (error) {
    writeCache(blockedCache, userId, null, FAILED_LOOKUP_CACHE_TTL_MS);
    logger.error("Failed to check whether user is blocked; queueing their change", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};

export const __adminRoleTestUtils = {
  clearPermissionCache: () => {
    permissionCache.clear();
    lastGoodPermissions.clear();
  },
  clearBlockedCache: () => {
    blockedCache.clear();
    lastGoodBlocked.clear();
  },
  clearManagementClientCache: () => managementClientCache.clear(),
};
