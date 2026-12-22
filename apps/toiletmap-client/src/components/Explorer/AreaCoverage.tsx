import type { ComponentChildren } from "preact";
import { useMemo, useState } from "preact/hooks";
import { Button, InputField } from "toiletmap-design-system";
import {
  type AreaFeature,
  DEFAULT_EXPLORER_QUERY,
  type ExplorerArea,
  type ExplorerCounts,
  explorerHref,
  formatCount,
  formatShare,
} from "../../api/explorer";
import { FEATURE_LABELS } from "../../api/looFeatures";
import styles from "./Explorer.module.css";
import { NoAnswers, Share, windowLabel } from "./ExplorerOverview";
import { TOILETS_ANCHOR } from "./ExplorerSearch";

/** Rows shown before "Show all areas". */
export const AREAS_SHOWN = 20;

type Column = {
  key: SortKey;
  label: string;
  /** The value sorted on: a count or a share; null (no share to show) sorts last either way. */
  value: (area: ExplorerArea) => number | null;
  /** The cell's content. */
  cell: (area: ExplorerArea) => ComponentChildren;
  /** For a share: the toilets it is of. Equal shares sort the area with more first. */
  base?: (area: ExplorerArea) => number;
};

type SortKey =
  | "name"
  | "active"
  | "accessible"
  | "noPayment"
  | "babyChange"
  | "verified"
  | "removed";

/** A share of all the area's toilets on the map. */
const shareOfAll = (part: keyof ExplorerCounts) => ({
  base: (area: ExplorerArea) => area.active,
  value: (area: ExplorerArea) => (area.active > 0 ? area[part] / area.active : null),
  cell: (area: ExplorerArea) => <Share value={formatShare(area[part], area.active)} />,
});

/**
 * A feature as the Overview gives it: yes as a share of the area's toilets we have an answer
 * for, however few, and {@link NoAnswers} for none. Without per-area answers (an older
 * response), a share of all the area's toilets.
 */
const shareOfAnswered = (part: AreaFeature) => ({
  base: (area: ExplorerArea) => (area.answered ? area.answered[part] : area.active),
  value: (area: ExplorerArea) => {
    if (!area.answered) return shareOfAll(part).value(area);
    const answered = area.answered[part];
    return answered > 0 ? area[part] / answered : null;
  },
  cell: (area: ExplorerArea) => {
    if (!area.answered) return shareOfAll(part).cell(area);
    const answered = area.answered[part];
    return answered > 0 ? <Share value={formatShare(area[part], answered)} /> : <NoAnswers />;
  },
});

const COLUMNS: Column[] = [
  {
    key: "active",
    label: "Toilets",
    value: (area) => area.active,
    cell: (area) => formatCount(area.active),
  },
  { key: "accessible", label: FEATURE_LABELS.accessible, ...shareOfAnswered("accessible") },
  { key: "noPayment", label: FEATURE_LABELS.noPayment, ...shareOfAnswered("noPayment") },
  { key: "babyChange", label: FEATURE_LABELS.babyChange, ...shareOfAnswered("babyChange") },
  { key: "verified", label: "Verified", ...shareOfAll("verifiedRecently") },
  {
    key: "removed",
    label: "Removed",
    value: (area) => area.removed,
    cell: (area) => formatCount(area.removed),
  },
];

interface AreaCoverageProps {
  areas: ExplorerArea[];
  /** Toilets in no known area. */
  unassigned: ExplorerCounts;
  verifiedWindowDays: number;
  /** Start with every area shown (the page's `?areas=all`, the no-JavaScript "Show all"). */
  initialShowAll?: boolean;
  /** This page with `?areas=all`: "Show all areas" without JavaScript. */
  showAllHref: string;
}

/**
 * Coverage by area: how many toilets each area has, and what share of them are accessible,
 * free, have baby changing and were verified recently. Sortable by any column and searchable
 * by name; each area links to the list, filtered to it. The largest areas first, the rest
 * behind "Show all areas".
 */
