/**
 * Types for the toilet-list island, taken from the server with `import type` (nothing here
 * reaches the bundle).
 */

import type { LooSearchResponse } from "@toiletmap/api-contract";
import type { FilterKey } from "../../constants";
import type { LoosPageConfig } from "../../helpers";

export type { LoosPageConfig };

/**
 * The explorer's state. It starts as the page config's `query`; a filter can then be unset
 * (Reset filters clears them all) or hold whatever its select holds.
 */
export type ScriptState = Omit<LoosPageConfig["query"], "filters"> & {
  filters: { [Key in FilterKey]?: string };
};

export type SortOrder = ScriptState["sortOrder"];

/** `GET /api/loos/search`: one page of results. */
export type SearchResponse = LooSearchResponse;

/** One toilet in a {@link SearchResponse}. */
export type SearchRow = SearchResponse["data"][number];
