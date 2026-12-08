import { isValidTime } from "@toiletmap/opening-hours";
import { z } from "zod";

/*
 * A toilet as the REST API returns it (`GET /api/loos/:id` and the other loo reads).
 *
 * The objects here strip keys they do not list rather than refusing them: the server
 * and the site deploy separately, so a reader can meet a field from a newer server,
 * and that must not turn into an outage. The server checks the other direction: its
 * tests parse what it sends with `.strict()` copies of these schemas.
 */

/** "HH:mm", 00:00 to 24:00 (24:00 is midnight at the end of the day). */
const TimeSchema = z.string().refine(isValidTime, "Time must be in HH:mm format (00:00-24:00)");

/**
 * One day: `[open, close]`, or `[]` for closed. Any pair of valid times is allowed: an
 * equal pair (or 00:00-24:00) is open 24 hours, and a close earlier than the open runs
 * overnight (see packages/opening-hours).
 */
export const DayOpeningHoursSchema = z.union([
  z.tuple([TimeSchema, TimeSchema]),
  z.array(z.never()).length(0),
]);

/** Seven days, Monday first, or `null` when the hours are not known. */
export const OpeningTimesSchema = z.array(DayOpeningHoursSchema).length(7).nullable();
export type OpeningTimes = z.infer<typeof OpeningTimesSchema>;

/** WGS84 degrees. */
export const CoordinatesSchema = z.object({
  lat: z.number(),
  lng: z.number(),
});
export type Coordinates = z.infer<typeof CoordinatesSchema>;

/** An administrative area a toilet is in. */
export const AdminAreaSchema = z.object({
  name: z.string().nullable(),
  type: z.string().nullable(),
});
export type AdminArea = z.infer<typeof AdminAreaSchema>;

const nullableBoolean = z.boolean().nullable();
const nullableString = z.string().nullable();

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
  removalCategory: nullableString,
  duplicateOf: nullableString,
  radar: nullableBoolean,
  openingTimes: OpeningTimesSchema,
  location: CoordinatesSchema.nullable(),
});
export type LooCommon = z.infer<typeof LooCommonSchema>;

/** A toilet: `GET /api/loos/:id`, and each item of the lists that return toilets. */
export const LooResponseSchema = z
  .object({
    id: z.string(),
    name: nullableString,
    area: z.array(AdminAreaSchema),
    createdAt: nullableString,
    updatedAt: nullableString,
    verifiedAt: nullableString,
    reports: z.array(z.unknown()),
    contributorsCount: z.number().int().nonnegative().default(0),
  })
  .extend(LooCommonSchema.shape);
export type LooResponse = z.infer<typeof LooResponseSchema>;

/** A toilet from `GET /api/loos/proximity`, with its distance in metres. */
export const NearbyLooResponseSchema = LooResponseSchema.extend({
  distance: z.number().nonnegative(),
});
export type NearbyLooResponse = z.infer<typeof NearbyLooResponseSchema>;
