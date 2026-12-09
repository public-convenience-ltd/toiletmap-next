import { OpeningTimesSchema } from "@toiletmap/api-contract";
import {
  LOO_NAME_MAX_LENGTH,
  LOO_SEARCH_SORTS,
  LOO_TEXT_MAX_LENGTH,
  MAX_SEARCH_OFFSET,
  REMOVAL_CATEGORIES,
  REPORT_DETAILS_MAX_LENGTH,
  SEARCH_AREA_TYPE_MAX_LENGTH,
  SEARCH_TEXT_MAX_LENGTH,
} from "@toiletmap/api-contract/limits";
import { z } from "zod";
import {
  DEFAULT_PROXIMITY_RADIUS,
  GEOHASH_CHARACTER_CLASS,
  HEAVY_PROXIMITY_RADIUS,
  LOO_ID_LENGTH,
  LOO_ID_PATTERN,
  MAX_DIRECT_MOVE_METRES,
  MAX_GEOHASH_PREFIX_LENGTH,
  MAX_IDS_PER_REQUEST,
  MAX_PROXIMITY_RADIUS,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_PAGE,
  MIN_GEOHASH_PREFIX_LENGTH,
  MIN_SEARCH_LIMIT,
  PROXIMITY_COORDINATE_DECIMALS,
} from "../../common/constants";
import {
  booleanField,
  booleanFilterSchema,
  createNumberParam,
  normalizeOptionalOption,
  nullableTrimmed,
  optionalTrimmedFilter,
  QUERY_NUMBER_FORMAT,
  QUERY_WHOLE_NUMBER_FORMAT,
  queryNumber,
  triStateFilterSchema,
} from "../../common/schemas";
import { SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS, SYNC_CURSOR_MAX_AGE_DAYS } from "../../services/loo";

const LOO_ID_MESSAGE = `must be a ${LOO_ID_LENGTH} character hexadecimal id`;

/**
 * The one loo id schema, for path parameters, `?ids=`, `exclude`, body ids,
 * `areaId` and `duplicateOf`: trimmed and lowercased, then exactly
 * {@link LOO_ID_PATTERN} (24 hex characters). Anything else is a 400 before
 * it reaches a query.
 */
export const looIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(LOO_ID_PATTERN, LOO_ID_MESSAGE)
  // For the API docs, which describe what a caller may send: LOO_ID_PATTERN, case ignored.
  .meta({
    minLength: LOO_ID_LENGTH,
    maxLength: LOO_ID_LENGTH,
    pattern: `^[0-9a-fA-F]{${LOO_ID_LENGTH}}$`,
  });

/**
 * An optional `true`/`false` query flag, documented by `description`. Case and surrounding
 * whitespace are ignored; absent or empty is false.
 */
const queryFlag = (description: string) =>
  z
    .preprocess(normalizeOptionalOption, z.enum(["true", "false"]).default("false"))
    .transform((value) => value === "true")
    .describe(`${description} \`true\` or \`false\`, case ignored; empty counts as \`false\`.`);

const COORDINATE_SCALE = 10 ** PROXIMITY_COORDINATE_DECIMALS;

/** Rounds to {@link PROXIMITY_COORDINATE_DECIMALS} places (about 1 m); `+ 0` turns -0 into 0. */
const roundCoordinate = (value: number) =>
  Math.round(value * COORDINATE_SCALE) / COORDINATE_SCALE + 0;

