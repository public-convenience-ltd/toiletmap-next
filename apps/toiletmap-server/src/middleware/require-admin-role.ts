import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { clearSessionCookies } from "../auth/session";
import { ADMIN_PERMISSION } from "../common/permissions";
import { Auth0ManagementClient, hasAuth0ManagementConfig } from "../services/auth0/management";
import type { AppVariables, Env, RequestUser } from "../types";
import { logger } from "../utils/logger";

export const hasAdminRole = (user?: RequestUser | null): boolean => {
  if (!user) return false;
  const permissions = Array.isArray(user.permissions) ? user.permissions : [];
  return permissions.includes(ADMIN_PERMISSION);
};

/** How long one Management API answer about a user (permissions, block status) is reused. */
const MANAGEMENT_CACHE_TTL_MS = 60 * 1000; // 60 seconds

/**
 * How long a failed block lookup is remembered. The user's changes are
 * queued meanwhile; the short wait stops every write during an Auth0 outage
 * or 429 from calling the Management API again.
 */
const FAILED_LOOKUP_CACHE_TTL_MS = 10 * 1000; // 10 seconds

type CacheEntry<T> = { value: T; expiresAt: number };

/** The user's current permission names, as the Auth0 Management API reports them. */
const permissionCache = new Map<string, CacheEntry<ReadonlySet<string>>>();

/** Whether Auth0 reports the user as blocked; `null` while a failed lookup is remembered. */
const blockedCache = new Map<string, CacheEntry<boolean | null>>();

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

const managementClientCache = new Map<string, Auth0ManagementClient>();

const getCacheKey = (env: Env) => `${env.AUTH0_ISSUER_BASE_URL}|${env.AUTH0_MANAGEMENT_CLIENT_ID}`;

