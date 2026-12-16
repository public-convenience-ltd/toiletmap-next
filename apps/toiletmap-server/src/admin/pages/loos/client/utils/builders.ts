/**
 * URL and API parameter builders for Loos List client components
 */

import { API_SORTS, FILTER_TO_API_PARAM } from "../../constants";
import type { ScriptState } from "./types";

/** The filter mappings, looked up by a key that `Object.entries` gives back as a string. */
const FILTER_PARAMS: Readonly<
  Record<string, (typeof FILTER_TO_API_PARAM)[keyof typeof FILTER_TO_API_PARAM] | undefined>
> = FILTER_TO_API_PARAM;

/**
 * The search API's `sort`: the column and direction the URL asked for, or the explorer's
 * default order (most recently updated first) when it asked for none.
 */
const apiSort = (state: ScriptState) =>
  state.hasCustomSort ? API_SORTS[state.sortBy][state.sortOrder] : API_SORTS.updated_at.desc;

/**
 * Build URL search parameters for the API search endpoint
 */
export const buildSearchParams = (state: ScriptState): URLSearchParams => {
  const params = new URLSearchParams();
  if (state.search) {
    params.set("search", state.search);
  }
  if (state.area) {
    params.set("area", state.area);
  }
  params.set("page", String(state.page));
  params.set("limit", String(state.pageSize));
  params.set("sort", apiSort(state));

  for (const [key, value] of Object.entries(state.filters)) {
    if (!value || value === "all") {
      continue;
    }
    const mapping = FILTER_PARAMS[key];
    const mappedValue = mapping?.mapping[value];
    if (mapping && mappedValue) {
      params.set(mapping.param, mappedValue);
    }
  }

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
  for (const [key, value] of Object.entries(state.filters)) {
    if (value && value !== "all") {
      params.set(key, value);
    }
  }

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
