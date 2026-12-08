import type { RefObject } from "preact";
import { Button, InputField } from "toiletmap-design-system";
import styles from "./LocationPicker.module.css";

export interface CoordinatesEntryProps {
  ids: { coords: string; coordsHint: string; coordsError: string };
  /** The coordinates row: the picker keeps "Show on map" in view after a coordinates jump. */
  showOnMapRef: RefObject<HTMLDivElement>;
  coordText: string;
  coordError: string | null;
  /** True while the box holds text the user typed and hasn't used yet. */
  coordDirtyRef: { current: boolean };
  setCoordText: (text: string) => void;
  setCoordError: (error: string | null) => void;
  showCoordinates: () => void;
}

/** "Enter coordinates": a latitude, longitude (or a Google Maps link) to move the map to. */
export default function CoordinatesEntry({
  ids,
  showOnMapRef,
  coordText,
  coordError,
  coordDirtyRef,
  setCoordText,
  setCoordError,
  showCoordinates,
}: CoordinatesEntryProps) {
  return (
    <details class={styles.coords}>
      <summary class={styles.coordsSummary}>Enter coordinates</summary>
      <div class={styles.coordsBody}>
        <label class={styles.label} for={ids.coords}>
          Latitude, longitude
        </label>
        <p id={ids.coordsHint} class={styles.hint}>
          For example 51.5034, -0.1276. You can also paste a Google Maps link.
        </p>
        <div class={styles.coordsRow} ref={showOnMapRef}>
          <InputField
            id={ids.coords}
            type="text"
            class={styles.input}
            autoComplete="off"
            spellcheck={false}
            value={coordText}
            aria-invalid={coordError ? "true" : undefined}
            aria-describedby={coordError ? `${ids.coordsError} ${ids.coordsHint}` : ids.coordsHint}
            onInput={(e) => {
              coordDirtyRef.current = true;
              setCoordText((e.target as HTMLInputElement).value);
              if (coordError) setCoordError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault(); // never submit the surrounding form from here
                showCoordinates();
              }
            }}
          />
          <Button htmlElement="button" type="button" variant="secondary" onClick={showCoordinates}>
            Show on map
          </Button>
        </div>
        {coordError && (
          <p id={ids.coordsError} class={styles.error} role="alert">
            {coordError}
          </p>
        )}
      </div>
    </details>
  );
}
