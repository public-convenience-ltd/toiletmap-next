import { LooResponseSchema } from "@toiletmap/api-contract";
import { z } from "zod";
import { CompressedLooSchema } from "../../services/loo/types";

/*
 * Bodies the loo routes (./index.ts) build around a toilet. Every place a route builds
 * one checks it against these types with `satisfies`, and the OpenAPI document
 * (src/docs/) is generated from them. Nothing parses with them.
 */

export const CONFLICT_MESSAGE = "This toilet was changed by someone else while you were editing.";

/*
 * Intersections rather than `.extend()`, so the document refers to `Loo` instead of
 * repeating it (an extended object is a new object to the generator).
 */

/** A direct create, update or report: the loo and its map tuple. */
export const SavedLooResponseSchema = z.intersection(
  LooResponseSchema,
  z.object({
    compressed: CompressedLooSchema.nullable().describe(
      "The loo's map tuple, exactly as `/api/loos/dump` will serve it, so clients can patch a cached map immediately. `null` when the loo is not on the map (inactive or without a location).",
    ),
  }),
);
export type SavedLooResponse = z.infer<typeof SavedLooResponseSchema>;

/** A direct restore. */
export const RestoredLooResponseSchema = z.intersection(
  SavedLooResponseSchema,
  z.object({
    detailsIgnored: z
      .literal(true)
      .optional()
      .describe(
        "Present when the request carried `details`. Direct restores do not store the note; only queued restores keep it for the moderator.",
      ),
  }),
);
export type RestoredLooResponse = z.infer<typeof RestoredLooResponseSchema>;

/** 409: the loo changed since the `baseUpdatedAt` the client sent. */
export const ConflictResponseSchema = z.object({
  message: z.string().meta({ example: CONFLICT_MESSAGE }),
  error: z.literal("conflict"),
  current: LooResponseSchema.nullable().describe(
    "The loo as it is now. Null only from `PUT`, when the loo went away while the update was being retried.",
  ),
});
export type ConflictResponse = z.infer<typeof ConflictResponseSchema>;

/** 409: a report of a loo already removed, or a restore of one on the map. */
export const StateConflictResponseSchema = z.object({
  message: z.string(),
  error: z.enum(["already_removed", "not_removed"]),
  current: LooResponseSchema,
});
export type StateConflictResponse = z.infer<typeof StateConflictResponseSchema>;
