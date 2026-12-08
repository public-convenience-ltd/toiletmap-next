import type { LatLng } from "../geometry";
import type { JumpKind } from "./line";

// What LooForm and the picker say to each other (LocationPicker.tsx re-exports them).

/** Why the picker can't keep the pin where it is without the user answering something. */
export type PickerIssue = "zoom" | "bigMove" | "jump" | "duplicate";

/** How a location reached the form: confirmed, kept automatically on moving on, or reset. */
export type LocationChangeSource = "confirmed" | "auto" | "reset";

/** The spot the pin is on while moving, not yet kept. */
export interface PendingLocation {
  location: LatLng;
  /** True when moving on (or saving) would keep it with no question asked. */
  keepable: boolean;
  issue: PickerIssue | null;
  /**
   * The duplicate check has been done for this spot (no match, or the user said it's a
   * different toilet), or it doesn't need one. Only a checked spot may be put in a draft: a
   * restored draft's location is not checked again.
   */
  checked: boolean;
}

export type PickerResolution =
  /** The form's location is settled: `location` is what it is now (null: no pin at all). */
  | { kind: "ok"; location: LatLng | null; source: LocationChangeSource | null }
  /**
   * The pin can't be kept yet: the user has to answer `issue` (`name`: the possible duplicate;
   * `jump`: what moved the map, for a jump while editing).
   */
  | { kind: "blocked"; issue: PickerIssue; name?: string; jump?: JumpKind }
  /**
   * A new toilet whose pin isn't placed: the map is where it opened, or (`accuracy`, in metres)
   * at a rough "Use my location" fix.
   */
  | { kind: "unplaced"; accuracy?: number };

export interface ResolveOptions {
  /** Resolving for Save, which checks a kept move itself (see LocationPickerHandle.resolve). */
  save?: boolean;
}

/** What the form can ask of the picker (LooForm holds it in a ref). */
export interface LocationPickerHandle {
  /**
   * Keep a pending move if it is safe to, or say what blocks it. Moving on to another question
   * resolves without options. Save passes `save: true`: a jump to typed coordinates or the
   * device's position is then kept too (the review sheet lists it, as it does a dragged move),
   * where moving on leaves it for "Use this location". A search
   * jump, a big move, too little zoom and a duplicate question still block.
   */
  resolve: (options?: ResolveOptions) => Promise<PickerResolution>;
  /** "Yes, it's on the toilet": keep a never-moved pin where the map opened. */
  placeHere: () => LatLng | null;
  /** Put focus on the map, moving if needed ("Move the map"). */
  focusMap: () => void;
  /** Take the user to (or fix) what blocks keeping the pin: the error summary's link. */
  fixIssue: (issue: PickerIssue) => void;
}
