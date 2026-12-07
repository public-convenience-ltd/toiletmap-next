import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { Badge, Button, Icon, InputField, Notice } from "toiletmap-design-system";
import {
  cleanText,
  DEFAULT_EXPLORER_QUERY,
  EXPLORER_FEATURES,
  EXPLORER_MAX_PAGE,
  EXPLORER_PAGE_SIZE,
  EXPLORER_PATH,
  EXPLORER_SORTS,
  EXPLORER_STATUSES,
  EXPLORER_TEXT_MAX_LENGTH,
  type ExplorerFeature,
  type ExplorerFetch,
  type ExplorerLoo,
  type ExplorerQuery,
  type ExplorerResults,
  type ExplorerSort,
  type ExplorerStatus,
  explorerHref,
  explorerSearchParams,
  fetchExplorerResults,
  formatCount,
  formatExplorerDate,
  isFiltered,
  parseExplorerQuery,
  STATUS_LABELS,
} from "../../api/explorer";
import styles from "./Explorer.module.css";

/** Typing waits this long for a pause before searching. */
export const SEARCH_DEBOUNCE_MS = 400;

/** Lists kept in memory, so going back and forth costs no request. */
const CACHE_SIZE = 20;

/** The list's anchor: forms and page links land here. */
export const TOILETS_ANCHOR = "toilets";

export const RATE_LIMITED_MESSAGE =
  "You've searched a lot in a short time. Wait a minute, then try again.";
export const ERROR_MESSAGE = "The list isn't loading right now. Try again in a moment.";

interface ExplorerSearchProps {
  /** Base URL for the API: "" (the same-origin /api proxy). */
  apiUrl: string;
  initialQuery: ExplorerQuery;
  /** The first list, loaded with the page; null when the page didn't try. */
  initialResults: ExplorerFetch<ExplorerResults> | null;
  /** Areas for the area filter, A to Z. */
  areaNames: string[];
}

type ListState =
  | { kind: "ok"; results: ExplorerResults }
  | { kind: "loading"; previous: ExplorerResults | null }
  | { kind: "rateLimited"; previous: ExplorerResults | null }
  | { kind: "error"; previous: ExplorerResults | null };

const keyOf = (query: ExplorerQuery) => explorerSearchParams(query).toString();

const initialState = (initial: ExplorerFetch<ExplorerResults> | null): ListState => {
  if (initial?.kind === "ok") return { kind: "ok", results: initial.data };
  if (initial?.kind === "rateLimited") return { kind: "rateLimited", previous: null };
  if (initial?.kind === "error") return { kind: "error", previous: null };
  return { kind: "loading", previous: null };
};

/** How the list is ordered, for its caption. */
const SORT_CAPTIONS: Record<ExplorerSort, string> = {
  updated: "most recently updated first",
  checked: "most recently checked first",
  added: "most recently added first",
  "updated-oldest": "updated longest ago first",
  "checked-oldest": "checked longest ago first",
  name: "by name, A to Z",
};

function Features({ loo }: { loo: ExplorerLoo }) {
  const present = EXPLORER_FEATURES.filter((feature) => {
    switch (feature.key) {
      case "accessible":
        return loo.accessible;
      case "free":
        return loo.noPayment;
      case "baby-change":
        return loo.babyChange;
      case "radar":
        return loo.radar;
      case "all-gender":
        return loo.allGender;
      default:
        return false;
    }
  });
  if (present.length === 0) return <span class={styles.muted}>None listed</span>;
  return (
    <ul class={styles.featureIcons}>
      {present.map((feature) => (
        <li key={feature.key} title={feature.label}>
          <Icon icon={feature.icon} size="small" />
          <span class="visually-hidden">{feature.label}</span>
        </li>
      ))}
    </ul>
  );
}

function DateCell({ value }: { value: string | null }) {
  const label = formatExplorerDate(value);
  if (!label || !value) return <span class={styles.muted}>Never</span>;
  return <time dateTime={value}>{label}</time>;
}

/**
 * The toilet list: search, filters and pages, all reflected in the page URL. Without
 * JavaScript it is a plain GET form and page links (the page renders the list); with it,
 * changes load in place. Typing is debounced, a newer request cancels an older one, and
 * recent lists are kept in memory, so the API's rate limits are never hit by normal use.
 */
