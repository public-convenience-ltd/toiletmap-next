/**
 * Pure helpers behind LooMap's selection, history and freshness behaviour.
 * Kept free of Preact/Leaflet so they can be unit tested directly.
 */
import type { LooDetail, LooDetailResult } from "../../api/loos";
import type { CompressedLoo } from "../../api/mapCache";
import type { MapDataChange, MapDataStatus } from "./useMapData";

// ── URL ↔ selection ─────────────────────────────────────────────────────────

/** The map URL for a selection: `/loos/<id>` or `/` when nothing is selected. */
export function looPath(id: string | null): string {
  return id ? `/loos/${encodeURIComponent(id)}` : "/";
}

/** Reserved `/loos/<segment>` paths that are separate pages, not toilet ids. */
const RESERVED_SEGMENTS = new Set(["add"]);

/** The toilet id a map pathname selects, or null for `/` (or anything else). */
export function idFromPath(pathname: string): string | null {
  const match = /^\/loos\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return id && !RESERVED_SEGMENTS.has(id) ? id : null;
}

export type HistoryOp = { kind: "push" | "replace"; url: string } | null;

/**
 * How the address bar should follow a selection change.
 * - Already showing the right path (initial load, or a change caused by Back/Forward): nothing.
 * - Nothing selected → a toilet: push, so Back closes the panel. Except when the address
 *   bar already names a toilet whose panel isn't open (a marker tapped while the initial
 *   `/loos/<id>` was still loading): replace, so Back/close don't reopen that toilet.
 * - Toilet → another toilet, or closing the panel: replace, so taps don't pile up history.
 */
export function historyOpFor(
  prevId: string | null,
  nextId: string | null,
  currentPath: string,
): HistoryOp {
  const url = looPath(nextId);
  if (currentPath === url) return null;
  if (prevId === null && nextId !== null && idFromPath(currentPath) === null) {
    return { kind: "push", url };
  }
  return { kind: "replace", url };
}

export type InitialLoadOutcome =
  /** Select the toilet the page was opened for. */
  | { kind: "select"; toilet: LooDetail }
  /** The server says there is no such toilet: point the address bar at the plain map instead. */
  | { kind: "reset"; url: string }
  /** The request failed (offline, a 5xx): keep the address, so a retry or reload can open it. */
  | { kind: "failed" }
  /** The user picked something (or navigated) meanwhile: leave the selection and URL alone. */
  | { kind: "ignore" };

/**
 * What to do with the result of the initial `/loos/<id>` fetch (getLooDetail's). It only
 * applies when the user hasn't selected anything since the page loaded and the address bar
 * still names that toilet; otherwise a slow response would override a marker tapped
 * meanwhile. Only the server's own answer (a 404) means the toilet isn't there.
 */
export function initialLoadOutcome(
  initialId: string,
  result: LooDetailResult,
  selectionMade: boolean,
  currentPath: string,
): InitialLoadOutcome {
  if (selectionMade || idFromPath(currentPath) !== initialId) return { kind: "ignore" };
  if (result.loo) return { kind: "select", toilet: result.loo };
  if (result.fresh) return { kind: "reset", url: looPath(null) };
  return { kind: "failed" };
}

// ── `?saved=1` toast ────────────────────────────────────────────────────────

/**
 * Reads and strips the flag LooForm appends after a successful save: `saved=1` for an edit,
 * `saved=added` for a new toilet (`added`). Returns the URL to `replaceState` to (path +
 * remaining query + hash), or null if unchanged.
 */
export function consumeSavedParam(href: string): {
  saved: boolean;
  added: boolean;
  cleanUrl: string | null;
} {
  const url = new URL(href, "http://localhost");
  if (!url.searchParams.has("saved")) return { saved: false, added: false, cleanUrl: null };
  const value = url.searchParams.get("saved");
  const added = value === "added";
  const saved = value === "1" || added;
  url.searchParams.delete("saved");
  const search = url.searchParams.toString();
  return { saved, added, cleanUrl: `${url.pathname}${search ? `?${search}` : ""}${url.hash}` };
}

// ── Refreshing the open panel when map data changes ─────────────────────────

const rowFor = (data: readonly CompressedLoo[], id: string) => data.find((row) => row[0] === id);

/**
 * Whether the open panel's toilet may be out of date after the map data changed from
 * `prevData` to `nextData`, or a server delta reported `change` (useMapData's `lastChange`;
 * null when unknown, e.g. a full snapshot replace).
 * - With a change set: refetch when the selected id was upserted or deleted, even if the
 *   rows are identical (a name/notes edit doesn't alter the compressed row).
 * - Without one: revalidate on any data change (an ETag revalidation is a cheap 304),
 *   because diffing rows would miss a name/notes edit.
 */
export function selectionNeedsRefresh(
  selectedId: string | null,
  prevData: readonly CompressedLoo[],
  nextData: readonly CompressedLoo[],
  change?: MapDataChange | null,
): boolean {
  if (!selectedId) return false;
  if (change) {
    return change.deleted.includes(selectedId) || change.upserted.includes(selectedId);
  }
  if (prevData === nextData) return false;
  // A first load (empty → data) is not a change to the already-fetched selection.
  return prevData.length > 0;
}

/** Whether the latest map data says the toilet is gone (deleted, or no longer on the map). */
export function isGoneFromMap(
  id: string,
  nextData: readonly CompressedLoo[],
  change?: MapDataChange | null,
): boolean {
  if (change?.deleted.includes(id)) return true;
  return nextData.length > 0 && !rowFor(nextData, id);
}

export type RefetchOutcome =
  | { kind: "update"; toilet: LooDetail }
  | { kind: "removed" }
  /** Couldn't tell (e.g. a network error): leave the panel as it is. */
  | { kind: "keep" };

/**
 * Interpret a refetch of the selected toilet (getLooDetail's result).
 * - Fresh (the server answered): an active record updates the panel; an inactive one or a
 *   404 (`loo: null`) shows the removed state.
 * - Not fresh (the request failed; `loo` may be a stale cached copy): the result says
 *   nothing, so trust the map data — removed if the toilet left it, otherwise keep.
 */
export function interpretRefetch(result: LooDetailResult, goneFromMap: boolean): RefetchOutcome {
  const { loo, fresh } = result;
  if (!fresh) return goneFromMap ? { kind: "removed" } : { kind: "keep" };
  if (!loo || loo.active === false) return { kind: "removed" };
  return { kind: "update", toilet: loo };
}

// ── Stale / offline notice ──────────────────────────────────────────────────

const formatClock = (when: number): string | null => {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" }).format(date);
};

/**
 * The small map notice for useMapData's status, or null when the data is fresh/loading.
 * `lastSyncedAt` is when the shown data was last confirmed with the server. `hasData`: false
 * when there is nothing on the map (a first visit whose load failed), so no saved data to
 * speak of.
 */
export function freshnessNotice(
  status: MapDataStatus,
  lastSyncedAt: number | null,
  hasData = true,
): string | null {
  if (!hasData && status !== "ok") {
    return status === "offline"
      ? "You're offline — toilets couldn't be loaded"
      : "Couldn't load toilets";
  }
  if (status === "offline") return "Offline — showing saved data";
  if (status === "stale") {
    const time = lastSyncedAt !== null ? formatClock(lastSyncedAt) : null;
    return time
      ? `Couldn't refresh — showing data from ${time}`
      : "Couldn't refresh — showing saved data";
  }
  return null;
}
