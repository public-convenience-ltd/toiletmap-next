import type { FILTER_BITS } from "@toiletmap/api-contract/limits";

/** The map's feature filters: one per bit of a map tuple's filter mask. */
export type FilterKey = keyof typeof FILTER_BITS;

export type ActiveFilters = Record<FilterKey, boolean>;

export const DEFAULT_FILTERS: ActiveFilters = {
  NO_PAYMENT: false,
  ALL_GENDER: false,
  AUTOMATIC: false,
  ACCESSIBLE: false,
  BABY_CHNG: false,
  RADAR: false,
};
