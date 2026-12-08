import type { Context, MiddlewareHandler } from "hono";
import type { ErrorResponse } from "../common/responses";
import type { AppContext, AppVariables, Env } from "../types";
import { logger } from "../utils/logger";
import { rateLimitIpKey } from "../utils/rate-limit-ip";

type RateLimitBinding =
  | "RATE_LIMIT_READ"
  | "RATE_LIMIT_WRITE"
  | "RATE_LIMIT_ADMIN"
  | "RATE_LIMIT_AUTH"
  | "RATE_LIMIT_ANON_WRITE";

/** One check against a Cloudflare rate limiting binding. */
interface RateLimitCheck {
  binding: RateLimitBinding;
  /** The limiter key (see {@link clientIpKey} for per-IP keys). Never logged. */
  key: string;
  /** The 429's message. */
  message?: string;
  /** The limiter's name in logs (default: the binding). */
  name?: string;
}

const missingBindingsLogged = new Set<RateLimitBinding>();

const DEFAULT_MESSAGE = "Too many requests, please try again later";

/**
 * Counts this request against a limiter: true when it is over the limit
 * (logged), otherwise false (carry on). {@link checkRateLimit} adds the 429.
 *
 * Uses Cloudflare's native Rate Limiting API; counters are per Cloudflare
 * location. Fails open: a missing binding (tests and some local setups) or a
 * binding that throws lets the request through and is logged.
 *
 * The key (a client IP prefix or an Auth0 sub) is never logged: the "Rate
 * limit exceeded" line names only the limiter, path and method.
 *
 * @see https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 */
export const isOverRateLimit = async (
  c: AppContext,
  { binding, key, name = binding }: Omit<RateLimitCheck, "message">,
): Promise<boolean> => {
  const rateLimiter = c.env[binding];

  if (!rateLimiter) {
    // Log once per binding per isolate rather than on every request.
    if (!missingBindingsLogged.has(binding)) {
      missingBindingsLogged.add(binding);
      logger.error("Rate limiter binding not found", {
        binding,
        path: c.req.path,
        method: c.req.method,
      });
    }
    return false;
  }

  try {
    const { success } = await rateLimiter.limit({ key });
    if (success) return false;
  } catch (error) {
    if (error instanceof Error) {
      logger.logError(error, {
        rateLimiter: name,
        path: c.req.path,
        method: c.req.method,
      });
    } else {
      logger.error("Rate limiting error", {
        rateLimiter: name,
        path: c.req.path,
        method: c.req.method,
        errorMessage: String(error),
      });
    }
    return false;
  }

  logger.warn("Rate limit exceeded", {
    rateLimiter: name,
    path: c.req.path,
    method: c.req.method,
  });
  return true;
};

/** The 429 for a request over a limit. */
export const rateLimitResponse = (c: Context, message = DEFAULT_MESSAGE) =>
  c.json({ message, error: "rate_limit_exceeded" } satisfies ErrorResponse, 429);

/**
 * Counts this request against a limiter ({@link isOverRateLimit}): the 429
 * response when it is over the limit, otherwise null (carry on).
 */
export const checkRateLimit = async (
  c: AppContext,
  { message, ...check }: RateLimitCheck,
): Promise<Response | null> =>
  (await isOverRateLimit(c, check)) ? rateLimitResponse(c, message) : null;

/** {@link checkRateLimit} as middleware, with the key worked out per request. */
const cloudflareRateLimit =
  (
    config: Omit<RateLimitCheck, "key"> & { keyGenerator: (c: AppContext) => string },
  ): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> =>
  async (c, next) => {
    const limited = await checkRateLimit(c, { ...config, key: config.keyGenerator(c) });
    if (limited) return limited;
    await next();
  };

/**
 * The client's rate-limit key: `cf-connecting-ip` (which Cloudflare sets on
 * every request from the internet and the client worker's proxy sets over the
 * service binding), with IPv6 reduced to its /64 (see {@link rateLimitIpKey}).
 * Every per-IP limiter key is built from this. `X-Forwarded-For` is never
 * used: the caller controls it, so it would let anyone pick their own key.
 */
