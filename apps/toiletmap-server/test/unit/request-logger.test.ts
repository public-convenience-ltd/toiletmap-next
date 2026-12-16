/**
 * Logs never say who a caller is. The request logger logs a request id,
 * method, path, status, timing and `signedIn`, and never the IP, user agent,
 * query string (search terms), Auth0 sub, email or contributor name. The
 * logger itself drops those fields if a call site adds one, and the rate
 * limiter never logs its (IP- or sub-based) key.
 */
import { Hono, type MiddlewareHandler } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/app";
import { checkRateLimit, rateLimiters } from "../../src/middleware/cloudflare-rate-limit";
import { requestLogger } from "../../src/middleware/request-logger";
import { Prisma } from "../../src/prisma";
import type { AppVariables, Env, RequestUser } from "../../src/types";
import { configureLogger, errorForLog, logger } from "../../src/utils/logger";
import { captureLogs } from "../helpers/logs";
import { offlineEnv } from "../helpers/worker";

const IP = "203.0.113.77";
const USER_AGENT = "Dart/3.5 (dart:io) secret-agent";
const SEARCH = "12 Acacia Avenue";
const SUB = "auth0|logger-test-sub";
const EMAIL = "someone@example.com";
const HANDLE = "logger-test-handle";

const PERSONAL = [IP, USER_AGENT, "Acacia", SUB, EMAIL, HANDLE];

/** Every console line written while `run` runs, as text. */
const logsOf = async (run: () => unknown): Promise<string[]> => {
  const lines = captureLogs();
  await run();
  return lines;
};

const user = {
  sub: SUB,
  email: EMAIL,
  nickname: HANDLE,
  name: HANDLE,
} as unknown as RequestUser;

const appWith = (env: "production" | "development", signedIn: boolean) => {
  configureLogger({ ENVIRONMENT: env });
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  app.use("*", requestLogger);
  app.use("*", async (c, next) => {
    if (signedIn) c.set("user", user);
    await next();
  });
  app.get("/api/geocode", (c) => c.json({ ok: true }));
  app.get("/boom", () => {
    throw new Error("boom");
  });
  return app;
};

