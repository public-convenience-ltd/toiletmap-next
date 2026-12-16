/**
 * Values both workers need and must agree on: the limits and enums the server's request
 * validation enforces and the site's forms repeat, the map's filter bitmask, the
 * postcode shapes the place search treats specially and the header the site's proxy
 * sends it. This module imports nothing, so browser code (the site's and the admin's
 * islands) can use it without bundling Zod.
 * The response schemas in this package do not apply the limits: a reader takes what the
 * server sends.
 */

/**
 * Why a toilet was removed from the map (`removalCategory`, and the `reason`
 * of `POST /api/loos/:id/report`). Free-text details live in `removalReason`.
 */
export const REMOVAL_CATEGORIES = [
  "permanently_closed",
  "does_not_exist",
  "not_public",
  "duplicate",
  "other",
] as const;
export type RemovalCategory = (typeof REMOVAL_CATEGORIES)[number];

/** A toilet's `name`. */
export const LOO_NAME_MAX_LENGTH = 200;

/** A toilet's `notes`, `paymentDetails` and `removalReason`. */
export const LOO_TEXT_MAX_LENGTH = 2000;

/**
 * The free-text `details` of a report or restore. A report stores them as
 * `removalReason`, so this is never more than {@link LOO_TEXT_MAX_LENGTH}.
 */
export const REPORT_DETAILS_MAX_LENGTH = 2000;

/**
 * `POST /api/feedback`: the column sizes of `public.feedback`
 * (apps/toiletmap-server/supabase/migrations/20240823182342_feedback_table.sql).
 */
export const FEEDBACK_TEXT_MAX_LENGTH = 5000;
export const FEEDBACK_EMAIL_MAX_LENGTH = 255;
export const FEEDBACK_ROUTE_MAX_LENGTH = 255;

/**
 * The map's filter bitmask: the third item of a `CompressedLoo` (`[id, geohash, mask]`)
 * sets each bit whose feature is true. Legacy GraphQL's compressed strings carry the
 * same mask.
 */
export const FILTER_BITS = {
  NO_PAYMENT: 0b00000001,
  ALL_GENDER: 0b00000010,
  AUTOMATIC: 0b00000100,
  ACCESSIBLE: 0b00001000,
  BABY_CHNG: 0b00010000,
  RADAR: 0b00100000,
} as const;

/** `GET /api/loos/search`: the `sort` values. */
export const LOO_SEARCH_SORTS = [
  "updated-desc",
  "updated-asc",
  "created-desc",
  "created-asc",
  "verified-desc",
  "verified-asc",
  "name-asc",
  "name-desc",
] as const;
export type LooSearchSort = (typeof LOO_SEARCH_SORTS)[number];

/**
 * `GET /api/loos/search`: the largest row offset (`(page - 1) * limit`) accepted. The
 * whole dataset, inactive loos included, is a few tens of thousands of rows, so every
 * page the explorers offer fits even at 10 per page; it only stops absurd offsets.
 */
export const MAX_SEARCH_OFFSET = 100_000;

/** `GET /api/loos/search`: `search`, `areaName` and `area`. */
export const SEARCH_TEXT_MAX_LENGTH = 200;

/** `GET /api/loos/search`: `areaType`. */
export const SEARCH_AREA_TYPE_MAX_LENGTH = 100;

/**
 * `GET /api/geocode`: `q`, counted after it is normalised (trimmed, spaces collapsed).
 * The shortest is an outcode such as "M1".
 */
export const GEOCODE_QUERY_MIN_LENGTH = 2;
export const GEOCODE_QUERY_MAX_LENGTH = 200;

/**
 * A UK postcode ("SW1A1AA") and an outcode ("M1", "SW1A"), tested against the query with
 * its spaces removed and in upper case. The geocoder looks these up at postcodes.io, and
 * `mode=suggest` answers nothing else, so the site only searches while typing for them.
 */
export const FULL_POSTCODE_PATTERN = /^[A-Z]{1,2}[0-9][A-Z0-9]?[0-9][A-Z]{2}$/;
export const OUTCODE_PATTERN = /^[A-Z]{1,2}[0-9][A-Z0-9]?$/;

/**
 * `GET /api/geocode`: the request header the site's proxy sends `SITE_PROXY_SECRET` in.
 * When the server has that secret, it answers place search only to requests that carry it.
 */
export const SITE_PROXY_HEADER = "x-toiletmap-site-proxy";

/**
 * `GET /api/pending-changes/status`: the most pending-change ids one request may ask about.
 * The site asks about the changes it remembers in this browser, oldest first, at most this
 * many at a time.
 */
export const MAX_PENDING_STATUS_IDS = 50;
