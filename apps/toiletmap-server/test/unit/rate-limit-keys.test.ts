import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, rateLimiters } from "../../src/middleware/cloudflare-rate-limit";
import type { AppVariables, Env, RequestUser } from "../../src/types";

type Limiter = keyof typeof rateLimiters;

const BINDINGS = [
  "RATE_LIMIT_READ",
  "RATE_LIMIT_WRITE",
  "RATE_LIMIT_ADMIN",
  "RATE_LIMIT_AUTH",
  "RATE_LIMIT_ANON_WRITE",
] as const;

/** Sends one request through a limiter and returns the key it used. */
const keyOf = async (limiter: Limiter, headers: Record<string, string>, user?: RequestUser) => {
  const limit = vi.fn().mockResolvedValue({ success: true });
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  app.use("*", async (c, next) => {
    if (user) c.set("user", user);
    await next();
  });
  app.use("*", rateLimiters[limiter]);
  app.get("/api/loos", (c) => c.text("ok"));
  const env = Object.fromEntries(BINDINGS.map((binding) => [binding, { limit }]));
  const response = await app.request("/api/loos", { headers }, env as unknown as Env);
  expect(response.status).toBe(200);
  expect(limit).toHaveBeenCalledTimes(1);
  return limit.mock.calls[0]?.[0]?.key;
};

const readKey = (headers: Record<string, string>) => keyOf("read", headers);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rate-limit keys", () => {
  it("key by cf-connecting-ip", async () => {
    expect(await readKey({ "cf-connecting-ip": "203.0.113.7" })).toBe("read:203.0.113.7");
    expect(
      await readKey({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" }),
    ).toBe("read:203.0.113.7");
  });

  it("never take the key from X-Forwarded-For, which the caller controls", async () => {
    expect(await readKey({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" })).toBe("read:unknown");
  });

  it("key an IPv6 client by its /64, so one routed /64 is one bucket", async () => {
    const keys = await Promise.all(
      ["2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:0DB8:1:2:0:0:0:9"].map((ip) =>
        readKey({ "cf-connecting-ip": ip }),
      ),
    );
    expect(new Set(keys)).toEqual(new Set(["read:2001:db8:1:2::/64"]));
    expect(await readKey({ "cf-connecting-ip": "2001:db8:1:3::1" })).toBe("read:2001:db8:1:3::/64");
    expect(await readKey({ "cf-connecting-ip": "::ffff:203.0.113.7" })).toBe("read:203.0.113.7");
    expect(await readKey({ "cf-connecting-ip": "not an address" })).toBe("read:unknown");
  });

  it.each<[Limiter, string]>([
    ["read", "read:"],
    ["writeIp", "write-ip:"],
    ["feedback", "feedback:"],
    ["geocode", "geocode:"],
    ["heavyRead", "heavy:"],
    ["admin", "admin:ip:"],
    ["auth", "auth:"],
    // Only when nobody is signed in (the loo routes never use it then).
    ["write", "write:ip:"],
  ])("the %s limiter keys an IPv6 client by its /64", async (limiter, prefix) => {
    expect(await keyOf(limiter, { "cf-connecting-ip": "2001:db8:1:2:3:4:5:6" })).toBe(
      `${prefix}2001:db8:1:2::/64`,
    );
  });

  it("covers every limiter above", () => {
    expect(Object.keys(rateLimiters).sort()).toEqual(
      ["admin", "auth", "feedback", "geocode", "heavyRead", "read", "write", "writeIp"].sort(),
    );
  });

  it("the write limiter keys a signed-in caller by account, not address", async () => {
    const user = { sub: "auth0|someone" } as RequestUser;
    expect(await keyOf("write", { "cf-connecting-ip": "2001:db8:1:2::1" }, user)).toBe(
      "write:user:auth0|someone",
    );
  });

  it("the admin limiter is always keyed by IP: it runs before the admin's sign-in check", async () => {
    const user = { sub: "auth0|someone" } as RequestUser;
    expect(await keyOf("admin", { "cf-connecting-ip": "203.0.113.7" }, user)).toBe(
      "admin:ip:203.0.113.7",
    );
  });
});

describe("checkRateLimit", () => {
  const check = (limiter: unknown) => {
    const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
    app.post("/api/loos", async (c) => {
      const limited = await checkRateLimit(c, {
        binding: "RATE_LIMIT_ANON_WRITE",
        key: "anon-write:203.0.113.7",
        message: "Too many submissions, please try again in a minute",
        name: "anon-write",
      });
      return limited ?? c.text("ok");
    });
    return app.request("/api/loos", { method: "POST" }, {
      RATE_LIMIT_ANON_WRITE: limiter,
    } as unknown as Env);
  };

  /** Every console line written from now on, as text. */
  const captureLogs = () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(
          args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
        );
      });
    }
    return lines;
  };

  it("lets a request under the limit through", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    const response = await check({ limit });
    expect(response.status).toBe(200);
    expect(limit).toHaveBeenCalledWith({ key: "anon-write:203.0.113.7" });
  });

  it("answers 429 over the limit and logs Rate limit exceeded, without the key", async () => {
    const lines = captureLogs();
    const response = await check({ limit: vi.fn().mockResolvedValue({ success: false }) });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      message: "Too many submissions, please try again in a minute",
      error: "rate_limit_exceeded",
    });
    const output = lines.join("\n");
    expect(output).toContain("Rate limit exceeded");
    expect(output).toContain("anon-write");
    expect(output).not.toContain("203.0.113.7");
  });

  it.each([
    ["an Error", new Error("limiter down")],
    ["something else", "limiter down"],
  ])("fails open, and logs it, when the binding throws %s", async (_label, failure) => {
    const lines = captureLogs();
    const response = await check({ limit: vi.fn().mockRejectedValue(failure) });
    expect(response.status).toBe(200);
    const output = lines.join("\n");
    expect(output).toContain("limiter down");
    expect(output).toContain("anon-write");
    expect(output).not.toContain("203.0.113.7");
  });

  it("fails open when the binding is missing", async () => {
    captureLogs();
    expect((await check(undefined)).status).toBe(200);
  });
});
