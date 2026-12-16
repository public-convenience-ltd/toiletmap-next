import { del, keys } from "idb-keyval";
import type L from "leaflet";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button, ConfirmDialog, IconButton, Sheet } from "toiletmap-design-system";
import { clearMapCache, subscribe } from "../../api/mapCache";
import type { DeveloperInfo } from "../../utils/developerControls";
import { mapViewHref } from "../LooMap/mapView";
import {
  type CacheStats,
  DEVELOPER_TOOLS_SHORTCUT,
  formatBytes,
  formatCoord,
  formatSyncTime,
  type MapStats,
  readCacheStats,
  readMapStats,
} from "./stats";
import styles from "./styles";

/** What the map has loaded, from useMapData (all optional but the count). */
export interface MapDataSummary {
  /** Toilets in memory (the whole dataset, before filters). */
  count: number;
  loading?: boolean;
  status?: string;
  lastSyncedAt?: number | string | Date | null;
  /** Bumped whenever the data changes. */
  version?: number;
  /** Asks the server for changes now. */
  refresh?: () => void;
}

interface DeveloperToolsPanelProps {
  id: string;
  open: boolean;
  /** A modal dialog over the map (phones), or beside it with the map still usable (wider). */
  modal: boolean;
  onClose: () => void;
  map: L.Map | null;
  mapData: MapDataSummary;
  developer: DeveloperInfo;
  canWriteDirectly: boolean;
  queueMode?: boolean;
}

/** Above the details panel (--z-sheet) and toasts (--z-toast), below dialogs (--z-dialog). */
const PANEL_Z_INDEX = 2300;
const HEADING_ID = "developer-tools-title";

/** Set by astro.config.ts at build time; undefined under Vitest. */
const BUILD_COMMIT = import.meta.env.PUBLIC_BUILD_COMMIT ?? "";

const yesNo = (value: boolean) => (value ? "Yes" : "No");

