import type { ComponentChildren } from "preact";
import { Icon, type IconName } from "toiletmap-design-system";
import {
  ANSWER_FEATURES,
  type ExplorerAnswers,
  type ExplorerStatistics,
  formatCount,
  formatShare,
  spokenShare,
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

const OF_ANSWERED = " of toilets we have an answer for";
const OF_ALL = " of all toilets";

/**
 * A share from `formatShare`, with "<1%" and ">99%" read out in words ("less than 1%"), as
 * not every screen reader says the symbol.
 */
export function Share({ value }: { value: string }) {
  const spoken = spokenShare(value);
  if (spoken === value) return <>{value}</>;
  return (
    <>
      <span aria-hidden="true">{value}</span>
      <span class="visually-hidden">{spoken}</span>
    </>
  );
}

/** In place of a share when no toilet has an answer: a quiet dash, "No answers" to screen readers. */
export function NoAnswers() {
  return (
    <span class={styles.noAnswers}>
      <span aria-hidden="true">–</span>
      <span class="visually-hidden">No answers</span>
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

interface RowProps {
  label: string;
  icon: IconName;
  /** The bold figure, and the words only screen readers hear after it; null for no answers. */
  figure: { value: string; hidden: string } | null;
  /** None when there are no answers. */
  bar?: ComponentChildren;
  /** The muted line under the row. */
  detail?: ComponentChildren;
  kind: "feature" | "all";
}

/**
 * One row: the name, the bar and the figure in the list's columns (on a phone, the name and
 * figure on one line and the bar under them), then a muted line of counts.
 */
function Row({ label, icon, figure, bar, detail, kind }: RowProps) {
  return (
    <li class={kind === "all" ? styles.meterAll : styles.meter} data-explorer-meter={kind}>
      <span class={styles.meterName}>
        <Icon icon={icon} size="small" />
        {label}
      </span>
      {bar}
      <span class={styles.meterFigure}>
        {figure ? (
          <>
            <strong>
              <Share value={figure.value} />
            </strong>
            <span class="visually-hidden">{figure.hidden}</span>
          </>
        ) : (
          <NoAnswers />
        )}
      </span>
      {detail && <span class={styles.meterDetail}>{detail}</span>}
    </li>
  );
}

/**
 * A feature: yes among the toilets we have an answer for (a two-part bar and its share, or
 * {@link NoAnswers} without a bar when there are none), then its counts and how many toilets
 * have an answer.
 */
function FeatureRow({
  label,
  icon,
  answers,
}: {
  label: string;
  icon: IconName;
  answers: ExplorerAnswers;
}) {
  const summary = summariseAnswers(answers);
  const { answered, total, share } = summary;
  const coverage = summary.lowCoverage ? (
    <strong>
      <Share value={summary.coverage} />
    </strong>
  ) : (
    <Share value={summary.coverage} />
  );
  const counts = `${formatCount(answers.yes)} yes · ${formatCount(answers.no)} no · `;
  return (
    <Row
      kind="feature"
      label={label}
      icon={icon}
      bar={share !== null && <Bar width={summary.yesWidth} no={answers.no > 0} />}
      figure={share === null ? null : { value: share, hidden: OF_ANSWERED }}
      detail={
        total > 0 && (
          <>
            {answered > 0 ? `${counts}answers` : "Answers"} for {coverage} of toilets{" "}
            <span class={styles.nowrap}>
              ({formatCount(answered)} of {formatCount(total)})
            </span>
          </>
        )
      }
    />
  );
}

/**
 * The headline numbers: toilets on the map, then a row per feature and a last row for
 * Verified, each a bar and a figure. Features are shares of the toilets we have an answer
 * for; Verified is of all toilets. Static: no JavaScript.
 */
export default function ExplorerOverview({ statistics }: ExplorerOverviewProps) {
  const { totals, areas, verifiedWindowDays, featureAnswers } = statistics;
  const covered = areas.filter((area) => area.active > 0).length;
  const period = windowLabel(verifiedWindowDays);
  const anyLow =
    featureAnswers !== null &&
    ANSWER_FEATURES.some((key) => summariseAnswers(featureAnswers[key]).lowCoverage);
  const widthOfAll = (part: number) => (totals.active > 0 ? (part / totals.active) * 100 : 0);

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
        <p class={styles.meterCaption}>
          {featureAnswers && (
            <span class={styles.barKey} aria-hidden="true">
              <span class={styles.barKeyItem}>
                <span class={`${styles.swatch} ${styles.meterYes}`} />
                Yes
              </span>
              <span class={styles.barKeyItem}>
                <span class={`${styles.swatch} ${styles.meterNo}`} />
                No
              </span>
            </span>
          )}
          <span class={styles.meterCaptionText}>
            {featureAnswers ? "Share of the toilets we have an answer for" : "Share of all toilets"}
          </span>
        </p>
        <ul class={styles.meters} aria-label="Toilets on the map: features and verification">
          {ANSWER_FEATURES.map((key) =>
            featureAnswers ? (
              <FeatureRow
                key={key}
                label={FEATURE_LABELS[key]}
                icon={FEATURE_ICONS[key]}
                answers={featureAnswers[key]}
              />
            ) : (
              // An older response without answers: the share of all toilets only.
              <Row
                key={key}
                kind="feature"
                label={FEATURE_LABELS[key]}
                icon={FEATURE_ICONS[key]}
                bar={<Bar width={widthOfAll(totals[key])} />}
                figure={{ value: formatShare(totals[key], totals.active), hidden: OF_ALL }}
                detail={`${formatCount(totals[key])} toilets`}
              />
            ),
          )}
          <Row
            kind="all"
            label={`Verified in ${period}`}
            icon="check"
            bar={<Bar width={widthOfAll(totals.verifiedRecently)} />}
            figure={{ value: formatShare(totals.verifiedRecently, totals.active), hidden: OF_ALL }}
            detail={`${formatCount(totals.verifiedRecently)} verified · ${formatCount(
              Math.max(0, totals.active - totals.verifiedRecently),
            )} not verified · share of all toilets`}
          />
        </ul>
        <div class={styles.overviewFooter}>
          {anyLow && (
            <p class={styles.overviewNote} data-explorer-contribute>
              Know an answer we're missing? <a href={FIND_HREF}>Find the toilet</a> and add it on
              its page.
            </p>
          )}
          <details class={styles.overviewHelp}>
            <summary>How to read these figures</summary>
            <p class={styles.overviewNote} data-explorer-overview-note>
              {featureAnswers &&
                "Feature shares count only toilets where someone has told us the answer. "}
              Verified means someone confirmed a toilet's details in {period}.
            </p>
          </details>
        </div>
      </div>
    </div>
  );
}
