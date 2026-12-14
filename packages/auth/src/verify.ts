import { decode, verifyWithJwks } from "hono/jwt";
import { fetchWithTimeout } from "./fetch-timeout";
import type { Auth0User, AuthEnv, RequestUser } from "./types";

type Jwk = NonNullable<Parameters<typeof verifyWithJwks>[1]["keys"]>[number];

/**
 * The issuer's signing keys could not be fetched (network error, non-2xx or a
 * malformed JWKS), so the token could be neither accepted nor rejected.
 * Optional-auth routes treat the caller as anonymous; required-auth routes
 * refuse the request.
 */
export class JwksUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "JwksUnavailableError";
  }
}

/**
 * A token that failed to decode or verify; its message never holds the token.
 * hono's JWT errors put the whole token in their message, and a token is a
 * credential, so they are never passed on: this error keeps hono's error name
 * (`JwtTokenExpired`, say) with a fixed message, and deliberately no `cause`.
 */
export class TokenVerificationError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

/** Fixed messages for hono's JWT errors, by error name. */
const JWT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  JwtTokenInvalid: "The token is not a well-formed JWT",
  JwtHeaderInvalid: "The token's header is invalid",
  JwtHeaderRequiresKid: "The token's header has no key id",
  JwtTokenExpired: "The token has expired",
  JwtTokenNotBefore: "The token is not valid yet",
  JwtTokenIssuedAt: "The token's issued-at time is invalid",
  JwtTokenSignatureMismatched: "The token's signature does not match",
  JwtTokenIssuer: "The token's issuer is not the configured one",
  JwtTokenAudience: "The token's audience is not the expected one",
  JwtPayloadRequiresAud: "The token has no audience",
  JwtAlgorithmNotImplemented: "The token's algorithm is not allowed",
  JwtAlgorithmNotAllowed: "The token's algorithm is not allowed",
  JwtAlgorithmMismatch: "The token's algorithm is not allowed",
  JwtSymmetricAlgorithmNotAllowed: "The token's algorithm is not allowed",
};

/**
 * `error` without the token in it: a {@link JwksUnavailableError} as it is
 * (it names only the JWKS URL), anything else as a {@link TokenVerificationError}.
 */
const withoutToken = (error: unknown): Error => {
  if (error instanceof JwksUnavailableError) return error;
  const name = error instanceof Error ? error.name : "";
  const message = Object.hasOwn(JWT_ERROR_MESSAGES, name) ? JWT_ERROR_MESSAGES[name] : undefined;
  return message
    ? new TokenVerificationError(name, message)
    : new TokenVerificationError("TokenVerificationError", "The token could not be verified");
};

/** How long a fetched JWKS is reused. Auth0 rotates keys rarely and keeps the old one published. */
const JWKS_TTL_MS = 10 * 60 * 1000;

/**
 * Minimum gap between two fetches of the same JWKS. A token with an unknown
 * `kid` refetches (a key may just have been rotated in), but no more often
 * than this, so random `kid`s cannot turn every request into a JWKS fetch.
 */
const JWKS_REFETCH_COOLDOWN_MS = 30 * 1000;

/**
 * How long fetched keys may still be used when a refetch fails (an Auth0
 * outage): signed-in users stay signed in rather than all becoming anonymous
 * ten minutes in. A key Auth0 has revoked meanwhile is honoured for at most
 * this long, and only while the JWKS endpoint is unreachable.
 */
const JWKS_STALE_MAX_MS = 24 * 60 * 60 * 1000;

type JwksCacheEntry = {
  keys: Jwk[];
  fetchedAt: number;
  /** When a refetch last failed; stale keys are reused without refetching for the cooldown. */
  failedAt?: number;
};

const jwksCache = new Map<string, JwksCacheEntry>();
const inflight = new Map<string, Promise<Jwk[]>>();

