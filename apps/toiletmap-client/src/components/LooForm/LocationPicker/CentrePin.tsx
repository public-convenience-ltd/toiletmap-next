import { BRAND_PINK, getIconString, PIN_PATH } from "../../LooMap/looIcon";
import styles from "./LocationPicker.module.css";

/** The centre pin while the map is too far out to place it: an outline, not the solid pin. */
const HOLLOW_PIN_SVG = `<svg viewBox="-1 -1 21 33" height="33" width="21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="${PIN_PATH}" fill="white" fill-opacity="0.85" stroke="${BRAND_PINK}" stroke-width="2" stroke-dasharray="3 2"/><circle cx="10" cy="10" r="4" fill="none" stroke="${BRAND_PINK}" stroke-width="1.5"/></svg>`;

/** The pin in the centre of the moving map, and the dot under its point. */
export default function CentrePin({ hollow: pinHollow }: { hollow: boolean }) {
  return (
    <>
      <span
        class={pinHollow ? `${styles.centrePin} ${styles.centrePinHollow}` : styles.centrePin}
        aria-hidden="true"
        data-hollow={pinHollow ? "true" : undefined}
      >
        <span
          class={styles.centrePinIcon}
          dangerouslySetInnerHTML={{
            __html: pinHollow ? HOLLOW_PIN_SVG : getIconString("default"),
          }}
        />
      </span>
      <span class={styles.centreDot} aria-hidden="true" />
    </>
  );
}
