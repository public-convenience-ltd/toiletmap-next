/** @jsxImportSource hono/jsx/dom */

/**
 * Main Loos List client application component
 */

import { useEffect, useState } from "hono/jsx";
import { Stack } from "../../../components/ds";
import { LoosPagination } from "./components/LoosPagination.client";
import { LoosSearchControls } from "./components/LoosSearchControls.client";
import { LoosTable } from "./components/LoosTable.client";
import { useLoosData } from "./hooks/useLoosData";
import { useLoosState } from "./hooks/useLoosState";
import type { LoosPageConfig, ScriptState } from "./utils/types";

/**
 * Whether a parsed `#loos-page-config` block holds the page's config. The page writes the
 * block from `loosPageConfig()` in the same response, so its values need no checking here;
 * this only turns a block that is not that object (empty, `null`, a stray value) into the
 * same failure as a missing or unparsable one.
 */
const isPageConfig = (value: unknown): value is LoosPageConfig =>
  typeof value === "object" &&
  value !== null &&
  "api" in value &&
  "currentPath" in value &&
  "query" in value;

export function LoosListApp() {
  const [config, setConfig] = useState<LoosPageConfig | null>(null);

  // Bootstrap configuration from DOM
  useEffect(() => {
    if (typeof window === "undefined") return;

    const configEl = document.getElementById("loos-page-config");
    if (!configEl) {
      console.error("Config element not found");
      return;
    }

    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(configEl.textContent ?? "");
    } catch (error) {
      console.error("Failed to parse loos page config", error);
      return;
    }
    if (!isPageConfig(parsedConfig)) {
      console.error("Loos page config is not an object with api, currentPath and query");
      return;
    }

    setConfig(parsedConfig);
  }, []);

  // Don't render until config is loaded
  if (!config) {
    return null;
  }

  return (
    <LoosListAppContent
      currentPath={config.currentPath}
      searchEndpoint={config.api.search}
      initialState={config.query}
    />
  );
}

type LoosListAppContentProps = {
  currentPath: string;
  searchEndpoint: string;
  initialState: ScriptState;
};

function LoosListAppContent({
  currentPath,
  searchEndpoint,
  initialState,
}: LoosListAppContentProps) {
  const {
    state,
    updateSearch,
    updatePage: _updatePage,
    updateFilter,
    clearArea,
    resetFilters,
  } = useLoosState(initialState);

  const { searchData, loading, error, refetch } = useLoosData({ state, searchEndpoint });

  return (
    <Stack space="m">
      <LoosSearchControls
        state={state}
        onSearchChange={updateSearch}
        onFilterChange={updateFilter}
        onClearArea={clearArea}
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
