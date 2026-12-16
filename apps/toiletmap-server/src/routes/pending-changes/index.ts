/**
 * `GET /api/pending-changes/status`: whether the site visitor's queued changes are still
 * waiting or were accepted (PendingChangeStatusService). No sign-in: the ids, which only their
 * sender was given, are the credential. The answer is the caller's, so never stored by any
 * cache.
 */
import type { PendingChangeStatusResponse } from "@toiletmap/api-contract";
import { MAX_PENDING_STATUS_IDS } from "@toiletmap/api-contract/limits";
import { Hono } from "hono";
import { z } from "zod";
import { validate } from "../../common/validator";
import type { AppVariables, Env } from "../../types";
import { PERSONAL_CACHE_CONTROL } from "../../utils/http-cache";

/** A pending change's id, as Postgres writes a UUID (upper case is lower-cased first). */
const PENDING_CHANGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const pendingStatusQuerySchema = z
  .object({
    ids: z
      .string()
      .transform((value) => [
        ...new Set(
          value
            .split(",")
            .map((id) => id.trim().toLowerCase())
            .filter((id) => id.length > 0),
        ),
      ])
      .refine((ids) => ids.length > 0, { message: "Provide ids, comma separated" })
      .refine((ids) => ids.length <= MAX_PENDING_STATUS_IDS, {
        message: `At most ${MAX_PENDING_STATUS_IDS} ids per request`,
      })
      .refine((ids) => ids.every((id) => PENDING_CHANGE_ID_PATTERN.test(id)), {
        message: "Each id must be a pending change id (a UUID)",
      })
      .describe(
        `Pending change ids (the \`id\` of a queued write's 202), comma separated: at most ${MAX_PENDING_STATUS_IDS} distinct ids.`,
      ),
  })
  .strict();

// Mounted under app.ts's `/api/*` read limit.
export const pendingChangesRouter = new Hono<{ Variables: AppVariables; Bindings: Env }>();

pendingChangesRouter.get(
  "/status",
  validate("query", pendingStatusQuerySchema, "Invalid pending-change status query"),
  async (c) => {
    const { ids } = c.req.valid("query");
    const answer = await c.get("pendingChangeStatusService").statuses(ids);
    return c.json(answer satisfies PendingChangeStatusResponse, 200, {
      "Cache-Control": PERSONAL_CACHE_CONTROL,
    });
  },
);