const getManagementClient = (env: Env): Auth0ManagementClient | null => {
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
 * How long after the last good Management API answer about a user's
 * permissions it may still be used when a fresh lookup fails (an Auth0 outage
 * or 429). After that, admin access is denied until Auth0 answers again.
 */
const PERMISSION_GRACE_MS = 5 * 60 * 1000; // 5 minutes

/** The last permissions Auth0 confirmed for each user, kept for the grace period. */
const lastGoodPermissions = new Map<string, CacheEntry<ReadonlySet<string>>>();

/**
 * The last block status Auth0 confirmed for each user, kept for the same
 * grace period. Only admin access uses it (see {@link checkAdminAccess}):
 * whether a write goes live never does, so writes keep failing closed.
 */
const lastGoodBlocked = new Map<string, CacheEntry<boolean>>();

/**
 * Whether the Auth0 Management API may be skipped: only in local development
 * (`ENVIRONMENT=development`) without Management credentials. Every other
 * environment, previews included, fails closed: missing credentials or a
 * failed lookup never count as "not blocked" or "still an admin".
 */
const managementOptional = (env: Env): boolean =>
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

const tokenPermissions = (user: RequestUser): string[] =>
  Array.isArray(user.permissions) ? user.permissions : [];

/**
 * A machine-to-machine (client-credentials) token. Its subject is an Auth0
 * application, not a user, so there is nobody to look up or block.
 */
const isClientCredentialsToken = (user: RequestUser): boolean =>
  user.gty === "client-credentials" || user.sub.endsWith("@clients");

type PermissionCheck = {
  /** The wanted permissions the user holds right now. */
  granted: Set<string>;
  /** Auth0 could not confirm the token's permissions (outage or missing config). */
  unconfirmed: boolean;
};

/**
 * Which of `wanted` the user holds right now: the token must carry the
 * permission and Auth0 must still grant it (looked up once per user per
 * 60s), so a revocation takes effect within a minute rather than when the
 * token expires. When Auth0 cannot confirm it, the permission is denied,
 * except in local development without Management credentials (token claims
 * only) and for machine-to-machine tokens (their grants are the claims).
 */
const currentPermissions = async (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
  user: RequestUser,
  wanted: readonly string[],
): Promise<PermissionCheck> => {
  const claimed = wanted.filter((permission) => tokenPermissions(user).includes(permission));
  if (claimed.length === 0) return { granted: new Set(), unconfirmed: false };
  if (isClientCredentialsToken(user) || managementOptional(c.env)) {
    return { granted: new Set(claimed), unconfirmed: false };
  }

  const current =
    readCache(permissionCache, user.sub) ?? (await refreshPermissions(c.env, user.sub));
  if (current === null) return { granted: new Set(), unconfirmed: true };
  return {
    granted: new Set(claimed.filter((permission) => current.has(permission))),
    unconfirmed: false,
  };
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
const isBlocked = async (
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

/**
 * Whether `user` may write loo data directly (create, edit, report, restore)
 * rather than having the change queued for moderation. Anyone signed in may,
 * unless they are blocked in Auth0. Queued instead:
 * - anonymous callers;
 * - blocked users, and users whose block status cannot be confirmed (when in
 *   doubt the change goes to a moderator, never straight to the map). This
 *   includes admins: during an Auth0 Management outage their API edits are
 *   queued too, and they can approve them in /admin/pending;
 * - machine-to-machine tokens, unless the token carries `access:admin`.
 */
export const canWriteDirectly = async (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
  user: RequestUser | null | undefined,
): Promise<boolean> => {
  if (!user) return false;
  if (isClientCredentialsToken(user)) return hasAdminRole(user);
  return (await isBlocked(c.env, user.sub)) === false;
};

type AdminAccess = {
  allowed: boolean;
  /** Auth0 confirmed the user is not an admin, or is blocked (not merely unreachable). */
  confirmedDenied: boolean;
};

/**
 * Whether `user` is an admin right now: the token claims `access:admin`,
 * Auth0 still grants it (see {@link currentPermissions}) and Auth0 does not
 * report the user as blocked. Both lookups are cached per user for 60s, and
 * during an Auth0 outage both fall back to the last good answer for up to
 * {@link PERMISSION_GRACE_MS}; after that, access is denied.
 */
const checkAdminAccess = async (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
  user: RequestUser,
): Promise<AdminAccess> => {
  const { granted, unconfirmed } = await currentPermissions(c, user, [ADMIN_PERMISSION]);
  if (!granted.has(ADMIN_PERMISSION)) {
    return { allowed: false, confirmedDenied: !unconfirmed };
  }
  if (isClientCredentialsToken(user)) return { allowed: true, confirmedDenied: false };

  const blocked = await isBlocked(c.env, user.sub, { withGrace: true });
  if (blocked !== false) {
    logger.warn("Admin access denied: user is blocked or their block status is unknown", {
      blocked,
    });
    return { allowed: false, confirmedDenied: blocked === true };
  }
  return { allowed: true, confirmedDenied: false };
};

/**
 * Whether the caller is a confirmed admin (see {@link checkAdminAccess}),
 * for admin-only extras on public API routes such as contributor names in
 * reports. Unlike {@link hasAdminRole} it does not trust the token alone, so
 * a revoked or blocked admin loses them within a minute rather than when
 * their token expires. Only a token that claims `access:admin` costs a
 * Management API lookup.
 */
export const isConfirmedAdmin = async (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
  user: RequestUser | null | undefined,
): Promise<boolean> => {
  if (!user || !hasAdminRole(user)) return false;
  return (await checkAdminAccess(c, user)).allowed;
};

/**
 * Why admin access was denied:
 * - `not_admin`: the token or Auth0 says the user is not an admin, or Auth0
 *   reports them as blocked. The session is cleared.
 * - `not_configured`: Auth0 could not be asked, because this deployment has no
 *   Management API credentials (a preview without its secrets, say), or the
 *   Management client could not be set up from them.
 * - `unreachable`: Auth0 did not answer, and the last good answer is older
 *   than the grace period.
 * In the last two cases the user may well be an admin, so the session is kept.
 */
export type AdminDenialReason = "not_admin" | "not_configured" | "unreachable";

type UnauthorizedHandler = (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
  reason: AdminDenialReason,
) => Response | Promise<Response>;

interface AdminRoleOptions {
  unauthorizedResponse?: UnauthorizedHandler;
}

/**
 * Middleware to require admin role permissions.
 * Must be used after requireAuth middleware.
 *
 * The user must hold `access:admin` now (Auth0 Management API, see
 * {@link currentPermissions}) and must not be blocked in Auth0, so a blocked
 * admin can no longer approve or reject queued changes. When Auth0 confirms
 * the user is not an admin, or is blocked, the session is cleared; when it
 * cannot answer (an outage past the grace period, or no Management
 * credentials outside development), access is denied but the session is kept,
 * and the handler is told why (see {@link AdminDenialReason}) so it does not
 * tell an admin they are not one.
 */
export const requireAdminRole = (options?: AdminRoleOptions) =>
  createMiddleware<{ Variables: AppVariables; Bindings: Env }>(async (c, next) => {
    const user = c.get("user");

    if (!user) {
      return c.json({ message: "Unauthorized" }, 401);
    }

    const { allowed, confirmedDenied } = await checkAdminAccess(c, user);

    if (!allowed) {
      permissionCache.delete(user.sub);
      if (confirmedDenied) {
        clearSessionCookies(c);
      }
      // A client that could not be set up counts as not configured: that is a
      // settings problem, not Auth0 being down.
      const reason: AdminDenialReason = confirmedDenied
        ? "not_admin"
        : getManagementClient(c.env)
          ? "unreachable"
          : "not_configured";
      if (options?.unauthorizedResponse) {
        return options.unauthorizedResponse(c, reason);
      }
      const message =
        reason === "not_admin"
          ? "Forbidden: Admin role required"
          : "Forbidden: Admin access could not be confirmed";
      return c.json({ message }, 403);
    }

    return next();
  });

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