function Rows({ rows }: { rows: [string, ComponentChildren][] }) {
  return (
    <dl class={styles.rows}>
      {rows.map(([term, value]) => (
        <div key={term} class={styles.row}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, children }: { title: string; children: ComponentChildren }) {
  const id = `developer-tools-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section class={styles.section} aria-labelledby={id}>
      <h3 id={id} class={styles.sectionTitle}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Copies text, answering what to tell the person. */
async function copyText(text: string, what: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return `Copied ${what}.`;
  } catch {
    return `Couldn't copy. ${what[0].toUpperCase()}${what.slice(1)}: ${text}`;
  }
}

/** Clears every key in the page's IndexedDB store (the map dataset and anything older). */
async function clearAllCache(): Promise<void> {
  // Through mapCache first, so other open tabs hear the dataset went (and fetch a fresh one).
  await clearMapCache();
  const rest = await keys();
  await Promise.all(rest.map((key) => del(key)));
}

/**
 * The developer tools: a sheet from the right with four sections: Environment, Data and cache,
 * Map (updating as the map moves) and Links. On a phone it is a modal dialog that fills the
 * width; from 768px it sits beside the map, which stays usable, so the Map section follows it.
 */
export default function DeveloperToolsPanel({
  id,
  open,
  modal,
  onClose,
  map,
  mapData,
  developer,
  canWriteDirectly,
  queueMode = false,
}: DeveloperToolsPanelProps) {
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [cacheError, setCacheError] = useState(false);
  const [mapStats, setMapStats] = useState<MapStats | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  /** What the last action did, read out in its section ("Copied coordinates."). */
  const [dataMessage, setDataMessage] = useState("");
  const [mapMessage, setMapMessage] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const bodyRef = useRef<HTMLDivElement>(null);

  // Each open starts at the top, not where the last one was scrolled to.
  useLayoutEffect(
    function scrollToTopOnOpen() {
      if (open && bodyRef.current) bodyRef.current.scrollTop = 0;
    },
    [open],
  );

  const loadCache = () => {
    readCacheStats().then(
      (stats) => {
        setCache(stats);
        setCacheError(false);
      },
      () => setCacheError(true),
    );
    setNow(Date.now());
  };

  // While open: read the cache now, whenever the data changes, and whenever any tab writes it.
  useEffect(
    function readCacheWhileOpen() {
      if (!open) return;
      loadCache();
      return subscribe(() => loadCache());
    },
    [open, mapData.version, mapData.lastSyncedAt],
  );

  // While open: follow the map as it moves (once a frame at most).
  useEffect(
    function followMapWhileOpen() {
      if (!open || !map) return;
      let frame = 0;
      const update = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => setMapStats(readMapStats(map)));
      };
      setMapStats(readMapStats(map));
      map.on("move zoomend moveend", update);
      return () => {
        cancelAnimationFrame(frame);
        map.off("move zoomend moveend", update);
      };
    },
    [open, map, mapData.version],
  );

  // Keep "3 min ago" honest while open.
  useEffect(
    function refreshRelativeTimes() {
      if (!open) return;
      const timer = setInterval(() => setNow(Date.now()), 15_000);
      return () => clearInterval(timer);
    },
    [open],
  );

  useEffect(
    function clearMessagesOnClose() {
      if (open) return;
      setDataMessage("");
      setMapMessage("");
    },
    [open],
  );

  const env = developer.environment || "Not set";
  const serverUrl = developer.serverUrl.replace(/\/+$/, "");
  const dataset = cache?.dataset ?? null;

  const copyLink = async () => {
    if (!mapStats) return;
    const href = new URL(
      mapViewHref({ lat: mapStats.lat, lng: mapStats.lng, zoom: mapStats.zoom }),
      window.location.origin,
    ).href;
    setMapMessage(await copyText(href, "link to this view"));
  };

  const copyCoordinates = async () => {
    if (!mapStats) return;
    const text = `${formatCoord(mapStats.lat)}, ${formatCoord(mapStats.lng)}`;
    setMapMessage(await copyText(text, "coordinates"));
  };

  return (
    <Sheet
      id={id}
      class={styles.panel}
      side="right"
      visible={open}
      modal={modal}
      onClose={onClose}
      zIndex={PANEL_Z_INDEX}
      aria-labelledby={HEADING_ID}
    >
      <div class={styles.header}>
        <h2 id={HEADING_ID} class={styles.title}>
          Developer tools
        </h2>
        <IconButton icon="xmark" aria-label="Close developer tools" onClick={onClose} />
      </div>

      <div class={styles.body} ref={bodyRef}>
        <Section title="Environment">
          <Rows
            rows={[
              ["Deployment", env],
              [
                "Build",
                `${import.meta.env.DEV ? "Dev server" : "Built"}${BUILD_COMMIT ? `, commit ${BUILD_COMMIT}` : ""}`,
              ],
              ["API", "/api on this site (proxy)"],
              ["Server", serverUrl || "Unknown"],
              ["Signed in", yesNo(developer.signedIn)],
              [
                "Edits go live",
                canWriteDirectly
                  ? "Yes"
                  : queueMode
                    ? "No, queue mode: queued for review"
                    : "No, queued for review",
              ],
            ]}
          />
          <p class={styles.note}>
            "Edits go live" is the server's answer when the page loaded. The API decides each edit.
          </p>
        </Section>

        <Section title="Data and cache">
          <Rows
            rows={[
              ["Toilets loaded", mapData.loading ? "Loading…" : mapData.count.toLocaleString()],
              ["Sync status", mapData.status ?? "Unknown"],
              ["Last sync", formatSyncTime(mapData.lastSyncedAt, now)],
              [
                "Updates cursor",
                dataset ? (dataset.cursor ?? "None (next load fetches the full dataset)") : "—",
              ],
              [
                "Cache revision",
                dataset ? `${dataset.rev ?? "?"} (schema v${dataset.schemaVersion ?? "?"})` : "—",
              ],
              ["Rows in cache", dataset ? dataset.rows.toLocaleString() : "No dataset cached"],
              ["Local edits held", dataset ? String(dataset.patched) : "—"],
              [
                "IndexedDB",
                cacheError
                  ? "Couldn't read it"
                  : cache
                    ? `${cache.entries} ${cache.entries === 1 ? "entry" : "entries"}, about ${formatBytes(cache.bytes)}`
                    : "Reading…",
              ],
            ]}
          />
          <div class={styles.actions}>
            <Button type="button" variant="secondary" onClick={loadCache}>
              Refresh
            </Button>
            {mapData.refresh && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  mapData.refresh?.();
                  setDataMessage("Asked the server for changes.");
                }}
              >
                Re-sync now
              </Button>
            )}
            <Button type="button" variant="destructive" onClick={() => setConfirmClear(true)}>
              Clear cache and reload
            </Button>
          </div>
          <p class={styles.message} role="status">
            {dataMessage}
          </p>
        </Section>

        <Section title="Map">
          {mapStats ? (
            <Rows
              rows={[
                ["Zoom", String(mapStats.zoom)],
                ["Centre", `${formatCoord(mapStats.lat)}, ${formatCoord(mapStats.lng)}`],
                [
                  "Bounds",
                  `N ${mapStats.north.toFixed(4)}, S ${mapStats.south.toFixed(4)}, E ${mapStats.east.toFixed(4)}, W ${mapStats.west.toFixed(4)}`,
                ],
                ["Cluster radius", `${mapStats.clusterRadius} px`],
                ["In view", `${mapStats.pins} pins, ${mapStats.clusters} clusters`],
              ]}
            />
          ) : (
            <p class={styles.note}>The map hasn't started yet.</p>
          )}
          <div class={styles.actions}>
            <Button type="button" variant="secondary" disabled={!mapStats} onClick={copyLink}>
              Copy link to this view
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!mapStats}
              onClick={copyCoordinates}
            >
              Copy coordinates
            </Button>
          </div>
          <p class={styles.message} role="status">
            {mapMessage}
          </p>
        </Section>

        <Section title="Links">
          <ul class={styles.links}>
            <li>
              <a href="/dev/components" target="_blank" rel="noopener">
                Design system components
              </a>
            </li>
            {serverUrl && (
              <>
                <li>
                  <a href={`${serverUrl}/api/docs`} target="_blank" rel="noopener noreferrer">
                    API docs (Swagger)
                  </a>
                </li>
                <li>
                  <a href={`${serverUrl}/admin`} target="_blank" rel="noopener noreferrer">
                    Admin
                  </a>
                </li>
              </>
            )}
          </ul>
          <p class={styles.note}>Links open in a new tab.</p>
        </Section>

        <p class={styles.note}>
          Press <kbd>{DEVELOPER_TOOLS_SHORTCUT}</kbd> to open or close this panel, or{" "}
          <kbd>Escape</kbd> to close it.
        </p>
      </div>

      <ConfirmDialog
        open={confirmClear}
        tone="destructive"
        title="Clear the cache and reload?"
        confirmLabel="Clear cache and reload"
        busyLabel="Clearing…"
        onCancel={() => setConfirmClear(false)}
        onConfirm={async () => {
          try {
            await clearAllCache();
          } catch {
            setConfirmClear(false);
            setDataMessage("Couldn't clear the cache.");
            return;
          }
          window.location.reload();
        }}
      >
        <p>This deletes the stored map data in this browser. The page then reloads it all.</p>
      </ConfirmDialog>
    </Sheet>
  );
}
