/**
 * Pure helpers behind LooMap's selection, history and freshness behaviour.
 * Kept free of Preact/Leaflet so they can be unit tested directly.
 */
import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import { TIME_ZONE } from "@toiletmap/opening-hours";
import type { LooDetail, LooDetailResult } from "../../api/loos";
import type { CompressedLoo } from "../../api/mapCache";
import { BASIC_FAILED_MESSAGE, BASIC_OFFLINE_MESSAGE } from "./messages";
import type { MapDataChange, MapDataStatus } from "./useMapData";

// ── What the panel shows ────────────────────────────────────────────────────

/**
 * A toilet known only from the map data, for a tap whose details couldn't be loaded with none
 * saved on the device: its position (as its marker's) and the features its filter mask says it
 * has. Never in the detail cache or the saved details.
 */
export interface BasicToilet {
  kind: "basic";
  id: string;
  location: { lat: number; lng: number };
  /** The map tuple's filter mask (FILTER_BITS): a set bit is a yes, an unset one says nothing. */
  filterMask: number;
}

/** What the details panel can show: the toilet's details, or its basic panel. */
export type SelectedToilet = LooDetail | BasicToilet;

export const isBasicToilet = (toilet: SelectedToilet): toilet is BasicToilet =>
  "kind" in toilet && toilet.kind === "basic";

/** The basic toilet for a map row. */
export function basicToilet([id, geohash, filterMask]: CompressedLoo): BasicToilet {
  const { latitude, longitude } = decodeGeohash(geohash);
  return { kind: "basic", id, location: { lat: latitude, lng: longitude }, filterMask };
}

/**
 * The open panel's details weren't confirmed by the server on this tap: the copy loaded
 * earlier in this visit (`savedAt` null), or the one saved on this device on an earlier visit.
 */
export interface UnconfirmedDetails {
  savedAt: number | null;
}

/** Whether getLooDetail's result is unconfirmed, and from when (null: the server answered). */
export const unconfirmedFrom = (result: LooDetailResult): UnconfirmedDetails | null =>
  result.fresh ? null : { savedAt: result.savedAt ?? null };

let dayFormatter: Intl.DateTimeFormat | null = null;

/** "3 December 2026", in Europe/London; null for an invalid time. */
const formatDay = (when: number): string | null => {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return null;
  dayFormatter ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  return dayFormatter.format(date);
};

/**
 * The open panel's own notice, which takes the place of the map's freshness notice (one
 * notice, not two saying nearly the same): a basic panel says why it has no details, and
 * unconfirmed details say where they came from. Null when there is nothing to add to the map's.
 */
export function detailsNotice(
  toilet: SelectedToilet,
  unconfirmed: UnconfirmedDetails | null,
  offline: boolean,
): string | null {
  if (isBasicToilet(toilet)) return offline ? BASIC_OFFLINE_MESSAGE : BASIC_FAILED_MESSAGE;
  if (!unconfirmed) return null;
  const day = unconfirmed.savedAt === null ? null : formatDay(unconfirmed.savedAt);
  const shown =
    unconfirmed.savedAt === null
      ? "details loaded earlier"
      : day
        ? `details saved on ${day}`
        : "saved details";
  return `${offline ? "Offline" : "Couldn't refresh"} — showing ${shown}`;
}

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
  | { kind: "select"; toilet: LooDetail; unconfirmed: UnconfirmedDetails | null }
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
  if (result.loo) {
    return { kind: "select", toilet: result.loo, unconfirmed: unconfirmedFrom(result) };
  }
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
