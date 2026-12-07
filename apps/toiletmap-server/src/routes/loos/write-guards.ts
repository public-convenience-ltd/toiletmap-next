import { MAX_DIRECT_MOVE_METRES } from "../../common/constants";
import { haversineDistanceMetres } from "../../services/loo/diff";
import type { Coordinates, LooMutationAttributes } from "../../services/loo/types";

/**
 * Write guards for callers who are not confirmed admins. They keep removals,
 * restores and long moves on the paths that record a reason or can be
 * moderated. They apply to every non-admin POST/PUT, whether it would be
 * written directly or queued for moderation; admins (`isConfirmedAdmin`) skip
 * them.
 *
 * - `active` and `removalReason` are refused: removing a toilet from the map
 *   and putting it back go through POST /loos/:id/report and /restore, which
 *   keep a category and can be moderated.
 * - `location: null` is refused: it would take the toilet off the map with no
 *   recorded reason.
 * - A new or changed location may be anywhere in the world (the map is
 *   worldwide) except exactly 0,0 ({@link isNullIsland}).
 * - `id` on create is refused: ids are generated.
 * - A move of an existing toilet by more than {@link MAX_DIRECT_MOVE_METRES}
 *   is queued, even for a trusted contributor (see {@link isLargeMove}).
 */

/** Body fields only admins may send to POST/PUT /loos. */
export const ADMIN_ONLY_MUTATION_FIELDS = ["active", "removalReason"] as const;

/** A refused non-admin write: the 400 body. `issues` uses Zod's formatted shape, keyed by field. */
export type WriteRefusal = {
  error: "admin_only_fields" | "location_required" | "location_invalid" | "id_not_allowed";
  message: string;
  issues: { _errors: string[]; [field: string]: string[] | { _errors: string[] } };
};

const refusal = (
  error: WriteRefusal["error"],
  message: string,
  fields: Record<string, string>,
): WriteRefusal => ({
  error,
  message,
  issues: {
    _errors: [],
    ...Object.fromEntries(
      Object.entries(fields).map(([field, fieldMessage]) => [field, { _errors: [fieldMessage] }]),
    ),
  },
});

/**
 * Whether `location` is exactly 0,0 ("Null Island", in the Gulf of Guinea):
 * the value a broken geolocation, an unset form field or a coding bug
 * produces, never a real toilet. Range checks (lat -90..90, lng -180..180)
 * are the schema's job.
 */
export const isNullIsland = ({ lat, lng }: Coordinates): boolean => lat === 0 && lng === 0;

/**
 * Checks the fields a non-admin sent (before diffing): no admin-only field
 * and no `location: null`. Returns the refusal, or null when allowed.
 */
export const checkNonAdminFields = (mutation: LooMutationAttributes): WriteRefusal | null => {
  const sent = ADMIN_ONLY_MUTATION_FIELDS.filter((field) => mutation[field] !== undefined);
  if (sent.length > 0) {
    return refusal(
      "admin_only_fields",
      "Only admins can set active or removalReason. To take a toilet off the map, report it " +
        "(POST /api/loos/:id/report); to put it back, restore it (POST /api/loos/:id/restore).",
      Object.fromEntries(sent.map((field) => [field, `${field} can only be set by an admin`])),
    );
  }
  if (mutation.location === null) {
    return refusal(
      "location_required",
      "A toilet's location cannot be removed. To take it off the map, report it instead.",
      { location: "location cannot be cleared" },
    );
  }
  return null;
};

/**
 * Checks a location a non-admin would write (a create's, or an edit's after
 * diffing, so an unchanged location never blocks other edits). Returns the
 * refusal, or null when allowed.
 */
export const checkNonAdminLocation = (
  location: Coordinates | null | undefined,
): WriteRefusal | null => {
  if (!location || !isNullIsland(location)) return null;
  return refusal(
    "location_invalid",
    "0,0 is not a real toilet location: it is what an unset or broken location looks like. " +
      "Place the toilet on the map instead.",
    { location: "location cannot be 0,0" },
  );
};

/** The refusal for a non-admin create that names its own id. */
export const idNotAllowedRefusal = (): WriteRefusal =>
  refusal("id_not_allowed", "Only admins can choose a toilet's id; leave id out.", {
    id: "id can only be set by an admin",
  });

/**
 * Whether moving a toilet from `from` to `to` counts as a large move (more
 * than {@link MAX_DIRECT_MOVE_METRES}), which a non-admin cannot apply
 * directly. Placing a toilet that had no location is not a move.
 */
export const isLargeMove = (
  from: Coordinates | null | undefined,
  to: Coordinates | null | undefined,
): boolean => !!from && !!to && haversineDistanceMetres(from, to) > MAX_DIRECT_MOVE_METRES;

/**
 * Whether changing a toilet's location from `from` to `to` is a move, by any
 * distance: what the per-account daily cap counts alongside removals (see
 * services/write-caps.ts). Placing a toilet that had no location is not.
 */
export const isMove = (
  from: Coordinates | null | undefined,
  to: Coordinates | null | undefined,
): boolean => !!from && !!to && (from.lat !== to.lat || from.lng !== to.lng);
