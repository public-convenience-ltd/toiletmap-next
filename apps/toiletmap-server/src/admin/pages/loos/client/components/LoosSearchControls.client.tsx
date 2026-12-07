/** @jsxImportSource hono/jsx/dom */

import { useEffect, useState } from "hono/jsx";
import { Button, Icon, InputField, Select, Tag } from "../../../../components/ds";
import { TABLE_FILTERS } from "../../constants";
import type { ScriptState } from "../utils/types";

type LoosSearchControlsProps = {
  state: ScriptState;
  onSearchChange: (search: string) => void;
  onFilterChange: (key: string, value: string) => void;
  onClearArea: () => void;
  onRefresh: () => void;
  loading: boolean;
  onResetFilters: () => void;
};

export function LoosSearchControls({
  state,
  onSearchChange,
  onFilterChange,
  onClearArea,
  onRefresh,
  loading,
  onResetFilters,
}: LoosSearchControlsProps) {
  const [localSearch, setLocalSearch] = useState(state.search);

  useEffect(() => {
    setLocalSearch(state.search);
  }, [state.search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (localSearch !== state.search) {
        onSearchChange(localSearch);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [localSearch, state.search, onSearchChange]);

  const handleSearchInput = (e: Event) => {
    const target = e.target as HTMLInputElement;
    setLocalSearch(target.value);
  };

  const handleClearSearch = () => {
    setLocalSearch("");
    onSearchChange("");
  };

  const appliedFilters = TABLE_FILTERS.map((filter) => {
    const value = state.filters[filter.key];
    if (!value || value === "all") return null;
    const option = filter.options.find((opt) => opt.value === value);
    return {
      key: filter.key,
      label: filter.label,
      value,
      valueLabel: option?.label ?? value,
    };
  }).filter(Boolean) as { key: string; label: string; value: string; valueLabel: string }[];

  return (
    <section class="admin-filters" aria-label="Search and filters">
      <div class="admin-split admin-split--end">
        <div class="admin-field admin-grow">
          <label class="admin-label" for="loos-search">
            Search
          </label>
          <span class="admin-search">
            <InputField
              id="loos-search"
              type="text"
              placeholder="Name, notes, geohash or area"
              value={localSearch}
              onInput={handleSearchInput}
              autocomplete="off"
            />
            <Icon icon="magnifying-glass" class="admin-search__icon" />
            {localSearch && (
              <button
                type="button"
                class="admin-search__clear"
                onClick={handleClearSearch}
                aria-label="Clear search"
              >
                <Icon icon="xmark" />
              </button>
            )}
          </span>
        </div>
        <Button variant="secondary" onClick={onRefresh} disabled={loading}>
          Refresh
        </Button>
      </div>

      <fieldset class="admin-filters__row admin-fieldset">
        <legend class="visually-hidden">Filters</legend>
        {TABLE_FILTERS.map((filter) => (
          <div class="admin-field">
            <label class="admin-label" for={`filter-${filter.key}`}>
              {filter.label}
            </label>
            <Select
              id={`filter-${filter.key}`}
              value={state.filters[filter.key] || "all"}
              onChange={(e: Event) => {
                const target = e.target as HTMLSelectElement;
                onFilterChange(filter.key, target.value);
              }}
            >
              {filter.options.map((opt) => (
                <option value={opt.value} selected={state.filters[filter.key] === opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>
        ))}
      </fieldset>

      {(appliedFilters.length > 0 || state.area) && (
        <ul class="admin-chips" aria-label="Active filters">
          {state.area && (
            <li>
              <Tag
                as="button"
                active
                aria-label={`Remove filter Area: ${state.area}`}
                onClick={onClearArea}
              >
                Area: {state.area}
                <Icon icon="xmark" />
              </Tag>
            </li>
          )}
          {appliedFilters.map((filter) => (
            <li>
              <Tag
                as="button"
                active
                aria-label={`Remove filter ${filter.label}: ${filter.valueLabel}`}
                onClick={() => onFilterChange(filter.key, "all")}
              >
                {filter.label}: {filter.valueLabel}
                <Icon icon="xmark" />
              </Tag>
            </li>
          ))}
          <li>
            <Tag as="button" onClick={onResetFilters}>
              Reset filters
            </Tag>
          </li>
        </ul>
      )}
    </section>
  );
}
