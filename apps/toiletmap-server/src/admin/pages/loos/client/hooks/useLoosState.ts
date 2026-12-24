/**
 * State management hook for Loos List
 */

import { useState } from "hono/jsx";
import type { FilterKey } from "../../constants";
import type { ScriptState } from "../utils/types";

export function useLoosState(initialState: ScriptState) {
  const [state, setState] = useState<ScriptState>(initialState);

  const updateSearch = (search: string) => {
    setState({ ...state, search, page: 1 });
  };

  const updateFilter = (filterKey: FilterKey, filterValue: string) => {
    setState({
      ...state,
      filters: { ...state.filters, [filterKey]: filterValue },
      page: 1,
    });
  };

  const clearArea = () => {
    setState({ ...state, area: "", page: 1 });
  };

  const resetFilters = () => {
    setState({ ...state, filters: {}, area: "", page: 1 });
  };

  return {
    state,
    updateSearch,
    updateFilter,
    clearArea,
    resetFilters,
  };
}
