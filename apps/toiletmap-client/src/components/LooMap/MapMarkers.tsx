import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import L from "leaflet";
import "leaflet.markercluster";
import { useEffect, useRef } from "preact/hooks";
import { toast } from "toiletmap-design-system";
import { getLooDetail, peekLooDetail } from "../../api/loos";
import type { ActiveFilters } from "../../types/filters";
import { clusterRadiusForZoom } from "./clustering";
import { filterLoos } from "./filterLoos";
import { labelledDivIcon, makeIcon } from "./looIcon";
import { LOAD_FAILED_TOAST_ID, NOT_FOUND_MESSAGE } from "./messages";
import {
  basicToilet,
  type SelectedToilet,
  type UnconfirmedDetails,
  unconfirmedFrom,
} from "./selection";
import type { CompressedLoo } from "./useMapData";

export interface ToiletSelectOptions {
  /** The map moved while the details loaded: open the panel without moving the map back. */
  keepView?: boolean;
  /** The server didn't confirm these details on this tap (see UnconfirmedDetails). */
  unconfirmed?: UnconfirmedDetails;
}

interface MapMarkersProps {
  map: L.Map | null;
  data: CompressedLoo[];
  activeFilters: ActiveFilters;
  selectedToiletId: string | null;
  /**
   * A toilet was tapped: its details (perhaps a copy the server didn't confirm), or, when they
   * couldn't be loaded and none are saved, its basic toilet from the map data.
   */
  onToiletSelect: (toilet: SelectedToilet, options?: ToiletSelectOptions) => void;
  /**
   * Filled with a function that moves keyboard focus to a toilet's marker (or the cluster
   * it is folded into), returning false when it isn't drawn or isn't wholly in view (it
   * never moves the map). LooMap uses it to put focus back on the marker when the details
   * panel closes.
   */
  focusMarkerRef?: { current: ((id: string) => boolean) | null };
}

export interface MarkerDiff {
  /** Rows whose id is not on the map yet. */
  added: CompressedLoo[];
  /** Ids on the map that are no longer in the data. */
  removed: string[];
  /** Rows whose id is on the map but whose geohash or filter mask changed. */
  updated: CompressedLoo[];
}

/**
 * Pure diff between the rows currently drawn (`prev`, keyed by id) and the
 * rows that should be drawn (`next`). Unchanged rows appear in no list. If an
 * id appears twice in `next` the last row wins.
 */
export function diffMarkers(
  prev: ReadonlyMap<string, CompressedLoo>,
  next: readonly CompressedLoo[],
): MarkerDiff {
  const nextById = new Map<string, CompressedLoo>();
  for (const row of next) nextById.set(row[0], row);

  const added: CompressedLoo[] = [];
  const updated: CompressedLoo[] = [];
  for (const [id, row] of nextById) {
    const old = prev.get(id);
    if (!old) added.push(row);
    else if (old[1] !== row[1] || old[2] !== row[2]) updated.push(row);
  }
  const removed: string[] = [];
  for (const id of prev.keys()) {
    if (!nextById.has(id)) removed.push(id);
  }
  return { added, removed, updated };
}

// Shared with LooMap's empty state (a module of its own, so tests can stub MapMarkers).
export { filterLoos } from "./filterLoos";

// Shared icon instances: ~14k markers don't need ~14k identical icon objects.
let icons: { normal: L.DivIcon; highlighted: L.DivIcon } | null = null;
const getIcon = (isHighlighted: boolean) => {
  icons ??= {
    normal: makeIcon("default", "Toilet"),
    highlighted: makeIcon("highlighted", "Selected toilet"),
  };
  return isHighlighted ? icons.highlighted : icons.normal;
};

/**
 * When an update would remove more than this share of the drawn markers (e.g.
 * a filter was switched on) it is cheaper to clear the cluster group and
 * re-add the survivors in one batch than to remove markers one by one.
 */
const FULL_REBUILD_RATIO = 0.5;

/** Draws the selected marker above every other marker and cluster icon. */
const SELECTED_Z_OFFSET = 10_000;

/** On a tapped marker while its details load (LooMap.css), so the tap shows it registered. */
const LOADING_CLASS = "loo-marker--loading";

/**
 * Whether the whole icon of `marker` (a toilet's, or a cluster's) is inside the map's view.
 * Leaflet pans the map to a focused marker that is not (its `autoPanOnFocus`), with the same
 * sum: the anchor point, inside the view shrunk by the icon's size around its anchor.
 */
const iconInView = (map: L.Map, marker: L.Marker) => {
  const { iconSize, iconAnchor } = marker.options.icon?.options ?? {};
  const size = L.point(iconSize ?? [0, 0]);
  const anchor = L.point(iconAnchor ?? [0, 0]);
  const at = map.latLngToContainerPoint(marker.getLatLng());
  const view = map.getSize();
  return (
    at.x >= anchor.x &&
    at.y >= anchor.y &&
    at.x <= view.x - (size.x - anchor.x) &&
    at.y <= view.y - (size.y - anchor.y)
  );
};

