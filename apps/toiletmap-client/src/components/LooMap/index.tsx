import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import { lazy, Suspense } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Button, IconButton, Notice, ToastRegion, toast } from "toiletmap-design-system";
import {
  getLooDetail,
  type LooDetail,
  type LooDetailResult,
  peekLooDetail,
  primeLooDetail,
} from "../../api/loos";
import { type ActiveFilters, DEFAULT_FILTERS, type FilterKey } from "../../types/filters";
import MapControlsPanel from "../MapControlsPanel";
import ToiletDetailsPanel, { type PanelControl } from "../ToiletDetailsPanel";
import { usePanelMode } from "../ToiletDetailsPanel/layout";
import "./LooMap.css";
import type { DeveloperInfo } from "../../utils/developerControls";
import { MAP_MAX_ZOOM } from "./clustering";
import { filterLoos } from "./filterLoos";
import MapMarkers, { type ToiletSelectOptions } from "./MapMarkers";
import {
  addToiletHref,
  DEFAULT_MAP_VIEW,
  initialMapView,
  type MapView,
  withoutMapViewParams,
  wrapLng,
  writeMapView,
} from "./mapView";
import {
  ADDED_MESSAGE,
  EMPTY_FILTERED_MESSAGE,
  EMPTY_MESSAGE,
  LOAD_FAILED_MESSAGE,
  LOAD_FAILED_TOAST_ID,
  LOADING_MESSAGE,
  NOT_FOUND_MESSAGE,
  SAVED_MESSAGE,
} from "./messages";
import {
  basicToilet,
  consumeSavedParam,
  detailsNotice,
  freshnessNotice,
  historyOpFor,
  idFromPath,
  initialLoadOutcome,
  interpretRefetch,
  isBasicToilet,
  isGoneFromMap,
  looPath,
  type SelectedToilet,
  selectionNeedsRefresh,
  type UnconfirmedDetails,
  unconfirmedFrom,
} from "./selection";
import UserLocationMarker from "./UserLocationMarker";
import { type CompressedLoo, type MapDataState, useMapData } from "./useMapData";
import { useUserLocation } from "./useUserLocation";
import {
  aboveBottomInset,
  CONTROLS_CROWDED_ATTR,
  centreOffset,
  columnCrowded,
  controlsInsets,
  insetsForRect,
  layoutChanged,
  NO_INSETS,
  PANEL_COVER_VAR,
  type PanelLayout,
  panPadding,
  prefersReducedMotion,
  shiftBottom,
  type ToastLayout,
  toastLayout,
  toastLayoutEqual,
} from "./viewport";

/**
 * The developer tools (their button, Shift+D shortcut and panel) are loaded only when the page
 * sends `developer` data (developerInfo, null wherever showDeveloperControls is false), so a
 * production page never fetches their code.
 */
const DeveloperTools = lazy(() => import("../DeveloperTools"));

/** Marks history entries this map pushed, so closing the panel can step back over them. */
const PUSHED_STATE = { toiletmapSelection: true } as const;
const isPushedEntry = (state: unknown) =>
  !!state && typeof state === "object" && "toiletmapSelection" in state;

/** The closest a selected toilet is shown (a deep link, Back/Forward to one off screen). */
const SELECTED_MIN_ZOOM = 15;
/** The zoom "Find a toilet near me" shows the viewer's surroundings at. */
const NEAR_ME_ZOOM = 16;
/** Room kept between the bottom-right buttons and the search bar (--space-2xs). */
const CROWDED_GAP = 8;
/**
 * How long the first load may run before the map says it is loading: a saved map shows well
 * within it, so a returning visitor never sees the notice flash.
 */
const LOADING_NOTICE_DELAY_MS = 500;

/**
 * How to bring the selected toilet into view once the panel has rendered:
 * - "centre": centre it in the free part of the map (a deep link, or a toilet off screen);
 * - "inside": pan only as far as needed to keep it clear of the panel and controls.
 */
type Reveal = "centre" | "inside";
/**
 * A reveal waiting for the panel, or "keep": the visitor moved the map while the toilet's
 * details loaded, so the panel's first layout leaves the map where they put it.
 */
type PendingReveal = Reveal | "keep";

interface LooMapProps {
  initialToiletId?: string;
  /**
   * The toilet the page's own server-side load found for `initialToiletId`, if it did: shown
   * at once, then checked with the API in the background (the page may be a stored copy).
   */
  initialToilet?: LooDetail;
  /** Passed to the details panel for its restore copy (see ToiletDetailsPanel). */
  canWriteDirectly?: boolean;
  /**
   * For the developer tools: from the page (developerInfo), absent in production. The tools
   * show only when it is set.
   */
  developer?: DeveloperInfo;
}

