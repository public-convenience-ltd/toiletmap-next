import { SITE_PROXY_HEADER } from "@toiletmap/api-contract/limits";
import { constantTimeEquals } from "@toiletmap/auth/constant-time";
import { createMiddleware } from "hono/factory";
import type { ErrorResponse } from "../common/responses";
import type { AppEnv } from "../types";
import { isPublicEnvironment } from "../utils/environment";
import { logger } from "../utils/logger";

/**
 * Lets a request through only when it came from the site's worker: when
 * `SITE_PROXY_SECRET` is set, the request must carry it in
 * {@link SITE_PROXY_HEADER} (the site's proxy adds it). Anyone else gets a 403
 * before the route does anything, so a refused request reads no cache and
 * spends no limit or budget past the shared read limit app.ts applies first.
 *
 * Unset, every request passes, as before the secret existed; a public
 * environment logs that once per middleware (one per isolate for the module's
 * router). The same rule holds whether the request came by the service binding
 * or over the internet.
 */
export const requireSiteProxy = () => {
  let warnedOpen = false;
  return createMiddleware<AppEnv>(async (c, next) => {
    const secret = c.env?.SITE_PROXY_SECRET?.trim();
    if (!secret) {
      if (!warnedOpen && c.env && isPublicEnvironment(c.env)) {
        warnedOpen = true;
        logger.warn("SITE_PROXY_SECRET is not set: place search answers any caller");
      }
      await next();
      return;
    }
    const sent = c.req.header(SITE_PROXY_HEADER)?.trim() ?? "";
    if (!constantTimeEquals(sent, secret)) {
      return c.json(
        {
          message: "Place search is only available on the Toilet Map website.",
          error: "forbidden",
        } satisfies ErrorResponse,
        403,
        { "Cache-Control": "no-store" },
      );
    }
    await next();
  });
};
