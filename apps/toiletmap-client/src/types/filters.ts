import type { FILTER_BITS } from "@toiletmap/api-contract/limits";

/**
 * The map's feature filters: the bits of a map tuple's filter mask the site offers. AUTOMATIC
 * stays in FILTER_BITS (the API's mask) but the site does not show it, so it is not a filter:
 * a selection carrying it is ignored (`filterLoos` reads only these keys).
 */
export const FILTER_KEYS = [
  "NO_PAYMENT",
  "ALL_GENDER",
  "ACCESSIBLE",
  "BABY_CHNG",
  "RADAR",
] as const satisfies readonly (keyof typeof FILTER_BITS)[];

export type FilterKey = (typeof FILTER_KEYS)[number];

export type ActiveFilters = Record<FilterKey, boolean>;

export const DEFAULT_FILTERS: ActiveFilters = {
  NO_PAYMENT: false,
  ALL_GENDER: false,
  ACCESSIBLE: false,
  BABY_CHNG: false,
  RADAR: false,
};

/** How many of the site's filters are on (a key outside FILTER_KEYS is not counted). */
export const activeFilterCount = (filters: ActiveFilters): number =>
  FILTER_KEYS.filter((key) => filters[key] === true).length;
