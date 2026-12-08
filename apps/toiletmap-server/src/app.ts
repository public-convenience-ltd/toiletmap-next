import { Hono } from "hono";
import { admin } from "./admin";
import { tokenClaimsAdmin } from "./auth/access";
import { optionalAuth } from "./auth/middleware";
import { getOpenApiDocument } from "./docs/openapi";
import { swaggerUiPage } from "./docs/swagger-ui";
import { rateLimiters } from "./middleware/cloudflare-rate-limit";
import { requireSameOriginForCookieAuth } from "./middleware/csrf";
import { requestLogger } from "./middleware/request-logger";
import {
  API_DOCS_CONTENT_SECURITY_POLICY,
  parseAllowedOrigins,
  securityHeaders,
  strictContentSecurityPolicy,
} from "./middleware/security-headers";
import { services } from "./middleware/services";
import { areasRouter } from "./routes/areas";
import { feedbackRouter } from "./routes/feedback";
import { geocodeRouter } from "./routes/geocode";
import { healthRouter } from "./routes/health";
import {
  isLegacyGraphqlPath,
  LEGACY_GRAPHQL_PATH,
  legacyGraphqlCors,
  legacyGraphqlRouter,
} from "./routes/legacy-graphql";
import { loosRouter } from "./routes/loos";
import { getDatabaseReadiness } from "./services/health/readiness";
import type { AppVariables, Env } from "./types";
import { isPublicEnvironment } from "./utils/environment";
import { PERSONAL_CACHE_CONTROL } from "./utils/http-cache";
import { createLogger, errorForLog } from "./utils/logger";

/** The Swagger UI page: the one response with a permissive Content-Security-Policy. */
const API_DOCS_PATH = "/api/docs";

