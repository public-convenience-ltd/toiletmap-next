import { Icon, type IconName } from "toiletmap-design-system";
import {
  type AnswerFeature,
  answerBar,
  type ExplorerAnswers,
  type ExplorerStatistics,
  formatCount,
} from "../../api/explorer";
import { FEATURE_ICONS, FEATURE_LABELS } from "../../api/looFeatures";
import styles from "./Explorer.module.css";

interface ExplorerOverviewProps {
  statistics: ExplorerStatistics;
}

/** "the last year" for 365 days; "the last N days" otherwise. */
export const windowLabel = (days: number): string =>
  days === 365 ? "the last year" : `the last ${formatCount(days)} days`;

const FEATURES: AnswerFeature[] = ["accessible", "noPayment", "babyChange", "radar", "allGender"];

interface Meter {
  label: string;
  icon: IconName;
  answers: ExplorerAnswers;
  /**
   * `known`: the headline is yes of the toilets where the answer is known, and the bar has
   * three parts. `all`: the headline is yes of all toilets (Verified, which has no unknown,
   * and every feature when the response has no answers).
   */
  kind: "known" | "all";
  /** The words for yes and no in the counts ("verified", "not verified"). */
  words?: { yes: string; no: string };
}

/** The counts under a bar, the text equivalent of its segments. */
function countsText({ answers, kind, words }: Meter): string {
  const yes = `${formatCount(answers.yes)} ${words?.yes ?? "yes"}`;
  if (kind === "all" && !words) return `${formatCount(answers.yes)} toilets`;
  const no = `${formatCount(answers.no)} ${words?.no ?? "no"}`;
  return kind === "known"
    ? `${yes}, ${no}, ${formatCount(answers.unknown)} not known`
    : `${yes}, ${no}`;
}

function MeterRow(meter: Meter) {
  const { label, icon, answers, kind } = meter;
  const bar = answerBar(answers);
  const noneKnown = kind === "known" && answers.yes + answers.no === 0;
  return (
    <li class={styles.meter} data-explorer-meter={kind}>
      <span class={styles.meterName}>
        <Icon icon={icon} size="small" />
        {label}
      </span>
      <span class={styles.meterFigure}>
        {noneKnown ? (
          <span class={styles.muted}>None known</span>
        ) : (
          <>
            <strong>{kind === "known" ? bar.shareOfKnown : bar.shareOfAll}</strong>{" "}
            <span class={styles.muted}>{kind === "known" ? "where known" : "of all toilets"}</span>
          </>
        )}
      </span>
      <span class={styles.meterTrack} aria-hidden="true">
        {bar.widths.yes > 0 && (
          <span class={styles.meterYes} style={{ width: `${bar.widths.yes}%` }} />
        )}
        {/* An older response's bar is yes only, as before the answers. */}
        {(kind === "known" || meter.words) && bar.widths.no > 0 && (
          <span class={styles.meterNo} style={{ width: `${bar.widths.no}%` }} />
        )}
      </span>
      <span class={styles.meterDetail}>
        {kind === "known" && `${bar.shareOfAll} of all toilets. `}
        {countsText(meter)}
      </span>
    </li>
  );
}

/**
 * The headline numbers: toilets on the map, and a meter per feature (a name, a figure, a bar
 * and its counts). Each feature's bar is yes, no and not known; its figure is yes of the
 * toilets where the answer is known, with the share of all toilets under it. Static: no
 * JavaScript.
 */
export default function ExplorerOverview({ statistics }: ExplorerOverviewProps) {
  const { totals, areas, verifiedWindowDays, featureAnswers } = statistics;
  const covered = areas.filter((area) => area.active > 0).length;
  const period = windowLabel(verifiedWindowDays);
  const meters: Meter[] = [
    ...FEATURES.map(
      (key): Meter =>
        featureAnswers
          ? {
              label: FEATURE_LABELS[key],
              icon: FEATURE_ICONS[key],
              answers: featureAnswers[key],
              kind: "known",
            }
          : {
              // An older response without answers: the share of all toilets only.
              label: FEATURE_LABELS[key],
              icon: FEATURE_ICONS[key],
              answers: {
                yes: totals[key],
                no: Math.max(0, totals.active - totals[key]),
                unknown: 0,
              },
              kind: "all",
            },
    ),
    {
      label: `Verified in ${period}`,
      icon: "check",
      answers: {
        yes: totals.verifiedRecently,
        no: Math.max(0, totals.active - totals.verifiedRecently),
        unknown: 0,
      },
      kind: "all",
      words: { yes: "verified", no: "not verified" },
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

      <div class={styles.meterPanel}>
        {featureAnswers && (
          <p class={styles.legend} aria-hidden="true">
            <span class={styles.legendItem}>
              <span class={`${styles.swatch} ${styles.meterYes}`} />
              Yes
            </span>
            <span class={styles.legendItem}>
              <span class={`${styles.swatch} ${styles.meterNo}`} />
              No
            </span>
            <span class={styles.legendItem}>
              <span class={`${styles.swatch} ${styles.swatchUnknown}`} />
              Not known
            </span>
          </p>
        )}
        <ul class={styles.meters} aria-label="Toilets on the map with each feature">
          {meters.map((meter) => (
            <MeterRow key={meter.label} {...meter} />
          ))}
        </ul>
        <p class={styles.overviewNote} data-explorer-overview-note>
          {featureAnswers &&
            "Each feature's figure is a share of the toilets where we know the answer. "}
          Verified means someone confirmed a toilet's details in {period}.
        </p>
      </div>
    </div>
  );
}
