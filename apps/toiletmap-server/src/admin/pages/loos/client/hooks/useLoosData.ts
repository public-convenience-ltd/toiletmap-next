/**
 * Data fetching hook for Loos List with AbortController support
 */

import { useEffect, useRef, useState } from "hono/jsx";
import { buildSearchParams } from "../utils/builders";
import type { FilterMappings, ScriptState, SearchResponse } from "../utils/types";

type UseLoosDataParams = {
  state: ScriptState;
  searchEndpoint: string;
  filterMappings: FilterMappings;
};

type UseLoosDataReturn = {
  searchData: SearchResponse | null;
  loading: boolean;
  error: boolean;
  refetch: () => void;
};

async function fetchJson<T>(
  path: string,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(`${path}?${params.toString()}`, { signal });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `Request failed with ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export function useLoosData({
  state,
  searchEndpoint,
  filterMappings,
}: UseLoosDataParams): UseLoosDataReturn {
  const [searchData, setSearchData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refetchTrigger, setRefetchTrigger] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const refetch = () => {
    setRefetchTrigger((prev) => prev + 1);
  };

  useEffect(() => {
    const loadData = async () => {
      // Cancel any ongoing request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setLoading(true);
      setError(false);

      try {
        const searchParams = buildSearchParams(state, filterMappings);
        const search = await fetchJson<SearchResponse>(
          searchEndpoint,
          searchParams,
          controller.signal,
        );

        if (!controller.signal.aborted) {
          setSearchData(search);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          console.error("Failed to load loos data", err);
          setError(true);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setLoading(false);
      }
    };

    loadData();

    // Cleanup function
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [state, searchEndpoint, refetchTrigger]);

  return {
    searchData,
    loading,
    error,
    refetch,
  };
}
