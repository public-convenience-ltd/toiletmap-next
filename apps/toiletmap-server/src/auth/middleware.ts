import { JwksUnavailableError } from "@toiletmap/auth";
import { createMiddleware } from "hono/factory";
import type { ErrorResponse } from "../common/responses";
import type { AppContext, AppEnv } from "../types";
import { errorForLog, logger } from "../utils/logger";
import { type AuthResult, authenticateRequest } from "./auth-context";

type UnauthorizedHandler = (c: AppContext) => Response | Promise<Response>;

interface AuthMiddlewareOptions {
  unauthorizedResponse?: UnauthorizedHandler;
}

const defaultUnauthorized = (c: AppContext) =>
  c.json({ message: "Unauthorized" } satisfies ErrorResponse, 401);

const handleUnauthorized = (c: AppContext, options?: AuthMiddlewareOptions) => {
  const handler = options?.unauthorizedResponse ?? defaultUnauthorized;
  return handler(c);
};

const createAuthMiddleware = (mode: "optional" | "required", options?: AuthMiddlewareOptions) =>
  createMiddleware<AppEnv>(async (c, next) => {
    let result: AuthResult | null;

    try {
      result = await authenticateRequest(c);
    } catch (error) {
      // Auth0's signing keys could not be fetched, so the credential can be
      // neither accepted nor refused. Optional-auth routes carry on as
      // anonymous, noting that credentials were sent: a write is then never
      // applied directly, and in `account` contributor access it is refused
      // with a 503 rather than a request to sign in (contributorRefusal).
      if (mode === "optional" && error instanceof JwksUnavailableError) {
        logger.error("Auth0 signing keys unavailable; treating the request as anonymous", {
          path: c.req.path,
          method: c.req.method,
          error: errorForLog(error),
        });
        c.set("unverifiedCredentials", "keys_unavailable");
        return next();
      }
      // The error name only: a message about a token may quote the token.
      logger.error("Authentication failed", {
        path: c.req.path,
        method: c.req.method,
        error: errorForLog(error, { message: false }),
      });
      return handleUnauthorized(c, options);
    }

    if (!result) {
      if (mode === "required") {
        return handleUnauthorized(c, options);
      }
      return next();
    }

    c.set("user", result.user);
    c.set("authSource", result.source);
    return next();
  });

export const optionalAuth = createAuthMiddleware("optional");
export const requireAdminAuth = createAuthMiddleware("required", {
  unauthorizedResponse: (c) => c.redirect("/admin/login"),
});
