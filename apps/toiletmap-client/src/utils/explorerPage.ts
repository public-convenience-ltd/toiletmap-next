/**
 * Server-side loading for the explorer page (/explorer): the statistics and the first page
 * of the list, straight upstream (service binding or PUBLIC_API_URL, see fetchApi) with the
 * visitor's IP, so the API's rate limits count the visitor, not the worker. Each has a
 * timeout. If the list fails, the island loads it again in the browser. If the statistics
 * fail, the overview says the figures aren't available and the area table is left out.
 *
 * Nothing in this module may be imported by browser islands.
 */
import {
  type ExplorerFetch,
  type ExplorerQuery,
  type ExplorerResults,
  type ExplorerStatistics,
  parseSearchResponse,
  parseStatistics,
  readExplorerResponse,
  STATISTICS_API_PATH,
  searchApiPath,
} from "../api/explorer";
import { type ApiEnv, fetchApi } from "../server/proxy";

/** How long the page waits for each call before rendering without it. */
export const EXPLORER_LOAD_TIMEOUT_MS = 3000;

interface LoadOptions {
  env: ApiEnv;
  /** The page's URL (picks the matching preview server, see getUpstreamApiUrl). */
  url: URL;
  clientIp?: string | null;
  timeoutMs?: number;
}

async function load<T>(
  { env, url, clientIp, timeoutMs = EXPLORER_LOAD_TIMEOUT_MS }: LoadOptions,
  path: string,
  parse: (body: unknown) => T | null,
  what: string,
): Promise<ExplorerFetch<T>> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchApi(env, url, path, {
      headers: {
        accept: "application/json",
        ...(clientIp ? { "cf-connecting-ip": clientIp, "x-forwarded-for": clientIp } : {}),
      },
      signal,
    });
    const result = await readExplorerResponse(response, parse);
    if (result.kind === "error")
      console.error(`Explorer: loading ${what} failed (HTTP ${response.status})`);
    return result;
  } catch (error) {
    // Never log the query: it is what the visitor typed.
    console.error(
      `Explorer: loading ${what} failed:`,
      signal.aborted
        ? `timed out after ${timeoutMs} ms`
        : error instanceof Error
          ? error.name
          : "error",
    );
    return { kind: "error" };
  }
}

export const loadExplorerStatistics = (
  options: LoadOptions,
): Promise<ExplorerFetch<ExplorerStatistics>> =>
  load(options, STATISTICS_API_PATH, parseStatistics, "the statistics");

export const loadExplorerResults = (
  options: LoadOptions,
  query: ExplorerQuery,
): Promise<ExplorerFetch<ExplorerResults>> =>
  load(options, searchApiPath(query), parseSearchResponse, "the list");
