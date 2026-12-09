import styles from "./LocationPicker.module.css";

/** How many nearby toilets are drawn on the map now, by kind. */
export interface NearbyShown {
  active: number;
  removed: number;
}

/** What the grey dots are (the duplicate question covers a toilet right by the pin). */
export default function NearbyKey({ shown: nearbyShown }: { shown: NearbyShown }) {
  return (
    <span class={styles.mapKey} aria-hidden="true">
      {nearbyShown.active > 0 && (
        <span class={styles.mapKeyItem}>
          <span class={styles.mapKeyDot} />
          Other toilets
        </span>
      )}
      {nearbyShown.removed > 0 && (
        <span class={styles.mapKeyItem}>
          <span class={`${styles.mapKeyDot} ${styles.mapKeyDotRemoved}`} />
          Removed
        </span>
      )}
    </span>
  );
}
