/**
 * Reading the page's `#loos-page-config` block. The page writes it from `loosPageConfig()`
 * in the same response, so a wrong block is a bug, not input: this only checks the fields
 * the island reads, with plain `typeof` checks (no schema library in the island's bundle),
 * so a wrong block shows an error instead of sending requests built from it.
 */

import type { LoosPageConfig } from "./types";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isOptional = (value: unknown, type: "string" | "boolean") =>
  value === undefined || typeof value === type;

/** Whether a parsed `#loos-page-config` block holds the fields the island reads. */
const isPageConfig = (value: unknown): value is LoosPageConfig => {
  if (!isObject(value) || !isObject(value.api) || !isObject(value.query)) return false;
  const { api, currentPath, query } = value;
  return (
    typeof api.search === "string" &&
    typeof currentPath === "string" &&
    isObject(query.filters) &&
    typeof query.page === "number" &&
    typeof query.pageSize === "number" &&
    isOptional(query.search, "string") &&
    isOptional(query.area, "string") &&
    isOptional(query.sortBy, "string") &&
    isOptional(query.sortOrder, "string") &&
    isOptional(query.hasCustomSort, "boolean")
  );
};

/**
 * The page's config from the text of its `#loos-page-config` block (`null`: there is no
 * such element), or `null` when the block is missing, not JSON or not the config.
 */
export const readPageConfig = (text: string | null): LoosPageConfig | null => {
  if (text === null) {
    console.error("Config element not found");
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    console.error("Failed to parse loos page config", error);
    return null;
  }
  if (!isPageConfig(parsed)) {
    console.error("Loos page config is missing a field the list reads, or has the wrong type");
    return null;
  }
  return parsed;
};
