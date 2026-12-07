/** @jsxImportSource hono/jsx/dom */

/**
 * Main Loos List client application component
 */

import { useEffect, useState } from "hono/jsx";
import { Stack } from "../../../components/ds";
import { LoosMetrics } from "./components/LoosMetrics.client";
import { LoosPagination } from "./components/LoosPagination.client";
import { LoosSearchControls } from "./components/LoosSearchControls.client";
import { LoosTable } from "./components/LoosTable.client";
import { useLoosData } from "./hooks/useLoosData";
import { useLoosState } from "./hooks/useLoosState";
import type { FilterMappings, ScriptState } from "./utils/types";

const isObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null;
};

export function LoosListApp() {
  const [config, setConfig] = useState<{
    filterMappings: FilterMappings;
    recentWindowDays: number;
    currentPath: string;
    searchEndpoint: string;
    metricsEndpoint: string;
    initialState: ScriptState;
  } | null>(null);

  // Bootstrap configuration from DOM
  useEffect(() => {
    if (typeof window === "undefined") return;

    const configEl = document.getElementById("loos-page-config");
    if (!configEl) {
      console.error("Config element not found");
      return;
    }

    let parsedConfig: Record<string, unknown> = {};
    try {
      const raw = configEl.textContent || "{}";
      parsedConfig = JSON.parse(raw);
    } catch (error) {
      console.error("Failed to parse loos page config", error);
      return;
    }

    const queryConfig = isObject(parsedConfig.query)
      ? (parsedConfig.query as Record<string, unknown>)
      : {};
    const filtersInput = isObject(queryConfig.filters)
      ? (queryConfig.filters as Record<string, unknown>)
      : {};
    const normalizedFilters: Record<string, string> = {};
    Object.keys(filtersInput).forEach((key) => {
      const value = filtersInput[key];
      if (typeof value === "string") {
        normalizedFilters[key] = value;
      }
    });

    const initialState: ScriptState = {
      search: typeof queryConfig.search === "string" ? queryConfig.search : "",
      page: Number(queryConfig.page) || 1,
      pageSize: Number(queryConfig.pageSize) || 25,
      sortBy: typeof queryConfig.sortBy === "string" ? queryConfig.sortBy : "updated_at",
      sortOrder: queryConfig.sortOrder === "asc" ? "asc" : "desc",
      hasCustomSort: Boolean(queryConfig.hasCustomSort),
      filters: normalizedFilters,
    };

    const filterMappings: FilterMappings = isObject(parsedConfig.filterMappings)
      ? (parsedConfig.filterMappings as FilterMappings)
      : {};
    const recentWindowDays = Number(parsedConfig.recentWindowDays) || 14;
    const currentPath =
      typeof parsedConfig.currentPath === "string"
        ? parsedConfig.currentPath
        : window.location.pathname;
    const apiConfig = isObject(parsedConfig.api)
      ? (parsedConfig.api as Record<string, unknown>)
      : {};
    const searchEndpoint =
      typeof apiConfig.search === "string" ? apiConfig.search : "/api/loos/search";
    const metricsEndpoint =
      typeof apiConfig.metrics === "string" ? apiConfig.metrics : "/api/loos/metrics";

    setConfig({
      filterMappings,
      recentWindowDays,
      currentPath,
      searchEndpoint,
      metricsEndpoint,
      initialState,
    });
  }, []);

  // Don't render until config is loaded
  if (!config) {
    return null;
  }

  return (
    <LoosListAppContent
      filterMappings={config.filterMappings}
      recentWindowDays={config.recentWindowDays}
      currentPath={config.currentPath}
      searchEndpoint={config.searchEndpoint}
      metricsEndpoint={config.metricsEndpoint}
      initialState={config.initialState}
    />
  );
}

type LoosListAppContentProps = {
  filterMappings: FilterMappings;
  recentWindowDays: number;
  currentPath: string;
  searchEndpoint: string;
  metricsEndpoint: string;
  initialState: ScriptState;
};

function LoosListAppContent({
  filterMappings,
  recentWindowDays,
  currentPath,
  searchEndpoint,
  metricsEndpoint,
  initialState,
}: LoosListAppContentProps) {
  const {
    state,
    updateSearch,
    updatePage: _updatePage,
    updateFilter,
    resetFilters,
  } = useLoosState(initialState);

  const { searchData, metricsData, loading, error, metricsError, refetch } = useLoosData({
    state,
    searchEndpoint,
    metricsEndpoint,
    filterMappings,
    recentWindowDays,
  });

  return (
    <Stack space="m">
      <LoosMetrics
        metrics={metricsData}
        totalCount={searchData?.total || 0}
        searchQuery={state.search}
        recentWindowDays={recentWindowDays}
        loading={loading}
        error={metricsError || undefined}
      />

      <LoosSearchControls
        state={state}
        onSearchChange={updateSearch}
        onFilterChange={updateFilter}
        onRefresh={refetch}
        loading={loading}
        onResetFilters={resetFilters}
      />

      <section aria-label="Results">
        <LoosTable searchData={searchData} loading={loading} error={error} onRetry={refetch} />

        {searchData && (
          <LoosPagination searchData={searchData} state={state} currentPath={currentPath} />
        )}
      </section>
    </Stack>
  );
}
