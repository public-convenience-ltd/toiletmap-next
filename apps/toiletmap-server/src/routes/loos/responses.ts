import { LooResponseSchema, listOf } from "@toiletmap/api-contract";
import { z } from "zod";
import { SYNC_CURSOR_OVERLAP_SECONDS } from "../../services/loo";
import {
  CompressedLooSchema,
  ReportResponseSchema,
  ReportSummaryResponseSchema,
} from "../../services/loo/types";

/*
 * Bodies the loo routes (./index.ts) build; the lists, search page, statistics and queued
 * bodies are in @toiletmap/api-contract. Every place a route builds one checks it against
 * these types with `satisfies`, and the OpenAPI document (src/docs/) is generated from
 * them. Nothing parses with them.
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

/** `POST /loos/:id/verify`. */
export const VerifyResponseSchema = z.object({
  id: z.string().meta({ example: "0123456789abcdef01234567" }),
  verifiedAt: z.string().meta({ format: "date-time" }),
});
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;

/** `GET /loos/geohash/:geohash?compressed=true`. */
export const CompressedLooListResponseSchema = listOf(CompressedLooSchema);
export type CompressedLooListResponse = z.infer<typeof CompressedLooListResponseSchema>;

/**
 * `GET /loos/:id/reports`: summaries, or full reports with `hydrate=true`. The summary is
 * strict, so a full report (which has more keys) parses as the second member.
 */
export const ReportListResponseSchema = listOf(
  z.union([ReportSummaryResponseSchema, ReportResponseSchema]),
  {
    description:
      "Summary report entries. Pass hydrate=true to receive full Report objects. Contributor fields are null unless the caller is a confirmed admin.",
  },
);
export type ReportListResponse = z.infer<typeof ReportListResponseSchema>;

/** The `cursor` of `/loos/dump` and `/loos/updates` (LooService.getSyncCursor). */
const SyncCursorSchema = z.string().meta({
  format: "date-time",
  description: `Server sync cursor: the database clock minus ${SYNC_CURSOR_OVERLAP_SECONDS} seconds, read before the data was queried. Pass it back unchanged as \`since\` to \`/api/loos/updates\`; never substitute the client clock. The overlap means a row can be delivered twice, so apply updates idempotently.`,
  example: "2026-11-17T09:58:00.000Z",
});

/** `GET /loos/dump`: the compressed map. */
export const DumpResponseSchema = listOf(CompressedLooSchema).extend({ cursor: SyncCursorSchema });
export type DumpResponse = z.infer<typeof DumpResponseSchema>;

/** `GET /loos/dump?rich=true`: every full record. */
export const RichDumpResponseSchema = listOf(LooResponseSchema).extend({
  cursor: SyncCursorSchema,
});
export type RichDumpResponse = z.infer<typeof RichDumpResponseSchema>;

/** `GET /loos/updates`. */
export const UpdatesResponseSchema = z.object({
  upserted: z
    .array(CompressedLooSchema)
    .describe("Loos on the map that were created or updated after `since`."),
  deleted: z.array(z.string()).meta({
    description: "IDs of loos that left the map (deactivated or without a location) after `since`.",
    example: ["0123456789abcdef01234567", "89abcdef0123456701234567"],
  }),
  cursor: SyncCursorSchema,
});
export type UpdatesResponse = z.infer<typeof UpdatesResponseSchema>;