const callerHeaders = {
  "cf-connecting-ip": IP,
  "x-forwarded-for": IP,
  "user-agent": USER_AGENT,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("request logger", () => {
  it.each(["production", "development"] as const)(
    "logs the request without who made it (%s format)",
    async (env) => {
      const lines = await logsOf(async () => {
        const url = `/api/geocode?q=${encodeURIComponent(SEARCH)}&email=${encodeURIComponent(EMAIL)}`;
        await appWith(env, true).request(url, { headers: callerHeaders });
        await appWith(env, false).request(url, { headers: callerHeaders });
      });

      const output = lines.join("\n");
      expect(output).toContain("Incoming request");
      expect(output).toContain("Request completed");
      expect(output).toContain("/api/geocode");
      for (const value of PERSONAL) expect(output).not.toContain(value);
      for (const key of ["ip", "userAgent", "userId"]) {
        expect(output).not.toContain(`"${key}"`);
      }
    },
  );

  it("records whether the caller was signed in, and nothing more", async () => {
    const entries: Record<string, unknown>[] = [];
    const lines = await logsOf(async () => {
      await appWith("production", true).request("/api/geocode", { headers: callerHeaders });
      await appWith("production", false).request("/api/geocode", { headers: callerHeaders });
    });
    for (const line of lines) entries.push(JSON.parse(line));

    const completed = entries
      .filter((entry) => entry.message === "Request completed")
      .map((entry) => entry.context as Record<string, unknown>);
    expect(completed).toHaveLength(2);
    expect(completed[0]).toMatchObject({ path: "/api/geocode", status: 200, signedIn: true });
    expect(completed[1]).toMatchObject({ signedIn: false });
    for (const context of completed) {
      expect(Object.keys(context).sort()).toEqual(
        ["duration", "method", "path", "requestId", "signedIn", "status"].sort(),
      );
    }
  });

  it("logs a failed request without who made it", async () => {
    const lines = await logsOf(async () => {
      const response = await appWith("production", true).request("/boom", {
        headers: callerHeaders,
      });
      expect(response.status).toBe(500);
    });
    const output = lines.join("\n");
    expect(output).toContain('"status":500');
    expect(output).toContain('"signedIn":true');
    for (const value of PERSONAL) expect(output).not.toContain(value);
  });
});

/** Database errors whose messages quote query arguments. */
const prismaErrors = () => [
  new Prisma.PrismaClientKnownRequestError(
    `Unique constraint failed: ip ${IP}, contributor ${HANDLE}`,
    { code: "P2002", clientVersion: "test" },
  ),
  new Prisma.PrismaClientValidationError(`Argument \`sub\`: "${SUB}" is invalid`, {
    clientVersion: "test",
  }),
];

describe("unhandled errors", () => {
  it("logs a database error by name and code, never its message", () => {
    expect(errorForLog(prismaErrors()[0])).toEqual({
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
    expect(errorForLog(prismaErrors()[1])).toEqual({ name: "PrismaClientValidationError" });
    // Other errors keep their message and stack.
    expect(errorForLog(new TypeError("boom"))).toMatchObject({
      name: "TypeError",
      message: "boom",
    });
  });

  it("logs Postgres's code for a database error Prisma has no code of its own for", () => {
    // What Prisma throws for one: P2039, with the driver adapter's error under `meta`.
    const driverAdapterError = {
      name: "DriverAdapterError",
      cause: {
        kind: "postgres",
        originalCode: "57014",
        originalMessage: `canceling statement: contributor ${HANDLE}`,
      },
    };
    const error = new Prisma.PrismaClientKnownRequestError(
      `Database error. Code: \`57014\`. Message: \`contributor ${HANDLE}\``,
      { code: "P2039", clientVersion: "test", meta: { driverAdapterError } },
    );
    expect(errorForLog(error)).toEqual({
      name: "PrismaClientKnownRequestError",
      code: "P2039",
      sqlState: "57014",
    });

    // The adapter's own error, uncaught by Prisma.
    const adapterError = Object.assign(new Error(`ip ${IP}`), {
      name: "DriverAdapterError",
      cause: { kind: "postgres", originalCode: "08P01" },
    });
    expect(errorForLog(adapterError)).toEqual({ name: "DriverAdapterError", sqlState: "08P01" });

    // Anything that is not a five-character code is left out, so no text can ride along.
    for (const originalCode of [`ip ${IP}`, "57014 extra", "5701", 57014, null, undefined]) {
      const odd = new Prisma.PrismaClientKnownRequestError("Database error", {
        code: "P2039",
        clientVersion: "test",
        meta: { driverAdapterError: { cause: { originalCode } } },
      });
      expect(errorForLog(odd)).toEqual({ name: "PrismaClientKnownRequestError", code: "P2039" });
    }
  });

  /** A thrown Zod error with personal-looking input in several kinds of issue. */
  const zodError = () => {
    const schema = z
      .object({
        name: z.string().max(3),
        email: z.email(),
        role: z.enum(["admin", "user"]),
        age: z.number(),
        note: z.string().refine((value) => !value.includes("@"), {
          message: "Note must not contain an address",
        }),
        tags: z.array(z.string()),
      })
      .strict();
    const result = schema.safeParse({
      name: HANDLE,
      email: `${SUB} ${IP}`,
      role: EMAIL,
      age: SEARCH,
      note: EMAIL,
      tags: [USER_AGENT, 7],
      [EMAIL]: IP,
    });
    if (result.success) throw new Error("expected the parse to fail");
    return result.error;
  };

  it("logs a Zod error by name and issue paths and codes, never its message or input", () => {
    const error = zodError();
    // The message itself quotes input: that is what is being kept out.
    expect(error.message).toContain(EMAIL);

    const logged = errorForLog(error);
    expect(logged).toEqual({
      name: "ZodError",
      issues: [
        { path: "name", code: "too_big" },
        { path: "email", code: "invalid_format" },
        { path: "role", code: "invalid_value" },
        { path: "age", code: "invalid_type" },
        { path: "note", code: "custom" },
        { path: "tags.1", code: "invalid_type" },
        { path: "", code: "unrecognized_keys" },
      ],
    });
    const text = JSON.stringify(logged);
    for (const value of PERSONAL) expect(text).not.toContain(value);
  });

  it("the app's error handler logs no query arguments", async () => {
    // Never connected to: the route below throws before any query.
    const env = offlineEnv();
    const app = createApp(env);
    const errors = [...prismaErrors(), zodError()];
    app.get("/__test/:index", (c) => {
      throw errors[Number(c.req.param("index"))];
    });

    const lines = await logsOf(async () => {
      for (const index of [0, 1, 2]) {
        expect((await app.request(`/__test/${index}`, {}, env)).status).toBe(500);
      }
    });
    const output = lines.join("\n");
    expect(output).toContain("Unhandled error");
    expect(output).toContain("P2002");
    expect(output).toContain("PrismaClientValidationError");
    expect(output).toContain("unrecognized_keys");
    for (const value of PERSONAL) expect(output).not.toContain(value);
  });
});

describe("logger format", () => {
  it.each([
    ["production", "json"],
    ["preview", "json"],
    ["development", "text"],
    [undefined, "text"],
  ] as const)("ENVIRONMENT %s: every line is %s", async (environment, format) => {
    const lines = await logsOf(async () => {
      const env = offlineEnv({ ENVIRONMENT: environment });
      const app = createApp(env);
      app.get("/__test/service-log", (c) => {
        // A line from a service, written with the shared logger.
        logger.warn("Something happened", { reason: "test" });
        return c.text("ok");
      });
      await app.request("/__test/service-log", {}, env);
    });

    // "Incoming request", the service's line and "Request completed".
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      if (format === "json") {
        expect(JSON.parse(line)).toMatchObject({ service: "toiletmap-api" });
      } else {
        expect(line).toMatch(/^\[\d{4}-\d\d-\d\dT[^\]]+\] (INFO|WARN|ERROR): /);
      }
    }
    expect(lines.join("\n")).toContain("Something happened");
  });

  it("is JSON until an entry point sets the environment", async () => {
    vi.resetModules();
    const fresh = await import("../../src/utils/logger");
    const lines = await logsOf(() => fresh.logger.info("Started", { step: 1 }));
    expect(JSON.parse(lines[0])).toMatchObject({
      level: "info",
      message: "Started",
      service: "toiletmap-api",
      context: { step: 1 },
    });
  });
});

describe("logger backstop", () => {
  it.each(["production", "development"] as const)(
    "drops identifying fields that a call site passes by mistake (%s format)",
    async (environment) => {
      configureLogger({ ENVIRONMENT: environment });
      const lines = await logsOf(() => {
        logger.warn("Something happened", {
          ip: IP,
          clientIp: IP,
          userAgent: USER_AGENT,
          email: EMAIL,
          searchTerm: SEARCH,
          query: SEARCH,
          contributor: HANDLE,
          handle: HANDLE,
          userId: SUB,
          sub: SUB,
          path: "/api/loos",
        });
      });

      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('{"path":"/api/loos"}');
      for (const value of PERSONAL) expect(lines.join("\n")).not.toContain(value);
    },
  );

  it("reduces an error passed as is with errorForLog", async () => {
    configureLogger({ ENVIRONMENT: "production" });
    const [error] = prismaErrors();
    const lines = await logsOf(() => {
      logger.error("Something failed", { error });
    });
    expect(JSON.parse(lines[0]).context).toEqual({
      error: { name: "PrismaClientKnownRequestError", code: "P2002" },
    });
    for (const value of PERSONAL) expect(lines.join("\n")).not.toContain(value);
  });
});

describe("rate limiter logs", () => {
  it("never logs the limiter key (IP or account)", async () => {
    const lines = await logsOf(async () => {
      const deny = { limit: vi.fn().mockResolvedValue({ success: false }) };
      const queuedWrite: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
        c,
      ) =>
        (await checkRateLimit(c, {
          binding: "RATE_LIMIT_ANON_WRITE",
          key: `anon-write:user:${SUB}`,
          name: "anon-write",
        })) ?? c.text("ok");
      for (const [limiter, binding] of [
        [rateLimiters.read, "RATE_LIMIT_READ"],
        [rateLimiters.write, "RATE_LIMIT_WRITE"],
        [queuedWrite, "RATE_LIMIT_ANON_WRITE"],
      ] as const) {
        const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
        app.use("*", async (c, next) => {
          c.set("user", user);
          await next();
        });
        app.use("*", limiter);
        app.post("/api/loos", (c) => c.text("ok"));
        const response = await app.request(
          "/api/loos",
          { method: "POST", headers: callerHeaders },
          {
            [binding]: deny,
          } as unknown as Env,
        );
        expect(response.status).toBe(429);
      }
    });

    const output = lines.join("\n");
    expect(output).toContain("Rate limit exceeded");
    for (const value of PERSONAL) expect(output).not.toContain(value);
  });

  it.each([
    ["an error", new Error("limiter unavailable")],
    ["a thrown string", "limiter unavailable"],
  ])(
    "logs a limiter that throws %s under one message, and lets the request through",
    async (_label, thrown) => {
      const lines = await logsOf(async () => {
        const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
        app.use("*", rateLimiters.read);
        app.get("/api/loos", (c) => c.text("ok"));
        const broken = { limit: vi.fn().mockRejectedValue(thrown) };
        const response = await app.request("/api/loos", { headers: callerHeaders }, {
          RATE_LIMIT_READ: broken,
        } as unknown as Env);
        expect(response.status).toBe(200);
      });

      expect(lines).toHaveLength(1);
      const [line] = lines;
      expect(line).toContain("Rate limiting error");
      expect(line).toContain('"rateLimiter":"read"');
      expect(line).toContain('"path":"/api/loos"');
      expect(line).toContain('"message":"limiter unavailable"');
      for (const value of PERSONAL) expect(lines.join("\n")).not.toContain(value);
    },
  );
});
