import { FILTER_BITS } from "@toiletmap/api-contract/limits";
import type { ActiveFilters, FilterKey } from "../../types/filters";
import type { CompressedLoo } from "./useMapData";

/** Rows that pass the active filters (every selected feature bit must be set). */
export function filterLoos(data: CompressedLoo[], activeFilters: ActiveFilters): CompressedLoo[] {
  const requiredMask = (Object.keys(FILTER_BITS) as FilterKey[]).reduce(
    (acc, key) => (activeFilters[key] ? acc | FILTER_BITS[key] : acc),
    0,
  );
  return requiredMask === 0 ? data : data.filter((loo) => (loo[2] & requiredMask) === requiredMask);
}
