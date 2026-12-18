/**
 * Who can do what: the server's rules for loo writes, admin extras and /admin.
 *
 * | Caller                         | Read      | Loo writes      | /admin              |
 * | ------------------------------ | --------- | --------------- | ------------------- |
 * | Anonymous                      | Yes       | Refused (401)*  | No (sign-in page)   |
 * | Signed in                      | Yes       | Direct          | No (403)            |
 * | Signed in, blocked in Auth0    | Yes       | Queued          | No (403)            |
 * | Signed in, unconfirmed (below) | Yes       | Queued          | No (403)            |
 * | Machine-to-machine token       | Yes       | Queued          | No (403)            |
 * | M2M token with `access:admin`  | + extras  | Direct          | Yes (claim trusted) |
 * | Admin (see `checkAdminAccess`) | + extras  | Direct          | Yes                 |
 *
 * - "Queued" means a pending change for a moderator (202). Verifying a loo is
 *   open to everyone and never queued. Details: docs/write-safety.md.
 * - * Queued instead when `contributor_access` in SETTINGS is `anonymous`
 *   (`contributorRefusal` in services/loo-write/write-pipeline.ts decides).
 * - "Unconfirmed": the Auth0 Management API lookup failed, or this is not
 *   local development and there are no Management credentials. When in doubt
 *   a change goes to a moderator, never straight to the map. That includes
 *   admins: during an Auth0 outage their writes are queued too.
 * - An admin holds `access:admin` in the token, Auth0 still grants it, and
 *   Auth0 does not report them as blocked. During an Auth0 outage the last
 *   good answer counts for `PERMISSION_GRACE_MS` (admin access only).
 * - Admin extras on public routes: contributor names in reports, no
 *   heavy-read limit, and admin-only write fields (`isConfirmedAdmin`).
 * - Local development without Management credentials trusts the token alone
 *   and counts nobody as blocked (`managementOptional`).
 * - Signing in is checked in `auth-context.ts`: a session whose access token
 *   fails to verify counts as anonymous (refused as `session_expired`).
 *
 * The Auth0 lookups and their caches are in `auth0-lookups.ts`.
 */
import { ADMIN_PERMISSION } from "../common/permissions";
import type { AppContext, Env, RequestUser } from "../types";
import { logger } from "../utils/logger";
import {
  getManagementClient,
  isBlocked,
  lookUpPermissions,
  managementOptional,
} from "./auth0-lookups";

const tokenPermissions = (user: RequestUser): string[] =>
  Array.isArray(user.permissions) ? user.permissions : [];

/**
 * Whether the token claims `access:admin`. For a user this is never enough
 * on its own: use {@link isConfirmedAdmin} or `requireAdminRole`. A
 * machine-to-machine token has only its claims, so for one it is the whole
 * answer.
 */
export const tokenClaimsAdmin = (user?: RequestUser | null): boolean => {
  if (!user) return false;
  return tokenPermissions(user).includes(ADMIN_PERMISSION);
};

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
  c: AppContext,
  user: RequestUser,
  wanted: readonly string[],
): Promise<PermissionCheck> => {
  const claimed = wanted.filter((permission) => tokenPermissions(user).includes(permission));
  if (claimed.length === 0) return { granted: new Set(), unconfirmed: false };
  if (isClientCredentialsToken(user) || managementOptional(c.env)) {
    return { granted: new Set(claimed), unconfirmed: false };
  }

  const current = await lookUpPermissions(c.env, user.sub);
  if (current === null) return { granted: new Set(), unconfirmed: true };
  return {
    granted: new Set(claimed.filter((permission) => current.has(permission))),
    unconfirmed: false,
  };
};

/**
 * Whether `user` may write loo data directly (create, edit, report, restore)
 * rather than having the change queued for moderation. Anyone signed in may,
 * unless they are blocked in Auth0. Queued instead:
 * - anonymous callers, when anonymous changes are allowed at all (otherwise
 *   `decideWrite` refuses them before asking this);
 * - blocked users, and users whose block status cannot be confirmed (when in
 *   doubt the change goes to a moderator, never straight to the map). This
 *   includes admins: during an Auth0 Management outage their API edits are
 *   queued too, and they can approve them in /admin/pending;
 * - machine-to-machine tokens, unless the token carries `access:admin`.
 */
export const canWriteDirectly = async (
  c: AppContext,
  user: RequestUser | null | undefined,
): Promise<boolean> => {
  if (!user) return false;
  if (isClientCredentialsToken(user)) return tokenClaimsAdmin(user);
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
 * `PERMISSION_GRACE_MS`; after that, access is denied.
 */
export const checkAdminAccess = async (c: AppContext, user: RequestUser): Promise<AdminAccess> => {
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
 * reports. Unlike {@link tokenClaimsAdmin} it does not trust the token alone,
 * so a revoked or blocked admin loses them within a minute rather than when
 * their token expires. Only a token that claims `access:admin` costs a
 * Management API lookup.
 */
export const isConfirmedAdmin = async (
  c: AppContext,
  user: RequestUser | null | undefined,
): Promise<boolean> => {
  if (!user || !tokenClaimsAdmin(user)) return false;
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

/**
 * The reason for a denial from {@link checkAdminAccess}. A client that could
 * not be set up counts as not configured: that is a settings problem, not
 * Auth0 being down.
 */
export const adminDenialReason = (env: Env, access: AdminAccess): AdminDenialReason => {
  if (access.confirmedDenied) return "not_admin";
  return getManagementClient(env) ? "unreachable" : "not_configured";
};