export const clientIpKey = (c: Context): string => rateLimitIpKey(c.req.header("cf-connecting-ip"));

/**
 * Get user ID from context, or fall back to IP
 */
const getUserIdOrIp = (c: AppContext): string => {
  const user = c.get("user");
  if (user?.sub) {
    return `user:${user.sub}`;
  }
  return `ip:${clientIpKey(c)}`;
};

/**
 * The server's rate limiters. Each binding's limit is set per environment in
 * wrangler.jsonc (`ratelimits`); several limiters share a binding under their
 * own key prefixes.
 */
export const rateLimiters = {
  /** Public read operations (400 req/min, IP-based) */
  read: cloudflareRateLimit({
    binding: "RATE_LIMIT_READ",
    keyGenerator: (c) => `read:${clientIpKey(c)}`,
    message: "Too many requests, please try again later",
    name: "read",
  }),

  /** Write operations (20 req/min, user or IP-based) */
  write: cloudflareRateLimit({
    binding: "RATE_LIMIT_WRITE",
    keyGenerator: (c) => `write:${getUserIdOrIp(c)}`,
    message: "Too many requests, please slow down",
    name: "write",
  }),

  /**
   * Signed-in write operations per IP, across every account (20 req/min,
   * sharing the write binding under its own key prefix).
   */
  writeIp: cloudflareRateLimit({
    binding: "RATE_LIMIT_WRITE",
    keyGenerator: (c) => `write-ip:${clientIpKey(c)}`,
    message: "Too many requests, please slow down",
    name: "write-ip",
  }),

  /**
   * Public feedback (`POST /api/feedback`): the write binding (20 req/min)
   * under its own per-IP key, so feedback does not eat into a caller's edit
   * budget.
   */
  feedback: cloudflareRateLimit({
    binding: "RATE_LIMIT_WRITE",
    keyGenerator: (c) => `feedback:${clientIpKey(c)}`,
    message: "Too many messages, please try again in a minute",
    name: "feedback",
  }),

  /**
   * Explicit place searches (`GET /api/geocode` without `mode=suggest`, the
   * ones that may reach Nominatim): the write binding (20 req/min) under its
   * own per-IP key, on top of the read limiter.
   */
  geocode: cloudflareRateLimit({
    binding: "RATE_LIMIT_WRITE",
    keyGenerator: (c) => `geocode:${clientIpKey(c)}`,
    message: "Too many place searches, please try again in a minute",
    name: "geocode",
  }),

  /**
   * Heavy public reads (`/api/loos/dump?rich=true`, `/search`, wide
   * proximity searches, 4-character geohash prefixes and wide legacy
   * GraphQL queries): the write binding (20 req/min) under its own per-IP
   * key, on top of the read limiter. Cache hits count too. Admins skip it on
   * the REST routes (the dataset explorer pages through `/search`); the
   * legacy GraphQL endpoint never looks at the caller.
   */
  heavyRead: cloudflareRateLimit({
    binding: "RATE_LIMIT_WRITE",
    keyGenerator: (c) => `heavy:${clientIpKey(c)}`,
    message: "Too many large requests, please try again in a minute",
    name: "heavy-read",
  }),

  /**
   * Every `/admin/*` request (60 req/min, IP-based: it is mounted before the
   * admin's sign-in check, so there is never a user to key by).
   */
  admin: cloudflareRateLimit({
    binding: "RATE_LIMIT_ADMIN",
    keyGenerator: (c) => `admin:ip:${clientIpKey(c)}`,
    message: "Too many admin requests, please try again later",
    name: "admin",
  }),

  /** Authentication attempts (5 req/min, IP-based) */
  auth: cloudflareRateLimit({
    binding: "RATE_LIMIT_AUTH",
    keyGenerator: (c) => `auth:${clientIpKey(c)}`,
    message: "Too many authentication attempts, please try again later",
    name: "auth",
  }),
};
