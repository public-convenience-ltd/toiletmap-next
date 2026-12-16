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

/** One area's counts. */
export const AreaStatisticsSchema = z.intersection(
  ToiletCountsSchema,
  z.object({ name: z.string().nullable(), type: z.string().nullable() }),
);
export type AreaStatistics = z.infer<typeof AreaStatisticsSchema>;

/** `GET /api/loos/statistics`: aggregates only. */
export const StatisticsResponseSchema = z.object({
  generatedAt: dateTime,
  verifiedWindowDays: z.number().meta({ example: 365 }),
  totals: ToiletCountsSchema,
  areas: z
    .array(AreaStatisticsSchema)
    .describe("Every area, including those with no toilets, ordered by name."),
  unassigned: ToiletCountsSchema.describe("Toilets in no known area."),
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
 * now (`direct`), or be queued for moderation. Leaves out what depends on the change itself
 * (a large move, the daily cap), which only the write's 202 can say.
 */
export const WriteAccessResponseSchema = z.object({
  direct: z
    .boolean()
    .describe("True when the caller's writes would be applied straight away, false when queued."),
  reason: z
    .enum(["queue_mode", "read_only"])
    .optional()
    .describe(
      "Why writes are not applied straight away, when it is not about the caller: `queue_mode` while every non-admin write is queued, `read_only` while writes are paused. Absent otherwise.",
    ),
});
export type WriteAccessResponse = z.infer<typeof WriteAccessResponseSchema>;