export const proximitySchema = z
  .object({
    lat: queryNumber(
      z.coerce
        .number()
        .min(-90, "lat must be within -90 and 90")
        .max(90, "lat must be within -90 and 90")
        .transform(roundCoordinate),
    ).meta({
      description: `Latitude in decimal degrees. ${QUERY_NUMBER_FORMAT}`,
      example: 51.5074,
    }),
    lng: queryNumber(
      z.coerce
        .number()
        .min(-180, "lng must be within -180 and 180")
        .max(180, "lng must be within -180 and 180")
        .transform(roundCoordinate),
    ).meta({
      description: `Longitude in decimal degrees. ${QUERY_NUMBER_FORMAT}`,
      example: -0.1278,
    }),
    radius: queryNumber(
      z.coerce
        .number()
        .int()
        .positive()
        .max(MAX_PROXIMITY_RADIUS, `radius must be <= ${MAX_PROXIMITY_RADIUS} meters`)
        .default(DEFAULT_PROXIMITY_RADIUS),
    ).describe(
      `Search radius in meters (default ${DEFAULT_PROXIMITY_RADIUS}). A radius over ${HEAVY_PROXIMITY_RADIUS} takes the stricter heavy-read rate limit. ${QUERY_WHOLE_NUMBER_FORMAT}`,
    ),
    // `true` lets the site offer "Is it back? Restore it" for a removed loo.
    includeInactive: queryFlag(
      "Also return removed (inactive) loos, flagged `active: false`. Default: active loos only.",
    ),
    exclude: looIdSchema.optional().describe("A loo id to leave out (e.g. the loo being edited)."),
  })
  .strict();

/*
 * The request bodies below. Their `.describe()` and `.meta()` only feed the OpenAPI
 * document (src/docs/), which is generated from these schemas; parsing ignores them.
 * They document what JSON Schema cannot say: the transforms (trimming, empty to null)
 * and the rules checked in code (here and in write-guards.ts).
 */

/**
 * A location in a write: finite WGS84 degrees, anywhere in the world. The
 * route refuses exactly 0,0 from non-admins (see write-guards.ts). `params`
 * are the object's own Zod options (a new toilet's message for a missing one).
 */
const coordinatesSchema = (params?: Parameters<typeof z.object>[1]) =>
  z
    .object(
      {
        lat: z
          .number()
          .finite()
          .min(-90, "lat must be within -90 and 90")
          .max(90, "lat must be within -90 and 90")
          .meta({ example: 51.5074 }),
        lng: z
          .number()
          .finite()
          .min(-180, "lng must be within -180 and 180")
          .max(180, "lng must be within -180 and 180")
          .meta({ example: -0.1278 }),
      },
      params,
    )
    .strict()
    .meta({
      description:
        'Geographic coordinates (WGS84). In writes, lat must be within -90..90 and lng within -180..180; any location in the world is accepted, but a non-admin\'s new or changed location of exactly 0,0 ("Null Island", what an unset or broken location produces) fails with 400 `location_invalid`.',
    });

const mutationCoordinatesSchema = coordinatesSchema();

/**
 * A new toilet's location, which nobody may leave out or send as null: a toilet without one
 * cannot be shown or found. Every other field of a new toilet may be left out (the table
 * allows null in each, and stored toilets without a name exist).
 */
const newLooLocationSchema = coordinatesSchema({
  error: (issue) => (issue.code === "invalid_type" ? "A new toilet needs a location" : undefined),
});

/** Trimming and empty-to-null, which JSON Schema cannot express. */
const TRIMMED_TO_NULL = "Surrounding spaces are trimmed; an empty string means null.";

/** The `updatedAt` a client loaded before editing (see updateMutationSchema). */
const optionalBaseUpdatedAt = z.iso
  .datetime({ offset: true, message: "baseUpdatedAt must be an ISO-8601 datetime" })
  .optional();

const BASE_UPDATED_AT_CONFLICT =
  "The `updatedAt` the client loaded. A mismatch returns 409 `conflict`.";

/** Free-text details on a report or restore; empty reads as absent. */
const optionalDetails = z
  .string()
  .trim()
  .max(REPORT_DETAILS_MAX_LENGTH, `details must be at most ${REPORT_DETAILS_MAX_LENGTH} characters`)
  .optional()
  .transform((value) => (value ? value : undefined));

const DETAILS_TRIMMED = "Surrounding spaces are trimmed; an empty string counts as absent.";

/**
 * Fields every caller may send in POST/PUT bodies. Non-admins may not send
 * `active` or `removalReason`, nor `location: null` (see write-guards.ts):
 * they report and restore instead. `removalCategory` and `duplicateOf` are
 * set only by report/restore, so no body may carry them.
 */
