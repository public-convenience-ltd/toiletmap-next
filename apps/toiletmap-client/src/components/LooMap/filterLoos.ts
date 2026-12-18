import { FILTER_BITS } from "@toiletmap/api-contract/limits";
import { type ActiveFilters, FILTER_KEYS } from "../../types/filters";
import type { CompressedLoo } from "./useMapData";

/**
 * Rows that pass the active filters (every selected feature bit must be set). Only the site's
 * filters (FILTER_KEYS) count: any other key in `activeFilters`, such as a stale AUTOMATIC,
 * never narrows the map.
 */
export function filterLoos(data: CompressedLoo[], activeFilters: ActiveFilters): CompressedLoo[] {
  const requiredMask = FILTER_KEYS.reduce(
    (acc, key) => (activeFilters[key] === true ? acc | FILTER_BITS[key] : acc),
    0,
  );
  return requiredMask === 0 ? data : data.filter((loo) => (loo[2] & requiredMask) === requiredMask);
}
