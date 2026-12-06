import type { Context } from "hono";
import { RECENT_WINDOW_DAYS } from "../../../common/constants";
import type { Env } from "../../../types";
import { Button } from "../../components/DesignSystem";
import { Layout } from "../../components/Layout";
import { siteUrl } from "../../utils/site-url";
import { DatasetExportPanel, datasetExportStyles, loadDatasetExportStatus } from "../dataset";
import {
  AREA_COLORS,
  CURRENT_PATH,
  FILTER_TO_API_PARAM,
  PAGE_SIZE_OPTIONS,
  TABLE_FILTERS,
} from "./constants";
import { clampPageSize, serializeConfig } from "./helpers";

const SORT_COLUMNS = ["name", "updated_at", "verified_at", "created_at"] as const;
const TABLE_COLUMNS: Array<{ key: string; label: string; sortKey?: SortKey }> = [
  { key: "name", label: "Location", sortKey: "name" },
  { key: "verified_at", label: "Status", sortKey: "verified_at" },
  { key: "access", label: "Access & facilities" },
  { key: "cost", label: "Cost & contributors" },
  { key: "updated_at", label: "Activity", sortKey: "updated_at" },
];
type SortKey = (typeof SORT_COLUMNS)[number];
type SortOrder = "asc" | "desc";

type QueryState = {
  searchQuery: string;
  page: number;
  pageSize: number;
  sortBy: SortKey;
  sortOrder: SortOrder;
  hasCustomSort: boolean;
  filters: Record<string, string>;
};

const buildBaseParams = (state: QueryState) => {
  const params = new URLSearchParams();
  if (state.searchQuery) params.set("search", state.searchQuery);
  if (state.hasCustomSort && state.sortBy) {
    params.set("sortBy", state.sortBy);
    params.set("sortOrder", state.sortOrder);
  }
  params.set("pageSize", String(state.pageSize));
  params.set("page", String(state.page));
  Object.entries(state.filters).forEach(([key, value]) => {
    if (value && value !== "all") {
      params.set(key, value);
    }
  });
  return params;
};

const buildUrl = (state: QueryState, overrides: Record<string, string | number | undefined>) => {
  const params = buildBaseParams(state);
  Object.entries(overrides).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") {
      params.delete(key);
    } else {
      params.set(key, String(value));
    }
  });
  const query = params.toString();
  return query ? `${CURRENT_PATH}?${query}` : CURRENT_PATH;
};

