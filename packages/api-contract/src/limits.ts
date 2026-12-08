/**
 * Limits and enums of the REST API that the server's request validation enforces
 * and the site's forms repeat. This module imports nothing, so browser code can use
 * it without bundling Zod. The response schemas in this package do not apply them:
 * a reader takes what the server sends.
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
