import { Icon, type IconName } from "toiletmap-design-system";
import {
  ANSWER_FEATURES,
  type ExplorerAnswers,
  type ExplorerStatistics,
  formatCount,
  formatShare,
  summariseAnswers,
} from "../../api/explorer";
import { FEATURE_ICONS, FEATURE_LABELS } from "../../api/looFeatures";
import styles from "./Explorer.module.css";

interface ExplorerOverviewProps {
  statistics: ExplorerStatistics;
}

/** "the last year" for 365 days; "the last N days" otherwise. */
export const windowLabel = (days: number): string =>
  days === 365 ? "the last year" : `the last ${formatCount(days)} days`;

/** The page's "Find toilets" section (src/pages/explorer/index.astro), where a toilet's page is a click away. */
const FIND_HREF = "#find";

interface Named {
  label: string;
  icon: IconName;
}

function MeterName({ label, icon }: Named) {
  return (
    <span class={styles.meterName}>
      <Icon icon={icon} size="small" />
      {label}
    </span>
  );
}

/** A bar whose dark part is `width` percent; the rest is no (grey) or, without `no`, the empty track. */
function Bar({ width, no = false }: { width: number; no?: boolean }) {
  return (
    <span class={styles.meterTrack} aria-hidden="true">
      {width > 0 && <span class={styles.meterYes} style={{ width: `${width}%` }} />}
      {no && <span class={styles.meterNo} />}
    </span>
  );
}

/**
 * One feature, as two statements: yes among the toilets we have an answer for (a figure, a
 * two-part bar and its counts), then how many toilets that is. Under
 * {@link summariseAnswers}' minimum, the counts alone.
 */
function FeatureMeter({ label, icon, answers }: Named & { answers: ExplorerAnswers }) {
  const summary = summariseAnswers(answers);
  const { answered, total, share } = summary;
  return (
    <li class={styles.meter} data-explorer-meter="feature">
      <MeterName label={label} icon={icon} />
      <span class={styles.meterFigure}>
        {share !== null ? (
          <>
            <strong>{share}</strong>{" "}
            <span class={styles.muted}>of toilets we have an answer for</span>
          </>
        ) : answered > 0 ? (
          <>
            <strong>
              {formatCount(answers.yes)} of {formatCount(answered)}
            </strong>{" "}
            {answered === 1 ? "answer says yes" : "answers say yes"}
          </>
        ) : (
          <span class={styles.muted}>No answers yet.</span>
        )}
      </span>
      {share !== null && (
        <>
          <Bar width={summary.yesWidth} no={answers.no > 0} />
          <span class={styles.meterDetail}>
            {formatCount(answers.yes)} yes · {formatCount(answers.no)} no
          </span>
        </>
      )}
      {total > 0 && (
        <span
          class={summary.lowCoverage ? styles.meterCoverageLow : styles.meterCoverage}
          data-explorer-coverage={summary.lowCoverage ? "low" : undefined}
        >
          We have an answer for{" "}
          {summary.lowCoverage ? <strong>{summary.coverage}</strong> : summary.coverage} of toilets
          ({formatCount(answered)} of {formatCount(total)}).
          {summary.lowCoverage && (
            <>
              {" "}
              Know one? <a href={FIND_HREF}>Find the toilet</a> and add the answer on its page.
            </>
          )}
        </span>
      )}
    </li>
  );
}

/** A share of every toilet on the map, its bar on an empty track. */
function ShareOfAllMeter({
  label,
  icon,
  part,
  whole,
  counts,
}: Named & { part: number; whole: number; counts: string }) {
  return (
    <li class={styles.meter} data-explorer-meter="all">
      <MeterName label={label} icon={icon} />
      <span class={styles.meterFigure}>
        <strong>{formatShare(part, whole)}</strong> <span class={styles.muted}>of all toilets</span>
      </span>
      <Bar width={whole > 0 ? (part / whole) * 100 : 0} />
      <span class={styles.meterDetail}>{counts}</span>
    </li>
  );
}

/**
 * The headline numbers: toilets on the map, a meter per feature, then how up to date the map
 * is. Each feature's figure and bar are of the toilets we have an answer for, with how many
 * those are under them. Static: no JavaScript.
 */
export default function ExplorerOverview({ statistics }: ExplorerOverviewProps) {
  const { totals, areas, verifiedWindowDays, featureAnswers } = statistics;
  const covered = areas.filter((area) => area.active > 0).length;
  const period = windowLabel(verifiedWindowDays);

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
          <p class={styles.barKey} aria-hidden="true">
            <span class={styles.barKeyItem}>
              <span class={`${styles.swatch} ${styles.meterYes}`} />
              Yes
            </span>
            <span class={styles.barKeyItem}>
              <span class={`${styles.swatch} ${styles.meterNo}`} />
              No
            </span>
          </p>
        )}
        <ul class={styles.meters} aria-label="Toilets on the map with each feature">
          {ANSWER_FEATURES.map((key) =>
            featureAnswers ? (
              <FeatureMeter
                key={key}
                label={FEATURE_LABELS[key]}
                icon={FEATURE_ICONS[key]}
                answers={featureAnswers[key]}
              />
            ) : (
              // An older response without answers: the share of all toilets only.
              <ShareOfAllMeter
                key={key}
                label={FEATURE_LABELS[key]}
                icon={FEATURE_ICONS[key]}
                part={totals[key]}
                whole={totals.active}
                counts={`${formatCount(totals[key])} toilets`}
              />
            ),
          )}
        </ul>

        <h3 class={styles.meterHeading} id="overview-up-to-date">
          How up to date
        </h3>
        <ul class={styles.meters} aria-labelledby="overview-up-to-date">
          <ShareOfAllMeter
            label={`Verified in ${period}`}
            icon="check"
            part={totals.verifiedRecently}
            whole={totals.active}
            counts={`${formatCount(totals.verifiedRecently)} verified · ${formatCount(
              Math.max(0, totals.active - totals.verifiedRecently),
            )} not verified`}
          />
        </ul>

        <p class={styles.overviewNote} data-explorer-overview-note>
          {featureAnswers &&
            "Each feature's figure is a share of the toilets where someone has told us the answer, not of all toilets. The line under each bar says how many that is. "}
          Verified means someone confirmed a toilet's details in {period}.
        </p>
      </div>
    </div>
  );
}
