import { formatDistance, PICKER_DISTANCE } from "../geometry";
import type { MoveSummary } from "./move";

/**
 * The one line under the picker's map. Everything the picker says about where the pin is goes
 * here, once: the instruction, how far it has moved, what happens to a big move, a rough
 * "Use my location" fix and geolocation errors. It is also the map's description and, when
 * Save is blocked by a big move or a jump, the inline error (then it says what to do).
 */

/** What to do, while the pin is not yet where the user wants it. */
export const INSTRUCTION = "Move the map until the pin is on the toilet's entrance.";
/** Adding: what to do after a search, "Use my location" or typed coordinates placed the pin. */
const CHECK_PLACED = "Check it's on the entrance.";
/** Adding: a search, "Use my location" or typed coordinates placed the pin. */
export const JUMP_ADD = `Pin placed. ${CHECK_PLACED}`;
/** Adding: the announcement for a jump that placed the pin at `where` (a place, coordinates…). */
export const jumpAddAnnouncement = (where: string) => `Pin placed at ${where}. ${CHECK_PLACED}`;
/** Editing: added after the distance when a jump moved the pin. */
const CHECK_ENTRANCE = "Check the pin is on the entrance.";
/**
 * What to do when Save is blocked by a big move, or by a jump while editing. The error summary
 * says the same words, and the line under the map adds them to the distance (the inline error).
 */
export const BIG_MOVE_ACTION = "Choose “Use this location” to keep the move, or “Cancel move”.";
export const JUMP_ACTION = "Check the pin is on the entrance, then choose “Use this location”.";
/** The primary button's label (and announcement) while the map is too far out to place the pin. */
export const ZOOM_IN_LABEL = "Zoom in to place the pin";

export const GEO_BLOCKED =
  "Location access is blocked. Allow it in your browser settings, or move the map.";
export const GEO_UNAVAILABLE = "We couldn't find your location. Move the map instead.";
export const GEO_FAILED = "We couldn't get your location. Move the map instead.";

/** The line's words for a failed "Use my location" (code 1: the user or browser said no). */
export const geolocationErrorMessage = (error: GeolocationPositionError | { code?: number }) =>
  error.code === 1 ? GEO_BLOCKED : GEO_UNAVAILABLE;

/** How the pin was placed (adding), or what moved the map last (editing). */
export type JumpKind = "search" | "gps" | "coords";

/**
 * - plain: navy text, no box (a big move too: the box would add nothing to the words);
 * - warning: a compact amber Notice (a rough "Use my location" fix);
 * - error: a compact error Notice (a geolocation error, or Save blocked by this line).
 */
type LineTone = "plain" | "warning" | "error";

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
  /**
   * The rest of the visitor's changes go live, but the server queues a big move for a
   * moderator (LooForm decides it from the write-access answer).
   */
  moderatorChecksBigMove: boolean;
  /** Save was blocked by what this line says (a big move or a jump): it is the inline error. */
  blocked: boolean;
  /**
   * The duplicate question is open (moving): its answers replace "Use this location", so the
   * line gives no instruction of its own.
   */
  promptOpen: boolean;
}

/**
 * "Moved 128 m south, so a moderator will check it before it goes live." when only the big
 * move is checked; just the distance otherwise: a moderator checks every change of theirs (the
 * line beside the Save button says so), or none, when their big moves go live too.
 */
export const bigMoveText = (move: MoveSummary, moderatorChecksBigMove: boolean) =>
  moderatorChecksBigMove
    ? `${move.label}, so a moderator will check it before it goes live.`
    : `${move.label}.`;

const accuracy = (meters: number) =>
  `Your location is only accurate to about ${formatDistance(meters, PICKER_DISTANCE)}`;

/** Adding, at a rough fix: the pin is not placed. */
const approximateAddText = (meters: number) =>
  `${accuracy(meters)}. Move the map until the pin is on the entrance.`;

/** What the line under the map says, or null for no line at all. */
export function lineFor(state: LineState): Line | null {
  const { mode, moving, move } = state;
  if (moving && state.geoError) return { text: state.geoError, tone: "error", alert: true };

  if (!moving) {
    // Locked: nothing to say unless the kept spot is not the saved one.
    if (mode === "add" || !move || move.unmoved) return null;
    return {
      text: move.big ? bigMoveText(move, state.moderatorChecksBigMove) : `${move.label}.`,
      tone: "plain",
    };
  }

  if (mode === "add") {
    if (state.approximate !== null) {
      return { text: approximateAddText(state.approximate), tone: "warning" };
    }
    if (!state.placedBy) return { text: INSTRUCTION, tone: "plain" };
    // Placed by panning: the instruction going away is the cue. With the duplicate question
    // open, the question is the only thing to answer.
    if (state.placedBy === "pan" || state.promptOpen) return null;
    return { text: JUMP_ADD, tone: "plain" };
  }

  if (!move || move.unmoved) return { text: INSTRUCTION, tone: "plain" };
  if (state.blocked) {
    // The inline error: the distance and what to do, in the error summary's words.
    const action = move.big ? BIG_MOVE_ACTION : JUMP_ACTION;
    return { text: `${move.label}. ${action}`, tone: "error" };
  }
  if (move.big) {
    const big = bigMoveText(move, state.moderatorChecksBigMove);
    return state.approximate !== null
      ? { text: `${big} ${accuracy(state.approximate)}.`, tone: "warning" }
      : { text: big, tone: "plain" };
  }
  if (state.approximate !== null) {
    return {
      text: state.promptOpen
        ? `${move.label}. ${accuracy(state.approximate)}.`
        : `${move.label}. ${accuracy(state.approximate)}, so check the pin.`,
      tone: "warning",
    };
  }
  if (state.jump && !state.promptOpen) {
    return { text: `${move.label}. ${CHECK_ENTRANCE}`, tone: "plain" };
  }
  return { text: `${move.label}.`, tone: "plain" };
}