/** The origin of a URL, or undefined when it is missing or not a URL. */
const originOf = (url: string | undefined): string | undefined => {
  try {
    const origin = url ? new URL(url).origin : "null";
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
};

export const createApp = (env: Env) => {
  const app = new Hono<{ Variables: AppVariables; Bindings: Env }>();

  // Determine if we're in a public-facing environment (production or preview)
  const isPublic = isPublicEnvironment(env);
  const environment = env.ENVIRONMENT || "development";

  // Create logger for error handling
  const logger = createLogger(environment);

  // CORS: exact origins only, never with credentials. No first-party page
  // needs it (the client reaches the API through its same-origin proxy and
  // the admin is same-origin); it only lets listed sites read public data.
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS, {
    isPublic,
    warn: (message, details) => logger.warn(message, details),
  });

  // Apply request logging globally (except for health checks). It never logs
  // who the caller is (no IP, user agent or account).
  const requestLoggingMiddleware = requestLogger(environment);
  app.use("*", (c, next) => {
    if (c.req.path.startsWith("/health")) {
      return next();
    }
    return requestLoggingMiddleware(c, next);
  });

  // Inject services (not for /health, which needs none and must stay cheap)
  app.use("*", (c, next) => (c.req.path.startsWith("/health") ? next() : services(c, next)));

  // The legacy GraphQL endpoint has its own CORS policy (no credentials; see
  // routes/legacy-graphql). It runs first so it also answers preflights.
  app.use(LEGACY_GRAPHQL_PATH, legacyGraphqlCors);

  // Apply security headers globally. The site CORS policy is left off the
  // legacy GraphQL path (it has its own) and off the admin, which is
  // same-origin only and sends no CORS headers at all. Only the Swagger UI
  // page gets the permissive Content-Security-Policy it needs; everything
  // else, the admin especially, gets the strict one.
  const contentSecurityPolicy = strictContentSecurityPolicy({
    signInOrigin: originOf(env.AUTH0_ISSUER_BASE_URL),
  });
  const siteSecurityHeaders = securityHeaders({
    corsOrigins: allowedOrigins,
    contentSecurityPolicy,
    enableHSTS: isPublic,
  });
  const noCorsSecurityHeaders = securityHeaders({
    contentSecurityPolicy,
    enableHSTS: isPublic,
  });
  const apiDocsSecurityHeaders = securityHeaders({
    corsOrigins: allowedOrigins,
    contentSecurityPolicy: API_DOCS_CONTENT_SECURITY_POLICY,
    enableHSTS: isPublic,
  });
  const isAdminPath = (path: string) => path === "/admin" || path.startsWith("/admin/");
  app.use("*", (c, next) => {
    if (c.req.path === API_DOCS_PATH) return apiDocsSecurityHeaders(c, next);
    return isLegacyGraphqlPath(c.req.path) || isAdminPath(c.req.path)
      ? noCorsSecurityHeaders(c, next)
      : siteSecurityHeaders(c, next);
  });

  // CSRF: cookie-authenticated changes under /admin and /api must come from
  // this origin (bearer-token and anonymous requests are not affected).
  app.use("*", requireSameOriginForCookieAuth);

  // Apply rate limiting to admin routes
  app.use("/admin/*", rateLimiters.admin);

  // Health check routes (no rate limiting on health checks)
  app.route("/health", healthRouter);

  // Root endpoint with user info (for backward compatibility)
  app.get("/", optionalAuth, async (c) => {
    const user = c.get("user");
    const isAdmin = tokenClaimsAdmin(user);

    // Overall status from the same cached database check as /health/ready
    // (at most one query per isolate every few seconds, not one per request).
    const database = await getDatabaseReadiness(c.env);
    const dbHealthy = database.ok;
    if (!database.ok) {
      const { error } = database;
      logger.warn("Database health check failed on root endpoint", {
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
    }

    // It names the caller: no browser or shared cache may keep it.
    c.header("Cache-Control", PERSONAL_CACHE_CONTROL);
    return c.json({
      status: dbHealthy ? "ok" : "degraded",
      service: "toiletmap-server",
      timestamp: new Date().toISOString(),
      user: user
        ? {
            sub: user.sub,
            name: user.name,
            nickname: user.nickname,
            email: user.email,
            isAdmin,
          }
        : null,
      message: user
        ? `Logged in as ${user.name || user.nickname || user.email || user.sub}${isAdmin ? " (Admin)" : ""}`
        : "Not logged in. Visit /admin/login to authenticate.",
    });
  });

  app.route("/admin", admin);

  // Documentation - Public
  app.get("/api/docs/openapi.json", (c) => c.json(getOpenApiDocument()));
  app.get(API_DOCS_PATH, swaggerUiPage("/api/docs/openapi.json"));

  // Apply rate limiting to API routes
  app.use("/api/*", rateLimiters.read);

  // Legacy GraphQL (read-only, frozen). Mounted before optionalAuth: it never
  // looks at the caller, so its responses can be cached publicly.
  app.route(LEGACY_GRAPHQL_PATH, legacyGraphqlRouter);

  // Optional auth for API routes. Anonymous writes are not refused: the loo
  // write routes call the write pipeline (services/loo-write), which queues or
  // applies them through decideWrite.
  app.use("/api/*", optionalAuth);

  app.route("/api/loos", loosRouter);
  app.route("/api/areas", areasRouter);
  // Public, unauthenticated feedback (also the legacy Flutter app endpoint).
  app.route("/api/feedback", feedbackRouter);
  // Public GB place/postcode search for the website (postcodes.io, then Nominatim).
  app.route("/api/geocode", geocodeRouter);

  app.notFound((c) =>
    c.json(
      {
        message: "Route not found",
      },
      404,
    ),
  );

  app.onError((err, c) => {
    // Log full error details using structured logging
    logger.error("Unhandled error", {
      method: c.req.method,
      path: c.req.path,
      error: errorForLog(err),
      signedIn: Boolean(c.get("user")),
    });

    // Return sanitized error response (no stack traces or sensitive info in public environments)
    if (isPublic) {
      return c.json(
        {
          message: "Internal Server Error",
          error: "An unexpected error occurred. Please try again later.",
        },
        500,
      );
    }

    // In development, include error details for debugging
    return c.json(
      {
        message: "Internal Server Error",
        error: String(err),
        stack: err instanceof Error ? err.stack : undefined,
      },
      500,
    );
  });

  return app;
};
