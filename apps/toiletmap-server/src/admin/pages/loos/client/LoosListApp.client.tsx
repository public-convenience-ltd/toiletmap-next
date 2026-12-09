/** @jsxImportSource hono/jsx/dom */

/**
 * Main Loos List client application component
 */

import { useEffect, useState } from "hono/jsx";
import { Notice, Stack } from "../../../components/ds";
import { LoosPagination } from "./components/LoosPagination.client";
import { LoosSearchControls } from "./components/LoosSearchControls.client";
import { LoosTable } from "./components/LoosTable.client";
import { useLoosData } from "./hooks/useLoosData";
import { useLoosState } from "./hooks/useLoosState";
import { readPageConfig } from "./utils/config";
import type { LoosPageConfig, ScriptState } from "./utils/types";

export function LoosListApp() {
  const [config, setConfig] = useState<LoosPageConfig | null>(null);
  const [failed, setFailed] = useState(false);

  // Bootstrap configuration from DOM
  useEffect(() => {
    if (typeof window === "undefined") return;
    const block = document.getElementById("loos-page-config");
    const read = readPageConfig(block ? (block.textContent ?? "") : null);
    if (read) setConfig(read);
    else setFailed(true);
  }, []);

  // The server's "Loading toilets…" is already hidden: say so when there is nothing to load.
  if (failed) {
    return (
      <Notice tone="error" title="We couldn’t load the toilet list" data-loos-config-error="">
        <p>Reload the page to try again.</p>
      </Notice>
    );
  }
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
