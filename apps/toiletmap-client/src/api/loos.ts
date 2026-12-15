import type { LooResponse } from "@toiletmap/api-contract";
import { forgetSavedLooDetail, readSavedLooDetail, saveLooDetail } from "./savedLooDetails";

/**
 * A toilet as `GET /api/loos/:id` returns it. Browser code takes the type only: the
 * schema lives with Zod, which never ships to the browser.
 */
export type LooDetail = LooResponse;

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
 * response in this page), and saves it on the device. Without an `etag` the
 * next `getLooById` does a full (unconditional) fetch.
 */
export function primeLooDetail(loo: LooDetail, etag: string | null = null): void {
  touch(loo.id, { loo, etag });
  saveLooDetail(loo, etag);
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

/**
 * How long a details request may take before it counts as failed, as an offline one does: a
 * stalled connection then takes the same fallbacks instead of leaving the tap waiting.
 */
export const LOO_DETAIL_TIMEOUT_MS = 10_000;

export interface LooDetailResult {
  /**
   * The loo; when the request failed, the copy in memory or else the one saved on this
   * device; null on a 404, or when the request failed with no copy at all.
   */
  loo: LooDetail | null;
  /**
   * True when the server answered for this request (200, 304, or 404, which is
   * definitive: the loo is gone). False when the request failed (network error,
   * 5xx, bad body, timeout), so `loo` may be out of date.
   */
  fresh: boolean;
  /**
   * Set when `loo` is the copy saved on this device on an earlier visit (not fresh): when the
   * server last sent or confirmed it, in epoch ms.
   */
  savedAt?: number;
}

/** The response and its body (200 only), or a rejection after LOO_DETAIL_TIMEOUT_MS. */
async function fetchDetail(
  id: string,
  headers: Record<string, string>,
): Promise<{ response: Response; body: unknown }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced rather than trusting the abort alone: a body read may not stop at the signal.
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out after ${LOO_DETAIL_TIMEOUT_MS} ms`));
    }, LOO_DETAIL_TIMEOUT_MS);
  });
  const request = (async () => {
    const response = await fetch(`/api/loos/${encodeURIComponent(id)}`, {
      headers,
      signal: controller.signal,
    });
    return { response, body: response.status === 200 ? await response.json() : null };
  })();
  try {
    return await Promise.race([request, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a failed request returns: the copy in memory, else the one saved on the device. */
async function fallback(id: string, cached: DetailEntry | undefined): Promise<LooDetailResult> {
  if (cached) return { loo: cached.loo, fresh: false };
  const saved = await readSavedLooDetail(id);
  if (!saved) return { loo: null, fresh: false };
  return { loo: saved.loo, fresh: false, savedAt: saved.savedAt };
}

/**
 * Fetches a loo's details through the in-memory cache and says whether the
 * server confirmed the result. A cached entry is revalidated with
 * `If-None-Match`; when the server answers 304 the cached object itself is
 * returned (so callers can compare identity to detect "no change"). What the
 * server sends or confirms is also saved on the device (savedLooDetails.ts),
 * for a failed request with nothing in memory to fall back to. Saving is not
 * awaited and never rejects, so it can't delay or fail the caller.
 */
export async function getLooDetail(id: string): Promise<LooDetailResult> {
  const cached = detailCache.get(id);

  const headers: Record<string, string> = {};
  if (cached?.etag) headers["If-None-Match"] = cached.etag;

  try {
    const { response, body } = await fetchDetail(id, headers);
    if (response.status === 304 && cached) {
      touch(id, cached);
      // Confirmed just now: the saved copy's date moves on with it.
      saveLooDetail(cached.loo, cached.etag);
      return { loo: cached.loo, fresh: true };
    }
    if (response.status === 404) {
      evictLooDetail(id);
      forgetSavedLooDetail(id);
      return { loo: null, fresh: true };
    }
    if (response.status !== 200) {
      console.error(`Failed to fetch loo ${id}: ${response.status} ${response.statusText}`);
      return await fallback(id, cached);
    }
    const loo = body as LooDetail;
    const etag = response.headers?.get?.("ETag") ?? null;
    touch(id, { loo, etag });
    saveLooDetail(loo, etag);
    return { loo, fresh: true };
  } catch (error) {
    console.error("Error getting loo details:", error);
    return await fallback(id, cached);
  }
}

/**
 * {@link getLooDetail} without the freshness flag: falls back to the cached
 * copy when the request fails, and returns null only on a 404 or when nothing
 * is cached and the request failed. Use getLooDetail where a stale copy must
 * not be mistaken for the server's answer.
 */
export async function getLooById(id: string): Promise<LooDetail | null> {
  return (await getLooDetail(id)).loo;
}
