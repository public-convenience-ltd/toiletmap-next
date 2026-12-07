import { formatDistance, type MoveSummary } from "./move";

/**
 * The one line under the picker's map. Everything the picker says about where the pin is goes
 * here, once: the instruction, how far it has moved, what happens to a big move, a rough
 * "Use my location" fix and geolocation errors. It is also the map's description and, when
 * Save is blocked by a big move or a jump, the inline error.
 */

/** What to do, while the pin is not yet where the user wants it. */
export const INSTRUCTION = "Move the map until the pin is on the toilet's entrance.";
/** Adding: a search, "Use my location" or typed coordinates placed the pin. */
export const JUMP_ADD = "Pin placed. Check it's on the entrance.";
/** Editing: added after the distance when a jump moved the pin. */
export const CHECK_ENTRANCE = "Check the pin is on the entrance.";
/** The primary button's label (and announcement) while the map is too far out to place the pin. */
export const ZOOM_IN_LABEL = "Zoom in to place the pin";

export const GEO_BLOCKED =
  "Location access is blocked. Allow it in your browser settings, or move the map.";
export const GEO_UNAVAILABLE = "We couldn't find your location. Move the map instead.";
export const GEO_FAILED = "We couldn't get your location. Move the map instead.";

/** How the pin was placed (adding), or what moved the map last (editing). */
export type JumpKind = "search" | "gps" | "coords";

/**
 * - plain: navy text, no box;
 * - warning: a compact amber Notice (a big move, a rough fix);
 * - error: a compact error Notice (a geolocation error, or Save blocked by this line).
 */
export type LineTone = "plain" | "warning" | "error";

export interface Line {
  text: string;
  tone: LineTone;
  /** Read out at once (role=alert): only geolocation errors. */
  alert?: boolean;
}

export interface LineState {
  mode: "add" | "edit";
  /** The map is unlocked (the pin is the map's centre). */
  moving: boolean;
  /**
   * Editing: from the saved spot to the pin (moving: where the map stopped; locked: the kept
   * location). Null when adding.
   */
  move: MoveSummary | null;
  /** Adding, moving: how the pin at the centre was placed (null: it isn't placed there). */
  placedBy: "pan" | JumpKind | null;
  /** Editing, moving: the jump that moved the map, until the user nudges it. */
  jump: JumpKind | null;
  /** The map is at a rough "Use my location" fix: its accuracy in metres. */
  approximate: number | null;
  /** "Use my location" failed (moving only). */
  geoError: string | null;
  /** Signed in and not blocked: a big move is then checked by a moderator on its own. */
  canWriteDirectly: boolean;
  /** Save was blocked by what this line says (a big move or a jump): it is the inline error. */
  blocked: boolean;
}

/**
 * "Moved 128 m south, so a moderator will check it before it goes live." for someone whose
 * changes go live; just the distance for anyone else (the notice above the form already says a
 * moderator checks every change of theirs).
 */
export const bigMoveText = (move: MoveSummary, canWriteDirectly: boolean) =>
  canWriteDirectly
    ? `${move.label}, so a moderator will check it before it goes live.`
    : `${move.label}.`;

const accuracy = (meters: number) =>
  `Your location is only accurate to about ${formatDistance(meters)}`;

/** Adding, at a rough fix: the pin is not placed. */
export const approximateAddText = (meters: number) =>
  `${accuracy(meters)}. Move the map until the pin is on the entrance.`;

/** What the line under the map says, or null for no line at all. */
export function lineFor(state: LineState): Line | null {
  const { mode, moving, move } = state;
  if (moving && state.geoError) return { text: state.geoError, tone: "error", alert: true };

  if (!moving) {
    // Locked: nothing to say unless the kept spot is not the saved one.
    if (mode === "add" || !move || move.unmoved) return null;
    return {
      text: move.big ? bigMoveText(move, state.canWriteDirectly) : `${move.label}.`,
      tone: "plain",
    };
  }

  if (mode === "add") {
    if (state.approximate !== null) {
      return { text: approximateAddText(state.approximate), tone: "warning" };
    }
    if (!state.placedBy) return { text: INSTRUCTION, tone: "plain" };
    // Placed by panning: the instruction going away is the cue.
    if (state.placedBy === "pan") return null;
    return { text: JUMP_ADD, tone: "plain" };
  }

  if (!move || move.unmoved) return { text: INSTRUCTION, tone: "plain" };
  let line: Line;
  if (move.big) {
    const big = bigMoveText(move, state.canWriteDirectly);
    line = {
      text: state.approximate !== null ? `${big} ${accuracy(state.approximate)}.` : big,
      tone: "warning",
    };
  } else if (state.approximate !== null) {
    line = {
      text: `${move.label}. ${accuracy(state.approximate)}, so check the pin.`,
      tone: "warning",
    };
  } else if (state.jump) {
    line = { text: `${move.label}. ${CHECK_ENTRANCE}`, tone: "plain" };
  } else {
    line = { text: `${move.label}.`, tone: "plain" };
  }
  return state.blocked ? { ...line, tone: "error" } : line;
}
