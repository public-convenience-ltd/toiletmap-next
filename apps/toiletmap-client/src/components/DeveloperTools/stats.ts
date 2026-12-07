/**
 * What the developer tools read and how they show it. Pure helpers and small readers, kept out
 * of the panel so they can be tested on their own.
 */
import { entries } from "idb-keyval";
import type L from "leaflet";
import { MAP_CACHE_KEY } from "../../api/constants";
import type { MapCacheRecord } from "../../api/mapCache";
import { clusterRadiusForZoom } from "../LooMap/clustering";
import { wrapLng } from "../LooMap/mapView";

/** The keyboard shortcut that opens and closes the developer tools, as shown to people. */
export const DEVELOPER_TOOLS_SHORTCUT = "Shift+D";

/** Whether keys typed here are text (so Shift+D is a capital D, not the shortcut). */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !["button", "checkbox", "radio", "range", "reset", "submit", "color", "file"].includes(
    target.type,
  );
}

/** Shift+D, with no other modifier, outside any text field. */
export function isDeveloperToolsShortcut(event: KeyboardEvent): boolean {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
    return false;
  }
  // The key that types D, wherever it is (Dvorak, AZERTY). The physical D key only counts on
  // a layout where it types no Latin letter (Cyrillic, Greek), or Shift+E would open it on Dvorak.
  const isLatinLetter = /^[a-z]$/i.test(event.key);
  if (isLatinLetter ? event.key.toLowerCase() !== "d" : event.code !== "KeyD") return false;
  return !isTextEntry(event.target);
}

/** "512 B", "18 KB", "1.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "just now", "45 s ago", "3 min ago", "2 h ago". */
export function formatAge(thenMs: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

/** A time as "14:03:27 (3 min ago)", or "Never". */
export function formatSyncTime(
  value: number | string | Date | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (value === null || value === undefined) return "Never";
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(ms)) return "Never";
  const clock = new Date(ms).toLocaleTimeString("en-GB", { hour12: false });
  return `${clock} (${formatAge(ms, nowMs)})`;
}

export interface CacheStats {
  /** Every key in the page's IndexedDB store (idb-keyval). */
  entries: number;
  /** Their total size as JSON, a rough guide to what is stored. */
  bytes: number;
  /** The map dataset record (src/api/mapCache.ts), if there is one. */
  dataset: {
    rows: number;
    cursor: string | null;
    rev: number | null;
    schemaVersion: number | null;
    syncedAt: number | null;
    /** Rows patched by a local save that a delta must not undo yet. */
    patched: number;
  } | null;
}

const asRecord = (value: unknown): Partial<MapCacheRecord> | null =>
  value && typeof value === "object" ? (value as Partial<MapCacheRecord>) : null;

/** Reads what the IndexedDB store holds, without changing it. */
export async function readCacheStats(): Promise<CacheStats> {
  const all = await entries();
  let bytes = 0;
  let dataset: CacheStats["dataset"] = null;
  for (const [key, value] of all) {
    bytes += new Blob([JSON.stringify(value) ?? ""]).size;
    if (key !== MAP_CACHE_KEY) continue;
    const record = asRecord(value);
    if (!record) continue;
    dataset = {
      rows: Array.isArray(record.data) ? record.data.length : 0,
      cursor: typeof record.cursor === "string" ? record.cursor : null,
      rev: typeof record.rev === "number" ? record.rev : null,
      schemaVersion: typeof record.schemaVersion === "number" ? record.schemaVersion : null,
      syncedAt: typeof record.syncedAt === "number" ? record.syncedAt : null,
      patched: record.patched ? Object.keys(record.patched).length : 0,
    };
  }
  return { entries: all.length, bytes, dataset };
}

export interface MapStats {
  zoom: number;
  lat: number;
  lng: number;
  north: number;
  south: number;
  east: number;
  west: number;
  /** Cluster radius at this zoom, in screen pixels (clustering.ts). */
  clusterRadius: number;
  /** Single toilet pins drawn in the visible map. */
  pins: number;
  /** Numbered clusters drawn in the visible map. */
  clusters: number;
}

const COORD_DP = 6;
/** A coordinate to 6 decimal places (about 10 cm), without trailing zeros. */
export const formatCoord = (value: number) => String(Number(value.toFixed(COORD_DP)));

/** How many of these marker elements are inside the map's visible box. */
function countInView(container: HTMLElement, selector: string): number {
  const box = container.getBoundingClientRect();
  let count = 0;
  for (const el of container.querySelectorAll(selector)) {
    const rect = el.getBoundingClientRect();
    const centreX = rect.left + rect.width / 2;
    const centreY = rect.top + rect.height / 2;
    if (
      centreX >= box.left &&
      centreX <= box.right &&
      centreY >= box.top &&
      centreY <= box.bottom
    ) {
      count += 1;
    }
  }
  return count;
}

/** The map's view and what is drawn on it right now. */
export function readMapStats(map: L.Map): MapStats {
  const zoom = map.getZoom();
  const centre = map.getCenter();
  const bounds = map.getBounds();
  const container = map.getContainer();
  return {
    zoom,
    lat: centre.lat,
    lng: wrapLng(centre.lng),
    north: bounds.getNorth(),
    south: bounds.getSouth(),
    east: bounds.getEast(),
    west: bounds.getWest(),
    clusterRadius: clusterRadiusForZoom(zoom),
    pins: countInView(container, ".leaflet-marker-pane .loo-marker"),
    clusters: countInView(container, ".leaflet-marker-pane .marker-cluster"),
  };
}
