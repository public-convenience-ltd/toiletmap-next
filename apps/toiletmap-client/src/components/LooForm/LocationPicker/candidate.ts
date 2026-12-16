import { PIN_PLACE_ZOOM } from "../../LooMap/mapView";
import { distanceMeters, type LatLng } from "../geometry";
import { describeMove, type MoveSummary, NOT_MOVED_METERS } from "./move";
import type { PickerIssue } from "./types";

/** The picker never keeps a location from further out than this: the pin must be accurate. */
export const MIN_CONFIRM_ZOOM = PIN_PLACE_ZOOM;

export type Candidate =
  /** The centre is where the form's location already is: nothing new to keep. */
  | { kind: "same" }
  /** A new toilet whose pin hasn't been placed: the map is where it opened. */
  | { kind: "unplaced" }
  /** A new spot, kept when moving on unless `issue` says why not. */
  | { kind: "move"; move: MoveSummary | null; issue: PickerIssue | null };

/** What stops keeping the pin for `candidate` at `zoom` (an unplaced pin can still be blocked). */
export const candidateIssue = (candidate: Candidate, zoom: number, promptOpen: boolean) =>
  candidate.kind === "move"
    ? candidate.issue
    : candidate.kind === "unplaced"
      ? zoom < MIN_CONFIRM_ZOOM
        ? "zoom"
        : promptOpen
          ? "duplicate"
          : null
      : null;

/** What keeping the pin at `at` would mean (pure, so render and async code agree). */
export function assessCandidate(args: {
  at: LatLng;
  zoom: number;
  current: LatLng | null;
  original: LatLng | null;
  placed: boolean;
  jump: boolean;
  promptOpen: boolean;
  /** Adding: the map is at a rough device fix, which never places the pin by itself. */
  approximate?: boolean;
}): Candidate {
  const { at, zoom, current, original, placed, jump, promptOpen, approximate = false } = args;
  if (current && distanceMeters(current, at) <= NOT_MOVED_METERS) return { kind: "same" };
  // A rough fix leaves the pin not placed, even where an earlier spot was kept: keeping it
  // would put the toilet wherever the device guessed.
  if (!original && (approximate || (!current && !placed))) return { kind: "unplaced" };
  const move = original ? describeMove(original, at) : null;
  // Back at the saved location is always safe to keep, at any zoom.
  const issue: PickerIssue | null = move?.unmoved
    ? null
    : zoom < MIN_CONFIRM_ZOOM
      ? "zoom"
      : move?.big
        ? "bigMove"
        : promptOpen
          ? "duplicate"
          : original && jump && !move?.unmoved
            ? "jump"
            : null;
  return { kind: "move", move, issue };
}
