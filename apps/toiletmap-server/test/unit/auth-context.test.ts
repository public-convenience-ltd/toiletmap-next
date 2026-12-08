/**
 * The auth middleware with real tokens (keys served by a mocked fetch):
 * - a rejected token never reaches a log line. hono's JWT errors quote the
 *   whole token; the auth package replaces them, and the server logs the
 *   error name only (bearer header and session cookies alike);
 * - Auth0's /userinfo supplies profile claims only, never anything the
 *   access decisions read (`gty`, `permissions`).
 */
import { createSign, generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optionalAuth, requireAdminAuth } from "../../src/auth/middleware";
import { requestLogger } from "../../src/middleware/request-logger";
import type { AppVariables, Env } from "../../src/types";

const ISSUER = "https://tenant.example/";
const AUDIENCE = "https://api.example";
const CLIENT_ID = "client-id";
const env = {
  AUTH0_ISSUER_BASE_URL: ISSUER,
  AUTH0_AUDIENCE: AUDIENCE,
  AUTH0_CLIENT_ID: CLIENT_ID,
} as unknown as Env;

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, string>), kid: "k1" };
const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;

const now = () => Math.floor(Date.now() / 1000);
const sign = (claims: Record<string, unknown>, key = privateKey) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode({ alg: "RS256", typ: "JWT", kid: "k1" })}.${encode({
    sub: "auth0|token-log-test",
    iss: ISSUER,
    aud: AUDIENCE,
    iat: now(),
    exp: now() + 3600,
    ...claims,
  })}`;
  return `${data}.${createSign("RSA-SHA256").update(data).sign(key, "base64url")}`;
};

const REJECTED = {
  malformed: "this-is-not-a-jwt-but-it-is-a-secret-credential",
  expired: sign({ exp: now() - 60 }),
  "signed with another key": sign({}, other),
  "for another audience": sign({ aud: "https://elsewhere.example" }),
};

const app = () => {
  const hono = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  hono.use("*", requestLogger);
  hono.get("/required", requireAdminAuth, (c) => c.text("ok"));
  hono.get("/optional", optionalAuth, (c) => c.text(c.get("user") ? "user" : "anonymous"));
  return hono;
};

/** Every console line written while `run` runs. */
const captureLogs = async (run: () => Promise<void>): Promise<string> => {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(
        args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
      );
    });
  }
  await run();
  return lines.join("\n");
};

/** `output` holds no part of `token` (header, claims or signature). */
const expectNoTrace = (output: string, token: string) => {
  expect(output).not.toContain(token);
  for (const part of token.split(".").filter((p) => p.length > 8)) {
    expect(output).not.toContain(part);
  }
};

beforeEach(() => {
  // The signing keys, and nothing for /userinfo (a body without `sub`).
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("userinfo", () => {
  it("adds the profile claims only: never gty, permissions or the sub", async () => {
    const userInfo = {
      sub: "auth0|someone-else",
      name: "Userinfo Name",
      nickname: "userinfo-nick",
      email: "userinfo@example.com",
      gty: "client-credentials",
      permissions: ["access:admin"],
      email_verified: true,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/userinfo")
          ? new Response(JSON.stringify(userInfo))
          : new Response(JSON.stringify({ keys: [jwk] })),
      ),
    );
    const hono = new Hono<{ Bindings: Env; Variables: AppVariables }>();
    hono.get("/me", optionalAuth, (c) => c.json(c.get("user")));
    const token = sign({ permissions: ["read:loos"], jti: "userinfo-test" });

    const response = await hono.request(
      "/me",
      { headers: { authorization: `Bearer ${token}` } },
      env,
    );
    expect(response.status).toBe(200);
    const user = (await response.json()) as Record<string, unknown>;
    expect(user).toMatchObject({
      sub: "auth0|token-log-test",
      name: "Userinfo Name",
      nickname: "userinfo-nick",
      email: "userinfo@example.com",
      permissions: ["read:loos"],
    });
    expect(user).not.toHaveProperty("gty");
    expect(user).not.toHaveProperty("email_verified");
  });
});

describe("a rejected token is never logged", () => {
  it.each(Object.entries(REJECTED))("bearer token: %s", async (_label, token) => {
    const output = await captureLogs(async () => {
      const headers = { authorization: `Bearer ${token}` };
      const required = await app().request("/required", { headers }, env);
      expect(required.status).toBe(302);
      expect(required.headers.get("location")).toBe("/admin/login");
      expect((await app().request("/optional", { headers }, env)).status).toBe(401);
    });
    expect(output).toContain("Authentication failed");
    expect(output).toMatch(/"error":\{"name":"[A-Za-z]+"\}/);
    expectNoTrace(output, token);
  });

  it.each(Object.entries(REJECTED))("session cookie: %s", async (_label, token) => {
    const output = await captureLogs(async () => {
      const response = await app().request(
        "/optional",
        { headers: { cookie: `access_token=${token}; id_token=${token}` } },
        env,
      );
      expect(await response.text()).toBe("anonymous");
    });
    expect(output).toContain("Session access token verification failed");
    expect(output).toMatch(/"error":\{"name":"[A-Za-z]+"\}/);
    expectNoTrace(output, token);
  });

  it("session id_token: a bad one is ignored without being logged", async () => {
    const idToken = sign({ aud: CLIENT_ID, exp: now() - 60 });
    const output = await captureLogs(async () => {
      const response = await app().request(
        "/optional",
        { headers: { cookie: `access_token=${sign({})}; id_token=${idToken}` } },
        env,
      );
      expect(await response.text()).toBe("user");
    });
    expect(output).toContain("Session id_token could not be verified");
    expect(output).toMatch(/"error":\{"name":"[A-Za-z]+"\}/);
    expectNoTrace(output, idToken);
  });
});
