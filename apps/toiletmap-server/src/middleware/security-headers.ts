import type { MiddlewareHandler } from "hono";
import type { AppVariables, Env } from "../types";

/**
 * Security headers configuration
 */
interface SecurityHeadersConfig {
  /** Allowed CORS origins, matched exactly (no wildcards). Default: none. */
  corsOrigins?: string[];
  /** The Content-Security-Policy. Default: {@link strictContentSecurityPolicy}. */
  contentSecurityPolicy?: string;
  /** Send HSTS (HTTP Strict Transport Security) on HTTPS requests. Default: on. */
  enableHSTS?: boolean;
}

const swaggerCdnHost = "https://cdn.jsdelivr.net";
const googleFontsStylesHost = "https://fonts.googleapis.com";
const googleFontsAssetsHost = "https://fonts.gstatic.com";
const openStreetMapHost = "https://www.openstreetmap.org";

/**
 * Two years, with no `preload`: preloading is a one-way commitment for the
 * whole domain, not made yet (see apps/toiletmap-client/docs/security.md).
 */
const HSTS_VALUE = "max-age=63072000; includeSubDomains";

/**
 * The policy for every response except the API docs page: the admin's pages
 * and the API's JSON. The admin shows text the public submitted (pending
 * changes, feedback), so nothing inline runs here: no inline script, no
 * `eval`, no inline styles (`style=""` included).
 *
 * What the admin loads: its stylesheet, island scripts, logo and icon sprite
 * from `/admin/*`, its API calls to `/api/*`, the Open Sans stylesheet and
 * font files from Google Fonts, and an OpenStreetMap embed on the toilet page.
 * A page's JSON data block (`<script type="application/json">`) is not script,
 * so the policy does not affect it.
 *
 * `signInOrigin` (Auth0) is allowed as a form target because browsers apply
 * `form-action` to the redirects that follow a form post: an admin form sent
 * after the session ran out is redirected to `/admin/login` and on to Auth0.
 */
export const strictContentSecurityPolicy = ({
  signInOrigin,
}: {
  signInOrigin?: string;
} = {}): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    `style-src 'self' ${googleFontsStylesHost}`,
    "img-src 'self'",
    `font-src ${googleFontsAssetsHost}`,
    "connect-src 'self'",
    `frame-src ${openStreetMapHost}`,
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${["'self'", signInOrigin].filter(Boolean).join(" ")}`,
    "frame-ancestors 'none'",
  ].join("; ");

/**
 * The policy for the Swagger UI page (`/api/docs`) only. Swagger UI is loaded
 * from jsDelivr (pinned, with integrity hashes: see docs/swagger-ui.ts), is
 * started by an inline script, styles itself inline, uses `new Function`, has
 * `data:` images in its stylesheet and may show the online validator's badge.
 */
export const API_DOCS_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${swaggerCdnHost}`,
  `style-src 'self' 'unsafe-inline' ${swaggerCdnHost}`,
  "img-src 'self' data: https:",
  `font-src 'self' data: ${swaggerCdnHost}`,
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * Whether `origin` is one of `allowedOrigins`, compared exactly. There is no
 * wildcard: `*` and `https://*.example` entries never match (see
 * {@link parseAllowedOrigins}, which drops them).
 */
export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return false;
  return allowedOrigins.some((allowed) => !allowed.includes("*") && origin === allowed);
}

/** Origins of the local dev stack (server, client): the fallback when ALLOWED_ORIGINS is unset in development. */
export const DEVELOPMENT_CORS_ORIGINS = ["http://localhost:8787", "http://localhost:4321"];

/**
 * The exact CORS origins in a comma-separated `ALLOWED_ORIGINS`. Entries that
 * are not a bare origin (`https://host[:port]`), including any wildcard, are
 * dropped with a warning. Unset or empty: none in public environments, the
 * local dev origins in development.
 */
export function parseAllowedOrigins(
  value: string | undefined,
  options: {
    isPublic: boolean;
    warn?: (message: string, details: Record<string, unknown>) => void;
  },
): string[] {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return options.isPublic ? [] : [...DEVELOPMENT_CORS_ORIGINS];
  return entries.filter((entry) => {
    let valid = false;
    if (!entry.includes("*")) {
      try {
        valid = new URL(entry).origin === entry;
      } catch {
        valid = false;
      }
    }
    if (!valid)
      options.warn?.("Ignoring an ALLOWED_ORIGINS entry that is not an exact origin", { entry });
    return valid;
  });
}

/**
 * Security headers middleware
 *
 * Adds essential security headers including:
 * - CORS configuration
 * - Content Security Policy (CSP)
 * - X-Frame-Options (clickjacking protection)
 * - X-Content-Type-Options (MIME sniffing protection)
 * - Referrer-Policy
 * - Permissions-Policy
 * - HSTS (when enabled)
 *
 * @example
 * ```ts
 * app.use('*', securityHeaders({
 *   corsOrigins: ['https://www.toiletmap.org.uk'],
 * }));
 * ```
 */
export const securityHeaders = (
  config: SecurityHeadersConfig = {},
): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> => {
  const {
    corsOrigins = [],
    contentSecurityPolicy = strictContentSecurityPolicy(),
    enableHSTS = true,
  } = config;

  return async (c, next) => {
    // Handle CORS preflight requests
    if (c.req.method === "OPTIONS") {
      const origin = c.req.header("origin");

      if (origin && isOriginAllowed(origin, corsOrigins)) {
        c.header("Access-Control-Allow-Origin", origin);
        c.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS");
        c.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
        c.header("Access-Control-Max-Age", "86400"); // 24 hours
      }

      return new Response(null, { status: 204, headers: c.res.headers });
    }

    // Set CORS headers for actual requests
    const origin = c.req.header("origin");
    if (corsOrigins.length > 0) {
      // The allowed origin is reflected per request, so any cache (browser or
      // shared) must key cacheable responses by Origin.
      c.header("Vary", "Origin", { append: true });
    }
    if (origin && isOriginAllowed(origin, corsOrigins)) {
      c.header("Access-Control-Allow-Origin", origin);
      // ETag lets cross-origin consumers revalidate with If-None-Match.
      c.header(
        "Access-Control-Expose-Headers",
        "ETag, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset",
      );
    }

    // Security headers

    // Prevent clickjacking attacks
    c.header("X-Frame-Options", "DENY");

    // Prevent MIME type sniffing
    c.header("X-Content-Type-Options", "nosniff");

    // Control referrer information
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");

    // Disable dangerous browser features
    c.header("Permissions-Policy", "geolocation=(), microphone=(), camera=()");

    // Content Security Policy
    c.header("Content-Security-Policy", contentSecurityPolicy);

    // HTTP Strict Transport Security (only on HTTPS)
    if (enableHSTS) {
      const protocol = c.req.header("x-forwarded-proto") || "http";
      if (protocol === "https") {
        c.header("Strict-Transport-Security", HSTS_VALUE);
      }
    }

    await next();
  };
};
