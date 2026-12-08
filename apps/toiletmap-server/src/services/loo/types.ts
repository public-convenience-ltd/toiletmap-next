import {
  type AdminArea,
  type Coordinates,
  type LooCommon,
  LooCommonSchema,
  type LooResponse,
  LooResponseSchema,
  type NearbyLooResponse,
} from "@toiletmap/api-contract";
import type { RemovalCategory } from "@toiletmap/api-contract/limits";
import { z } from "zod";
import { jsonValueSchema, type OpeningTimes, openingTimesFromDbSchema } from "../../common/schemas";

// The response shapes both workers need live in @toiletmap/api-contract.
export type { Coordinates, LooCommon, LooResponse, NearbyLooResponse, RemovalCategory };
export type AdminGeo = AdminArea;
export { REMOVAL_CATEGORIES } from "@toiletmap/api-contract/limits";

const nullableBoolean = z.boolean().nullable();
const nullableString = z.string().nullable();

/** A loo on the map: `[id, geohash, filterMask]` (see genLooFilterBitmask in ./mappers). */
export const CompressedLooSchema = z
  .tuple([
    z.string().describe("ID"),
    z.string().describe("Geohash"),
    z.number().describe("Filter Mask"),
  ])
  .meta({ example: ["0123456789abcdef01234567", "gcpvj", 3] });
export type CompressedLoo = z.infer<typeof CompressedLooSchema>;

/** A search result as `GET /loos/search` returns it (see toSearchLoo in ./mappers). */
export const SearchLooResponseSchema = LooResponseSchema.omit({ removalReason: true }).describe(
  "A loo as search returns it: a `Loo` without `removalReason` (the free text given when a loo was removed).",
);
export type SearchLooResponse = z.infer<typeof SearchLooResponseSchema>;

export const LooSearchSortOptions = [
  "updated-desc",
  "updated-asc",
  "created-desc",
  "created-asc",
  "verified-desc",
  "verified-asc",
  "name-asc",
  "name-desc",
] as const;

const LooSearchSortSchema = z.enum(LooSearchSortOptions);
export type LooSearchSort = z.infer<typeof LooSearchSortSchema>;

// LooSearchParams is now imported from routes/loos/schemas to ensure type consistency
// This is re-exported here for convenience and backwards compatibility
export type { SearchQuery as LooSearchParams } from "../../routes/loos/schemas";

/*
 * `GET /loos/:id/reports`. These schemas give the service its types and the OpenAPI
 * document its schemas (src/docs/); nothing parses with them.
 */

/** A field's value before or after a change: any JSON, including null. */
export const DiffValueSchema = z.unknown().describe("Arbitrary JSON value.");

export const ReportDiffEntrySchema = z
  .object({
    previous: DiffValueSchema,
    current: DiffValueSchema,
  })
  .strict();
type _ReportDiffEntry = z.infer<typeof ReportDiffEntrySchema>;

export const ReportDiffSchema = z.record(z.string(), ReportDiffEntrySchema);
type _ReportDiff = z.infer<typeof ReportDiffSchema>;

const reportId = z.string().meta({ example: "9234" });
const reportContributor = z
  .string()
  .meta({ example: "jane.doe" })
  .nullable()
  .describe("Contributor identifier. Null unless the caller is a confirmed admin.");
const reportCreatedAt = z.string().meta({ format: "date-time" });
const reportDiff = ReportDiffSchema.nullable().describe(
  "Field-level changes introduced by the report.",
);

/** A report without its snapshot (the default). */
export const ReportSummaryResponseSchema = z
  .object({
    id: reportId,
    contributor: reportContributor,
    createdAt: reportCreatedAt,
    diff: reportDiff,
  })
  .strict();
export type ReportSummaryResponse = z.infer<typeof ReportSummaryResponseSchema>;

/** A report with the loo as it was after the change (`hydrate=true`). */
export const ReportResponseSchema = z
  .object({
    id: reportId,
    contributor: reportContributor,
    createdAt: reportCreatedAt,
    verifiedAt: nullableString.meta({ format: "date-time" }),
    diff: reportDiff,
  })
  .extend(LooCommonSchema.shape);
export type ReportResponse = z.infer<typeof ReportResponseSchema>;

