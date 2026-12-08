/**
 * URL and API parameter builders for Loos List client components
 */

import { API_SORTS, SORT_COLUMNS } from "../../constants";
import type { FilterMappings, ScriptState, SortOrder } from "./types";

type SortColumn = (typeof SORT_COLUMNS)[number];

const isSortColumn = (column: string): column is SortColumn =>
  (SORT_COLUMNS as readonly string[]).includes(column);

/**
 * Sanitize sort column to allowed values
 */
const sanitizeSortColumn = (column: string): SortColumn =>
  isSortColumn(column) ? column : "updated_at";

/**
 * Map UI sort column and order to API sort parameter
 */
const mapSortToApiSort = (column: SortColumn, order: SortOrder): string =>
  order === "asc" ? API_SORTS[column].asc : API_SORTS[column].desc;

/**
 * Get the effective sort column and order (respecting custom sort flag)
 */
const getEffectiveSort = (state: ScriptState): { column: SortColumn; order: SortOrder } => {
  if (state.hasCustomSort) {
    return {
      column: sanitizeSortColumn(state.sortBy),
      order: state.sortOrder,
    };
  }
  return { column: "updated_at", order: "desc" };
};

/**
 * Build URL search parameters for the API search endpoint
 */
export const buildSearchParams = (
  state: ScriptState,
  filterMappings: FilterMappings,
): URLSearchParams => {
  const params = new URLSearchParams();
  if (state.search) {
    params.set("search", state.search);
  }
  if (state.area) {
    params.set("area", state.area);
  }
  params.set("page", String(state.page));
  params.set("limit", String(state.pageSize));
  const effectiveSort = getEffectiveSort(state);
  params.set("sort", mapSortToApiSort(effectiveSort.column, effectiveSort.order));

  Object.keys(state.filters).forEach((key) => {
    const value = state.filters[key];
    if (!value || value === "all") {
      return;
    }
    const mapping = filterMappings[key];
    if (!mapping?.mapping) {
      return;
    }
    const mappedValue = mapping.mapping[value];
    if (mappedValue) {
      params.set(mapping.param, mappedValue);
    }
  });

  return params;
};

/**
 * Build navigation URL for pagination and state changes
 */
export const buildNavigationUrl = (
  state: ScriptState,
  currentPath: string,
  overrides: Record<string, string | number | undefined> = {},
): string => {
  const params = new URLSearchParams();
  if (state.search) {
    params.set("search", state.search);
  }
  if (state.area) {
    params.set("area", state.area);
  }
  if (state.hasCustomSort) {
    params.set("sortBy", state.sortBy);
    params.set("sortOrder", state.sortOrder);
  }
  params.set("pageSize", String(state.pageSize));
  params.set("page", String(state.page));
  Object.keys(state.filters).forEach((key) => {
    const value = state.filters[key];
    if (value && value !== "all") {
      params.set(key, value);
    }
  });

  Object.keys(overrides).forEach((key) => {
    const value = overrides[key];
    if (value === undefined || value === null || value === "") {
      params.delete(key);
    } else {
      params.set(key, String(value));
    }
  });

  const query = params.toString();
  return query ? `${currentPath}?${query}` : currentPath;
};
