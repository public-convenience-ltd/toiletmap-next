/**
 * The app's error handler (`app.onError` in src/app.ts), through the real app
 * with no database: a client error Hono raises (an `HTTPException` under 500,
 * such as the JSON validator's malformed-body 400) keeps its status, in the
 * error envelope, without an error-level log line; anything else is a logged,
 * generic 500.
 */
import { HTTPException } from "hono/http-exception";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import type { Env } from "../../src/types";

/** A Cloudflare rate limiter that lets everything through. */
const allow = { limit: () => Promise.resolve({ success: true }) };

const env = {
  RATE_LIMIT_READ: allow,
  RATE_LIMIT_WRITE: allow,
  ENVIRONMENT: "production",
  ALLOWED_ORIGINS: "https://allowed.example",
  AUTH0_ISSUER_BASE_URL: "https://tenant.example/",
  // Never connected to: every request below is answered before any query.
  TEST_HYPERDRIVE: { connectionString: "postgres://test@localhost:1/none" },
} as unknown as Env;

const LOO_ID = "0123456789abcdef01234567";
const SECRET = "someone@example.com";

/** Every console line written while `run` runs, by level. */
const captureLogs = async (run: () => unknown) => {
  const lines: { level: string; text: string }[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push({
        level,
        text: args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
      });
    });
  }
  await run();
  return lines;
};

const post = (path: string, body: BodyInit, method = "POST") =>
  createApp(env).request(
    path,
    {
      method,
      headers: { "content-type": "application/json", origin: "https://allowed.example" },
      body,
    },
    env,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("malformed JSON bodies", () => {
  const routes = [
    ["POST", "/api/loos"],
    ["PUT", `/api/loos/${LOO_ID}`],
    ["POST", `/api/loos/${LOO_ID}/report`],
    ["POST", `/api/loos/${LOO_ID}/restore`],
  ] as const;
  const bodies = [
    ["cut short", `{"name":"${SECRET}`],
    ["empty", ""],
    ["ending inside a UTF-8 sequence", new Uint8Array([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xc3])],
  ] as const;

  for (const [method, path] of routes) {
    it.each(bodies)(`${method} ${path}: a body %s is a 400`, async (_label, body) => {
      let response: Response | undefined;
      const lines = await captureLogs(async () => {
        response = await post(path, body, method);
      });
      expect(response?.status).toBe(400);
      expect(await response?.json()).toEqual({ message: "Malformed JSON in request body" });
      // The headers every response gets (security and CORS) are still set.
      expect(response?.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response?.headers.get("access-control-allow-origin")).toBe("https://allowed.example");

      // A client's mistake: no error-level line, and nothing from the body.
      expect(lines.filter((line) => line.level === "error")).toEqual([]);
      expect(lines.map((line) => line.text).join("\n")).not.toContain(SECRET);
      expect(lines.map((line) => line.text).join("\n")).toContain('"status":400');
    });
  }

  it("gets the same headers as a schema-validation 400", async () => {
    const malformed = await post("/api/loos", "{");
    const invalid = await post("/api/loos", "[]");
    expect(malformed.status).toBe(400);
    expect(invalid.status).toBe(400);
    const headers = (response: Response) =>
      [...response.headers.keys()].filter((name) => name !== "content-length").sort();
    expect(headers(malformed)).toEqual(headers(invalid));
  });
});

describe("other errors", () => {
  /** The app with a test route that throws `error`. */
  const throwing = (error: unknown) => {
    const app = createApp(env);
    app.get("/__test/throw", () => {
      throw error;
    });
    return app;
  };

  it.each([401, 403, 404, 413, 415, 429] as const)(
    "an HTTPException with status %i keeps it",
    async (status) => {
      let response: Response | undefined;
      const lines = await captureLogs(async () => {
        response = await throwing(new HTTPException(status, { message: "Refused" })).request(
          "/__test/throw",
          {},
          env,
        );
      });
      expect(response?.status).toBe(status);
      expect(await response?.json()).toEqual({ message: "Refused" });
      expect(lines.filter((line) => line.level === "error")).toEqual([]);
    },
  );

  it("an HTTPException carrying a response answers with it", async () => {
    const res = new Response("Payload Too Large", { status: 413 });
    const response = await throwing(new HTTPException(413, { res })).request(
      "/__test/throw",
      {},
      env,
    );
    expect(response.status).toBe(413);
    expect(await response.text()).toBe("Payload Too Large");
  });

  it.each([
    ["an error", new Error("boom")],
    ["an HTTPException of 500 or more", new HTTPException(503, { message: "boom" })],
  ])("%s is a logged, generic 500", async (_label, error) => {
    let response: Response | undefined;
    const lines = await captureLogs(async () => {
      response = await throwing(error).request("/__test/throw", {}, env);
    });
    expect(response?.status).toBe(500);
    expect(await response?.json()).toEqual({
      message: "Internal Server Error",
      error: "An unexpected error occurred. Please try again later.",
    });
    const errors = lines.filter((line) => line.level === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.text).toContain("Unhandled error");
  });
});
