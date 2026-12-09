import { Hono } from "hono";
import { z } from "zod";
import { getDatabaseReadiness } from "../services/health/readiness";
import type { AppVariables, Env } from "../types";
import { isPublicEnvironment } from "../utils/environment";

/*
 * The bodies of `/health/live`, `/health/ready` and `GET /` (app.ts). Each place that
 * builds one checks it with `satisfies`, and the OpenAPI document (src/docs/components.ts)
 * is generated from these. Nothing parses with them.
 */

const service = z.string().meta({ example: "toiletmap-server" });
const timestamp = z.string().meta({ format: "date-time", example: "2025-01-21T12:00:00.000Z" });

export const LivenessResponseSchema = z.object({
  status: z.enum(["ok"]),
  service,
  timestamp,
});
export type LivenessResponse = z.infer<typeof LivenessResponseSchema>;

/** `GET /`. */
export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]).describe("`degraded` when the database check fails."),
  service,
  timestamp,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ReadinessResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service,
  timestamp,
  checks: z.array(
    z.object({
      name: z.string().meta({ example: "database" }),
      status: z.enum(["ok", "error"]),
      message: z.string().optional(),
      responseTime: z.number().optional().describe("Milliseconds."),
    }),
  ),
});
export type ReadinessResponse = z.infer<typeof ReadinessResponseSchema>;

/**
 * Health check routes
 *
 * Provides separate liveness and readiness endpoints for proper health monitoring:
 * - /health/live: Simple liveness check (is the service running?)
 * - /health/ready: Readiness check (can the service handle requests?)
 */
export const healthRouter = new Hono<{
  Variables: AppVariables;
  Bindings: Env;
}>();

/**
 * Liveness probe
 *
 * Indicates whether the application is running.
 * This should always return 200 unless the process is completely dead.
 * Used by orchestrators to determine if the container should be restarted.
 */
healthRouter.get("/live", (c) => {
  return c.json({
    status: "ok",
    service: "toiletmap-server",
    timestamp: new Date().toISOString(),
  } satisfies LivenessResponse);
});

/**
 * Readiness probe
 *
 * Indicates whether the application is ready to accept traffic.
 * Checks critical dependencies like database connectivity.
 * Used by load balancers to determine if the instance should receive traffic.
 * The database result is reused for up to READINESS_CACHE_MS (10 s; a failure 2 s) per
 * isolate, so polling this endpoint does not put a query on every request.
 */
healthRouter.get("/ready", async (c) => {
  const checks: ReadinessResponse["checks"] = [];

  const database = await getDatabaseReadiness(c.env);
  if (database.ok) {
    checks.push({ name: "database", status: "ok", responseTime: database.responseTime });
  } else {
    // Public environments get a generic message: the error may name the
    // database host or credentials.
    const detail =
      database.error instanceof Error ? database.error.message : String(database.error);
    checks.push({
      name: "database",
      status: "error",
      message: isPublicEnvironment(c.env) ? "database check failed" : detail,
      responseTime: database.responseTime,
    });
  }

  // Determine overall status
  const allHealthy = checks.every((check) => check.status === "ok");
  const statusCode = allHealthy ? 200 : 503;

  return c.json(
    {
      status: allHealthy ? "ok" : "degraded",
      service: "toiletmap-server",
      timestamp: new Date().toISOString(),
      checks,
    } satisfies ReadinessResponse,
    statusCode,
    { "Cache-Control": "no-store" },
  );
});

/**
 * Legacy health check endpoint
 *
 * Maintains backward compatibility with the root health check.
 * Redirects to /health/ready for consistent behavior.
 */
healthRouter.get("/", (c) => {
  return c.redirect("/health/ready");
});