export const baseMutationSchema = z
  .object({
    name: nullableTrimmed(LOO_NAME_MAX_LENGTH).describe(TRIMMED_TO_NULL),
    areaId: looIdSchema.nullable().optional(),
    accessible: booleanField,
    // `active` is a soft-delete flag: it must be an explicit true/false. A null
    // would silently hide the toilet from the map with no recorded reason.
    active: z
      .boolean()
      .optional()
      .describe(
        "Admins only (anyone else gets 400 `admin_only_fields`; use `/report` and `/restore`). Whether the loo is shown on the map. Must be true or false; null is rejected.",
      ),
    allGender: booleanField,
    attended: booleanField,
    automatic: booleanField,
    babyChange: booleanField,
    children: booleanField,
    men: booleanField,
    women: booleanField,
    urinalOnly: booleanField,
    radar: booleanField,
    notes: nullableTrimmed(LOO_TEXT_MAX_LENGTH).describe(TRIMMED_TO_NULL),
    noPayment: booleanField,
    paymentDetails: nullableTrimmed(LOO_TEXT_MAX_LENGTH).describe(TRIMMED_TO_NULL),
    removalReason: nullableTrimmed(LOO_TEXT_MAX_LENGTH).describe(
      `Admins only (anyone else gets 400 \`admin_only_fields\`). ${TRIMMED_TO_NULL}`,
    ),
    openingTimes: OpeningTimesSchema.optional(),
    // allow clearing with null (admins only) and omit with undefined
    location: mutationCoordinatesSchema
      .nullable()
      .optional()
      .describe(
        `Optional location update. Null clears an existing location (admins only; anyone else gets 400 \`location_required\`). A non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m is queued (202, \`reason: large_move\`).`,
      ),
  })
  .strict()
  .meta({ description: "Attributes accepted when creating or updating a loo." });

/**
 * A new toilet: the base fields with a location required. What a queued create stores
 * (services/pending-change/payloads.ts), and what a PUT that would create must carry.
 */
export const newLooSchema = baseMutationSchema.extend({
  location: newLooLocationSchema.describe(
    "Required: where the new loo is (WGS84; lat within -90..90, lng within -180..180). Leaving it out or sending null is a 400 for everyone. Anywhere in the world is accepted, but a non-admin's location of exactly 0,0 fails with 400 `location_invalid`.",
  ),
});

/**
 * Where `fields` fall short of a new toilet, in Zod's formatted tree (as validate() answers),
 * or null when they do not. For a PUT that would create: its body was validated as an edit,
 * which may leave the location out.
 */
export const newLooIssues = (fields: { location?: unknown }) => {
  const result = newLooSchema.pick({ location: true }).safeParse({ location: fields.location });
  return result.success ? null : z.formatError(result.error);
};

/** POST body. Only admins may choose the `id`; everyone else gets a generated one. */
export const createMutationSchema = newLooSchema
  .extend({
    id: looIdSchema.optional().meta({
      description:
        "Admins only; anyone else gets 400 `id_not_allowed` (omit it and an id is generated). Upper case is accepted and lowercased.",
      example: "0123456789abcdef01234567",
    }),
  })
  .meta({ description: "A new loo. `location` is required; every other field may be left out." });

/**
 * PUT body. `baseUpdatedAt` is the `updatedAt` the client loaded before editing;
 * when supplied and the record has changed since, the server responds 409.
 * It is a concurrency token only and is stripped before reaching the service.
 */
export const updateMutationSchema = baseMutationSchema
  .extend({
    baseUpdatedAt: optionalBaseUpdatedAt.describe(
      "The `updatedAt` of the record the client loaded. If the record has changed since, the request fails with 409 and the current record.",
    ),
  })
  .meta({
    description:
      "Omitted fields are left unchanged; null clears a field. Fields equal to the stored value are ignored.",
  });

/**
 * The report fields, which a queued removal stores as they are (see
 * services/pending-change/payloads.ts). `details` is required for `other`,
 * `duplicateOf` for `duplicate` (and only allowed there).
 */
