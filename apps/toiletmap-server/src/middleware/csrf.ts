import { createMiddleware } from "hono/factory";
import { hasBearerToken } from "../auth/auth-context";
import { hasSessionCookie } from "../auth/session";
import type { ErrorResponse } from "../common/responses";
import { isLegacyGraphqlPath } from "../routes/legacy-graphql/path";
import { originLabel } from "../routes/legacy-graphql/usage-counter";
import type { AppEnv } from "../types";
import { logger } from "../utils/logger";

/** The values browsers send in `Sec-Fetch-Site`. */
const FETCH_SITES = new Set(["same-origin", "same-site", "cross-site", "none"]);

/** Methods that cannot change state. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const isProtectedPath = (path: string) =>
  path === "/admin" || path.startsWith("/admin/") || path === "/api" || path.startsWith("/api/");

/**
 * Whether the browser says this request came from this server's own pages:
 * `Origin` equal to the request's own origin, or, when a browser sends no
 * `Origin`, `Sec-Fetch-Site: same-origin` (or `none`, a user-initiated
 * navigation). A request with neither header is refused: every browser that
 * sends cookies sends one of them on a POST.
 */
export const isSameOriginRequest = (request: Request): boolean => {
  const origin = request.headers.get("origin");
  if (origin !== null) {
    try {
      return origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  return fetchSite === "same-origin" || fetchSite === "none";
};

/** The admin's look (its stylesheet and header markup), with no nav. */
const FORBIDDEN_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Request blocked - Toilet Map Admin</title><link rel="stylesheet" href="/admin/styles.css"></head>
<body>
<header class="header admin-header"><div class="center center--gutter"><div class="header__stack admin-header__stack"><a href="/admin" class="admin-header__brand" aria-label="Toilet Map admin home"><div class="logo"><img src="/admin/logo.svg" alt="Toilet Map" width="154" height="36"></div><span class="tag">Admin</span></a></div></div></header>
<main class="center center--gutter admin-main admin-main--narrow">
<h1 class="admin-page-header__title">Request blocked</h1>
<p>This change did not come from a Toilet Map admin page, so it was not made. Go back to the <a href="/admin">admin dashboard</a> and try again from there.</p>
</main>
</body>
</html>`;

/**
 * CSRF protection for cookie sessions. A state-changing request (anything but
 * GET, HEAD and OPTIONS) to `/admin/*` or `/api/*` that carries a session
 * cookie must come from this origin (see {@link isSameOriginRequest});
 * otherwise it gets a 403 (JSON under `/api`, a short page under `/admin`)
 * before any handler runs. SameSite=Lax alone does not stop a same-site
 * attacker (another subdomain of the same registrable domain).
 *
 * Not checked:
 * - requests with `Authorization: Bearer`: they authenticate by the header,
 *   which a browser never attaches on its own, and ignore the cookies;
 * - requests without a session cookie: they are anonymous, so there is no
 *   ambient credential to abuse (the Flutter app and the client's server-side
 *   proxy send no cookies);
 * - the legacy GraphQL endpoint, which never looks at the caller.
 */
export const requireSameOriginForCookieAuth = createMiddleware<AppEnv>(async (c, next) => {
  const path = c.req.path;
  if (
    SAFE_METHODS.has(c.req.method.toUpperCase()) ||
    !isProtectedPath(path) ||
    isLegacyGraphqlPath(path) ||
    hasBearerToken(c) ||
    !hasSessionCookie(c) ||
    isSameOriginRequest(c.req.raw)
  ) {
    await next();
    return;
  }

  // Labels, not the raw headers: both are free text from the caller.
  const fetchSite = c.req.header("sec-fetch-site");
  logger.warn("Blocked a cookie-authenticated request from another origin", {
    method: c.req.method,
    path,
    origin: originLabel(c.req.header("origin")),
    secFetchSite: fetchSite === undefined ? null : FETCH_SITES.has(fetchSite) ? fetchSite : "other",
  });

  if (path === "/admin" || path.startsWith("/admin/")) {
    return c.html(FORBIDDEN_PAGE, 403);
  }
  return c.json(
    {
      message: "Forbidden: cross-origin request with session cookies",
      error: "csrf",
    } satisfies ErrorResponse,
    403,
  );
});
