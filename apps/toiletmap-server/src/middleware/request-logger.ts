import type { MiddlewareHandler } from "hono";
import type { AppVariables, Env } from "../types";
import { createLogger } from "../utils/logger";

/**
 * Request logging middleware
 *
 * Logs every HTTP request with a request id, the method, the path (never the
 * query string, which can hold a search term or an address), the status, the
 * timing and whether the caller was signed in.
 *
 * It never logs who the caller is: no IP address, user agent, Auth0 sub,
 * email or contributor name (L15). The request id ties the lines of one
 * request together; nothing ties requests to a person.
 */
export const requestLogger = (
  env?: "production" | "preview" | "development",
): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> => {
  const logger = createLogger(env);

  return async (c, next) => {
    const startTime = Date.now();
    const requestId = crypto.randomUUID();
    const method = c.req.method;
    const path = c.req.path;

    logger.info("Incoming request", { requestId, method, path });

    try {
      await next();

      logger.info("Request completed", {
        requestId,
        method,
        path,
        status: c.res.status,
        duration: Date.now() - startTime,
        signedIn: Boolean(c.get("user")),
      });
    } catch (error) {
      logger.error("Request failed", {
        requestId,
        method,
        path,
        duration: Date.now() - startTime,
        signedIn: Boolean(c.get("user")),
        error:
          error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                stack: error.stack,
              }
            : {
                name: "UnknownError",
                message: String(error),
              },
      });

      // Re-throw to let error handler deal with it
      throw error;
    }
  };
};