const reportFieldsSchema = z
  .object({
    reason: z
      .enum(REMOVAL_CATEGORIES, {
        message: `reason must be one of: ${REMOVAL_CATEGORIES.join(", ")}`,
      })
      .describe(
        "permanently_closed, does_not_exist (or in the wrong place), not_public, duplicate, or other.",
      ),
    details: optionalDetails.describe(
      `Free text, stored as \`removalReason\`. Required for \`other\`; otherwise a default sentence for the reason is stored. ${DETAILS_TRIMMED}`,
    ),
    duplicateOf: looIdSchema
      .optional()
      .describe(
        "Required for `duplicate` (and only allowed there): an active loo other than this one.",
      ),
  })
  .strict();

const checkReportFields = (
  value: z.output<typeof reportFieldsSchema>,
  ctx: z.RefinementCtx<z.output<typeof reportFieldsSchema>>,
) => {
  if (value.reason === "other" && !value.details) {
    ctx.addIssue({
      code: "custom",
      path: ["details"],
      message: "Tell us what is wrong with this toilet",
    });
  }
  if (value.reason === "duplicate" && !value.duplicateOf) {
    ctx.addIssue({
      code: "custom",
      path: ["duplicateOf"],
      message: "Choose the toilet this one duplicates",
    });
  }
  if (value.reason !== "duplicate" && value.duplicateOf !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["duplicateOf"],
      message: "duplicateOf is only allowed when the reason is duplicate",
    });
  }
};

/** What a queued removal stores: the report fields, with their rules. */
export const reportPayloadSchema = reportFieldsSchema.superRefine(checkReportFields);

/** POST /loos/:id/report: the report fields and an optional `baseUpdatedAt`. */
export const reportSchema = reportFieldsSchema
  .extend({ baseUpdatedAt: optionalBaseUpdatedAt.describe(BASE_UPDATED_AT_CONFLICT) })
  .superRefine(checkReportFields);

/** What a queued restore stores: the moderator note, if any. */
export const restorePayloadSchema = z
  .object({
    details: optionalDetails.describe(
      `Optional note for the moderator. Kept on queued restores only; a direct (trusted) restore does not store it and answers with \`detailsIgnored: true\`. ${DETAILS_TRIMMED}`,
    ),
  })
  .strict();

/** POST /loos/:id/restore */
export const restoreSchema = restorePayloadSchema.extend({
  baseUpdatedAt: optionalBaseUpdatedAt.describe(BASE_UPDATED_AT_CONFLICT),
});

/**
 * Every query schema below is `.strict()`: an unknown parameter is a 400, so
 * junk parameters cannot be used to vary cache keys or smuggle options.
 *
 * Like the bodies above, the query and path schemas carry their API documentation:
 * each field's description becomes its parameter's (src/docs/components.ts).
 */
const DEFAULT_SEARCH_LIMIT = 50;
const ALL_OR_UNKNOWN = "Omit to include all values, or use `unknown` for records where";

