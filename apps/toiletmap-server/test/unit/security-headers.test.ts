import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  DEVELOPMENT_CORS_ORIGINS,
  isOriginAllowed,
  parseAllowedOrigins,
  securityHeaders,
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

describe("default Content-Security-Policy", () => {
  const policy = async () => {
    const app = new Hono();
    app.use("*", securityHeaders());
    app.get("/", (c) => c.text("ok"));
    const response = await app.request("/");
    const header = response.headers.get("Content-Security-Policy") ?? "";
    return new Map(
      header.split(";").map((directive) => {
        const [name, ...sources] = directive.trim().split(/\s+/);
        return [name, sources] as const;
      }),
    );
  };

  it("does not allow unpkg.com (the admin has no map picker)", async () => {
    const directives = await policy();
    for (const sources of directives.values()) {
      expect(sources).not.toContain("https://unpkg.com");
    }
  });

  it("does not allow cdnjs.cloudflare.com (the admin's icons come from the site's sprite)", async () => {
    const directives = await policy();
    for (const sources of directives.values()) {
      expect(sources).not.toContain("https://cdnjs.cloudflare.com");
    }
    expect(directives.get("style-src")).toEqual([
      "'self'",
      "'unsafe-inline'",
      "https://cdn.jsdelivr.net",
      "https://fonts.googleapis.com",
    ]);
    expect(directives.get("font-src")).toEqual([
      "'self'",
      "data:",
      "https://cdn.jsdelivr.net",
      "https://fonts.gstatic.com",
    ]);
  });

  it("keeps OpenStreetMap as a frame source for the toilet page's map", async () => {
    const directives = await policy();
    expect(directives.get("frame-src")).toEqual(["'self'", "https://www.openstreetmap.org"]);
  });
});