// Re-export types for backwards compatibility
export type { OpeningTimes };

export type LooMetricsResponse = {
  recentWindowDays: number;
  totals: {
    filtered: number;
    active: number;
    verified: number;
    accessible: number;
    babyChange: number;
    radar: number;
    freeAccess: number;
    recent: number;
  };
  areas: Array<{
    areaId: string | null;
    name: string;
    count: number;
  }>;
};

// Schema for validating toilets database records from JSON audit fields
// This matches the structure of the toilets table in Prisma
export const ToiletsRecordSchema = z
  .object({
    id: z.string(),
    created_at: z.coerce.date().nullable(),
    contributors: z.array(z.string()),
    accessible: nullableBoolean,
    active: nullableBoolean,
    attended: nullableBoolean,
    automatic: nullableBoolean,
    baby_change: nullableBoolean,
    men: nullableBoolean,
    name: nullableString,
    no_payment: nullableBoolean,
    notes: nullableString,
    payment_details: nullableString,
    radar: nullableBoolean,
    removal_reason: nullableString,
    women: nullableBoolean,
    updated_at: z.coerce.date().nullable(),
    geography: jsonValueSchema.nullable(),
    urinal_only: nullableBoolean,
    all_gender: nullableBoolean,
    children: nullableBoolean,
    geohash: nullableString,
    verified_at: z.coerce.date().nullable(),
    area_id: nullableString,
    opening_times: openingTimesFromDbSchema,
    location: jsonValueSchema.nullable(),
    removal_category: nullableString,
    duplicate_of: nullableString,
  })
  .partial();

type _ToiletsRecord = z.infer<typeof ToiletsRecordSchema>;

// Schema for validating raw SQL query results (toilets with joined area fields)
export const RawLooRowSchema = z.object({
  id: z.string(),
  created_at: z.coerce.date().nullable(),
  contributors: z.array(z.string()).optional().default([]),
  accessible: nullableBoolean,
  active: nullableBoolean,
  attended: nullableBoolean,
  automatic: nullableBoolean,
  baby_change: nullableBoolean,
  men: nullableBoolean,
  name: nullableString,
  no_payment: nullableBoolean,
  notes: nullableString,
  payment_details: nullableString,
  radar: nullableBoolean,
  removal_reason: nullableString,
  women: nullableBoolean,
  updated_at: z.coerce.date().nullable(),
  urinal_only: nullableBoolean,
  all_gender: nullableBoolean,
  children: nullableBoolean,
  geohash: nullableString,
  verified_at: z.coerce.date().nullable(),
  area_id: nullableString,
  opening_times: openingTimesFromDbSchema,
  location: jsonValueSchema.nullable(),
  removal_category: nullableString.optional(),
  duplicate_of: nullableString.optional(),
  area_name: nullableString.optional(),
  area_type: nullableString.optional(),
  contributors_count: z.coerce.number().int().nonnegative().optional().default(0),
});

export type RawLooRow = z.infer<typeof RawLooRowSchema>;

// Schema for validating nearby loo query results (includes distance)
export const RawNearbyLooRowSchema = RawLooRowSchema.extend({
  distance: z.number().nonnegative(),
});

export type RawNearbyLooRow = z.infer<typeof RawNearbyLooRowSchema>;

export type LooMutationAttributes = {
  name?: string | null;
  areaId?: string | null;
  accessible?: boolean | null;
  active?: boolean | null;
  allGender?: boolean | null;
  attended?: boolean | null;
  automatic?: boolean | null;
  babyChange?: boolean | null;
  children?: boolean | null;
  men?: boolean | null;
  women?: boolean | null;
  urinalOnly?: boolean | null;
  radar?: boolean | null;
  notes?: string | null;
  noPayment?: boolean | null;
  paymentDetails?: string | null;
  removalReason?: string | null;
  /**
   * Set only by the report/restore flows (never accepted from request bodies;
   * the mutation schemas are strict and do not list it).
   */
  removalCategory?: RemovalCategory | null;
  /** Set only by the report/restore flows, like `removalCategory`. */
  duplicateOf?: string | null;
  openingTimes?: OpeningTimes;
  location?: Coordinates | null;
};
