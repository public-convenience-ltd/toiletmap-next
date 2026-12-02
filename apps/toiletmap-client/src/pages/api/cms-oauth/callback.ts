import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import {
  CMS_OAUTH_BASE_PATH,
  CMS_OAUTH_RATE_LIMITED_RESULT,
  CMS_OAUTH_RETRY_AFTER,
  CMS_OAUTH_STATE_COOKIE,
  type CmsAuthResult,
  cmsAuthResultPage,
  cmsNotConfiguredPage,
  cmsOAuthConfig,
  cmsOAuthRateLimited,
  cmsOAuthRedirectUri,
  constantTimeEquals,
  exchangeGitHubCode,
  logCmsOAuthFailure,
  randomToken,
} from "../../../utils/cmsOAuth";

/**
 * GET /api/cms-oauth/callback: GitHub's "Authorization callback URL". Checks the state
 * against the cookie set by /api/cms-oauth/auth (once: the cookie is cleared either way),
 * swaps the code for a token and hands it to the CMS window with postMessage pinned to this
 * site's origin. See src/utils/cmsOAuth.ts and docs/cms.md.
 */
export const prerender = false;

export const GET: APIRoute = async ({ url, cookies, request }) => {
  const origin = url.origin;
  const nonce = randomToken(16);
  const fail = (
    status: number,
    result: Extract<CmsAuthResult, { error: string }>,
    detail?: string,
  ) => {
    logCmsOAuthFailure("callback", result.errorCode, detail);
    return cmsAuthResultPage({ origin, nonce, status, result });
  };

  if (await cmsOAuthRateLimited(env, request, "callback")) {
    return cmsAuthResultPage({
      origin,
      nonce,
      status: 429,
      retryAfter: CMS_OAUTH_RETRY_AFTER,
      result: CMS_OAUTH_RATE_LIMITED_RESULT,
    });
  }

  const storedState = cookies.get(CMS_OAUTH_STATE_COOKIE)?.value;
  cookies.delete(CMS_OAUTH_STATE_COOKIE, { path: CMS_OAUTH_BASE_PATH });

  const config = cmsOAuthConfig(env);
  if (!config) {
    logCmsOAuthFailure("callback", "NOT_CONFIGURED");
    return cmsNotConfiguredPage({ origin, nonce });
  }

  const returnedState = url.searchParams.get("state");
  if (!returnedState || !storedState || !constantTimeEquals(returnedState, storedState)) {
    return fail(
      400,
      {
        error: "This sign-in link has expired or didn't start on this site. Please try again.",
        errorCode: "CSRF_DETECTED",
      },
      // Which half was missing helps tell an expired cookie from a forged link.
      !storedState ? "no state cookie" : !returnedState ? "no state" : "state mismatch",
    );
  }

  const githubError = url.searchParams.get("error");
  if (githubError) {
    return fail(
      400,
      { error: "GitHub sign-in was cancelled or refused.", errorCode: "AUTH_DENIED" },
      // GitHub's codes are fixed words (access_denied, redirect_uri_mismatch, ...); this
      // one comes from the URL, so only a short lower-case word is logged.
      /^[a-z_]{1,64}$/.test(githubError) ? githubError : undefined,
    );
  }

  const code = url.searchParams.get("code");
  if (!code) {
    return fail(400, {
      error: "GitHub didn't send a sign-in code. Please try again.",
      errorCode: "MISSING_CODE",
    });
  }

  const exchange = await exchangeGitHubCode({
    config,
    code,
    redirectUri: cmsOAuthRedirectUri(origin),
  });
  if (!exchange.ok) {
    return fail(502, { error: exchange.error, errorCode: exchange.errorCode }, exchange.detail);
  }
  return cmsAuthResultPage({ origin, nonce, result: { token: exchange.token } });
};
