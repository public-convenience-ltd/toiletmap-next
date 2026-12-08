import { Button } from "toiletmap-design-system";
import styles from "./LocationPicker.module.css";
import { CHANGE_LOCATION_LABEL, LOCKED_MESSAGE } from "./labels";

export interface LockedControlsProps {
  /** The line under the map's id, when there is a line. */
  describedBy: string | undefined;
  /** Someone touched the locked map: say how to move the pin. */
  lockedMessage: boolean;
  onChangeLocation: () => void;
}

/** On the locked map: Change location, and the message a touch on the map shows. */
export default function LockedControls({
  describedBy,
  lockedMessage,
  onChangeLocation,
}: LockedControlsProps) {
  return (
    <>
      <div class={styles.mapActions}>
        <Button
          htmlElement="button"
          type="button"
          variant="primary"
          class={styles.movePin}
          data-focus="movePin"
          aria-describedby={describedBy}
          onClick={onChangeLocation}
        >
          {CHANGE_LOCATION_LABEL}
        </Button>
      </div>
      {lockedMessage && (
        <p class={styles.lockedMessage} aria-hidden="true">
          {LOCKED_MESSAGE}
        </p>
      )}
    </>
  );
}
