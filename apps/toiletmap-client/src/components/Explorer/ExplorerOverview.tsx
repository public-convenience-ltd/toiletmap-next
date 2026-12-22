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

/** "the last 12 months" for 365 days; "the last N days" otherwise. */
export const windowLabel = (days: number): string =>
  days === 365 ? "the last 12 months" : `the last ${formatCount(days)} days`;

/** The map, where choosing a toilet opens its details and their Edit button. */
const MAP_HREF = "/";

/** What a feature's share is of, said after the figure to screen readers only. */
const OF_ANSWERED = ", of toilets for which we have data";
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

/** In place of a share when no toilet has an answer: a quiet dash, "No data" to screen readers. */
export function NoAnswers() {
  return (
    <span class={styles.noAnswers}>
      <span aria-hidden="true">–</span>
      <span class="visually-hidden">No data</span>
    </span>
  );
}

/**
 * A bar whose dark part is `width` percent. With `no`, the grey no part fills the rest: a
 * split of the answered toilets, with no outline. Without, the rest is the empty track,
 * outlined so it shows.
 */
function Bar({
  width,
  no = false,
  split = false,
}: {
  width: number;
  no?: boolean;
  split?: boolean;
}) {
  return (
    <span
      class={split ? styles.meterTrack : `${styles.meterTrack} ${styles.meterOutlined}`}
      aria-hidden="true"
    >
      {width > 0 && <span class={styles.meterYes} style={{ width: `${width}%` }} />}
      {no && <span class={styles.meterNo} />}
    </span>
  );
}

interface RowProps {
  label: string;
  icon: IconName;
  /**
   * The bold figure, the plain word after it ("yes"), and the words only screen readers hear
   * after that; null for no answers.
   */
  figure: { value: string; unit?: string; hidden?: string } | null;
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
            {figure.unit && ` ${figure.unit}`}
            {figure.hidden && <span class="visually-hidden">{figure.hidden}</span>}
          </>
        ) : (
          <NoAnswers />
        )}
      </span>
      {detail && <span class={styles.meterDetail}>{detail}</span>}
    </li>
  );
}

/** "6,757 yes · 8,170 no · 1,250 not known": every toilet, by answer; no "not known" when none. */
function answerCounts({ yes, no, unknown }: ExplorerAnswers): string {
  if (yes + no === 0) return unknown > 0 ? `${formatCount(unknown)} not known` : "";
  const known = `${formatCount(yes)} yes · ${formatCount(no)} no`;
  return unknown > 0 ? `${known} · ${formatCount(unknown)} not known` : known;
}

/**
 * A feature: yes among the toilets we have an answer for (a two-part bar and "45% yes", or
 * {@link NoAnswers} without a bar when there are none), then its counts by answer.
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
  const { share, yesWidth } = summariseAnswers(answers);
  return (
    <Row
      kind="feature"
      label={label}
      icon={icon}
      bar={share !== null && <Bar split width={yesWidth} no={answers.no > 0} />}
      figure={share === null ? null : { value: share, unit: "yes", hidden: OF_ANSWERED }}
      detail={answerCounts(answers)}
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
  // Ask for answers while any feature has more toilets without one than with one.
  const askForAnswers =
    featureAnswers !== null &&
    ANSWER_FEATURES.some((key) => summariseAnswers(featureAnswers[key]).mostlyUnknown);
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
          {featureAnswers
            ? "Percentages are of toilets for which we have data"
            : "Percentages are of all toilets"}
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
          {/* The line under it says what the share is of, so screen readers need no more. */}
          <Row
            kind="all"
            label="Verified"
            icon="check"
            bar={<Bar width={widthOfAll(totals.verifiedRecently)} />}
            figure={{ value: formatShare(totals.verifiedRecently, totals.active) }}
            detail={`${formatCount(totals.verifiedRecently)} of all ${formatCount(totals.active)} toilets, in ${period}`}
          />
        </ul>
        <div class={styles.overviewFooter}>
          {askForAnswers && (
            <p class={styles.overviewNote} data-explorer-contribute>
              Do you have data to contribute? Click on a toilet on <a href={MAP_HREF}>the map</a> to
              edit.
            </p>
          )}
          <details class={styles.overviewHelp}>
            <summary>How to read these figures</summary>
            <p class={styles.overviewNote} data-explorer-overview-note>
              {featureAnswers &&
                "Percentages are only for toilets for which we have data, except Verified, which is a percentage of all toilets. "}
              {`"Verified" means someone has clicked "Yes" to "Is this information correct?" on that toilet's page in ${period}.`}
            </p>
          </details>
        </div>
      </div>
    </div>
  );
}
