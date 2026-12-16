/**
 * `GET /api/contributions`: the signed-in caller's own contributions, for the site's private
 * "Your contributions" page (ContributionsService). It answers only for the verified token's
 * `sub`: no parameter names an account. Per caller, so never stored by any cache.
 */
import type { ContributionsResponse } from "@toiletmap/api-contract";
import { Hono } from "hono";
import { z } from "zod";
import type { ErrorResponse } from "../../common/responses";
import { createNumberParam, QUERY_WHOLE_NUMBER_FORMAT } from "../../common/schemas";
import { validate } from "../../common/validator";
import {
  DEFAULT_CONTRIBUTIONS_PAGE_SIZE,
  MAX_CONTRIBUTIONS_PAGE_SIZE,
} from "../../services/contributions.service";
import type { AppVariables, Env } from "../../types";
import { PERSONAL_CACHE_CONTROL } from "../../utils/http-cache";

export const contributionsQuerySchema = z
  .object({
    before: z
      .string()
      // A record_version id (bigint); 18 digits at most, so it always fits one.
      .regex(/^[1-9][0-9]{0,17}$/, "before must be a nextBefore from an earlier page")
      .optional()
      .describe("The `nextBefore` of the previous page, for the next page of `changes`."),
    limit: createNumberParam(
      1,
      MAX_CONTRIBUTIONS_PAGE_SIZE,
      DEFAULT_CONTRIBUTIONS_PAGE_SIZE,
    ).describe(
      `How many \`changes\` a page lists (1–${MAX_CONTRIBUTIONS_PAGE_SIZE}, default ${DEFAULT_CONTRIBUTIONS_PAGE_SIZE}). ${QUERY_WHOLE_NUMBER_FORMAT}`,
    ),
  })
  .strict();

// Mounted under app.ts's `/api/*` optionalAuth and read limit, so `c.get("user")` is set
// for a caller whose token verified.
export const contributionsRouter = new Hono<{ Variables: AppVariables; Bindings: Env }>();

contributionsRouter.get(
  "/",
  validate("query", contributionsQuerySchema, "Invalid contributions query"),
  async (c) => {
    const user = c.get("user");
    if (!user) {
      return c.json({ message: "Unauthorized" } satisfies ErrorResponse, 401, {
        "Cache-Control": PERSONAL_CACHE_CONTROL,
      });
    }
    const contributions = await c
      .get("contributionsService")
      .forAccount(user.sub, c.req.valid("query"));
    return c.json(contributions satisfies ContributionsResponse, 200, {
      "Cache-Control": PERSONAL_CACHE_CONTROL,
    });
  },
);
