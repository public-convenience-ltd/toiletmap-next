import type { NearbyLoo, NearbyQuery } from "../../../api/nearby";
import {
  distanceMeters,
  formatDistance,
  isValidLatLng,
  type LatLng,
  PICKER_DISTANCE,
} from "../geometry";

/** Radius (metres) of the nearby-toilets lookup around the map centre. */
export const NEARBY_RADIUS_METERS = 150;
/** Nearby toilets are only fetched and drawn at or above this zoom. */
export const NEARBY_MIN_ZOOM = 15;
/** An existing toilet this close (metres) to the chosen spot triggers the "same toilet?" prompt. */
export const DUPLICATE_RADIUS_METERS = 30;

/** A nearby toilet the picker can draw and match: the lookup's row, with a valid location. */
export type PlacedNearbyLoo = Pick<NearbyLoo, "id" | "name" | "active"> & { location: LatLng };

export interface NearbyMatch {
  kind: "active" | "removed";
  loo: PlacedNearbyLoo;
  /** Distance in metres from the chosen spot. */
  distance: number;
}

/** The picker's lookup: removed toilets too, around the centre rounded to 6 decimal places. */
export const pickerNearbyQuery = (excludeId?: string | null): NearbyQuery => ({
  radius: NEARBY_RADIUS_METERS,
  excludeId,
  includeInactive: true,
  decimals: 6,
});

/** The rows the picker can use: those with a valid WGS84 location. */
export function placedNearbyLoos(rows: readonly NearbyLoo[]): PlacedNearbyLoo[] {
  const result: PlacedNearbyLoo[] = [];
  for (const { id, name, location, active } of rows) {
    if (!location || !isValidLatLng(location.lat, location.lng)) continue;
    result.push({ id, name, location, active });
  }
  return result;
}

/**
 * The toilet the user is most likely re-adding (or moving onto): the nearest active toilet within
 * `radius` of `target`, or failing that the nearest removed one. `excludeId` (the toilet being
 * edited) never matches.
 *
 * Moving an existing toilet passes `original` (where it is saved now): only a toilet the pin has
 * been moved towards, closer to the new spot than to the saved one, matches. Nudging a pin next
 * to a neighbour (the Women's next to the Men's, two toilets in one station) asks nothing.
 * `includeRemoved: false` (also for edits) never offers a removed toilet for restoring.
 */
export function findNearbyMatch(
  target: LatLng,
  nearby: readonly PlacedNearbyLoo[],
  excludeId?: string | null,
  radius: number = DUPLICATE_RADIUS_METERS,
  {
    original = null,
    includeRemoved = true,
  }: { original?: LatLng | null; includeRemoved?: boolean } = {},
): NearbyMatch | null {
  let active: NearbyMatch | null = null;
  let removed: NearbyMatch | null = null;
  for (const loo of nearby) {
    if (excludeId && loo.id === excludeId) continue;
    const distance = distanceMeters(target, loo.location);
    if (distance > radius) continue;
    if (!loo.active && !includeRemoved) continue;
    if (original && distance >= distanceMeters(original, loo.location)) continue;
    if (loo.active) {
      if (!active || distance < active.distance) active = { kind: "active", loo, distance };
    } else if (!removed || distance < removed.distance) {
      removed = { kind: "removed", loo, distance };
    }
  }
  return active ?? removed;
}

/** The name a duplicate question uses for the toilet it asks about. */
export const matchName = (match: NearbyMatch) =>
  match.kind === "active" ? (match.loo.name ?? "an unnamed toilet") : "the removed toilet nearby";

/** The duplicate question, as text (the same words as on screen, for the announcement). */
export const questionText = (match: NearbyMatch) =>
  match.kind === "active"
    ? `There's already a toilet ${formatDistance(match.distance, PICKER_DISTANCE)} away: ${matchName(match)}. Is it the same one?`
    : `A removed toilet was recorded ${formatDistance(match.distance, PICKER_DISTANCE)} away. Is this the same toilet, back again?`;
