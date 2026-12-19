import { z } from "zod";
import {
  AdminAreaSchema,
  LooResponseSchema,
  NearbyLooResponseSchema,
  SearchLooResponseSchema,
} from "./loo";

/*
 * The bodies the REST API wraps around its results: lists, search pages, statistics,
 * place search and queued writes. As in ./loo.ts, objects strip keys they do not list,
 * and `.describe()` and `.meta()` only feed the server's OpenAPI document. Prose that
 * names a server-only limit is added by the server when it registers the component
 * (apps/toiletmap-server/src/docs/components.ts), not here.
 */

/** An ISO 8601 UTC time, e.g. `2026-01-01T00:00:00.000Z`. */
const dateTime = z.string().meta({ format: "date-time" });

/** `{ data, count }`: a list and its length. `count` and `description` feed the document only. */
export const listOf = <Item extends z.ZodType>(
  item: Item,
  { countExample = 2, description }: { countExample?: number; description?: string } = {},
) =>
  z.object({
    data: description ? z.array(item).describe(description) : z.array(item),
    count: z.number().meta({ example: countExample }),
  });

/** `GET /api/loos?ids=` and the full-record form of `GET /api/loos/geohash/:geohash`. */
export const LooListResponseSchema = listOf(LooResponseSchema);
export type LooListResponse = z.infer<typeof LooListResponseSchema>;

/** `GET /api/loos/proximity`, nearest first. */
export const NearbyLooListResponseSchema = listOf(NearbyLooResponseSchema);
export type NearbyLooListResponse = z.infer<typeof NearbyLooListResponseSchema>;

/** `GET /api/areas`. */
export const AreaListResponseSchema = listOf(AdminAreaSchema, { countExample: 1 });
export type AreaListResponse = z.infer<typeof AreaListResponseSchema>;

/** `GET /api/loos/search`: one page of results. */
export const LooSearchResponseSchema = listOf(SearchLooResponseSchema, {
  countExample: 50,
  description:
    "Matching loos. Each is a `Loo` without `removalReason` (the free text given when a loo was removed).",
}).extend({
  total: z.number().meta({ example: 2500 }),
  page: z.number().meta({ example: 1 }),
  pageSize: z.number().meta({ example: 50 }),
  hasMore: z.boolean().meta({ example: true }),
});
export type LooSearchResponse = z.infer<typeof LooSearchResponseSchema>;

const count = (description: string, example: number) => z.number().meta({ description, example });

/** Counts for one group of toilets. Feature counts cover active toilets only. */
export const ToiletCountsSchema = z.object({
  active: count("On the map.", 11800),
  removed: count("Removed from the map.", 3900),
  accessible: count("Active and accessible.", 6200),
  noPayment: count("Active and free to use.", 9100),
  babyChange: count("Active with baby changing.", 5200),
  radar: count("Active and needing a RADAR key.", 2900),
  allGender: count("Active with gender-neutral toilets.", 1400),
  verifiedRecently: count("Active and verified within `verifiedWindowDays`.", 2100),
});
export type ToiletCounts = z.infer<typeof ToiletCountsSchema>;

/** One feature's active toilets by answer: `yes + no + unknown` is `active`. */
const answers = (yes: number, no: number) =>
  z.object({
    yes: count("Active, with the feature (the same as the feature's count).", yes),
    no: count("Active, without the feature.", no),
    unknown: count("Active, not known either way.", 11800 - yes - no),
  });

/** Each feature's active toilets split by answer: for the whole dataset, an area or `unassigned`. */
export const FeatureAnswersSchema = z.object({
  accessible: answers(6200, 3100),
  noPayment: answers(9100, 1200),
  babyChange: answers(5200, 2400),
  radar: answers(2900, 3300),
  allGender: answers(1400, 5300),
});
export type FeatureAnswers = z.infer<typeof FeatureAnswersSchema>;

const groupAnswers = FeatureAnswersSchema.describe(
  "Each feature's active toilets in this group split into yes, no and unknown. `yes` equals the feature's count beside it.",
);

/** One area's counts, and its answers. */
export const AreaStatisticsSchema = z.intersection(
  ToiletCountsSchema,
  z.object({
    name: z.string().nullable(),
    type: z.string().nullable(),
    featureAnswers: groupAnswers,
  }),
);
export type AreaStatistics = z.infer<typeof AreaStatisticsSchema>;

/** `GET /api/loos/statistics`: aggregates only. */
export const StatisticsResponseSchema = z.object({
  generatedAt: dateTime,
  verifiedWindowDays: z.number().meta({ example: 365 }),
  totals: ToiletCountsSchema,
  featureAnswers: FeatureAnswersSchema.describe(
    "Each feature's active toilets (`totals.active`) split into yes, no and unknown. `yes` equals the feature's count in `totals`.",
  ),
  areas: z
    .array(AreaStatisticsSchema)
    .describe("Every area, including those with no toilets, ordered by name."),
  unassigned: ToiletCountsSchema.extend({ featureAnswers: groupAnswers }).describe(
    "Toilets in no known area.",
  ),
});
export type StatisticsResponse = z.infer<typeof StatisticsResponseSchema>;

/** One place or postcode from `GET /api/geocode`. */
export const GeocodeResultSchema = z.object({
  label: z.string().meta({ example: "SW1A 1AA, Westminster" }),
  lat: z.number().meta({ example: 51.501009 }),
  lng: z.number().meta({ example: -0.141588 }),
  bbox: z
    .tuple([z.number(), z.number(), z.number(), z.number()])
    .optional()
    .describe("The result's extent as [west, south, east, north]."),
  kind: z.enum(["postcode", "place"]),
});
export type GeocodeResult = z.infer<typeof GeocodeResultSchema>;

