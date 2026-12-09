import type { RefObject } from "preact";
import { Button } from "toiletmap-design-system";
import { addToiletHref } from "../../LooMap/mapView";
import type { LatLng } from "../geometry";
import styles from "./LocationPicker.module.css";
import { ZOOM_IN_LABEL } from "./line";
import type { MoveSummary } from "./move";
import type { PickerIssue } from "./types";

export interface MoveActionsProps {
  /** The picker scrolls these into view after Change location. */
  actionsRef: RefObject<HTMLDivElement>;
  /** A new toilet, or one with no location yet. */
  addFlow: boolean;
  /** The map is too far out to place the pin: the button zooms in instead. */
  zoomTooFar: boolean;
  /** What has to be answered before the pin can be kept where it is. */
  liveIssue: PickerIssue | null;
  /** "Use this location" is checking for a duplicate. */
  checking: boolean;
  /** The duplicate question is open. */
  promptOpen: boolean;
  /** The form holds a location: the move can be cancelled. */
  hasLocation: boolean;
  /** The kept spot is not the saved one. */
  showReset: boolean;
  /** Editing: from the saved spot to where the map stopped. */
  move: MoveSummary | null;
  /** Where the map came to rest. */
  view: { centre: LatLng; zoom: number } | null;
  zoomIn: () => void;
  confirm: () => void;
  cancelMoving: () => void;
  resetToOriginal: () => void;
}

/** The buttons under the map while it moves: "Use this location" and the ways out. */
export default function MoveActions({
  actionsRef,
  addFlow,
  zoomTooFar,
  liveIssue,
  checking,
  promptOpen,
  hasLocation,
  showReset,
  move,
  view,
  zoomIn,
  confirm,
  cancelMoving,
  resetToOriginal,
}: MoveActionsProps) {
  return (
    <div class={styles.actions} ref={actionsRef}>
      {/* While the duplicate question is open, its answers take the place of this button. */}
      {!promptOpen && (
        <Button
          htmlElement="button"
          type="button"
          // Adding, it is optional (carrying on with the form keeps the pin), so it doesn't
          // look like a step everyone must take; it is the answer when something blocks.
          variant={addFlow && !zoomTooFar && liveIssue === null ? "secondary" : "primary"}
          data-focus="confirm"
          onClick={zoomTooFar ? zoomIn : confirm}
          disabled={checking}
        >
          {zoomTooFar ? ZOOM_IN_LABEL : checking ? "Checking…" : "Use this location"}
        </Button>
      )}
      {hasLocation && (
        <Button htmlElement="button" type="button" variant="secondary" onClick={cancelMoving}>
          Cancel move
        </Button>
      )}
      {showReset && (
        <button type="button" class={styles.linkButton} onClick={resetToOriginal}>
          Reset to original location
        </button>
      )}
      {move?.big && view && (
        <a
          class={styles.link}
          href={addToiletHref({ lat: view.centre.lat, lng: view.centre.lng, zoom: view.zoom })}
        >
          Add as a new toilet instead
        </a>
      )}
    </div>
  );
}