export default function ExplorerSearch({
  apiUrl,
  initialQuery,
  initialResults,
  areaNames,
}: ExplorerSearchProps) {
  const [query, setQuery] = useState(initialQuery);
  const [draft, setDraft] = useState(initialQuery.q);
  const [list, setList] = useState<ListState>(() => initialState(initialResults));
  const [retry, setRetry] = useState(0);

  const cache = useRef(new Map<string, ExplorerResults>());
  const lastLoaded = useRef<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A rate-limited first render waits for "Try again" (or any change) before asking again.
  const skipFirstLoad = useRef(initialResults?.kind === "rateLimited");

  // The first list came with the page: remember it.
  if (lastLoaded.current === null && initialResults?.kind === "ok") {
    lastLoaded.current = keyOf(initialQuery);
    cache.current.set(lastLoaded.current, initialResults.data);
  }

  /** Moves to a new query, and records it in the address bar. */
  const go = useCallback((next: ExplorerQuery, history: "push" | "replace" = "push") => {
    setQuery(next);
    const href = explorerHref(next);
    if (`${window.location.pathname}${window.location.search}` !== href) {
      if (history === "push") window.history.pushState(null, "", href);
      else window.history.replaceState(null, "", href);
    }
  }, []);

  // Back and forward: the address bar is the source of truth.
  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname !== EXPLORER_PATH) return;
      const next = parseExplorerQuery(new URLSearchParams(window.location.search));
      setQuery(next);
      setDraft(next.q);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Load the list for the current query (unless it's the one already shown).
  useEffect(() => {
    const key = keyOf(query);
    const cached = cache.current.get(key);
    if (cached) {
      lastLoaded.current = key;
      setList({ kind: "ok", results: cached });
      return;
    }
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false;
      return;
    }
    const controller = new AbortController();
    setList((current) => ({
      kind: "loading",
      previous: current.kind === "ok" ? current.results : current.previous,
    }));
    fetchExplorerResults(apiUrl, query, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.kind === "ok") {
          cache.current.set(key, result.data);
          while (cache.current.size > CACHE_SIZE) {
            const oldest = cache.current.keys().next().value;
            if (oldest === undefined) break;
            cache.current.delete(oldest);
          }
          lastLoaded.current = key;
          setList({ kind: "ok", results: result.data });
        } else {
          setList((current) => ({
            kind: result.kind,
            previous: current.kind === "ok" ? current.results : current.previous,
          }));
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setList((current) => ({
          kind: "error",
          previous: current.kind === "ok" ? current.results : current.previous,
        }));
      });
    return () => controller.abort();
  }, [apiUrl, query, retry]);

  useEffect(
    () => () => {
      if (debounce.current) clearTimeout(debounce.current);
    },
    [],
  );

  // The latest query, for the debounced search (its timer outlives the render that set it).
  const latest = useRef(query);
  latest.current = query;

  const update = (change: Partial<ExplorerQuery>, history: "push" | "replace" = "push") =>
    go({ ...latest.current, ...change, page: change.page ?? 1 }, history);

  const onType = (value: string) => {
    setDraft(value);
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      const q = cleanText(value);
      if (q !== latest.current.q) update({ q }, "replace");
    }, SEARCH_DEBOUNCE_MS);
  };

  const onSubmit = (event: Event) => {
    event.preventDefault();
    if (debounce.current) clearTimeout(debounce.current);
    const q = cleanText(draft);
    if (q !== query.q) update({ q });
  };

  const toggleFeature = (key: ExplorerFeature) => {
    const features = query.features.includes(key)
      ? query.features.filter((feature) => feature !== key)
      : EXPLORER_FEATURES.map((feature) => feature.key).filter(
          (feature) => feature === key || query.features.includes(feature),
        );
    update({ features });
  };

  const goToPage = (event: MouseEvent, page: number) => {
    event.preventDefault();
    update({ page });
    headingRef.current?.scrollIntoView({ block: "start" });
    headingRef.current?.focus({ preventScroll: true });
  };

  const clear = (event: Event) => {
    event.preventDefault();
    if (debounce.current) clearTimeout(debounce.current);
    setDraft("");
    go({ ...DEFAULT_EXPLORER_QUERY, sort: query.sort });
  };

  const shown = list.kind === "ok" ? list.results : list.previous;
  const total = shown?.total ?? 0;
  const pages = Math.min(EXPLORER_MAX_PAGE, Math.max(1, Math.ceil(total / EXPLORER_PAGE_SIZE)));
  const page = query.page;
  // Past the end (an old link), "Previous" goes to the last page.
  const previous = Math.min(page - 1, pages);
  const busy = list.kind === "loading";
  const areaOptions =
    query.area && !areaNames.includes(query.area) ? [query.area, ...areaNames] : areaNames;
  const ids = {
    q: "explorer-q",
    area: "explorer-area",
    status: "explorer-status",
    sort: "explorer-sort",
    summary: "explorer-summary",
  };

  let summary: string;
  if (list.kind === "loading" && !shown) summary = "Loading toilets…";
  else if (!shown) summary = "";
  else if (total === 0) summary = "No toilets match.";
  else if (total === 1) summary = "1 toilet";
  else summary = `${formatCount(total)} toilets`;
  if (shown && total > EXPLORER_PAGE_SIZE)
    summary += `, page ${formatCount(page)} of ${formatCount(pages)}`;

  return (
    <div class={styles.search} data-explorer-search>
      <form
        class={styles.filters}
        method="get"
        action={`${EXPLORER_PATH}#${TOILETS_ANCHOR}`}
        aria-label="Filter toilets"
        onSubmit={onSubmit}
      >
        <div class={styles.searchRow}>
          <div class={styles.field}>
            <label for={ids.q} class={styles.label}>
              Search by name or notes
            </label>
            <div class={styles.searchBox}>
              <InputField
                id={ids.q}
                name="q"
                type="search"
                value={draft}
                maxLength={EXPLORER_TEXT_MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="search"
                class={styles.input}
                onInput={(event) => onType(event.currentTarget.value)}
              />
              <Button htmlElement="button" type="submit" variant="primary">
                <Icon icon="magnifying-glass" size="small" />
                <span>Search</span>
              </Button>
            </div>
          </div>
        </div>

        <div class={styles.selectRow}>
          <div class={styles.field}>
            <label for={ids.area} class={styles.label}>
              Area
            </label>
            <select
              id={ids.area}
              name="area"
              class={`input ${styles.select}`}
              value={query.area}
              onChange={(event) => update({ area: event.currentTarget.value })}
            >
              <option value="">All areas</option>
              {areaOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label for={ids.status} class={styles.label}>
              Status
            </label>
            <select
              id={ids.status}
              name="status"
              class={`input ${styles.select}`}
              value={query.status}
              onChange={(event) => update({ status: event.currentTarget.value as ExplorerStatus })}
            >
              {EXPLORER_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>
          <div class={styles.field}>
            <label for={ids.sort} class={styles.label}>
              Order
            </label>
            <select
              id={ids.sort}
              name="sort"
              class={`input ${styles.select}`}
              value={query.sort}
              onChange={(event) => update({ sort: event.currentTarget.value as ExplorerSort })}
            >
              {(Object.keys(EXPLORER_SORTS) as ExplorerSort[]).map((sort) => (
                <option key={sort} value={sort}>
                  {EXPLORER_SORTS[sort].label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <fieldset class={styles.featureFilters}>
          <legend class={styles.label}>Only toilets with</legend>
          <ul class={styles.chips}>
            {EXPLORER_FEATURES.map((feature) => {
              const checked = query.features.includes(feature.key);
              return (
                <li key={feature.key}>
                  <label class={`tag ${styles.chip}${checked ? " tag--active" : ""}`}>
                    <input
                      type="checkbox"
                      name="feature"
                      value={feature.key}
                      checked={checked}
                      class={styles.chipInput}
                      onChange={() => toggleFeature(feature.key)}
                    />
                    <Icon icon={feature.icon} size="small" />
                    <span>{feature.label}</span>
                    {checked && <Icon icon="check" size="small" />}
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      </form>

      <div class={styles.resultsHeader}>
        <h3 id={TOILETS_ANCHOR} ref={headingRef} tabIndex={-1} class={styles.resultsHeading}>
          <span id={ids.summary} aria-live="polite" data-explorer-summary>
            {summary}
          </span>
        </h3>
        {isFiltered(query) && (
          <a href={explorerHref({ ...DEFAULT_EXPLORER_QUERY, sort: query.sort })} onClick={clear}>
            Clear filters
          </a>
        )}
      </div>

      {list.kind === "rateLimited" || list.kind === "error" ? (
        <div class={styles.listNotice}>
          <Notice
            tone={list.kind === "rateLimited" ? "warning" : "error"}
            size="compact"
            announce="polite"
            action={{ label: "Try again", onClick: () => setRetry((value) => value + 1) }}
          >
            <p class={styles.noticeText}>
              {list.kind === "rateLimited" ? RATE_LIMITED_MESSAGE : ERROR_MESSAGE}
            </p>
          </Notice>
        </div>
      ) : null}

      {shown && shown.loos.length > 0 && (
        <div class={styles.tableWrap} aria-busy={busy}>
          <table class={`${styles.table} ${busy ? styles.stale : ""}`}>
            <caption class="visually-hidden">
              Toilets, {SORT_CAPTIONS[query.sort]}
              {total > EXPLORER_PAGE_SIZE ? `. Page ${page} of ${pages}` : ""}
            </caption>
            <thead>
              <tr>
                <th scope="col">Toilet</th>
                <th scope="col">Features</th>
                <th scope="col">Updated</th>
                <th scope="col" class={styles.wideOnly}>
                  Checked
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.loos.map((loo) => (
                <tr key={loo.id}>
                  <th scope="row" class={styles.nameCell}>
                    <a href={`/loos/${encodeURIComponent(loo.id)}`}>
                      {loo.name ?? "Unnamed toilet"}
                    </a>
                    {(loo.areaName || !loo.active) && (
                      <span class={styles.subline}>
                        {loo.areaName && <span class={styles.muted}>{loo.areaName}</span>}
                        {!loo.active && <Badge tone="warning">Removed</Badge>}
                      </span>
                    )}
                  </th>
                  <td>
                    <Features loo={loo} />
                  </td>
                  <td class={styles.dateCell}>
                    <DateCell value={loo.updatedAt} />
                  </td>
                  <td class={`${styles.dateCell} ${styles.wideOnly}`}>
                    <DateCell value={loo.verifiedAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {shown && shown.loos.length > 0 && (
        <ul class={styles.legend} aria-label="Feature icons">
          {EXPLORER_FEATURES.map((feature) => (
            <li key={feature.key}>
              <Icon icon={feature.icon} size="small" />
              <span>{feature.label}</span>
            </li>
          ))}
        </ul>
      )}

      {shown && shown.loos.length === 0 && total > 0 && (
        <p>
          There are no toilets on this page.{" "}
          <a
            href={explorerHref({ ...query, page: 1 }, `#${TOILETS_ANCHOR}`)}
            onClick={(event) => goToPage(event, 1)}
          >
            Go to the first page
          </a>
          .
        </p>
      )}
      {shown && total === 0 && list.kind === "ok" && (
        <p class={styles.empty}>
          Try other words, fewer features or another area.
          {query.status === "active" && " Removed toilets are left out unless you choose them."}
        </p>
      )}

      {shown && pages > 1 && (
        <nav class={styles.pagination} aria-label="Pages">
          {page > 1 ? (
            <Button
              htmlElement="a"
              variant="secondary"
              href={explorerHref({ ...query, page: previous }, `#${TOILETS_ANCHOR}`)}
              rel="prev nofollow"
              onClick={(event) => goToPage(event, previous)}
            >
              Previous
            </Button>
          ) : (
            <span />
          )}
          <span class={styles.pageOf}>
            Page {formatCount(page)} of {formatCount(pages)}
          </span>
          {page < pages ? (
            <Button
              htmlElement="a"
              variant="secondary"
              href={explorerHref({ ...query, page: page + 1 }, `#${TOILETS_ANCHOR}`)}
              rel="next nofollow"
              onClick={(event) => goToPage(event, page + 1)}
            >
              Next
            </Button>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}