export default function MapMarkers({
  map,
  data,
  activeFilters,
  selectedToiletId,
  onToiletSelect,
  focusMarkerRef,
}: MapMarkersProps) {
  const markerClusterGroup = useRef<L.MarkerClusterGroup | null>(null);
  const markersById = useRef<Map<string, L.Marker>>(new Map());
  // The rows currently drawn, keyed by id (input to diffMarkers).
  const shownById = useRef<Map<string, CompressedLoo>>(new Map());
  /**
   * The selected toilet's marker, taken out of the cluster group and drawn straight on the
   * map while it is selected, so it is never folded into a cluster (a deep link at street
   * zoom in a busy area would otherwise show only a "12") and sits above the cluster icons.
   * It is never in the group while detached.
   */
  const detachedRef = useRef<{ id: string; marker: L.Marker } | null>(null);
  const lastClickedIdRef = useRef<string | null>(null);
  // Refs keep marker click handlers stable so markers never need recreating
  // just because the parent re-rendered with a new callback.
  const onToiletSelectRef = useRef(onToiletSelect);
  onToiletSelectRef.current = onToiletSelect;
  const selectedToiletIdRef = useRef(selectedToiletId);
  selectedToiletIdRef.current = selectedToiletId;

  useEffect(
    function createClusterGroup() {
      if (!map) return;

      // Clusters shrink as the map zooms in (see clustering.ts). At the closest zoom only pins
      // that would sit on top of each other share a cluster, and tapping it spreads them out
      // (spiderfyOnMaxZoom, on by default).
      const group = L.markerClusterGroup({
        showCoverageOnHover: false,
        maxClusterRadius: clusterRadiusForZoom,
        animate: false,
        animateAddingMarkers: false,
        iconCreateFunction: (cluster) => {
          const count = cluster.getChildCount();
          return labelledDivIcon(
            {
              html: `<div><span>${count}</span></div>`,
              className: "marker-cluster",
              iconSize: new L.Point(40, 40),
            },
            `${count} toilets`,
          );
        },
      });
      markerClusterGroup.current = group;
      markersById.current = new Map();
      shownById.current = new Map();

      map.addLayer(group);

      return () => {
        map.removeLayer(group);
        if (detachedRef.current) map.removeLayer(detachedRef.current.marker);
        detachedRef.current = null;
        if (markerClusterGroup.current === group) markerClusterGroup.current = null;
        markersById.current = new Map();
        shownById.current = new Map();
      };
    },
    [map],
  );

  useEffect(
    function syncMarkersWithData() {
      const group = markerClusterGroup.current;
      if (!group) return;

      // Stale-while-revalidate: show the cached detail at once, then replace it
      // if the server has a newer version (a 304 returns the same object).
      const handleClick = async (row: CompressedLoo, marker: L.Marker) => {
        const id = row[0];
        lastClickedIdRef.current = id;
        const cached = peekLooDetail(id);
        if (cached) onToiletSelectRef.current(cached);
        // Nothing to show yet: mark the marker until the details arrive, and note whether the
        // visitor moves the map meanwhile (then the panel opens without moving it back).
        let moved = false;
        const onMove = () => {
          moved = true;
        };
        if (!cached) {
          marker.getElement()?.classList.add(LOADING_CLASS);
          map?.on("movestart", onMove);
        }
        let result: Awaited<ReturnType<typeof getLooDetail>>;
        try {
          result = await getLooDetail(id);
        } finally {
          // The icon may have been redrawn meanwhile: whichever element it has now.
          marker.getElement()?.classList.remove(LOADING_CLASS);
          map?.off("movestart", onMove);
        }
        const { loo } = result;
        if (lastClickedIdRef.current !== id) return;
        if (!loo) {
          // With a copy on screen the panel already says enough (a 404 shows as removed when
          // the map data drops it).
          if (cached) return;
          if (result.fresh) {
            toast.show({ id: LOAD_FAILED_TOAST_ID, tone: "warning", message: NOT_FOUND_MESSAGE });
            return;
          }
          // No details and none saved (offline, a server error): open what the map data knows,
          // which the panel replaces with the details once they load.
          select(basicToilet(shownById.current.get(id) ?? row), moved ? { keepView: true } : {});
          return;
        }
        const unconfirmed = unconfirmedFrom(result);
        if (loo === cached) {
          // The copy on screen couldn't be checked: let the panel say so, if it is still open.
          if (unconfirmed && selectedToiletIdRef.current === id) select(loo, { unconfirmed });
          return;
        }
        // Don't reopen a panel the user closed while we were revalidating.
        if (cached && selectedToiletIdRef.current !== id) return;
        select(loo, {
          ...(moved ? { keepView: true } : {}),
          ...(unconfirmed ? { unconfirmed } : {}),
        });
      };

      /** Selects with the options given, if any (none: a plain selection). */
      const select = (toilet: SelectedToilet, options: ToiletSelectOptions) => {
        if (Object.keys(options).length > 0) onToiletSelectRef.current(toilet, options);
        else onToiletSelectRef.current(toilet);
      };

      const createMarker = (loo: CompressedLoo) => {
        const { latitude, longitude } = decodeGeohash(loo[1]);
        const id = loo[0];
        const marker = L.marker([latitude, longitude], {
          icon: getIcon(id === selectedToiletIdRef.current),
        });
        marker.on("click", () => {
          handleClick(loo, marker).catch((error) => console.error("Marker click failed:", error));
        });
        return marker;
      };

      const next = filterLoos(data, activeFilters);
      const shown = shownById.current;
      const markers = markersById.current;
      const shownBefore = shown.size;
      const diff = diffMarkers(shown, next);

      const toRemove: L.Marker[] = [];
      const toAdd: L.Marker[] = [];
      // The detached (selected) marker isn't in the group: take it off the map instead.
      const retire = (marker: L.Marker) => {
        if (detachedRef.current?.marker === marker) {
          map?.removeLayer(marker);
          detachedRef.current = null;
        } else {
          toRemove.push(marker);
        }
      };

      for (const id of diff.removed) {
        const marker = markers.get(id);
        if (marker) retire(marker);
        markers.delete(id);
        shown.delete(id);
      }
      for (const loo of diff.updated) {
        const id = loo[0];
        const previous = shown.get(id);
        shown.set(id, loo);
        // A filter-mask-only change doesn't alter how the marker looks.
        if (previous && previous[1] === loo[1] && markers.has(id)) continue;
        const old = markers.get(id);
        if (old) retire(old);
        const marker = createMarker(loo);
        markers.set(id, marker);
        toAdd.push(marker);
      }
      for (const loo of diff.added) {
        const marker = createMarker(loo);
        markers.set(loo[0], marker);
        shown.set(loo[0], loo);
        toAdd.push(marker);
      }

      // A new marker for the selected toilet is detached below, not clustered.
      const selectedId = selectedToiletIdRef.current;
      const clustered = (marker: L.Marker) => !selectedId || markers.get(selectedId) !== marker;

      if (toRemove.length > 0 && toRemove.length > shownBefore * FULL_REBUILD_RATIO) {
        group.clearLayers();
        group.addLayers(
          Array.from(markers.values()).filter(
            (m) => clustered(m) && m !== detachedRef.current?.marker,
          ),
        );
      } else {
        if (toRemove.length > 0) group.removeLayers(toRemove);
        const adding = toAdd.filter(clustered);
        if (adding.length > 0) group.addLayers(adding);
      }
      syncSelected();
    },
    [map, data, activeFilters],
  );

  /**
   * Makes the drawn markers match the selection: the selected toilet's marker detached and
   * highlighted, every other marker plain and back in the cluster group.
   */
  const syncSelected = () => {
    const group = markerClusterGroup.current;
    if (!map || !group) return;
    const selectedId = selectedToiletIdRef.current;
    const wanted = selectedId ? (markersById.current.get(selectedId) ?? null) : null;
    const current = detachedRef.current;
    if (current && current.marker !== wanted) {
      map.removeLayer(current.marker);
      current.marker.setIcon(getIcon(false));
      current.marker.setZIndexOffset(0);
      // Only re-cluster it if it's still one of the drawn markers.
      if (markersById.current.get(current.id) === current.marker) group.addLayer(current.marker);
      detachedRef.current = null;
    }
    if (wanted && selectedId && detachedRef.current?.marker !== wanted) {
      if (group.hasLayer(wanted)) group.removeLayer(wanted);
      wanted.setIcon(getIcon(true));
      wanted.setZIndexOffset(SELECTED_Z_OFFSET);
      map.addLayer(wanted);
      detachedRef.current = { id: selectedId, marker: wanted };
    }
  };

  useEffect(
    function syncSelectedMarker() {
      syncSelected();
    },
    [map, selectedToiletId],
  );

  useEffect(
    function provideMarkerFocus() {
      if (!focusMarkerRef) return;
      focusMarkerRef.current = (id: string) => {
        const marker = markersById.current.get(id);
        const group = markerClusterGroup.current;
        if (!marker) return false;
        const shown = (
          detachedRef.current?.marker === marker ? marker : group?.getVisibleParent(marker)
        ) as L.Marker | null | undefined;
        const element = shown?.getElement?.();
        // Only a marker already in view: Leaflet would move the map to show any other, and the
        // user may have gone to look somewhere else since they opened the toilet.
        if (!map || !shown || !element?.isConnected || !iconInView(map, shown)) return false;
        element.focus({ preventScroll: true });
        return document.activeElement === element;
      };
      return () => {
        focusMarkerRef.current = null;
      };
    },
    [focusMarkerRef, map],
  );

  return null;
}
