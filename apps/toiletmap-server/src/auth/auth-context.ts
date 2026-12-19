import { authenticateToken, JwksUnavailableError } from "@toiletmap/auth";
import type { AppContext, AuthSource, RequestUser } from "../types";
import { errorForLog, logger } from "../utils/logger";
import { clearSessionCookies, getSession, type SessionData } from "./session";
import { fetchUserInfo } from "./userinfo";

export interface AuthResult {
  user: RequestUser;
  token: string;
  source: AuthSource;
  session?: SessionData | null;
}

const getAuthorizationHeader = (c: AppContext) =>
  c.req.header("authorization") ?? c.req.header("Authorization") ?? null;

const extractBearerToken = (headerValue: string | null) => {
  if (!headerValue?.startsWith("Bearer ")) {
    return null;
  }
  const token = headerValue.slice(7).trim();
  return token || null;
};

/** Whether the request sends `Authorization: Bearer <token>`. */
export const hasBearerToken = (c: AppContext): boolean =>
  extractBearerToken(getAuthorizationHeader(c)) !== null;

/**
 * The profile claims taken from a verified id_token or from Auth0's
 * /userinfo. Only these: every other claim (`gty`, `permissions` and so on)
 * comes from the verified access token alone.
 */
const PROFILE_CLAIMS = ["name", "nickname", "email"] as const;

/** The {@link PROFILE_CLAIMS} of `source` that are non-empty strings. */
const pickProfile = (source: Record<string, unknown>): Record<string, string> => {
  const profile: Record<string, string> = {};
  for (const key of PROFILE_CLAIMS) {
    const value = source[key];
    if (typeof value === "string" && value) profile[key] = value;
  }
  return profile;
};

const mergeProfile = (user: RequestUser, profile: Record<string, string>): RequestUser => ({
  ...user,
  ...profile,
  sub: user.sub,
  profile: {
    ...(user.profile ?? {}),
    ...profile,
  },
});

/**
 * The profile claims (name, nickname, email) of the session's id_token, once
 * verified (signature, issuer, audience = AUTH0_CLIENT_ID, expiry) and only
 * when it belongs to the same user as the access token. `null` otherwise.
 */
const profileFromIdToken = async (
  c: AppContext,
  idToken: string | undefined,
  sub: string,
): Promise<Record<string, string> | null> => {
  if (!idToken) return null;
  try {
    const claims = await authenticateToken(idToken, c.env, c.env.AUTH0_CLIENT_ID);
    if (claims.sub !== sub) {
      logger.warn("Session id_token belongs to a different user; ignoring its profile");
      return null;
    }
    return pickProfile(claims);
  } catch (error) {
    // The name only: a message about a token may quote the token.
    logger.warn("Session id_token could not be verified; ignoring its profile", {
      error: errorForLog(error, { message: false }),
    });
    return null;
  }
};

const enrichUser = async (
  c: AppContext,
  user: RequestUser,
  params: {
    accessToken?: string | null;
    idToken?: string;
  },
): Promise<RequestUser> => {
  const idTokenProfile = await profileFromIdToken(c, params.idToken, user.sub);
  if (idTokenProfile) {
    return mergeProfile(user, idTokenProfile);
  }

  const userInfo = await fetchUserInfo(params.accessToken, c.env.AUTH0_ISSUER_BASE_URL);
  if (!userInfo) {
    return user;
  }

  return mergeProfile(user, pickProfile(userInfo));
};

const authenticateBearer = async (c: AppContext, token: string): Promise<AuthResult> => {
  const user = await authenticateToken(token, c.env, c.env.AUTH0_AUDIENCE);
  return {
    user: await enrichUser(c, user, { accessToken: token }),
    token,
    source: "authorization-header",
  };
};

/**
 * Authenticates a cookie session by its access token alone. The id_token is
 * never a credential: it only supplies profile claims. A session whose access
 * token does not verify is cleared (and `unverifiedCredentials` set to
 * `session_ended`), except when the signing keys could not be fetched (an Auth0
 * outage says nothing about the session).
 */
const authenticateWithSession = async (
  c: AppContext,
  session: SessionData,
): Promise<AuthResult | null> => {
  let user: RequestUser;
  try {
    user = await authenticateToken(session.accessToken, c.env, c.env.AUTH0_AUDIENCE);
  } catch (error) {
    if (error instanceof JwksUnavailableError) throw error;
    logger.warn("Session access token verification failed, clearing session", {
      error: errorForLog(error, { message: false }),
    });
    clearSessionCookies(c);
    // The caller carries on as anonymous, but a write can say their session ended rather
    // than that they never signed in (contributorRefusal in services/loo-write).
    c.set("unverifiedCredentials", "session_ended");
    return null;
  }

  return {
    user: await enrichUser(c, user, {
      accessToken: session.accessToken,
      idToken: session.idToken,
    }),
    token: session.accessToken,
    source: "session-access-token",
    session,
  };
};

export const authenticateRequest = (c: AppContext): Promise<AuthResult | null> => {
  const headerToken = extractBearerToken(getAuthorizationHeader(c));
  if (headerToken) {
    return authenticateBearer(c, headerToken);
  }

  const session = getSession(c);
  if (!session) {
    return Promise.resolve(null);
  }

  return authenticateWithSession(c, session);
};
