import { authenticateToken } from "@toiletmap/auth";
import { auth0TokenResponseSchema } from "@toiletmap/auth/token-response";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { clearSessionCookies, setSessionCookies } from "../auth/session";
import type { Env } from "../types";
import { errorForLog, logger } from "../utils/logger";
import { renderSignInError } from "./pages/errors/sign-in-error";

const STATE_COOKIE_NAME = "auth_state";
const NONCE_COOKIE_NAME = "auth_nonce";
const EPHEMERAL_COOKIE_TTL_SECONDS = 300; // 5 minutes
const cookieOptions = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
};

/** This origin's callback, so every deployment (previews included) signs in to itself. */
const resolveRedirectUri = (c: Context<{ Bindings: Env }>) =>
  `${new URL(c.req.url).origin}/admin/callback`;

/**
 * The OAuth `error` code of a failed token exchange (`invalid_grant`, say),
 * or "unknown". Never the rest of the body: `error_description` is free text.
 */
const oauthErrorCode = async (response: Response): Promise<string> => {
  try {
    const body = (await response.json()) as { error?: unknown } | null;
    const code = body?.error;
    return typeof code === "string" && /^[a-z0-9_]{1,64}$/i.test(code) ? code : "unknown";
  } catch {
    return "unknown";
  }
};

const generateRandomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

const setEphemeralCookie = (c: Context<{ Bindings: Env }>, name: string, value: string) => {
  setCookie(c, name, value, {
    ...cookieOptions,
    maxAge: EPHEMERAL_COOKIE_TTL_SECONDS,
  });
};

const clearEphemeralCookie = (c: Context<{ Bindings: Env }>, name: string) => {
  deleteCookie(c, name, cookieOptions);
};

const constantTimeEquals = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

export const login = (c: Context<{ Bindings: Env }>) => {
  const authorizationUrl = new URL(`${c.env.AUTH0_ISSUER_BASE_URL}authorize`);
  const state = generateRandomToken();
  const nonce = generateRandomToken();
  const redirectUri = resolveRedirectUri(c);

  setEphemeralCookie(c, STATE_COOKIE_NAME, state);
  setEphemeralCookie(c, NONCE_COOKIE_NAME, nonce);

  authorizationUrl.searchParams.set("client_id", c.env.AUTH0_CLIENT_ID);
  authorizationUrl.searchParams.set("redirect_uri", redirectUri);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("scope", c.env.AUTH0_SCOPE);
  authorizationUrl.searchParams.set("audience", c.env.AUTH0_AUDIENCE);
  authorizationUrl.searchParams.set("state", state);
  authorizationUrl.searchParams.set("nonce", nonce);

  return c.redirect(authorizationUrl.toString());
};

export const callback = async (c: Context<{ Bindings: Env }>) => {
  const code = c.req.query("code");
  const returnedState = c.req.query("state");
  const storedState = getCookie(c, STATE_COOKIE_NAME);
  const storedNonce = getCookie(c, NONCE_COOKIE_NAME);
  const redirectUri = resolveRedirectUri(c);

  clearEphemeralCookie(c, STATE_COOKIE_NAME);
  clearEphemeralCookie(c, NONCE_COOKIE_NAME);

  if (!returnedState || !storedState || !constantTimeEquals(returnedState, storedState)) {
    logger.warn("OAuth state verification failed", {
      hasReturnedState: Boolean(returnedState),
      hasStoredState: Boolean(storedState),
    });
    return renderSignInError(c, "Invalid authentication state", 400);
  }

  if (!storedNonce) {
    logger.warn("OAuth nonce missing from cookie");
    return renderSignInError(c, "Invalid authentication nonce", 400);
  }

  if (!code) {
    return renderSignInError(c, "Missing authorization code", 400);
  }

  try {
    // Exchange code for access token using client secret
    const tokenUrl = new URL(`${c.env.AUTH0_ISSUER_BASE_URL}oauth/token`);
    const tokenResponse = await fetch(tokenUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: c.env.AUTH0_CLIENT_ID,
        client_secret: c.env.AUTH0_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      logger.error("Auth0 token exchange failed", {
        status: tokenResponse.status,
        oauthError: await oauthErrorCode(tokenResponse),
      });
      return renderSignInError(c, "Authentication failed", 401);
    }

    const tokenResponseBody = auth0TokenResponseSchema.safeParse(await tokenResponse.json());
    if (!tokenResponseBody.success) {
      // Which fields were at fault, never their values: the body holds tokens.
      logger.error("Auth0 token response is malformed", {
        issuePaths: tokenResponseBody.error.issues.map((issue) => issue.path.join(".")),
      });
      return renderSignInError(c, "Authentication failed", 401);
    }
    const tokenData = tokenResponseBody.data;

    let idTokenUser: Awaited<ReturnType<typeof authenticateToken>>;
    try {
      idTokenUser = await authenticateToken(tokenData.id_token, c.env, c.env.AUTH0_CLIENT_ID);
    } catch (error) {
      // The name only: a message about a token may quote the token.
      logger.error("Auth0 id_token verification failed", {
        error: errorForLog(error, { message: false }),
      });
      return renderSignInError(c, "Authentication failed", 401);
    }

    const tokenNonce = typeof idTokenUser.nonce === "string" ? idTokenUser.nonce : null;

    if (!tokenNonce || !constantTimeEquals(tokenNonce, storedNonce)) {
      logger.warn("Invalid nonce in id_token", {
        hasNonce: Boolean(tokenNonce),
      });
      return renderSignInError(c, "Invalid authentication nonce", 401);
    }

    // The access token is the session's credential: verify it (and read its
    // expiry) before anything is stored.
    let accessTokenUser: Awaited<ReturnType<typeof authenticateToken>>;
    try {
      accessTokenUser = await authenticateToken(
        tokenData.access_token,
        c.env,
        c.env.AUTH0_AUDIENCE,
      );
    } catch (error) {
      logger.error("Auth0 access token verification failed", {
        error: errorForLog(error, { message: false }),
      });
      return renderSignInError(c, "Authentication failed", 401);
    }
    if (accessTokenUser.sub !== idTokenUser.sub) {
      logger.error("Auth0 access token and id_token name different users");
      return renderSignInError(c, "Authentication failed", 401);
    }

    // Every step that can fail is done: only now write the session, so a
    // failure never leaves a half-session behind. The profile is not stored;
    // it is read from the verified id_token on each request.
    setSessionCookies(c, {
      accessToken: tokenData.access_token,
      accessTokenExp: accessTokenUser.exp as number,
      idToken: tokenData.id_token,
      idTokenExp: idTokenUser.exp as number,
    });

    return c.redirect("/admin");
  } catch (error) {
    // The name only: an unreadable token response's parse error quotes the body.
    logger.error("Admin auth callback error", { error: errorForLog(error, { message: false }) });
    return renderSignInError(c, "Authentication error", 500);
  }
};

export const logout = (c: Context<{ Bindings: Env }>) => {
  // Ends the session here only; the Auth0 session is left as it is.
  clearSessionCookies(c);
  return c.redirect("/admin/signed-out");
};
