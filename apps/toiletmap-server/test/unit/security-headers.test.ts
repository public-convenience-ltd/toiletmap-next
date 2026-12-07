import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  API_DOCS_CONTENT_SECURITY_POLICY,
  DEVELOPMENT_CORS_ORIGINS,
  isOriginAllowed,
  parseAllowedOrigins,
  securityHeaders,
  strictContentSecurityPolicy,
} from "../../src/middleware/security-headers";

describe("isOriginAllowed", () => {
  it("returns false if origin is undefined", () => {
    expect(isOriginAllowed(undefined, ["https://example.com"])).toBe(false);
  });

  it("allows exact matches only", () => {
    expect(isOriginAllowed("https://example.com", ["https://example.com"])).toBe(true);
    expect(isOriginAllowed("https://evil.com", ["https://example.com"])).toBe(false);
    expect(isOriginAllowed("https://example.com.evil.com", ["https://example.com"])).toBe(false);
  });

  it("never treats * as a wildcard", () => {
    expect(isOriginAllowed("https://example.com", ["*"])).toBe(false);
    expect(
      isOriginAllowed("https://667ce7fb-toiletmap-client.gbtoiletmap.workers.dev", [
        "https://*.gbtoiletmap.workers.dev",
      ]),
    ).toBe(false);
  });
});

describe("parseAllowedOrigins", () => {
  it("keeps exact origins and drops wildcards and non-origins with a warning", () => {
    const warn = vi.fn();
    expect(
      parseAllowedOrigins(
        " https://www.toiletmap.org.uk , https://*.gbtoiletmap.workers.dev,*,https://a.example/path,http://localhost:4321",
        { isPublic: true, warn },
      ),
    ).toEqual(["https://www.toiletmap.org.uk", "http://localhost:4321"]);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("defaults to nothing in public environments and to localhost in development", () => {
    expect(parseAllowedOrigins(undefined, { isPublic: true })).toEqual([]);
    expect(parseAllowedOrigins("", { isPublic: true })).toEqual([]);
    expect(parseAllowedOrigins(undefined, { isPublic: false })).toEqual(DEVELOPMENT_CORS_ORIGINS);
    expect(DEVELOPMENT_CORS_ORIGINS).not.toContain("*");
  });
});

/** A policy's directives: name to sources. */
const parsePolicy = (header: string | null) =>
  new Map(
    (header ?? "")
      .split(";")
      .filter((directive) => directive.trim())
      .map((directive) => {
        const [name, ...sources] = directive.trim().split(/\s+/);
        return [name, sources] as const;
      }),
  );

const respond = (config?: Parameters<typeof securityHeaders>[0], init?: RequestInit) => {
  const app = new Hono();
  app.use("*", securityHeaders(config));
  app.get("/", (c) => c.text("ok"));
  return app.request("/", init);
};

describe("the strict Content-Security-Policy (the default)", () => {
  it("is exactly what the admin and the API need", async () => {
    const response = await respond();
    expect(response.headers.get("Content-Security-Policy")).toBe(strictContentSecurityPolicy());
    expect(Object.fromEntries(parsePolicy(strictContentSecurityPolicy()))).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'"],
      "style-src": ["'self'", "https://fonts.googleapis.com"],
      "img-src": ["'self'"],
      "font-src": ["https://fonts.gstatic.com"],
      "connect-src": ["'self'"],
      "frame-src": ["https://www.openstreetmap.org"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
  });

  it("runs nothing inline, no eval and no script from another host", () => {
    const policy = strictContentSecurityPolicy({ signInOrigin: "https://tenant.auth0.example" });
    expect(policy).not.toContain("unsafe");
    expect(policy).not.toContain("data:");
    expect(policy).not.toContain("*");
    for (const host of ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"]) {
      expect(policy).not.toContain(host);
    }
    // No style-src-attr or style-src-elem to loosen style-src.
    expect([...parsePolicy(policy).keys()].filter((name) => name.startsWith("style-"))).toEqual([
      "style-src",
    ]);
  });

  it("adds the sign-in origin to form-action only", () => {
    const signInOrigin = "https://tenant.auth0.example";
    const withSignIn = parsePolicy(strictContentSecurityPolicy({ signInOrigin }));
    expect(withSignIn.get("form-action")).toEqual(["'self'", signInOrigin]);
    withSignIn.set("form-action", ["'self'"]);
    expect(withSignIn).toEqual(parsePolicy(strictContentSecurityPolicy()));
  });
});

describe("the API docs Content-Security-Policy", () => {
  it("allows what Swagger UI needs, and is still locked down otherwise", async () => {
    const response = await respond({ contentSecurityPolicy: API_DOCS_CONTENT_SECURITY_POLICY });
    expect(
      Object.fromEntries(parsePolicy(response.headers.get("Content-Security-Policy"))),
    ).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.jsdelivr.net"],
      "style-src": ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      "img-src": ["'self'", "data:", "https:"],
      "font-src": ["'self'", "data:", "https://cdn.jsdelivr.net"],
      "connect-src": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
  });
});

describe("Strict-Transport-Security", () => {
  const https = { headers: { "x-forwarded-proto": "https" } };

  it("is two years with subdomains and no preload, over HTTPS", async () => {
    const response = await respond({}, https);
    expect(response.headers.get("Strict-Transport-Security")).toBe(
      "max-age=63072000; includeSubDomains",
    );
  });

  it("is not sent over plain HTTP or when turned off", async () => {
    expect((await respond()).headers.has("Strict-Transport-Security")).toBe(false);
    expect(
      (await respond({ enableHSTS: false }, https)).headers.has("Strict-Transport-Security"),
    ).toBe(false);
  });
});

describe("CORS", () => {
  const allowed = "https://www.toiletmap.org.uk";

  it("never allows credentials, on a request or a preflight", async () => {
    const inits: RequestInit[] = [
      { headers: { Origin: allowed } },
      {
        method: "OPTIONS",
        headers: { Origin: allowed, "Access-Control-Request-Method": "POST" },
      },
    ];
    for (const init of inits) {
      const response = await respond({ corsOrigins: [allowed] }, init);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(allowed);
      expect(response.headers.has("Access-Control-Allow-Credentials")).toBe(false);
    }
  });
});