const searchQueryShape = z
  .object({
    search: optionalTrimmedFilter(SEARCH_TEXT_MAX_LENGTH).describe(
      "Keyword search across id, name, geohash, and notes.",
    ),
    areaName: optionalTrimmedFilter(SEARCH_TEXT_MAX_LENGTH).describe(
      "Matches administrative area name (case-insensitive).",
    ),
    area: optionalTrimmedFilter(SEARCH_TEXT_MAX_LENGTH).describe(
      "One administrative area by its exact name (case-insensitive). `areaName` matches any part of a name.",
    ),
    areaType: optionalTrimmedFilter(SEARCH_AREA_TYPE_MAX_LENGTH).describe(
      "Matches administrative area type (case-insensitive).",
    ),
    active: triStateFilterSchema.describe(
      `Active status. ${ALL_OR_UNKNOWN} active status is not available.`,
    ),
    accessible: triStateFilterSchema.describe(
      `Whether the toilet is accessible. ${ALL_OR_UNKNOWN} accessibility information is not available.`,
    ),
    allGender: triStateFilterSchema.describe(
      `Whether the toilet is all-gender. ${ALL_OR_UNKNOWN} this information is not available.`,
    ),
    radar: triStateFilterSchema.describe(
      `Whether a RADAR key is required. ${ALL_OR_UNKNOWN} RADAR key information is not available.`,
    ),
    babyChange: triStateFilterSchema.describe(
      `Whether baby change facilities are available. ${ALL_OR_UNKNOWN} this information is not available.`,
    ),
    noPayment: triStateFilterSchema.describe(
      `Whether the toilet is free (no payment required). ${ALL_OR_UNKNOWN} payment information is not available.`,
    ),
    verified: booleanFilterSchema.describe("Verification status. Use `any` to include all values."),
    hasLocation: booleanFilterSchema.describe(
      "Filter by whether the record has a known location. Use `any` to include all values.",
    ),
    sort: z
      .preprocess(normalizeOptionalOption, z.enum(LOO_SEARCH_SORTS).default("updated-desc"))
      .default("updated-desc")
      .describe("Sort order for results."),
    limit: createNumberParam(MIN_SEARCH_LIMIT, MAX_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT).describe(
      `Maximum results per page (${MIN_SEARCH_LIMIT}–${MAX_SEARCH_LIMIT}, default ${DEFAULT_SEARCH_LIMIT}). ${QUERY_WHOLE_NUMBER_FORMAT}`,
    ),
    page: createNumberParam(1, MAX_SEARCH_PAGE, 1).describe(
      `Page number (1-indexed, default 1). \`(page - 1) * limit\` must be at most ${MAX_SEARCH_OFFSET}. ${QUERY_WHOLE_NUMBER_FORMAT}`,
    ),
  })
  .strict();

/** The search query; the offset it implies is capped at {@link MAX_SEARCH_OFFSET}. */
export const searchQuerySchema = searchQueryShape.superRefine((value, ctx) => {
  if ((value.page - 1) * value.limit > MAX_SEARCH_OFFSET) {
    ctx.addIssue({
      code: "custom",
      path: ["page"],
      message: `page is too far in: (page - 1) * limit must be at most ${MAX_SEARCH_OFFSET}`,
    });
  }
});

/** GET /loos/statistics takes no parameters (so none can vary its cache key). */
export const statisticsQuerySchema = z.object({}).strict();

// Path parameter validation schemas
export const looIdParamSchema = z
  .object({
    id: looIdSchema.describe(`${LOO_ID_LENGTH} character loo identifier.`),
  })
  .strict();

/**
 * Geohash alphabet only ({@link GEOHASH_CHARACTER_CLASS}), so the prefix can
 * never contain a LIKE wildcard or escape character and the `startsWith`
 * prefix match is always literal.
 */
const GEOHASH_PREFIX_PATTERN = new RegExp(
  `^${GEOHASH_CHARACTER_CLASS}{${MIN_GEOHASH_PREFIX_LENGTH},${MAX_GEOHASH_PREFIX_LENGTH}}$`,
);

/** {@link GEOHASH_CHARACTER_CLASS} with its upper-case letters added, for the docs. */
const ANY_CASE_GEOHASH_CLASS = GEOHASH_CHARACTER_CLASS.replace(
  /[a-z]+/,
  (letters) => letters + letters.toUpperCase(),
);

export const geohashParamSchema = z
  .object({
    geohash: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        GEOHASH_PREFIX_PATTERN,
        `geohash must be ${MIN_GEOHASH_PREFIX_LENGTH}-${MAX_GEOHASH_PREFIX_LENGTH} geohash (base32) characters`,
      )
      // For the API docs, which describe what a caller may send: upper case is accepted.
      .meta({
        description: `Geohash prefix to match: ${MIN_GEOHASH_PREFIX_LENGTH}-${MAX_GEOHASH_PREFIX_LENGTH} geohash (base32) characters. Upper case is accepted and lowercased before the (case-sensitive) prefix match. Prefixes of exactly ${MIN_GEOHASH_PREFIX_LENGTH} characters take the stricter heavy-read rate limit.`,
        minLength: MIN_GEOHASH_PREFIX_LENGTH,
        maxLength: MAX_GEOHASH_PREFIX_LENGTH,
        pattern: `^${ANY_CASE_GEOHASH_CLASS}{${MIN_GEOHASH_PREFIX_LENGTH},${MAX_GEOHASH_PREFIX_LENGTH}}$`,
        example: "gcpvj",
      }),
  })
  .strict();