/** `GET /api/geocode`: up to five results, best first. */
export const GeocodeResponseSchema = z.object({
  results: z.array(GeocodeResultSchema),
  attribution: z.string().nullable().meta({
    description: "Attribution to show with the results, or null when none is needed.",
    example: "Data © OpenStreetMap contributors, ODbL 1.0. https://osm.org/copyright",
  }),
});
export type GeocodeResponse = z.infer<typeof GeocodeResponseSchema>;

/**
 * A loo write queued for moderation (202), or a submission that changed nothing
 * (`PUT`, 200, `{ queued: false, unchanged: true }`).
 */
export const QueuedChangeResponseSchema = z.object({
  queued: z.boolean(),
  id: z.string().meta({ format: "uuid" }).optional().describe("Pending change id (when queued)."),
  unchanged: z
    .boolean()
    .optional()
    .describe("True when the submission matched the current record and nothing was queued."),
  reason: z
    .enum(["large_move", "daily_cap", "queue_mode"])
    .optional()
    .describe("Why a write from a caller who could otherwise write directly was queued."),
});
export type QueuedChangeResponse = z.infer<typeof QueuedChangeResponseSchema>;

/**
 * `GET /api/loos/write-access`: whether the caller's loo writes would go live straight away
 * now (`direct`), be queued for moderation, or be refused until they sign in (`reason`), and
 * whether a move of more than the server's `MAX_DIRECT_MOVE_METRES` would go live too
 * (`largeMovesDirect`). Leaves out the daily cap, which depends on what the account has
 * already done and only the write's 202 can say.
 */
export const WriteAccessResponseSchema = z.object({
  direct: z
    .boolean()
    .describe(
      "True when the caller's writes would be applied straight away, false when queued or refused.",
    ),
  reason: z
    .enum(["queue_mode", "read_only", "sign_in_required", "sign_in_unavailable"])
    .optional()
    .describe(
      "Why writes are not applied straight away, when it is not about the caller's account: `queue_mode` while every non-admin write is queued, `read_only` while writes are paused, `sign_in_required` when the caller is not signed in, so an add, edit, report or restore would be refused with 401 (verify needs no account), `sign_in_unavailable` when the caller sent credentials that cannot be checked just now (a write would get 503). Absent otherwise.",
    ),
  largeMovesDirect: z
    .boolean()
    .optional()
    .describe(
      "True when a move of more than 50 m (the server's `MAX_DIRECT_MOVE_METRES`) by this caller would also be applied straight away; false when it would be queued (`reason: large_move`). Only true when `direct` is. Absent from older servers: read that as false.",
    ),
});
export type WriteAccessResponse = z.infer<typeof WriteAccessResponseSchema>;

/** What an account did on the map, one kind for each row of the audit trail. */
export const CONTRIBUTION_KINDS = ["added", "edited", "removed", "restored", "confirmed"] as const;
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number];

/** A queued change's type, as the moderation queue names it. */
export const PENDING_CHANGE_TYPES = ["create", "update", "remove", "restore"] as const;
export type PendingChangeType = (typeof PENDING_CHANGE_TYPES)[number];

const contributionCount = (description: string) =>
  z.number().int().meta({ description, example: 3 });

/**
 * `GET /api/contributions`: the caller's own contributions, never anyone else's. Only what
 * reached the map is counted or listed, and only changes still waiting are in `awaiting`.
 */
export const ContributionsResponseSchema = z.object({
  summary: z
    .object({
      added: contributionCount("Toilets the account added."),
      edited: contributionCount("Edits to toilets."),
      removed: contributionCount("Toilets taken off the map."),
      restored: contributionCount("Toilets put back on the map."),
      confirmed: contributionCount("Verifications that a toilet's details are correct."),
    })
    .describe("How many of each change the account made on the map, from the audit trail."),
  awaiting: z
    .array(
      z.object({
        id: z.string().meta({ format: "uuid" }).describe("Pending change id."),
        // Plain strings, as `removalCategory` is (./loo.ts), so a reader survives a value
        // added later.
        type: z.string().meta({ enum: [...PENDING_CHANGE_TYPES] }),
        looId: z
          .string()
          .nullable()
          .describe("The toilet's id; null for a new toilet, which has none yet."),
        name: z
          .string()
          .nullable()
          .describe("The toilet's name now, or for a new toilet the name it was sent with."),
        submittedAt: dateTime,
        fields: z
          .array(z.string())
          .describe(
            "For a `create` or an `update`, the names of the fields it sets (no values); empty otherwise.",
          ),
      }),
    )
    .describe("The account's changes waiting for a moderator, oldest first."),
  changes: z
    .array(
      z.object({
        looId: z.string().describe("The toilet's id."),
        name: z.string().nullable().describe("The toilet's name now."),
        kind: z.string().meta({ enum: [...CONTRIBUTION_KINDS] }),
        at: dateTime,
      }),
    )
    .describe("One page of the account's changes on the map, newest first."),
  nextBefore: z
    .string()
    .nullable()
    .describe("Pass as `before` for the next page of `changes`; null on the last page."),
});
export type ContributionsResponse = z.infer<typeof ContributionsResponseSchema>;