export default function AreaCoverage({
  areas,
  unassigned,
  verifiedWindowDays,
  initialShowAll = false,
  showAllHref,
}: AreaCoverageProps) {
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: "active",
    descending: true,
  });
  const [showAll, setShowAll] = useState(initialShowAll);

  const sorted = useMemo(() => {
    const column = COLUMNS.find((entry) => entry.key === sort.key);
    const byName = (a: ExplorerArea, b: ExplorerArea) => a.name.localeCompare(b.name, "en-GB");
    const rows = [...areas];
    if (!column) {
      rows.sort((a, b) => (sort.descending ? byName(b, a) : byName(a, b)));
    } else {
      rows.sort((a, b) => {
        const first = column.value(a);
        const second = column.value(b);
        // Areas without a value come last, whichever way the column is sorted.
        if (first === null || second === null) {
          return (first === null ? 1 : 0) - (second === null ? 1 : 0) || byName(a, b);
        }
        const difference = sort.descending ? second - first : first - second;
        // Equal shares: the one resting on more toilets first, either way; then by name.
        const base = column.base ? column.base(b) - column.base(a) : 0;
        return difference || base || byName(a, b);
      });
    }
    return rows;
  }, [areas, sort]);

  // Older responses have no per-area answers: then every share is of all the area's toilets.
  const byAnswers = areas.length > 0 && areas.every((area) => area.answered !== null);

  const needle = filter.trim().toLocaleLowerCase("en-GB");
  const matching = needle
    ? sorted.filter((area) => area.name.toLocaleLowerCase("en-GB").includes(needle))
    : sorted;
  // A search shows every match; otherwise the first rows, then "Show all areas".
  const rows = needle || showAll ? matching : matching.slice(0, AREAS_SHOWN);

  const sortBy = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, descending: !current.descending }
        : // Names read A to Z first; numbers biggest first.
          { key, descending: key !== "name" },
    );

  const ariaSort = (key: SortKey) =>
    sort.key === key ? (sort.descending ? "descending" : "ascending") : undefined;

  const header = (key: SortKey, label: string) => (
    <th scope="col" aria-sort={ariaSort(key)} class={key === "name" ? styles.nameCol : undefined}>
      <button type="button" class={styles.sortButton} onClick={() => sortBy(key)}>
        {label}
        <span class={styles.sortMark} aria-hidden="true">
          {sort.key === key ? (sort.descending ? "↓" : "↑") : "↕"}
        </span>
      </button>
    </th>
  );

  return (
    <div class={styles.coverage} data-explorer-areas>
      <div class={styles.field}>
        <label for="explorer-area-filter" class={styles.label}>
          Find an area
        </label>
        <InputField
          id="explorer-area-filter"
          type="search"
          value={filter}
          autoComplete="off"
          class={`${styles.input} ${styles.areaFilter}`}
          onInput={(event) => setFilter(event.currentTarget.value)}
        />
      </div>

      <p class={styles.muted} aria-live="polite" data-explorer-area-count>
        {needle
          ? matching.length === 1
            ? "1 area matches."
            : `${formatCount(matching.length)} areas match.`
          : `Showing ${formatCount(rows.length)} of ${formatCount(areas.length)} areas.`}
      </p>

      {rows.length > 0 && (
        <section
          class={`${styles.tableWrap} ${styles.areaTableWrap}`}
          aria-label="Coverage by area (scrolls sideways)"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must be reachable by keyboard.
          tabIndex={0}
        >
          <table class={`${styles.table} ${styles.areaTable}`}>
            <caption class="visually-hidden">
              {byAnswers
                ? "Toilets on the map in each area, and each feature's percentage of the toilets for which we have data."
                : "Toilets on the map in each area, and the percentage of them with each feature."}{" "}
              Column headers sort the table.
            </caption>
            {/* The groups the header row above the column headers names. */}
            <colgroup span={2} />
            <colgroup span={3} />
            <colgroup span={1} />
            <colgroup span={1} />
            <thead>
              <tr class={styles.groupRow}>
                <td class={styles.nameCol} />
                <td />
                <th scope="colgroup" colSpan={3} class={styles.groupHead}>
                  {byAnswers ? "% yes, of toilets with data" : "% of all toilets"}
                </th>
                <th scope="colgroup" class={styles.groupHead}>
                  % of all
                </th>
                <td />
              </tr>
              <tr>
                {header("name", "Area")}
                {COLUMNS.map((column) => header(column.key, column.label))}
              </tr>
            </thead>
            <tbody>
              {rows.map((area) => (
                <tr key={area.name}>
                  <th scope="row" class={styles.nameCol}>
                    {area.active + area.removed > 0 ? (
                      <a
                        href={explorerHref(
                          // An area with only removed toilets lists those.
                          {
                            ...DEFAULT_EXPLORER_QUERY,
                            area: area.name,
                            status: area.active > 0 ? "active" : "removed",
                          },
                          `#${TOILETS_ANCHOR}`,
                        )}
                        rel="nofollow"
                      >
                        {area.name}
                      </a>
                    ) : (
                      area.name
                    )}
                  </th>
                  {COLUMNS.map((column) => (
                    <td key={column.key} class={styles.number}>
                      {column.cell(area)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {!needle && !showAll && matching.length > AREAS_SHOWN && (
        <Button
          href={showAllHref}
          class={styles.showAll}
          variant="secondary"
          onClick={(event: MouseEvent) => {
            event.preventDefault();
            setShowAll(true);
          }}
        >
          Show all {formatCount(areas.length)} areas
        </Button>
      )}

      <p class={styles.footnote} data-explorer-area-note>
        {byAnswers
          ? `"–" means no data yet. Verified means someone confirmed the details in ${windowLabel(verifiedWindowDays)}.`
          : `Percentages include toilets for which we have no data. Verified means someone confirmed the details in ${windowLabel(verifiedWindowDays)}.`}
        {unassigned.active > 0 &&
          ` ${formatCount(unassigned.active)} ${unassigned.active === 1 ? "toilet is" : "toilets are"} outside every area we know.`}
      </p>
    </div>
  );
}
