import { Icon, type IconName } from "toiletmap-design-system";
import { type ExplorerStatistics, formatCount, formatShare } from "../../api/explorer";
import { FEATURE_ICONS, FEATURE_LABELS } from "../../api/looFeatures";
import styles from "./Explorer.module.css";

interface ExplorerOverviewProps {
  statistics: ExplorerStatistics;
}

/** "the last year" for 365 days; "the last N days" otherwise. */
export const windowLabel = (days: number): string =>
  days === 365 ? "the last year" : `the last ${formatCount(days)} days`;

/**
 * The headline numbers: toilets on the map, and how many of them have each feature, as a
 * meter list (a name, a bar and a figure per row). Static: no JavaScript.
 */
export default function ExplorerOverview({ statistics }: ExplorerOverviewProps) {
  const { totals, areas, verifiedWindowDays } = statistics;
  const covered = areas.filter((area) => area.active > 0).length;
  const meters: Array<{ label: string; icon: IconName; value: number }> = [
    { label: FEATURE_LABELS.accessible, icon: FEATURE_ICONS.accessible, value: totals.accessible },
    { label: FEATURE_LABELS.noPayment, icon: FEATURE_ICONS.noPayment, value: totals.noPayment },
    { label: FEATURE_LABELS.babyChange, icon: FEATURE_ICONS.babyChange, value: totals.babyChange },
    { label: FEATURE_LABELS.radar, icon: FEATURE_ICONS.radar, value: totals.radar },
    { label: FEATURE_LABELS.allGender, icon: FEATURE_ICONS.allGender, value: totals.allGender },
    {
      label: `Checked in ${windowLabel(verifiedWindowDays)}`,
      icon: "check",
      value: totals.verifiedRecently,
    },
  ];

  return (
    <div class={styles.overview} data-explorer-overview>
      <div class={styles.headline}>
        <p class={styles.hero}>
          <span class={styles.heroValue} data-explorer-total>
            {formatCount(totals.active)}
          </span>{" "}
          <span class={styles.heroLabel}>toilets on the map</span>
        </p>
        <ul class={styles.facts}>
          {areas.length > 0 && (
            <li>
              In <strong>{formatCount(covered)}</strong> of {formatCount(areas.length)} areas
            </li>
          )}
          <li>
            <strong>{formatCount(totals.removed)}</strong> removed from the map
          </li>
        </ul>
      </div>

      <ul class={styles.meters} aria-label="Toilets on the map with each feature">
        {meters.map(({ label, icon, value }) => {
          const share = formatShare(value, totals.active);
          const width = totals.active > 0 ? (value / totals.active) * 100 : 0;
          return (
            <li key={label} class={styles.meter}>
              <span class={styles.meterName}>
                <Icon icon={icon} size="small" />
                {label}
              </span>
              <span class={styles.meterFigure}>
                <strong>{share}</strong> <span class={styles.muted}>({formatCount(value)})</span>
              </span>
              <span class={styles.meterTrack} aria-hidden="true">
                <span class={styles.meterFill} style={{ width: `${width}%` }} />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
