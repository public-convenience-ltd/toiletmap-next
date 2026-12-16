import { createMiddleware } from "hono/factory";
import { type AdminDenialReason, adminDenialReason, checkAdminAccess } from "../auth/access";
import { forgetPermissions } from "../auth/auth0-lookups";
import { clearSessionCookies } from "../auth/session";
import type { ErrorResponse } from "../common/responses";
import type { AppContext, AppEnv } from "../types";

interface AdminRoleOptions {
  unauthorizedResponse?: (c: AppContext, reason: AdminDenialReason) => Response | Promise<Response>;
}

/**
 * Requires a confirmed admin (`checkAdminAccess` in `auth/access.ts`). Use
 * after requireAdminAuth. When Auth0 confirms the user is not an admin, or is
 * blocked, the session is cleared. When it cannot answer, access is denied but
 * the session is kept, and the handler is told why so it does not tell an
 * admin they are not one.
 */
export const requireAdminRole = (options?: AdminRoleOptions) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ message: "Unauthorized" } satisfies ErrorResponse, 401);

    const access = await checkAdminAccess(c, user);
    if (access.allowed) return next();

    forgetPermissions(user.sub);
    if (access.confirmedDenied) clearSessionCookies(c);
    const reason = adminDenialReason(c.env, access);
    if (options?.unauthorizedResponse) return options.unauthorizedResponse(c, reason);
    const message =
      reason === "not_admin"
        ? "Forbidden: Admin role required"
        : "Forbidden: Admin access could not be confirmed";
    return c.json({ message } satisfies ErrorResponse, 403);
  });
