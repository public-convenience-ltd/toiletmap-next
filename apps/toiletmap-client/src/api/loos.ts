import { getApiUrl } from "./config";

export interface LooDetail {
  id: string;
  name: string | null;
  location: { lat: number; lng: number } | null;
  accessible: boolean | null;
  allGender: boolean | null;
  men: boolean | null;
  women: boolean | null;
  children: boolean | null;
  babyChange: boolean | null;
  radar: boolean | null;
  automatic: boolean | null;
  noPayment: boolean | null;
  paymentDetails: string | null;
  openingTimes: ([string, string] | [])[] | null;
  updatedAt: string | null;
  notes?: string | null;
  active?: boolean | null;
  removalReason?: string | null;
  /** Why it was removed: permanently_closed | does_not_exist | not_public | duplicate | other. */
  removalCategory?: string | null;
  /** The toilet this one duplicates, when removed as a duplicate. */
  duplicateOf?: string | null;
  urinalOnly?: boolean | null;
  attended?: boolean | null;
  createdAt?: string | null;
  verifiedAt?: string | null;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// In-memory detail cache (LRU) with ETag revalidation
// ---------------------------------------------------------------------------

/** Maximum number of loo details kept in memory. */
export const LOO_DETAIL_CACHE_SIZE = 200;

interface DetailEntry {
  loo: LooDetail;
  etag: string | null;
}

// A Map iterates in insertion order, so re-inserting on access makes the
// first key the least recently used one.
const detailCache = new Map<string, DetailEntry>();

const touch = (id: string, entry: DetailEntry) => {
  detailCache.delete(id);
  detailCache.set(id, entry);
  while (detailCache.size > LOO_DETAIL_CACHE_SIZE) {
    const oldest = detailCache.keys().next().value;
    if (oldest === undefined) break;
    detailCache.delete(oldest);
  }
};

/**
 * Seeds the detail cache (tests, or a caller that already holds a server
 * response in this page). Without an `etag` the next `getLooById` does a full
 * (unconditional) fetch.
 */
export function primeLooDetail(loo: LooDetail, etag: string | null = null): void {
  touch(loo.id, { loo, etag });
}

/** Drops one loo from the detail cache. */
export function evictLooDetail(id: string): void {
  detailCache.delete(id);
}

/** Returns the cached detail without any network request (or null). */
export function peekLooDetail(id: string): LooDetail | null {
  return detailCache.get(id)?.loo ?? null;
}

/** Test helper: empties the detail cache. */
export function clearLooDetailCache(): void {
  detailCache.clear();
}

export interface LooDetailResult {
  /** The loo, the cached copy when the request failed, or null (404, or failed with nothing cached). */
  loo: LooDetail | null;
  /**
   * True when the server answered for this request (200, 304, or 404, which is
   * definitive: the loo is gone). False when the request failed (network error,
   * 5xx, bad body), so `loo` may be out of date.
   */
  fresh: boolean;
}

/**
 * Fetches a loo's details through the in-memory cache and says whether the
 * server confirmed the result. A cached entry is revalidated with
 * `If-None-Match`; when the server answers 304 the cached object itself is
 * returned (so callers can compare identity to detect "no change").
 */
export async function getLooDetail(apiUrl: string, id: string): Promise<LooDetailResult> {
  const cached = detailCache.get(id);

  const headers: Record<string, string> = {};
  if (cached?.etag) headers["If-None-Match"] = cached.etag;

  try {
    const response = await fetch(getApiUrl(apiUrl, `/api/loos/${encodeURIComponent(id)}`), {
      headers,
    });
    if (response.status === 304 && cached) {
      touch(id, cached);
      return { loo: cached.loo, fresh: true };
    }
    if (response.status === 404) {
      evictLooDetail(id);
      return { loo: null, fresh: true };
    }
    if (!response.ok) {
      console.error(`Failed to fetch loo ${id}: ${response.status} ${response.statusText}`);
      return { loo: cached?.loo ?? null, fresh: false };
    }
    const loo = (await response.json()) as LooDetail;
    touch(id, { loo, etag: response.headers?.get?.("ETag") ?? null });
    return { loo, fresh: true };
  } catch (error) {
    console.error("Error getting loo details:", error);
    return { loo: cached?.loo ?? null, fresh: false };
  }
}

/**
 * {@link getLooDetail} without the freshness flag: falls back to the cached
 * copy when the request fails, and returns null only on a 404 or when nothing
 * is cached and the request failed. Use getLooDetail where a stale copy must
 * not be mistaken for the server's answer.
 */
export async function getLooById(apiUrl: string, id: string): Promise<LooDetail | null> {
  return (await getLooDetail(apiUrl, id)).loo;
}
