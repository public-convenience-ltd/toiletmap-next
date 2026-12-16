import { Icon } from "toiletmap-design-system";
import type { LooDetail } from "../../api/loos";
import { type Feature, type FeatureValue, timeRangeLabel, WEEKDAYS } from "./format";
import styles from "./ToiletDetailsPanel.module.css";

const VALUE_ICONS = {
  yes: { icon: "check", label: "Available" },
  no: { icon: "xmark", label: "Unavailable" },
  unknown: { icon: "question", label: "Unknown" },
} as const;

const valueKey = (value: FeatureValue) =>
  value === true ? "yes" : value === false ? "no" : "unknown";

/** A feature's answer: a tick, a (pink) cross or a (pink) question mark, each named. */
function FeatureValueIcon({ value }: { value: FeatureValue }) {
  const key = valueKey(value);
  const { icon, label } = VALUE_ICONS[key];
  return (
    <span className={styles.featureValue} data-value={key} title={label}>
      <Icon icon={icon} size="medium" aria-label={label} />
    </span>
  );
}

/**
 * "Features": one row per feature, its icon and label on the left, the answer on the right
 * (a toilet's: getFeatures; a basic panel's: maskFeatures).
 */
export function Features({ features }: { features: Feature[] }) {
  return (
    <div className={styles.column}>
      <h3 className={styles.sectionHeading}>Features</h3>
      <ul className={styles.list}>
        {features.map((feature) => (
          <li className={styles.listItem} key={feature.label}>
            <span className={styles.featureLabel}>
              <Icon icon={feature.icon} size="medium" />
              {feature.label}
            </span>
            <FeatureValueIcon value={feature.value} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * "Fee" (only for a toilet known to charge) and "Notes". The column is there even when
 * neither applies, as on the original site: the grid keeps its place, so Opening Hours stays
 * in the fourth column.
 */
export function FeeAndNotes({ toilet, showFee }: { toilet: LooDetail; showFee: boolean }) {
  const notes = typeof toilet.notes === "string" ? toilet.notes.trim() : "";
  const fee = showFee && toilet.noPayment === false;
  if (!fee && !notes) return <div className={styles.column} />;
  const details = typeof toilet.paymentDetails === "string" ? toilet.paymentDetails.trim() : "";
  return (
    <div className={styles.column}>
      {fee && (
        <>
          <h3 className={styles.sectionHeading}>Fee</h3>
          <p>{details || "Unknown"}</p>
        </>
      )}
      {notes && (
        <>
          <h3 className={styles.sectionHeading}>Notes</h3>
          <p className={styles.notes}>{notes}</p>
        </>
      )}
    </div>
  );
}

export interface OpeningHoursProps {
  hours: LooDetail["openingTimes"] | undefined;
  /** Today's index (Monday = 0) in Europe/London. */
  today: number;
  editHref: string;
  titleId: string;
  onBackToTop: () => void;
}

/**
 * "Opening Hours": Monday to Sunday with the legacy labels, today highlighted, the
 * seasonal-hours warning with an edit link, and (on phones) "Back to top".
 */
export function OpeningHours({ hours, today, editHref, titleId, onBackToTop }: OpeningHoursProps) {
  return (
    <div className={styles.column}>
      <h3 className={styles.sectionHeading}>
        <Icon icon="clock" />
        <span>Opening Hours</span>
      </h3>
      <ul className={styles.list}>
        {WEEKDAYS.map((day, i) => (
          <li
            key={day}
            className={i === today ? `${styles.listItem} ${styles.today}` : styles.listItem}
            aria-current={i === today ? "date" : undefined}
          >
            <span>{day}</span>
            <span>{timeRangeLabel(Array.isArray(hours) ? hours[i] : null)}</span>
          </li>
        ))}
      </ul>
      <p className={styles.hoursWarning}>
        Hours may vary with national holidays or seasonal changes. If you know these hours to be out
        of date please <a href={editHref}>edit this toilet</a>.
      </p>
      <a
        className={styles.backToTop}
        href={`#${titleId}`}
        onClick={(event) => {
          // Scroll the panel, not the page, and leave the address (a #fragment) alone.
          event.preventDefault();
          onBackToTop();
        }}
      >
        Back to top
      </a>
    </div>
  );
}
