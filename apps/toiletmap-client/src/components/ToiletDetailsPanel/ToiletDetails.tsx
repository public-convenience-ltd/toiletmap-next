import { Icon } from "toiletmap-design-system";
import type { LooDetail } from "../../api/loos";
import {
  ADD_DETAILS_LABEL,
  FEATURES_HEADING,
  type FeatureGroups,
  KNOW_MORE_TEXT,
  timeRangeLabel,
  WEEKDAYS,
  WHO_FOR_HEADING,
  WHO_FOR_ICONS,
} from "./format";
import styles from "./ToiletDetailsPanel.module.css";

const VALUE_ICONS = {
  yes: { icon: "check", label: "Available" },
  no: { icon: "xmark", label: "Unavailable" },
} as const;

/** A known answer: a tick or a (pink) cross, each named. */
function FeatureValueIcon({ value }: { value: boolean }) {
  const key = value ? "yes" : "no";
  const { icon, label } = VALUE_ICONS[key];
  return (
    <span className={styles.featureValue} data-value={key} title={label}>
      <Icon icon={icon} size="medium" aria-label={label} />
    </span>
  );
}

export interface FeaturesProps {
  groups: Omit<FeatureGroups, "incomplete">;
  /** The edit page, for "Know more? Add details" when an answer is missing. */
  addDetailsHref?: string | null;
}

/**
 * "These toilets are for…" (one phrase, with its WHO_FOR_ICONS), then "Features": one row per known answer, its icon
 * and label on the left, a tick or cross on the right (a toilet's: getFeatureGroups; a basic
 * panel's: maskFeatureGroups). A group with nothing to say is left out, and unknown answers
 * (and a no to Urinal only) get no row: "Know more? Add details" asks for them instead.
 */
export function Features({ groups, addDetailsHref }: FeaturesProps) {
  const { whoFor, features } = groups;
  return (
    <div className={styles.column}>
      {whoFor && (
        <>
          <h3 className={styles.sectionHeading}>{WHO_FOR_HEADING}</h3>
          <p className={`${styles.whoFor} ${styles.featureLabel}`}>
            {WHO_FOR_ICONS[whoFor]?.map((icon) => (
              <Icon key={icon} icon={icon} size="medium" />
            ))}
            {whoFor}
          </p>
        </>
      )}
      {features.length > 0 && (
        <>
          <h3 className={styles.sectionHeading}>{FEATURES_HEADING}</h3>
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
        </>
      )}
      {addDetailsHref && (
        <p>
          {KNOW_MORE_TEXT} <a href={addDetailsHref}>{ADD_DETAILS_LABEL}</a>
        </p>
      )}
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