export default function LooMap({
  initialToiletId,
  initialToilet,
  canWriteDirectly = false,
  developer,
}: LooMapProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** The map, as state, for children that add layers (set once Leaflet is created). */
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);
  /** What the open panel last reported covering (its onLayoutChange), until it closes. */
  const panelLayoutRef = useRef<PanelLayout | null>(null);
  /** The open panel's controls: the map's Escape collapses it before closing it. */
  const panelControlRef = useRef<PanelControl | null>(null);
  /**
   * The map has moved since the selected marker was last revealed (the user panned or zoomed,
   * or a search moved it): a toast leaving then doesn't pull the map back to the marker.
   */
  const movedSinceRevealRef = useRef(false);
  /** True while revealSelected itself moves the map. */
  const revealingRef = useRef(false);
  /** A reveal waiting for the panel to render (see PendingReveal). */
  const pendingRevealRef = useRef<PendingReveal | null>(null);
  /** Filled by MapMarkers: focuses a toilet's marker (see focusMarkerRef there). */
  const focusMarkerRef = useRef<((id: string) => boolean) | null>(null);
  /** The toilet whose panel was just closed, to put focus back on its marker. */
  const closedIdRef = useRef<string | null>(null);
  const userLocation = useUserLocation();
  /** The top row of floating controls (search bar, developer tools button). */
  const chromeTopRef = useRef<HTMLDivElement>(null);
  /** The toast region's wrapper (a toast leaving re-reveals the selected marker). */
  const toastsRef = useRef<HTMLDivElement>(null);
  const mapData: MapDataState = useMapData();
  const { data } = mapData;
  /** The map data as of the last render, for callbacks that build a basic toilet. */
  const dataRef = useRef(data);
  dataRef.current = data;
  const [selectedToilet, setSelectedToilet] = useState<SelectedToilet | null>(null);
  const selectedRef = useRef<SelectedToilet | null>(null);
  selectedRef.current = selectedToilet;
  /** The open panel's details weren't confirmed by the server (null: they were, or none). */
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedDetails | null>(null);
  const unconfirmedRef = useRef(unconfirmed);
  unconfirmedRef.current = unconfirmed;
  /** The toilet whose details confirmSelection is asking for, while it asks. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const confirmingRef = useRef<string | null>(null);
  /** Id of the selected toilet once we know it has left the map (deleted or inactive). */
  const [removedId, setRemovedId] = useState<string | null>(null);
  /**
   * The "your changes are live" toast to show once the saved toilet is on screen (from
   * `?saved=1`, or `?saved=added` for a new toilet), read once on mount.
   */
  const [savedParam] = useState(() =>
    initialToiletId ? consumeSavedParam(window.location.href) : null,
  );
  const savedToastRef = useRef<string | null>(
    savedParam?.saved ? (savedParam.added ? ADDED_MESSAGE : SAVED_MESSAGE) : null,
  );
  const mountedRef = useRef(true);
  /** The panel's mode for this viewport ("card" from 768px), open or not: where toasts go. */
  const panelMode = usePanelMode();
  const panelModeRef = useRef(panelMode);
  panelModeRef.current = panelMode;
  const [toastPosition, setToastPosition] = useState<ToastLayout>({
    offset: 0,
    left: null,
    right: null,
  });
  /** The map's visible bounds, for the empty state (null until the map is created). */
  const [viewBounds, setViewBounds] = useState<Pick<L.LatLngBounds, "contains"> | null>(null);
  /** The first load has run long enough to say so (LOADING_NOTICE_DELAY_MS). */
  const [loadingNoticeDue, setLoadingNoticeDue] = useState(false);

  const [activeFilters, setActiveFilters] = useState<ActiveFilters>(DEFAULT_FILTERS);

  // Where the map opens: a ?lat&lng link, else the last view the user left it at, unless a
  // /loos/{id} deep link will move it to that toilet anyway.
  const [startView] = useState<MapView>(() =>
    initialToiletId
      ? DEFAULT_MAP_VIEW
      : initialMapView(typeof window === "undefined" ? null : window.location.search),
  );
  /** The "Add a toilet here" link, following the map centre. */
  const [addHref, setAddHref] = useState(() => addToiletHref(startView));

  const handleFilterChange = (key: FilterKey, value: boolean) => {
    setActiveFilters((prev) => ({ ...prev, [key]: value }));
  };

  const handleResetFilters = () => {
    setActiveFilters(DEFAULT_FILTERS);
  };

  useEffect(function createLeafletMap() {
    if (!mapContainer.current || map.current) return;

    const reducedMotion = prefersReducedMotion();
    const created = L.map(mapContainer.current, {
      zoomControl: false,
      // Stated, not left to the tile layer's default: clustering stops at this zoom.
      maxZoom: MAP_MAX_ZOOM,
      // Panning past the antimeridian jumps back to the main copy of the world, where the markers
      // (drawn at -180..180) are.
      worldCopyJump: true,
      // With reduced motion, zooming and panning jump instead of animating.
      zoomAnimation: !reducedMotion,
      fadeAnimation: !reducedMotion,
      markerZoomAnimation: !reducedMotion,
    }).setView([startView.lat, startView.lng], startView.zoom);
    map.current = created;
    setMapInstance(created);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(created);
    // Remember the view for next time, and keep "Add a toilet here" pointing at the centre.
    created.on("movestart", () => {
      if (!revealingRef.current) movedSinceRevealRef.current = true;
    });
    created.on("moveend", () => {
      const centre = created.getCenter();
      const view = { lat: centre.lat, lng: wrapLng(centre.lng), zoom: created.getZoom() };
      writeMapView(view);
      setAddHref(addToiletHref(view));
      setViewBounds(created.getBounds());
    });
    setViewBounds(created.getBounds());

    return () => {
      map.current?.remove();
      map.current = null;
      setMapInstance(null);
    };
  }, []);

  useEffect(function trackMounted() {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A `?lat&lng&zoom` link (a legacy /map/:lng/:lat URL) has opened the map: remember that
  // view, as moving the map would, and take it out of the address bar, so a reload or a shared
  // link follows the map from here on rather than going back to the link's spot.
  useEffect(function rememberLinkedMapView() {
    if (initialToiletId) return;
    const cleanUrl = withoutMapViewParams(window.location.href);
    if (!cleanUrl) return;
    writeMapView(startView);
    history.replaceState(history.state, "", cleanUrl);
  }, []);

  // Strip `?saved=1` from the address bar once read, so a reload doesn't repeat the toast.
  useEffect(function stripSavedParam() {
    const { cleanUrl } = consumeSavedParam(window.location.href);
    if (cleanUrl) history.replaceState(history.state, "", cleanUrl);
  }, []);

  /** True once the user has selected or closed anything (marker, Back/Forward, Escape). */
  const selectionMadeRef = useRef(false);

  /**
   * Id of the toilet being shown, updated as soon as the selection changes (selectedRef
   * only catches up on the next render).
   */
  const shownIdRef = useRef<string | null>(null);
  /**
   * Bumped by every selection and every Back/Forward, so a Back/Forward fetch that
   * resolves after the user has moved on is dropped.
   */
  const navigationRef = useRef(0);

  /**
   * Show a toilet (or nothing), resetting per-toilet notices. `unconfirmed`: the server didn't
   * confirm these details (see UnconfirmedDetails).
   */
  const showToilet = (
    toilet: SelectedToilet | null,
    unconfirmedDetails: UnconfirmedDetails | null = null,
  ) => {
    // The selection has moved on: an earlier "couldn't load" (and its Retry) no longer applies.
    toast.dismiss(LOAD_FAILED_TOAST_ID);
    const prevId = shownIdRef.current;
    if (prevId !== null && toilet === null) closedIdRef.current = prevId;
    if (toilet) closedIdRef.current = null;
    if (!toilet) {
      panelLayoutRef.current = null;
      pendingRevealRef.current = null;
      setPanelCover(0);
    }
    shownIdRef.current = toilet?.id ?? null;
    setSelectedToilet(toilet);
    setUnconfirmed(toilet ? unconfirmedDetails : null);
    setRemovedId(toilet && !isBasicToilet(toilet) && toilet.active === false ? toilet.id : null);
  };

  /** A selection change that takes over from the initial /loos/{id} load, if still pending. */
  const takeOverSelection = (
    toilet: SelectedToilet | null,
    unconfirmedDetails: UnconfirmedDetails | null = null,
  ) => {
    selectionMadeRef.current = true;
    showToilet(toilet, unconfirmedDetails);
  };

  /** The basic toilet for an id, if the map data has it (see BasicToilet). */
  const basicFromMapData = (id: string): SelectedToilet | null => {
    const row = dataRef.current.find((candidate) => candidate[0] === id);
    return row ? basicToilet(row) : null;
  };

  /** Says a toilet couldn't be loaded, with a Retry that runs `retry`. */
  const showLoadFailed = (retry: () => void) => {
    toast.show({
      id: LOAD_FAILED_TOAST_ID,
      tone: "warning",
      message: LOAD_FAILED_MESSAGE,
      // It carries the only way to try again: it stays until dismissed or a toilet opens.
      duration: null,
      dismissLabel: "Dismiss message",
      action: { label: "Retry", onClick: retry },
    });
  };

  /**
   * A selection made by the user (marker, close, Escape). If the initial /loos/{id} toilet
   * is still loading, it wins over that load and the late initial result is dropped (see
   * initialLoadOutcome).
   *
   * The address bar follows at once, against the URL as it is now: push only when opening
   * the panel from nothing, replace when switching toilets, and step back over our own
   * pushed entry when closing (so Back doesn't reopen what was just closed). This is done
   * here rather than in an effect, because effects run after the next paint, by which time
   * a Back/Forward may have moved the URL on and the stale change would be written over it.
   */
  const selectToilet = (
    toilet: SelectedToilet | null,
    { keepView = false, unconfirmed: unconfirmedDetails }: ToiletSelectOptions = {},
  ) => {
    const prevId = shownIdRef.current;
    const nextId = toilet?.id ?? null;
    navigationRef.current++;
    takeOverSelection(toilet, unconfirmedDetails ?? null);
    // A newly tapped toilet: once the panel is up, nudge the map so it isn't hidden under it,
    // unless the visitor has moved the map since tapping it.
    if (nextId !== null && nextId !== prevId)
      pendingRevealRef.current = keepView ? "keep" : "inside";
    // Unchanged (a revalidated copy, or a second close before Back has landed): the address
    // bar is, or is on its way to being, right already.
    if (prevId === nextId) return;
    const op = historyOpFor(prevId, nextId, window.location.pathname);
    if (!op) return;
    if (op.kind === "push") {
      history.pushState(PUSHED_STATE, "", op.url);
    } else if (nextId === null && isPushedEntry(history.state)) {
      history.back();
    } else {
      history.replaceState(history.state, "", op.url);
    }
  };

  /**
   * Applies a refetch of the open toilet (see interpretRefetch) to its panel, in place: the
   * map doesn't move. `gone`: the map data says it has left the map.
   */
  const applyRefetch = (id: string, result: LooDetailResult, gone: boolean) => {
    const shown = selectedRef.current;
    if (shown && isBasicToilet(shown)) {
      if (result.loo) {
        // The details have come: they take the basic panel's place, as an update would.
        setSelectedToilet(result.loo);
        setUnconfirmed(unconfirmedFrom(result));
        setRemovedId(result.loo.active === false ? id : null);
      } else if (result.fresh) {
        // A 404: as for a tapped marker, say the toilet wasn't found.
        selectToilet(null);
        toast.show({ id: LOAD_FAILED_TOAST_ID, tone: "warning", message: NOT_FOUND_MESSAGE });
      }
      return;
    }
    const outcome = interpretRefetch(result, gone);
    // Not checked: the panel says its details may be out of date, unless it already does.
    if (!result.fresh) setUnconfirmed((prev) => prev ?? { savedAt: null });
    if (outcome.kind === "update") {
      setSelectedToilet(outcome.toilet);
      setUnconfirmed(null);
      setRemovedId(null);
    } else if (outcome.kind === "removed") {
      setRemovedId(id);
    }
  };

  /**
   * Asks the server again for the open toilet's details when the panel has none (a basic
   * panel) or only a copy it couldn't confirm: on "Try again", when the browser comes back
   * online and when the map syncs again. The answer replaces the panel's content in place.
   */
  const confirmSelection = () => {
    const shown = selectedRef.current;
    if (!shown || confirmingRef.current === shown.id) return;
    if (!isBasicToilet(shown) && !unconfirmedRef.current) return;
    const id = shown.id;
    confirmingRef.current = id;
    setConfirmingId(id);
    getLooDetail(id).then((result) => {
      if (confirmingRef.current === id) confirmingRef.current = null;
      if (!mountedRef.current) return;
      setConfirmingId((current) => (current === id ? null : current));
      if (shownIdRef.current !== id) return;
      // Not gone from the map as far as we know: a failed request leaves the panel as it is.
      applyRefetch(id, result, false);
    });
  };
  const confirmSelectionRef = useRef(confirmSelection);
  confirmSelectionRef.current = confirmSelection;

  // Pre-select toilet when navigating directly to /loos/{id} and pan the map to it
  useEffect(
    function openInitialToilet() {
      if (!initialToiletId) return;
      const id = initialToiletId;
      const select = (
        toilet: SelectedToilet,
        unconfirmedDetails: UnconfirmedDetails | null = null,
      ) => {
        showToilet(toilet, unconfirmedDetails);
        const saved = savedToastRef.current;
        savedToastRef.current = null;
        // A save just landed here: confirm it in a toast, clear of the panel (the toast region
        // was rendered on mount, so screen readers announce it).
        if (saved && !isBasicToilet(toilet) && toilet.active !== false) {
          toast.show({
            id: "saved",
            tone: "success",
            message: saved,
            dismissLabel: "Dismiss message",
          });
        }
        if (toilet.location && map.current) {
          // Jump there now; once the panel is up, centre it in the part of the map left free.
          map.current.setView(
            [toilet.location.lat, toilet.location.lng],
            Math.max(map.current.getZoom(), SELECTED_MIN_ZOOM),
            { animate: false },
          );
          pendingRevealRef.current = "centre";
        }
      };
      const load = (request: Promise<LooDetailResult>) =>
        request.then((result) => {
          if (!mountedRef.current) return;
          const outcome = initialLoadOutcome(
            id,
            result,
            selectionMadeRef.current,
            window.location.pathname,
          );
          if (outcome.kind === "ignore") return;
          if (outcome.kind === "failed") {
            // Not the server saying it's gone: keep the address. With the toilet in the map
            // data, open its basic panel (which tries again itself); else offer to try again.
            const basic = basicFromMapData(id);
            if (basic) select(basic);
            else showLoadFailed(() => load(getLooDetail(id)));
            return;
          }
          if (outcome.kind === "reset") {
            // No such toilet: don't leave the address bar on a page we don't show, and say why
            // the map opened without it.
            history.replaceState(history.state, "", outcome.url);
            savedToastRef.current = null;
            toast.show({ id: "loo-not-found", tone: "warning", message: NOT_FOUND_MESSAGE });
            return;
          }
          select(outcome.toilet, outcome.unconfirmed);
        });
      // The page's server-side load hands over the toilet it found: open it at once.
      const handed = initialToilet?.id === id ? initialToilet : null;
      if (!handed) {
        load(getLooDetail(id));
        return;
      }
      primeLooDetail(handed);
      load(Promise.resolve({ loo: handed, fresh: true })).then(() => {
        // The page may be a stored copy (Back/Forward, the HTTP cache): check the toilet with the
        // server, as a tap on a cached toilet does, unless the visitor has moved on meanwhile.
        if (!mountedRef.current || shownIdRef.current !== id) return;
        const navigation = navigationRef.current;
        getLooDetail(id).then((result) => {
          if (!mountedRef.current || navigationRef.current !== navigation) return;
          if (shownIdRef.current !== id) return;
          // Not gone from the map as far as we know: a failed check leaves the copy as it is.
          applyRefetch(id, result, false);
        });
      });
    },
    [initialToiletId],
  );

  // Back/Forward: make the selection follow the address bar. This never writes to history
  // (the browser already has); a cached copy shows at once, then the server's answer.
  useEffect(function followBackAndForward() {
    const panTo = (detail: SelectedToilet) => {
      const m = map.current;
      if (!detail.location || !m) return;
      pendingRevealRef.current = m.getBounds().contains(detail.location) ? "inside" : "centre";
    };
    const onPopState = () => {
      const navigation = ++navigationRef.current;
      const id = idFromPath(window.location.pathname);
      if (id === shownIdRef.current) return;
      if (id === null) {
        takeOverSelection(null);
        return;
      }
      const cached = peekLooDetail(id);
      if (cached) {
        takeOverSelection(cached);
        panTo(cached);
      }
      getLooDetail(id).then((result) => {
        const { loo: detail, fresh } = result;
        // Ignore if unmounted, or the user has selected or navigated again since.
        if (!mountedRef.current || navigationRef.current !== navigation) return;
        if (idFromPath(window.location.pathname) !== id) return;
        if (!detail && !fresh) {
          // The request failed with no copy to show: keep the address (as for the initial
          // /loos/{id} load). Open the basic panel if the map data has the toilet, else offer
          // to try again while the address still names it.
          const basic = basicFromMapData(id);
          if (basic) {
            takeOverSelection(basic);
            panTo(basic);
            return;
          }
          showLoadFailed(() => {
            if (idFromPath(window.location.pathname) === id) onPopState();
          });
          return;
        }
        if (!detail) {
          // A 404: the toilet is gone. With nothing to show, don't leave the address bar on a
          // toilet that isn't open (as for the initial /loos/{id} load).
          if (cached) setRemovedId(id);
          else history.replaceState(history.state, "", looPath(null));
          return;
        }
        if (detail === cached) {
          if (!fresh) setUnconfirmed({ savedAt: null });
          return;
        }
        takeOverSelection(detail, unconfirmedFrom(result));
        if (!cached) panTo(detail);
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // When the map data changes (a delta, another tab, our own save) or a server delta names
  // the open toilet (a name-only edit leaves its row unchanged), refresh the open panel
  // if its toilet was touched. A refetch that 404s or comes back inactive shows the removed
  // state. Results for a toilet that is no longer selected are dropped.
  const prevDataRef = useRef<CompressedLoo[]>(data);
  useEffect(
    function refreshChangedSelection() {
      const prevData = prevDataRef.current;
      prevDataRef.current = data;
      const selected = selectedRef.current;
      if (!selected) return;
      const change = mapData.lastChange;
      if (!selectionNeedsRefresh(selected.id, prevData, data, change)) return;
      const id = selected.id;
      const gone = isGoneFromMap(id, data, change);
      getLooDetail(id).then((result) => {
        if (!mountedRef.current || selectedRef.current?.id !== id) return;
        applyRefetch(id, result, gone);
      });
    },
    [data, mapData.lastChange],
  );

  // Back online: a panel without its confirmed details asks for them again.
  useEffect(function confirmSelectionWhenOnline() {
    const onOnline = () => confirmSelectionRef.current();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // The map has synced again after failing: so may the open panel's details.
  const prevStatusRef = useRef(mapData.status);
  useEffect(
    function confirmSelectionWhenMapSyncs() {
      const prev = prevStatusRef.current;
      prevStatusRef.current = mapData.status;
      if (prev !== "ok" && mapData.status === "ok") confirmSelectionRef.current();
    },
    [mapData.status],
  );

  // Say the map is loading once the first load has run a moment with nothing on screen (also
  // while a Retry runs); a saved map shows before then.
  useEffect(function showLoadingNoticeAfterDelay() {
    const timer = setTimeout(() => setLoadingNoticeDue(true), LOADING_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const hasData = data.length > 0;
  const loadingShown = mapData.loading && !hasData && loadingNoticeDue;
  const notice = loadingShown
    ? null
    : freshnessNotice(mapData.status, mapData.lastSyncedAt, hasData);
  const mapNoticeShown = (notice !== null || loadingShown) && !selectedToilet;
  const offline =
    mapData.status === "offline" ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  /**
   * The open panel's notice: its own when it has one (a basic panel, unconfirmed details),
   * else the map's. While a toilet is open, the map's live region carries it.
   */
  const panelNotice = selectedToilet
    ? (detailsNotice(selectedToilet, unconfirmed, offline) ?? notice)
    : null;
  const liveNotice = selectedToilet ? panelNotice : notice;

  const filtersActive = Object.values(activeFilters).some(Boolean);
  /**
   * Nothing to show in view: no toilet (that passes the filters) inside the map's bounds, once
   * the data is in. Stops at the first toilet it finds.
   */
  const emptyView = useMemo(() => {
    if (mapData.loading !== false || !viewBounds) return false;
    // Nothing loaded because the first sync failed (offline, a 5xx): that isn't an empty
    // area, and the freshness notice already says what went wrong.
    if (data.length === 0 && mapData.status !== "ok") return false;
    return !filterLoos(data, activeFilters).some((loo) => {
      const { latitude, longitude } = decodeGeohash(loo[1]);
      // The bounds aren't wrapped: across the antimeridian they run past 180 (or -180).
      return [0, 360, -360].some((shift) => viewBounds.contains([latitude, longitude + shift]));
    });
  }, [data, activeFilters, viewBounds, mapData.loading, mapData.status]);

  /**
   * Places the toasts clear of the open panel, the floating controls and the safe areas (see
   * toastLayout). Reads only refs and the DOM, so it can run from any effect or callback.
   */
  const rightControlsLeft = (): number | null => {
    const root = rootRef.current;
    if (!root) return null;
    let left: number | null = null;
    for (const el of root.querySelectorAll(".map-chrome-utilities, .map-zoom-controls")) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      left = left === null ? rect.left : Math.min(left, rect.left);
    }
    return left;
  };

  const measureToasts = () => {
    const container = mapContainer.current;
    if (!container) return;
    const next = toastLayout({
      mode: panelModeRef.current,
      container: container.getBoundingClientRect(),
      occludes: shownIdRef.current === null ? null : (panelLayoutRef.current?.occludes ?? null),
      searchBottom: chromeTopRef.current?.getBoundingClientRect().bottom ?? null,
      rightControlsLeft: rightControlsLeft(),
      viewportWidth: document.documentElement.clientWidth || window.innerWidth,
    });
    setToastPosition((prev) => (toastLayoutEqual(prev, next) ? prev : next));
  };

  /**
   * How much of the map the panel covers: what it last reported, or (before its first
   * report) a measurement of its box.
   */
  const panelOccludes = (containerRect: DOMRect) => {
    if (panelLayoutRef.current) return panelLayoutRef.current.occludes;
    const panel = panelRef.current?.firstElementChild ?? null;
    return panel ? insetsForRect(panel.getBoundingClientRect(), containerRect) : NO_INSETS;
  };

  /**
   * Keeps the selected toilet's marker in the part of the map the user can see: clear of the
   * details panel and of the floating controls (anything marked `data-map-control`, and any
   * toast), with a 16px margin. With reduced motion the map jumps rather than glides.
   */
  const revealSelected = (reveal: Reveal) => {
    const m = map.current;
    const root = rootRef.current;
    const location = selectedRef.current?.location;
    if (!m || !root || !mapContainer.current || !location) return;
    const containerRect = mapContainer.current.getBoundingClientRect();
    const size = { width: containerRect.width, height: containerRect.height };
    if (size.width <= 0 || size.height <= 0) return;
    // A toast showing now (e.g. "your changes are live" as the saved toilet opens) counts as
    // a control too, so the marker isn't revealed underneath it. The controls are measured
    // against the part of the map above the panel (the bottom-right buttons sit just above
    // it), then shifted back down by the panel's height.
    const occludes = panelOccludes(containerRect);
    // The bottom-right buttons don't count while hidden for want of room (fitBottomControls).
    const crowded = root.hasAttribute(CONTROLS_CROWDED_ATTR);
    const controls = shiftBottom(
      controlsInsets(
        Array.from(root.querySelectorAll("[data-map-control], .map-toasts .toast"))
          .filter((el) => !(crowded && el.closest(".map-chrome-bottom-right")))
          .map((el) => el.getBoundingClientRect()),
        aboveBottomInset(containerRect, occludes.bottom),
      ),
      occludes.bottom,
    );
    const padding = panPadding(size, occludes, controls);
    const latlng: [number, number] = [location.lat, location.lng];
    revealingRef.current = true;
    try {
      if (reveal === "centre") {
        m.setView(latlng, Math.max(m.getZoom(), SELECTED_MIN_ZOOM), { animate: false });
        const [dx, dy] = centreOffset(size, padding);
        if (dx !== 0 || dy !== 0) m.panBy([dx, dy], { animate: false });
      } else {
        m.panInside(latlng, { ...padding, animate: !prefersReducedMotion() });
      }
    } finally {
      revealingRef.current = false;
    }
    movedSinceRevealRef.current = false;
  };

  /** The selected toilet is in the area the map shows, under the panel or not. */
  const selectedOnMap = () => {
    const location = selectedRef.current?.location;
    return !!location && !!map.current?.getBounds().contains(location);
  };

  /**
   * Lifts the bottom-right buttons and Leaflet's attribution above the panel (LooMap.css):
   * straight on the DOM, so a reveal measuring them right after sees them in place.
   */
  const setPanelCover = (px: number) => {
    const root = rootRef.current;
    if (!root) return;
    if (px > 0) root.style.setProperty(PANEL_COVER_VAR, `${px}px`);
    else root.style.removeProperty(PANEL_COVER_VAR);
    fitBottomControls();
  };

  /**
   * Hides the bottom-right buttons (LooMap.css) while, lifted above the open panel, they would
   * reach up into the search bar or past the top of the map. Measured, not by screen height:
   * the room left depends on how tall the panel is. Hidden with `visibility`, so they keep
   * their size and the next measurement still knows how much room they need.
   */
  const fitBottomControls = () => {
    const root = rootRef.current;
    const container = mapContainer.current;
    if (!root || !container) return;
    let crowded = false;
    if (shownIdRef.current !== null && root.style.getPropertyValue(PANEL_COVER_VAR) !== "") {
      const above = Array.from(
        chromeTopRef.current?.querySelectorAll("search, .map-chrome-utilities") ?? [],
        (el) => el.getBoundingClientRect(),
      );
      const containerRect = container.getBoundingClientRect();
      crowded = Array.from(
        root.querySelectorAll(".map-chrome-bottom-right .map-zoom-controls, .add-toilet-here"),
        (el) => el.getBoundingClientRect(),
      ).some((rect) => columnCrowded(rect, above, containerRect, CROWDED_GAP));
    }
    root.toggleAttribute(CONTROLS_CROWDED_ATTR, crowded);
  };

  /** The panel's onLayoutChange: it reports its size and position whenever they change. */
  const handlePanelLayout = (layout: PanelLayout) => {
    if (shownIdRef.current === null) return;
    const prev = panelLayoutRef.current;
    panelLayoutRef.current = layout;
    setPanelCover(layout.occludes.bottom);
    const pending = pendingRevealRef.current;
    pendingRevealRef.current = null;
    const changed = layoutChanged(prev, layout);
    // Expanding (or switching to the card) can cover the marker: keep it in view. A toilet the
    // user has moved off the map stays off it: collapsing the panel must not bring the map back.
    // Nor does a panel opening where the visitor moved the map while it loaded ("keep").
    if (pending === "keep") {
      // Leave the map where it is.
    } else if (pending || (changed && selectedOnMap())) {
      revealSelected(pending ?? "inside");
    }
    if (changed) measureToasts();
  };

  // The panel opened, closed or changed mode: move the toasts with it.
  useEffect(
    function moveToastsWithPanel() {
      measureToasts();
    },
    [selectedToilet === null, panelMode],
  );

  // Once the panel for a new selection has rendered, bring its marker into view (unless the
  // panel's first layout report already did).
  useEffect(
    function revealNewSelection() {
      // "keep" is left for the panel's first layout report, which it stops from revealing.
      if (!selectedToilet || !pendingRevealRef.current || pendingRevealRef.current === "keep") {
        return;
      }
      const frame = requestAnimationFrame(() => {
        const pending = pendingRevealRef.current;
        if (pending === "keep") return;
        pendingRevealRef.current = null;
        if (pending) revealSelected(pending);
      });
      return () => cancelAnimationFrame(frame);
    },
    [selectedToilet],
  );

  // When the panel closes, put keyboard focus back on the marker that opened it (or the map),
  // unless the user has already moved focus somewhere else.
  useEffect(
    function returnFocusToMarker() {
      if (selectedToilet || !closedIdRef.current) return;
      const id = closedIdRef.current;
      const frame = requestAnimationFrame(() => {
        if (closedIdRef.current !== id) return;
        closedIdRef.current = null;
        // The panel hands focus to the map (returnFocusTo) as it closes; from there, or from
        // nowhere (its marker was redrawn plain), move it on to the toilet's own marker.
        const active = document.activeElement;
        const lost = !active || active === document.body || !active.isConnected;
        if (!lost && active !== mapContainer.current) return;
        if (!focusMarkerRef.current?.(id)) mapContainer.current?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    },
    [selectedToilet],
  );

  // Close the details panel when the user presses Escape. Listening for the map's whole
  // lifetime (not from an effect per open panel, which only runs after the next paint)
  // means Escape works as soon as the panel is on screen. Only Escape on the map itself (or
  // with nothing focused) counts: Escape in the page header's menu closes that menu, and
  // Escape inside the search bar or a dialog belongs to them (closing suggestions, the
  // developer tools), not the panel.
  useEffect(function closePanelOnEscape() {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || shownIdRef.current === null) return;
      const target = e.target instanceof Element ? e.target : null;
      const unfocused = !target || target === document.body || target === document.documentElement;
      if (!unfocused && !rootRef.current?.contains(target)) return;
      if (target?.closest('[data-owns-escape], [role="dialog"], [aria-modal="true"]')) return;
      // As inside the panel: an expanded panel collapses first, then closes.
      if (panelControlRef.current?.collapse()) return;
      selectToilet(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep the toasts clear of the search bar as it grows (filters, suggestions) and of the
  // controls as the window resizes, and the bottom-right buttons clear of the bar.
  useEffect(function keepToastsClearOfControls() {
    const chrome = chromeTopRef.current;
    const container = mapContainer.current;
    if (!chrome || !container) return;
    const measure = () => {
      measureToasts();
      fitBottomControls();
    };
    measureToasts();
    window.addEventListener("resize", measure);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    observer.observe(container);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // A toast leaving frees the room it took, which the last reveal may have kept the selected
  // marker out of (on a short screen it can fill the space above the panel): reveal it again,
  // unless the map has moved since (the user panned away: leave it where they put it).
  useEffect(function revealSelectedWhenToastLeaves() {
    const region = toastsRef.current;
    if (!region || typeof MutationObserver === "undefined") return;
    let count = region.querySelectorAll(".toast").length;
    const observer = new MutationObserver(() => {
      const next = region.querySelectorAll(".toast").length;
      if (next < count && shownIdRef.current !== null && !movedSinceRevealRef.current) {
        revealSelected("inside");
      }
      count = next;
    });
    observer.observe(region, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  /** "Find a toilet near me": start tracking the viewer, and centre on their first fix. */
  const handleFindNearMe = () => {
    userLocation.locate((fix) => {
      map.current?.setView([fix.lat, fix.lng], Math.max(map.current.getZoom(), NEAR_ME_ZOOM), {
        animate: !prefersReducedMotion(),
      });
    });
  };

  const zoomBy = (delta: 1 | -1) => {
    const m = map.current;
    if (!m) return;
    const options = { animate: !prefersReducedMotion() };
    if (delta > 0) m.zoomIn(1, options);
    else m.zoomOut(1, options);
  };

  return (
    <div className="loo-map-container" ref={rootRef}>
      {/* One flex row of floating controls: they can never overlap each other. */}
      <div className="map-chrome-top" ref={chromeTopRef}>
        <MapControlsPanel
          mapRef={map}
          activeFilters={activeFilters}
          onFilterChange={handleFilterChange}
          onResetFilters={handleResetFilters}
          onFindNearMe={handleFindNearMe}
          locationError={userLocation.error}
        />
        {developer && (
          <div className="map-chrome-utilities" data-map-control>
            <Suspense fallback={null}>
              <DeveloperTools
                map={mapInstance}
                mapData={{
                  count: data.length,
                  loading: mapData.loading,
                  status: mapData.status,
                  lastSyncedAt: mapData.lastSyncedAt,
                  version: mapData.version,
                  refresh: mapData.refresh,
                }}
                developer={developer}
                canWriteDirectly={canWriteDirectly}
              />
            </Suspense>
          </div>
        )}
      </div>

      <div id="map" ref={mapContainer} style={{ height: "100%", width: "100%" }} />
      <MapMarkers
        map={mapInstance}
        data={data}
        activeFilters={activeFilters}
        selectedToiletId={selectedToilet?.id ?? null}
        onToiletSelect={selectToilet}
        focusMarkerRef={focusMarkerRef}
      />
      <UserLocationMarker map={mapInstance} location={userLocation.location} />

      <div className="map-chrome-bottom-right">
        {/*
         * Messages about the map sit in the same column as its bottom controls, above them, so
         * they can never cover "Add a toilet here" (on a short screen, to their left: CSS).
         *
         * Both are live regions that stay on the page (screen readers only announce a region
         * whose content changes, not one added with its text), visually hidden while they have
         * nothing to show. While a toilet is open the freshness notice is shown in its panel
         * instead (which would otherwise cover it), or the panel's own notice in its place
         * (panelNotice), and the empty state isn't shown at all.
         */}
        <div className="map-notices">
          <div
            role="status"
            className={`map-freshness-notice${mapNoticeShown ? " map-freshness-notice--shown" : ""}`}
            data-map-control={mapNoticeShown ? "" : undefined}
          >
            {liveNotice && (
              <Notice
                tone="warning"
                size="compact"
                announce="off"
                // Nothing loaded: Retry rather than wait for the next automatic try. Not while
                // the region is hidden behind an open panel (no invisible button to tab to).
                action={
                  hasData || selectedToilet
                    ? undefined
                    : { label: "Retry", onClick: mapData.refresh }
                }
              >
                {liveNotice}
              </Notice>
            )}
            {loadingShown && (
              <Notice tone="info" size="compact" announce="off">
                {LOADING_MESSAGE}
              </Notice>
            )}
          </div>
          <div
            role="status"
            className={`map-empty-notice${emptyView && !selectedToilet ? " map-empty-notice--shown" : ""}`}
            data-map-control={emptyView && !selectedToilet ? "" : undefined}
          >
            {emptyView && !selectedToilet && (
              <Notice
                tone="info"
                size="compact"
                announce="off"
                action={
                  filtersActive
                    ? { label: "Reset filters", onClick: handleResetFilters }
                    : undefined
                }
              >
                {filtersActive ? EMPTY_FILTERED_MESSAGE : EMPTY_MESSAGE}
              </Notice>
            )}
          </div>
        </div>
        {/* Desktop only (CSS): phones pinch to zoom. */}
        <div className="map-zoom-controls" data-map-control>
          <IconButton
            icon="plus"
            aria-label="Zoom in"
            variant="ghost"
            class="map-zoom-btn"
            onClick={() => zoomBy(1)}
          />
          <IconButton
            icon="minus"
            aria-label="Zoom out"
            variant="ghost"
            class="map-zoom-btn"
            onClick={() => zoomBy(-1)}
          />
        </div>
        <div className="add-toilet-here" data-map-control>
          <Button variant="primary" href={addHref}>
            Add a toilet here
          </Button>
        </div>
      </div>

      {/* Toasts ("your changes are live"): clear of the panel and the controls (measureToasts). */}
      <div
        ref={toastsRef}
        className="map-toasts"
        style={{
          ...(toastPosition.left === null ? {} : { "--map-toast-left": `${toastPosition.left}px` }),
          ...(toastPosition.right === null
            ? {}
            : { "--map-toast-right": `${toastPosition.right}px` }),
        }}
      >
        <ToastRegion class="map-toast-region" placement="top" offset={toastPosition.offset} />
      </div>

      {selectedToilet && (
        <div className="toilet-panel-layer" ref={panelRef}>
          <ToiletDetailsPanel
            key={selectedToilet.id}
            toilet={selectedToilet}
            onClose={() => selectToilet(null)}
            removed={removedId === selectedToilet.id}
            canWriteDirectly={canWriteDirectly}
            onLayoutChange={handlePanelLayout}
            controlRef={panelControlRef}
            notice={panelNotice ?? undefined}
            onRetry={confirmSelection}
            retrying={confirmingId === selectedToilet.id}
            returnFocusTo={mapContainer.current}
            userLocation={userLocation.location ?? undefined}
          />
        </div>
      )}
    </div>
  );
}
