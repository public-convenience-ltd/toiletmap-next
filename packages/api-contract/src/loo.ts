import { isValidTime, TIME_PATTERN } from "@toiletmap/opening-hours";
import { z } from "zod";
import { REMOVAL_CATEGORIES } from "./limits";

/*
 * A toilet as the REST API returns it (`GET /api/loos/:id` and the other loo reads).
 *
 * The objects here strip keys they do not list rather than refusing them: the server
 * and the site deploy separately, so a reader can meet a field from a newer server,
 * and that must not turn into an outage. The server checks the other direction: its
 * tests parse what it sends with `.strict()` copies of these schemas.
 *
 * The server generates the OpenAPI document's response schemas from these
 * (apps/toiletmap-server/src/docs/). `.describe()` and `.meta()` only feed that
 * document: parsing ignores them. Where `.meta()` states a constraint (an id's
 * pattern, a coordinate's range, an enum), it documents what the server sends
 * without making a reader refuse anything else.
 */

/** A toilet id as the server sends it: 24 lower-case hex characters (`toilets.id` is char(24)). */
const looIdDocs = {
  minLength: 24,
  maxLength: 24,
  pattern: "^[a-f0-9]{24}$",
  example: "0123456789abcdef01234567",
};

/** "HH:mm", 00:00 to 24:00 (24:00 is midnight at the end of the day). */
const TimeSchema = z
  .string()
  .refine(isValidTime, "Time must be in HH:mm format (00:00-24:00)")
  .meta({ pattern: TIME_PATTERN.source });

/**
 * One day: `[open, close]`, or `[]` for closed. Any pair of valid times is allowed: an
 * equal pair (or 00:00-24:00) is open 24 hours, and a close earlier than the open runs
 * overnight (see packages/opening-hours).
 */
export const DayOpeningHoursSchema = z.union([
  z.tuple([TimeSchema, TimeSchema]).meta({
    description:
      "A day with opening hours: [open, close] in HH:mm format, 00:00 to 24:00. An equal pair, or 00:00 to 24:00, means open 24 hours; a close before the open runs overnight.",
    example: ["09:00", "17:00"],
  }),
  z
    .array(z.never())
    .length(0)
    .meta({ description: "A closed day represented as an empty array", example: [] }),
]);

/** Seven days, Monday first, or `null` when the hours are not known. */
export const OpeningTimesSchema = z
  .array(DayOpeningHoursSchema)
  .length(7)
  .meta({
    description:
      'Opening times for each day of the week. Array has 7 elements: Monday (0) through Sunday (6). Each element is either ["HH:mm", "HH:mm"] for open days, or [] for closed days. If all opening times are unknown, the entire field is null.',
    example: [
      ["09:00", "17:00"],
      ["09:00", "17:00"],
      ["09:00", "17:00"],
      ["09:00", "17:00"],
      ["09:00", "17:00"],
      [],
      [],
    ],
  })
  .nullable();
export type OpeningTimes = z.infer<typeof OpeningTimesSchema>;

/**
 * WGS84 degrees. The ranges are documentation only: the database's geography
 * column holds nothing outside them.
 */
export const CoordinatesSchema = z
  .object({
    lat: z.number().meta({ minimum: -90, maximum: 90, example: 51.5074 }),
    lng: z.number().meta({ minimum: -180, maximum: 180, example: -0.1278 }),
  })
  .meta({ description: "Geographic coordinates (WGS84)." });
export type Coordinates = z.infer<typeof CoordinatesSchema>;

/** An administrative area a toilet is in. */
export const AdminAreaSchema = z
  .object({
    name: z.string().nullable(),
    type: z.string().nullable(),
  })
  .meta({ description: "Administrative subdivision associated with a loo." });
export type AdminArea = z.infer<typeof AdminAreaSchema>;

const nullableBoolean = z.boolean().nullable();
const nullableString = z.string().nullable();
/** An ISO 8601 UTC time, e.g. `2026-01-01T00:00:00.000Z`, or null. */
const nullableDateTime = nullableString.meta({ format: "date-time" });

/** The fields every representation of a toilet carries (a toilet, and a report's snapshot). */
export const LooCommonSchema = z.object({
  geohash: nullableString,
  accessible: nullableBoolean,
  active: nullableBoolean,
  allGender: nullableBoolean,
  attended: nullableBoolean,
  automatic: nullableBoolean,
  babyChange: nullableBoolean,
  children: nullableBoolean,
  men: nullableBoolean,
  women: nullableBoolean,
  urinalOnly: nullableBoolean,
  notes: nullableString,
  noPayment: nullableBoolean,
  paymentDetails: nullableString,
  removalReason: nullableString,
  /**
   * One of `REMOVAL_CATEGORIES` (see ./limits) while the toilet is removed. A plain
   * string here so that a reader survives a category added later.
   */
  removalCategory: nullableString.meta({
    enum: [...REMOVAL_CATEGORIES, null],
    description: "Why the loo was removed from the map. Null while it is active.",
  }),
  duplicateOf: nullableString.meta({
    maxLength: looIdDocs.maxLength,
    description: "For a removed duplicate, the id of the loo it duplicates.",
  }),
  radar: nullableBoolean,
  openingTimes: OpeningTimesSchema.describe(
    "Opening hours for each day of the week, or null if completely unknown.",
  ),
  location: CoordinatesSchema.nullable(),
});
export type LooCommon = z.infer<typeof LooCommonSchema>;

/** A toilet: `GET /api/loos/:id`, and each item of the lists that return toilets. */
export const LooResponseSchema = z
  .object({
    id: z.string().meta(looIdDocs),
    name: nullableString,
    area: z.array(AdminAreaSchema).describe("Administrative areas linked to the loo."),
    createdAt: nullableDateTime,
    updatedAt: nullableDateTime,
    verifiedAt: nullableDateTime,
    reports: z
      .array(z.unknown())
      .describe(
        "Always empty: a loo's history is at `GET /api/loos/{id}/reports`. Kept for compatibility.",
      ),
    contributorsCount: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .meta({ description: "Number of contributors recorded for the loo.", example: 4 }),
  })
  .extend(LooCommonSchema.shape);
export type LooResponse = z.infer<typeof LooResponseSchema>;

/** A toilet from `GET /api/loos/proximity`, with its distance in metres. */
export const NearbyLooResponseSchema = LooResponseSchema.extend({
  distance: z
    .number()
    .nonnegative()
    .meta({ description: "Distance from the requested point in meters.", example: 73.2 }),
  active: nullableBoolean.describe(
    "False for removed loos, which are only returned with `includeInactive=true`.",
  ),
});
export type NearbyLooResponse = z.infer<typeof NearbyLooResponseSchema>;

/** A toilet from `GET /api/loos/search`: a {@link LooResponseSchema} without `removalReason`. */
export const SearchLooResponseSchema = LooResponseSchema.omit({ removalReason: true }).describe(
  "A loo as search returns it: a `Loo` without `removalReason` (the free text given when a loo was removed).",
);
export type SearchLooResponse = z.infer<typeof SearchLooResponseSchema>;

/**
 * A toilet on the map, `[id, geohash, filterMask]` (`/api/loos/dump`, `/api/loos/updates`
 * and the `compressed` of a write). The mask's bits are `FILTER_BITS` in ./limits.
 */
export const CompressedLooSchema = z
  .tuple([
    z.string().describe("ID"),
    z.string().describe("Geohash"),
    z.number().describe("Filter Mask"),
  ])
  .meta({ example: ["0123456789abcdef01234567", "gcpvj", 3] });
export type CompressedLoo = z.infer<typeof CompressedLooSchema>;
