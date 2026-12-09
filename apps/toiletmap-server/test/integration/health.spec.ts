import { describe, expect, it } from "vitest";
import { createTestHyperdrive } from "./utils/env";
import type {
  ErrorBody,
  HealthCheck,
  LivenessBody,
  ReadinessBody,
  ServiceInfoBody,
} from "./utils/response-types";
import { callApi, readJson } from "./utils/test-client";

const findDatabaseCheck = (body: ReadinessBody): HealthCheck | undefined =>
  body.checks.find((check) => check.name === "database");

describe("Root routes", () => {
  it("returns service metadata on GET /", async () => {
    const response = await callApi("/");
    expect(response.status).toBe(200);
    const body = await readJson<ServiceInfoBody>(response);
    expect(body).toMatchObject({
      service: "toiletmap-server",
    });
    expect(new Date(body.timestamp).toString()).not.toBe("Invalid Date");
    expect(body.status).toBe("ok");
  });

  it("responds with 404 for unknown routes", async () => {
    const response = await callApi("/does-not-exist");
    expect(response.status).toBe(404);
    const body = await readJson<ErrorBody>(response);
    expect(body.message).toMatch(/not found/i);
  });
});

describe("Health check endpoints", () => {
  describe("GET /health/live", () => {
    it("returns 200 with service status", async () => {
      const response = await callApi("/health/live");
      expect(response.status).toBe(200);

      const body = await readJson<LivenessBody>(response);
      expect(body).toMatchObject({
        status: "ok",
        service: "toiletmap-server",
      });
      expect(body.timestamp).toBeDefined();
      expect(new Date(body.timestamp).toString()).not.toBe("Invalid Date");
    });

    it("always returns ok status (liveness probe)", async () => {
      // Liveness probe should always succeed unless the process is dead
      const response = await callApi("/health/live");
      expect(response.status).toBe(200);

      const body = await readJson<LivenessBody>(response);
      expect(body.status).toBe("ok");
    });
  });

  describe("GET /health/ready", () => {
    it("returns 200 when all checks pass", async () => {
      const response = await callApi("/health/ready");

      // Should return 200 when healthy
      expect(response.status).toBe(200);

      const body = await readJson<ReadinessBody>(response);
      expect(body).toMatchObject({
        status: "ok",
        service: "toiletmap-server",
      });
      expect(body.timestamp).toBeDefined();
      expect(body.checks).toBeDefined();
      expect(Array.isArray(body.checks)).toBe(true);
    });

    it("includes database health check", async () => {
      const response = await callApi("/health/ready");
      const body = await readJson<ReadinessBody>(response);

      const dbCheck = findDatabaseCheck(body);
      expect(dbCheck).toBeDefined();
      expect(dbCheck?.status).toBe("ok");
      expect(dbCheck?.responseTime).toBeGreaterThanOrEqual(0);
    });
  });

  describe("GET /health (legacy endpoint)", () => {
    it("redirects to /health/ready", async () => {
      const response = await callApi("/health", {
        redirect: "manual",
      });

      // Should redirect
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/health/ready");
    });
  });

  describe("when the database cannot be reached", () => {
    /** Bindings whose database is a closed port, so the readiness check fails. */
    const downEnv = (environment: "production" | "development") => {
      const hyperdrive = createTestHyperdrive(
        `postgresql://health:unreachable-secret@127.0.0.1:1/${environment}`,
      );
      return {
        env: { HYPERDRIVE: hyperdrive, TEST_HYPERDRIVE: hyperdrive, ENVIRONMENT: environment },
      };
    };

    it("in production, answers 503 with a generic message and no database detail", async () => {
      const options = downEnv("production");
      const response = await callApi("/health/ready", undefined, options);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await readJson<ReadinessBody>(response);
      expect(body).toMatchObject({ status: "degraded", service: "toiletmap-server" });
      expect(body.checks).toEqual([
        {
          name: "database",
          status: "error",
          message: "database check failed",
          responseTime: expect.any(Number),
        },
      ]);
      const text = JSON.stringify(body);
      for (const detail of ["127.0.0.1", "unreachable-secret", "postgresql", "ECONNREFUSED"]) {
        expect(text).not.toContain(detail);
      }

      const root = await callApi("/", undefined, options);
      expect(root.status).toBe(200);
      expect((await readJson<ServiceInfoBody>(root)).status).toBe("degraded");
    });

    it("in development, answers 503 and names the error", async () => {
      const response = await callApi("/health/ready", undefined, downEnv("development"));
      expect(response.status).toBe(503);
      const body = await readJson<ReadinessBody>(response);
      expect(body.status).toBe("degraded");
      const check = findDatabaseCheck(body);
      expect(check?.status).toBe("error");
      expect(check?.message).toBeTruthy();
      expect(check?.message).not.toBe("database check failed");
    });
  });
});