const fetchJwks = async (uri: string): Promise<Jwk[]> => {
  let response: Response;
  try {
    // Gives up after AUTH0_TIMEOUT_MS, and then fails like any other failed fetch.
    response = await fetchWithTimeout(uri);
  } catch (error) {
    throw new JwksUnavailableError(`Failed to fetch JWKS from ${uri}`, { cause: error });
  }
  if (!response.ok) {
    throw new JwksUnavailableError(`Failed to fetch JWKS from ${uri}: HTTP ${response.status}`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    throw new JwksUnavailableError(`Invalid JWKS response from ${uri}`, { cause: error });
  }
  const keys = (data as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(keys)) {
    throw new JwksUnavailableError(`Invalid JWKS response from ${uri}: "keys" is not an array`);
  }
  return keys as Jwk[];
};

/** Starts a fetch, or joins the one already in flight for `uri`. */
const sharedFetch = (uri: string): Promise<Jwk[]> => {
  const pending = inflight.get(uri);
  if (pending) return pending;
  const request = fetchJwks(uri)
    .then((keys) => {
      jwksCache.set(uri, { keys, fetchedAt: Date.now() });
      return keys;
    })
    .finally(() => inflight.delete(uri));
  inflight.set(uri, request);
  return request;
};

/**
 * Fetches the JWKS once even when several verifications ask at the same time.
 * Sharing is best effort: on Workers the fetch belongs to the request that
 * started it, and is cancelled with it. So a request that joined someone
 * else's fetch and saw it fail tries once more (joining a newer attempt if
 * one has started), rather than failing because another client disconnected.
 */
const refreshJwks = async (uri: string): Promise<Jwk[]> => {
  const pending = inflight.get(uri);
  if (!pending) return sharedFetch(uri);
  try {
    return await pending;
  } catch {
    return sharedFetch(uri);
  }
};

/** Cached keys still young enough to fall back on when a refetch fails. */
const usableStale = (entry: JwksCacheEntry | undefined, now: number): entry is JwksCacheEntry =>
  !!entry && now - entry.fetchedAt < JWKS_STALE_MAX_MS;

/**
 * The issuer's signing keys, cached for {@link JWKS_TTL_MS}. Refetched early
 * when `kid` is not among them (at most once per {@link JWKS_REFETCH_COOLDOWN_MS}).
 * When a refetch fails, keys fetched within {@link JWKS_STALE_MAX_MS} are used
 * instead (retrying at most once per cooldown); {@link JwksUnavailableError}
 * only when there are none.
 */
const getSigningKeys = async (uri: string, kid: string | undefined): Promise<Jwk[]> => {
  const cached = jwksCache.get(uri);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    const known = !kid || cached.keys.some((key) => key.kid === kid);
    if (known || now - cached.fetchedAt < JWKS_REFETCH_COOLDOWN_MS) return cached.keys;
  }
  if (
    usableStale(cached, now) &&
    cached.failedAt !== undefined &&
    now - cached.failedAt < JWKS_REFETCH_COOLDOWN_MS
  ) {
    return cached.keys;
  }
  try {
    return await refreshJwks(uri);
  } catch (error) {
    const stale = jwksCache.get(uri);
    const failedAt = Date.now();
    if (!(error instanceof JwksUnavailableError) || !usableStale(stale, failedAt)) throw error;
    stale.failedAt = failedAt;
    console.warn("JWKS refetch failed; using keys fetched earlier", {
      uri,
      ageMs: failedAt - stale.fetchedAt,
      errorMessage: error.message,
    });
    return stale.keys;
  }
};

/**
 * Whether the token's `aud` claim names `expected`: an exact string, or an
 * exact member of an array (RFC 7519 §4.1.3). Delimited strings such as
 * `"a b"` or `"a,b"` are a single audience, not a list.
 *
 * @internal exposed for unit testing only
 */
export const matchesAudience = (claim: unknown, expected: string): boolean => {
  if (!expected) return false;
  if (Array.isArray(claim)) return claim.some((value) => value === expected);
  return typeof claim === "string" && claim === expected;
};

/** @internal exposed for unit testing only */
export const normalizeUser = (user: Auth0User): RequestUser => {
  const sub = typeof user?.sub === "string" ? user.sub.trim() : null;
  if (!sub) throw new Error("Auth0 token missing `sub` claim");

  const norm = (v?: string | null) =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;

  const permissions = Array.isArray(user.permissions)
    ? user.permissions.filter((p): p is string => typeof p === "string")
    : undefined;

  return {
    ...user,
    sub,
    name: norm(user.name),
    nickname: norm(user.nickname),
    email: norm(user.email),
    permissions,
  };
};

/**
 * Verifies an Auth0-issued RS256 JWT and returns its normalised claims.
 *
 * Checks the signature against the issuer's JWKS (cached), then requires:
 * `exp` (a number, in the future), `iss` equal to the configured issuer, and
 * `aud` naming the expected audience (`audience`, or `AUTH0_AUDIENCE`). An
 * empty expected audience is a configuration error and rejects every token.
 *
 * Throws {@link JwksUnavailableError} when the signing keys cannot be fetched,
 * and {@link TokenVerificationError} (whose message never holds the token)
 * when the token does not decode or verify.
 */
export const authenticateToken = async (
  token: string,
  env: AuthEnv,
  audience?: string,
): Promise<RequestUser> => {
  const expectedAudience = audience ?? env.AUTH0_AUDIENCE;
  if (!expectedAudience) {
    throw new Error("No expected audience is configured; refusing to accept the token");
  }
  const issuerBaseUrl = env.AUTH0_ISSUER_BASE_URL;
  if (!issuerBaseUrl) {
    throw new Error("No Auth0 issuer is configured; refusing to accept the token");
  }
  const issuer = issuerBaseUrl.endsWith("/") ? issuerBaseUrl : `${issuerBaseUrl}/`;
  const jwksUri = `${issuer}.well-known/jwks.json`;

  let payload: Awaited<ReturnType<typeof verifyWithJwks>>;
  try {
    const { header } = decode(token);
    const keys = await getSigningKeys(
      jwksUri,
      typeof header.kid === "string" ? header.kid : undefined,
    );
    payload = await verifyWithJwks(token, {
      keys,
      allowedAlgorithms: ["RS256"],
      verification: { iss: issuer },
    });
  } catch (error) {
    throw withoutToken(error);
  }

  // hono only checks `exp` when present; an Auth0 token always has one.
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new TokenVerificationError("JwtTokenExpiryMissing", "Token has no `exp` claim");
  }

  if (!matchesAudience(payload.aud, expectedAudience)) {
    throw new TokenVerificationError(
      "JwtTokenAudience",
      `Invalid audience: expected ${expectedAudience}, got ${String(payload.aud)}`,
    );
  }

  if (payload.iss !== issuer) {
    throw new TokenVerificationError(
      "JwtTokenIssuer",
      `Invalid issuer: expected ${issuer}, got ${String(payload.iss)}`,
    );
  }

  return normalizeUser(payload as unknown as Auth0User);
};

/** @internal for tests: forget cached signing keys. */
export const __jwksTestUtils = {
  clear: () => {
    jwksCache.clear();
    inflight.clear();
  },
};
