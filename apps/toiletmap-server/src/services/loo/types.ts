import {
  type AdminArea,
  type CompressedLoo,
  type Coordinates,
  type LooCommon,
  LooCommonSchema,
  type LooResponse,
  type NearbyLooResponse,
  type OpeningTimes,
} from "@toiletmap/api-contract";
import type { RemovalCategory } from "@toiletmap/api-contract/limits";
import { z } from "zod";
import { jsonValueSchema, openingTimesFromDbSchema } from "../../common/schemas";
import type { baseMutationSchema } from "../../routes/loos/schemas";

// The response shapes both workers need live in @toiletmap/api-contract.
export type {
  CompressedLoo,
  Coordinates,
  LooCommon,
  LooResponse,
  NearbyLooResponse,
  OpeningTimes,
  RemovalCategory,
};
export type AdminGeo = AdminArea;
export { REMOVAL_CATEGORIES } from "@toiletmap/api-contract/limits";

const nullableBoolean = z.boolean().nullable();
const nullableString = z.string().nullable();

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

export const ReportDiffSchema = z.record(z.string(), ReportDiffEntrySchema);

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

// Schema for validating toilets database records from JSON audit fields
// This matches the structure of the toilets table in Prisma
export const ToiletsRecordSchema = z
  .object({
    id: z.string(),
    created_at: z.coerce.date().nullable(),
    // The column allows null (no NOT NULL); a snapshot with null has no contributors.
    contributors: z
      .array(z.string())
      .nullable()
      .transform((list) => list ?? []),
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

/**
 * A create or edit as the services apply it: what the mutation schema outputs, plus two
 * fields only the report and restore flows set (no request body may carry them; the
 * schema is strict and does not list them). `active` also allows null, as the column
 * does, though a request may only send true or false.
 */
export type LooMutationAttributes = Omit<z.output<typeof baseMutationSchema>, "active"> & {
  active?: boolean | null;
  removalCategory?: RemovalCategory | null;
  duplicateOf?: string | null;
};