const renderHiddenStateInputs = (
  state: QueryState,
  options?: { omit?: string[]; overrides?: Record<string, string>; replaceAll?: boolean },
) => {
  const params = buildBaseParams(state);
  if (options?.replaceAll) {
    params.forEach((_value, key) => {
      params.delete(key);
    });
  }
  options?.omit?.forEach((key) => {
    params.delete(key);
  });
  Object.entries(options?.overrides || {}).forEach(([key, value]) => {
    if (value === "") {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  });
  return Array.from(params.entries()).map(([key, value]) => (
    <input type="hidden" name={key} value={value} />
  ));
};

const getFilterLabel = (key: string, value: string) => {
  const filter = TABLE_FILTERS.find((f) => f.key === key);
  return filter?.options.find((opt) => opt.value === value)?.label;
};

const renderSortIcon = (sortBy: SortKey | "", sortOrder: SortOrder, colKey: SortKey) => {
  if (!sortBy || sortBy !== colKey) {
    return <i class="fa-solid fa-sort sort-icon" aria-hidden="true" />;
  }
  if (sortOrder === "asc") {
    return <i class="fa-solid fa-sort-up sort-icon" aria-hidden="true" />;
  }
  return <i class="fa-solid fa-sort-down sort-icon" aria-hidden="true" />;
};

const buildSortUrl = (
  state: QueryState,
  currentSortBy: SortKey | "",
  currentSortOrder: SortOrder,
  colKey: SortKey,
) => {
  if (currentSortBy !== colKey) {
    return buildUrl(state, { sortBy: colKey, sortOrder: "asc", page: "1" });
  }
  if (currentSortOrder !== "desc") {
    return buildUrl(state, { sortOrder: "desc", page: "1" });
  }
  return buildUrl(state, { sortBy: "", sortOrder: "", page: "1" });
};

export const loosList = async (c: Context<{ Bindings: Env }>) => {
  const url = new URL(c.req.url);
  const searchQuery = (url.searchParams.get("search") ?? "").trim();
  const requestedPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const requestedPageSize = Number.parseInt(url.searchParams.get("pageSize") ?? "25", 10);
  const pageSize = clampPageSize(requestedPageSize);

  const sortParam = url.searchParams.get("sortBy");
  const normalizedSortParam =
    sortParam && SORT_COLUMNS.includes(sortParam as SortKey) ? (sortParam as SortKey) : null;
  const sortBy: SortKey = normalizedSortParam ?? "updated_at";
  const hasCustomSort = Boolean(normalizedSortParam);
  const sortOrder: SortOrder = url.searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

  const sanitizeFilter = (key: string, allowed: string[]) => {
    const value = url.searchParams.get(key);
    if (value && allowed.includes(value)) {
      return value;
    }
    return "all";
  };

  const filtersState = {
    status: sanitizeFilter("status", ["all", "active", "inactive"]),
    access: sanitizeFilter("access", ["all", "accessible", "not_accessible"]),
    payment: sanitizeFilter("payment", ["all", "free", "paid"]),
    verification: sanitizeFilter("verification", ["all", "verified", "unverified"]),
  };

  const uiSortBy: SortKey | "" = hasCustomSort ? sortBy : "";
  const uiSortOrder: SortOrder = hasCustomSort ? sortOrder : "asc";

  const state: QueryState = {
    searchQuery,
    page,
    pageSize,
    sortBy,
    sortOrder,
    hasCustomSort,
    filters: filtersState,
  };

  const _appliedFilters = TABLE_FILTERS.map((filter) => {
    const value = filtersState[filter.key];
    if (!value || value === "all") return null;
    return {
      key: filter.key,
      label: filter.label,
      value,
      valueLabel: getFilterLabel(filter.key, value) ?? value,
    };
  }).filter(Boolean) as { key: string; label: string; value: string; valueLabel: string }[];

  const clearFiltersOverrides = TABLE_FILTERS.reduce(
    (acc, filter) => {
      acc[filter.key] = "";
      return acc;
    },
    { page: "1" } as Record<string, string>,
  );
  const _clearFiltersUrl = buildUrl(state, clearFiltersOverrides);

  const pageConfig = {
    api: {
      search: "/api/loos/search",
      metrics: "/api/loos/metrics",
    },
    currentPath: CURRENT_PATH,
    query: {
      search: searchQuery,
      page,
      pageSize,
      sortBy,
      sortOrder,
      hasCustomSort,
      filters: filtersState,
    },
    recentWindowDays: RECENT_WINDOW_DAYS,
    areaColors: AREA_COLORS,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    filterMappings: FILTER_TO_API_PARAM,
  };

  const serializedConfig = serializeConfig(pageConfig);
  const exportStatus = await loadDatasetExportStatus(c.env);
  // Toilets are added on the public site; hidden when PUBLIC_SITE_URL is unset.
  const addUrl = siteUrl(c, "/loos/add");

  return c.html(
    <Layout title="Loos">
      <noscript>
        <div class="empty-state" style="margin-bottom: var(--space-l);">
          <i class="fa-solid fa-circle-exclamation" aria-hidden="true" />
          <h3>JavaScript is required</h3>
          <p>The admin dataset explorer now loads data in the browser. Please enable JavaScript.</p>
        </div>
      </noscript>

      <div class="page-header">
        <div>
          <p class="form-label" style="margin: 0;">
            Dataset Explorer
          </p>
        </div>
        {addUrl && (
          <Button href={addUrl} newTab>
            Add a toilet
          </Button>
        )}
      </div>
      {addUrl && (
        <p class="site-links-note" data-testid="site-links-note">
          Changes are made on the site. You may need to sign in there too.
        </p>
      )}

      <DatasetExportPanel
        status={exportStatus}
        notice={url.searchParams.get("export") ?? undefined}
      />
      <style dangerouslySetInnerHTML={{ __html: datasetExportStyles }} />

      <section class="stats-panel stats-panel--collapsed" data-loos-metrics>
        <div class="stats-panel__header">
          <div class="stats-summary">Loading insights…</div>

          <button type="button" class="stats-toggle">
            <i class="fa-solid fa-chart-simple" aria-hidden="true" />
            <span>Show insights</span>
          </button>
        </div>

        <div class="stats-panel__content">
          <div class="metric-grid" data-loos-insights>
            {Array.from({ length: 4 }).map(() => (
              <div class="metric-card metric-card--loading">
                <p class="metric-label">Loading…</p>
                <p class="metric-value">—</p>
                <p class="metric-meta">Fetching latest metrics</p>
              </div>
            ))}
          </div>

          <div class="stat-sections">
            <div class="stat-section">
              <p class="stat-heading">Feature coverage</p>
              <div class="async-state" data-loos-features-loading>
                <div class="loading-indicator">
                  <span class="loading-spinner" aria-hidden="true" />
                  <p>Calculating feature stats…</p>
                </div>
              </div>
              <ul class="stat-progress-list" data-loos-feature-list hidden />
            </div>

            <div class="stat-section">
              <p class="stat-heading">Top areas</p>
              <div class="async-state" data-loos-areas-loading>
                <div class="loading-indicator">
                  <span class="loading-spinner" aria-hidden="true" />
                  <p>Gathering area insights…</p>
                </div>
              </div>
              <ul class="stat-list" data-loos-area-list hidden />
            </div>
          </div>
        </div>
      </section>

      <section class="table-section">
        <div class="table-overflow" data-loos-table-root>
          <div class="async-state" data-loos-table-loading>
            <div class="loading-indicator">
              <span class="loading-spinner" aria-hidden="true" />
              <p>Loading loos…</p>
            </div>
          </div>
          <div class="async-state async-state--error" data-loos-table-error hidden>
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true" />
            <p>We could not load the loos right now.</p>
            <button type="button" class="button" data-loos-retry>
              Try again
            </button>
          </div>
          <div class="async-state async-state--empty" data-loos-table-empty hidden>
            <i class="fa-solid fa-inbox" aria-hidden="true" />
            <h3>No results match this filter set</h3>
            <p>Try broadening your filters or resetting pagination.</p>
          </div>
          <table class="data-table" data-loos-table hidden>
            <thead>
              <tr>
                {TABLE_COLUMNS.map((column) => {
                  const isSortable = Boolean(column.sortKey);
                  const headerClass = [
                    isSortable ? "sortable" : "",
                    column.sortKey && uiSortBy === column.sortKey ? "sorted" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  if (isSortable && column.sortKey) {
                    const sortLink = buildSortUrl(state, uiSortBy, uiSortOrder, column.sortKey);
                    return (
                      <th class={headerClass}>
                        <a href={sortLink} style="color: inherit; text-decoration: none;">
                          {column.label}
                          {renderSortIcon(uiSortBy, uiSortOrder, column.sortKey)}
                        </a>
                      </th>
                    );
                  }
                  return <th class={headerClass}>{column.label}</th>;
                })}
              </tr>
            </thead>
            <tbody data-loos-table-body />
          </table>
        </div>

        <div class="pagination" data-loos-pagination>
          <div class="pagination-info" data-loos-pagination-info>
            Loading dataset stats…
          </div>
          <div class="pagination-controls">
            <a
              href={buildUrl(state, { page: String(Math.max(1, page - 1)) })}
              class="pagination-btn"
              data-loos-prev
              style={page <= 1 ? "pointer-events: none; opacity: 0.4;" : ""}
              aria-label="Previous page"
            >
              <i class="fa-solid fa-chevron-left" aria-hidden="true" />
              <span class="visually-hidden">Previous page</span>
            </a>
            <div class="pagination-dynamic" data-loos-page-buttons />
            <a
              href={buildUrl(state, { page: String(page + 1) })}
              class="pagination-btn"
              data-loos-next
              aria-label="Next page"
            >
              <i class="fa-solid fa-chevron-right" aria-hidden="true" />
              <span class="visually-hidden">Next page</span>
            </a>
          </div>
          <div class="page-size-selector">
            <label for="page-size-select">Show:</label>
            <form method="get" action={CURRENT_PATH} style="display: inline-block;">
              <select id="page-size-select" name="pageSize" onchange="this.form.submit()">
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option value={size} selected={pageSize === size}>
                    {size}
                  </option>
                ))}
              </select>
              {renderHiddenStateInputs(state, {
                omit: ["pageSize"],
                overrides: { page: "1" },
              })}
            </form>
          </div>
        </div>
      </section>

      <script
        type="application/json"
        id="loos-page-config"
        dangerouslySetInnerHTML={{ __html: serializedConfig }}
      />
      <div id="loos-app-root" />
      <script type="module" src="/admin/loos-list.js" />
    </Layout>,
  );
};