// Query parameter validation schemas
export const geohashQuerySchema = z
  .object({
    active: z
      .preprocess(
        (value) => {
          if (typeof value !== "string") return value;
          const normalized = value.trim().toLowerCase();
          if (normalized === "true") return "true";
          if (normalized === "false") return "false";
          if (normalized === "any" || normalized === "all") return "any";
          return "true";
        },
        z.enum(["true", "false", "any"]).default("true"),
      )
      .transform((value) => (value === "any" ? null : value === "true")),
    compressed: queryFlag(
      "Return compressed data optimized for map rendering. If true, returns CompressedLoo objects.",
    ),
    summary: queryFlag(
      "Accepted for compatibility and ignored: the response is the same as without it (Loo objects, or CompressedLoo tuples with `compressed=true`).",
    ),
  })
  .strict();

export const dumpQuerySchema = z
  .object({
    rich: queryFlag(
      'Return full loo details instead of compressed tuples. WARNING: Large response size. Has its own ETag (`W/"dump-rich-..."`).',
    ),
  })
  .strict();

export const reportsQuerySchema = z
  .object({
    hydrate: queryFlag("Set to true to include full report snapshots instead of diffs."),
  })
  .strict();

export const idsQuerySchema = z
  .object({
    ids: z
      .union([z.string(), z.array(z.string())])
      .transform((value) => {
        const rawIds = Array.isArray(value) ? value : [value];
        const ids = rawIds
          .flatMap((v) => v.split(","))
          .map((v) => v.trim().toLowerCase())
          .filter((v) => v.length > 0);
        // Duplicates add nothing; the first occurrence keeps its place in the order.
        return [...new Set(ids)];
      })
      .refine((ids) => ids.length > 0, {
        message: "Provide ids query parameter (comma separated or repeated) to fetch loos",
      })
      .refine((ids) => ids.length <= MAX_IDS_PER_REQUEST, {
        message: `At most ${MAX_IDS_PER_REQUEST} ids per request`,
      })
      .refine((ids) => ids.every((id) => LOO_ID_PATTERN.test(id)), {
        message: `Each id ${LOO_ID_MESSAGE}`,
      }),
  })
  .strict();

export type SearchQuery = z.infer<typeof searchQuerySchema>;

const SYNC_CURSOR_MAX_AGE_MS = SYNC_CURSOR_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
const SYNC_CURSOR_FUTURE_ALLOWANCE_MS = SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS * 1000;
const REFETCH_DUMP = "Fetch /api/loos/dump again and use its cursor";

/**
 * `since` must be a cursor the server could have issued recently: no older
 * than {@link SYNC_CURSOR_MAX_AGE_DAYS} and not ahead of the clock. Anything
 * else is a 400 before a query runs, and the client starts over from the dump.
 * A value that is not a date fails only the datetime check (NaN compares false).
 */
export const updatesQuerySchema = z
  .object({
    // The message replaces only the format error, so a missing or repeated `since` keeps
    // Zod's "expected string" message.
    since: z.iso
      .datetime({
        error: (issue) =>
          issue.code === "invalid_format"
            ? "Invalid ISO date string for 'since' parameter"
            : undefined,
      })
      .refine((since) => !(Date.now() - Date.parse(since) > SYNC_CURSOR_MAX_AGE_MS), {
        message: `'since' is more than ${SYNC_CURSOR_MAX_AGE_DAYS} days old. ${REFETCH_DUMP}`,
      })
      .refine((since) => !(Date.parse(since) - Date.now() > SYNC_CURSOR_FUTURE_ALLOWANCE_MS), {
        message: `'since' is in the future. ${REFETCH_DUMP}`,
      })
      .describe(
        "A `cursor` returned by `/api/loos/dump` or `/api/loos/updates` (ISO 8601 in UTC with a trailing `Z`; an offset such as `+00:00` is rejected). Do not send the client clock.",
      ),
  })
  .strict();
