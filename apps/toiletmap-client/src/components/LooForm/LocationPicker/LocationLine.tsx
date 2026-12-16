import { Notice } from "toiletmap-design-system";
import { LINE_ID, LOCATION_ERROR_ID } from "./ids";
import styles from "./LocationPicker.module.css";
import type { Line } from "./line";

export interface LocationLineProps {
  line: Line;
  /** The map is moving: the line keeps its last text, dimmed, until the map stops. */
  busy: boolean;
}

/** The one line under the map: plain text, or a compact warning / error Notice. */
export default function LocationLine({ line, busy }: LocationLineProps) {
  // The inline error for a blocked Save carries the error id; a geolocation error is an alert.
  const text =
    line.tone === "error" && !line.alert ? (
      <span id={LOCATION_ERROR_ID}>{line.text}</span>
    ) : (
      line.text
    );
  return (
    <div
      id={LINE_ID}
      class={styles.line}
      data-tone={line.tone}
      // Mid-drag the line keeps its last text, dimmed, until the map stops.
      data-busy={busy ? "true" : undefined}
    >
      {line.tone === "plain" ? (
        <p class={styles.lineText}>{text}</p>
      ) : (
        <Notice
          // A new node for an alert: an existing one that only gains role=alert isn't
          // reliably read out.
          key={line.alert ? "alert" : line.tone}
          tone={line.tone}
          size="compact"
          announce={line.alert ? "assertive" : "off"}
        >
          {text}
        </Notice>
      )}
    </div>
  );
}
