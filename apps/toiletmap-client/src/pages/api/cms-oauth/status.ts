import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import {
  CMS_OAUTH_RETRY_AFTER,
  cmsOAuthConfig,
  cmsOAuthRateLimited,
} from "../../../server/cmsOAuth";

/**
 * GET /api/cms-oauth/status: `{"configured": true|false}`, whether GitHub sign-in is set up.
 * The CMS page (public/cms/index.html) asks first, so that until it is it can say so
 * instead of offering a sign-in button that can only fail. Reveals nothing else. Shares the
 * per-IP limit of the sign-in routes.
 */
export const prerender = false;

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

export const GET: APIRoute = async ({ request }) => {
  if (await cmsOAuthRateLimited(env, request, "status")) {
    // cms-loader.js treats any error as "configured" and loads the editor anyway.
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { ...HEADERS, "Retry-After": String(CMS_OAUTH_RETRY_AFTER) },
    });
  }
  return new Response(JSON.stringify({ configured: cmsOAuthConfig(env) !== null }), {
    headers: HEADERS,
  });
};
