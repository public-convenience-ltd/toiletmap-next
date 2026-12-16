import {
  bearingDegrees,
  type CompassPoint,
  compassPoint,
  distanceMeters,
  formatDistance,
  type LatLng,
  PICKER_DISTANCE,
} from "../geometry";

/** Moves larger than this (in metres) from the saved location get a "big move" warning. */
export const BIG_MOVE_METERS = 50;

/** Moves at or below this (in metres) count as "not moved" (matches the form's change threshold). */
export const NOT_MOVED_METERS = 0.5;

export interface MoveSummary {
  meters: number;
  direction: CompassPoint | null;
  /** True when the move is too small to count as a change. */
  unmoved: boolean;
  /** True when the move is large enough to deserve a "same toilet?" warning. */
  big: boolean;
  /** "Moved 23 m north-east" or "At the original location". */
  label: string;
}

/** How far, and which way, the pin has moved from where it started. */
export function describeMove(from: LatLng, to: LatLng): MoveSummary {
  const meters = distanceMeters(from, to);
  if (meters <= NOT_MOVED_METERS) {
    return {
      meters,
      direction: null,
      unmoved: true,
      big: false,
      label: "At the original location",
    };
  }
  const direction = compassPoint(bearingDegrees(from, to));
  return {
    meters,
    direction,
    unmoved: false,
    big: meters > BIG_MOVE_METERS,
    label: `Moved ${formatDistance(meters, PICKER_DISTANCE)} ${direction}`,
  };
}
