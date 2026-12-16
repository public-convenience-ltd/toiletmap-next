import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { admin } from "./admin";
import { optionalAuth } from "./auth/middleware";
import type { ErrorResponse } from "./common/responses";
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
import { contributionsRouter } from "./routes/contributions";
import { feedbackRouter } from "./routes/feedback";
import { geocodeRouter } from "./routes/geocode";
import { type HealthResponse, healthRouter } from "./routes/health";
import {
  isLegacyGraphqlPath,
  LEGACY_GRAPHQL_PATH,
  legacyGraphqlCors,
  legacyGraphqlRouter,
} from "./routes/legacy-graphql";
import { loosRouter } from "./routes/loos";
import { pendingChangesRouter } from "./routes/pending-changes";
import { getDatabaseReadiness } from "./services/health/readiness";
import type { AppVariables, Env } from "./types";
import { isPublicEnvironment } from "./utils/environment";
import { configureLogger, errorForLog, logger } from "./utils/logger";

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

  // The log format follows ENVIRONMENT (JSON in production and preview).
  configureLogger(env);

  // CORS: exact origins only, never with credentials. No first-party page
  // needs it (the client reaches the API through its same-origin proxy and
  // the admin is same-origin); it only lets listed sites read public data.
  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS, {
    isPublic,
    warn: (message, details) => logger.warn(message, details),
  });

  // Apply request logging globally (except for health checks). It never logs
  // who the caller is (no IP, user agent or account).
  app.use("*", (c, next) => {
    if (c.req.path.startsWith("/health")) {
      return next();
    }
    return requestLogger(c, next);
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

  // Root endpoint: service status. It never looks at the caller, so it is
  // the same for everyone.
  app.get("/", async (c) => {
    // Overall status from the same cached database check as /health/ready
    // (at most one query per isolate every few seconds, not one per request).
    const database = await getDatabaseReadiness(c.env);
    const dbHealthy = database.ok;
    if (!database.ok) {
      logger.warn("Database health check failed on root endpoint", {
        error: errorForLog(database.error),
      });
    }

    // A status, like /health/ready: never cached.
    return c.json(
      {
        status: dbHealthy ? "ok" : "degraded",
        service: "toiletmap-server",
        timestamp: new Date().toISOString(),
      } satisfies HealthResponse,
      200,
      { "Cache-Control": "no-store" },
    );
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
  // The signed-in caller's own contributions, for the site's private page.
  app.route("/api/contributions", contributionsRouter);
  // Whether the visitor's queued changes still wait or were accepted; the ids are the credential.
  app.route("/api/pending-changes", pendingChangesRouter);
  // Public, unauthenticated feedback (also the legacy Flutter app endpoint).
  app.route("/api/feedback", feedbackRouter);
  // Public GB place/postcode search for the website (postcodes.io, then Nominatim).
  app.route("/api/geocode", geocodeRouter);

  app.notFound((c) =>
    c.json(
      {
        message: "Route not found",
      } satisfies ErrorResponse,
      404,
    ),
  );

  app.onError((err, c) => {
    // A client error Hono raised (the validator's "Malformed JSON in request
    // body", say) keeps its status. It is not a server fault, so it is not
    // logged here: the request logger's line records the status.
    if (err instanceof HTTPException && err.status < 500) {
      if (err.res) return err.getResponse();
      return c.json({ message: err.message } satisfies ErrorResponse, err.status);
    }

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
        } satisfies ErrorResponse,
        500,
      );
    }

    // In development, include error details for debugging
    return c.json(
      {
        message: "Internal Server Error",
        error: String(err),
        stack: err instanceof Error ? err.stack : undefined,
      } satisfies ErrorResponse & { stack: string | undefined },
      500,
    );
  });

  return app;
};
