/**
 * Data fetching hook for Loos List with AbortController support
 */

import { useEffect, useRef, useState } from "hono/jsx";
import { buildSearchParams } from "../utils/builders";
import type { ScriptState, SearchResponse } from "../utils/types";

type UseLoosDataParams = {
  state: ScriptState;
  searchEndpoint: string;
};

type UseLoosDataReturn = {
  searchData: SearchResponse | null;
  loading: boolean;
  error: boolean;
  refetch: () => void;
};

/**
 * One page from `GET /api/loos/search`, whose route builds its body `satisfies
 * LooSearchResponse`. The body arrives over the network, so the table and the pager still
 * read it tolerantly.
 */
async function fetchSearch(
  path: string,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<SearchResponse> {
  const response = await fetch(`${path}?${params.toString()}`, { signal });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `Request failed with ${response.status}`);
  }
  return response.json();
}

export function useLoosData({ state, searchEndpoint }: UseLoosDataParams): UseLoosDataReturn {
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
        const searchParams = buildSearchParams(state);
        const search = await fetchSearch(searchEndpoint, searchParams, controller.signal);

        if (!controller.signal.aborted) {
          setSearchData(search);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          console.error("Failed to load loos data", err);
          setError(true);
        }
      } finally {
        // A request a newer one replaced leaves the spinner to that one.
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          setLoading(false);
        }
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
