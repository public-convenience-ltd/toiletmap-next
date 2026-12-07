import L from "leaflet";
import type { RefObject } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button, InputField, Notice } from "toiletmap-design-system";
import { usePlaceSearch } from "../../hooks/usePlaceSearch";
import { BRAND_PINK, getIconString, makeIcon, PIN_PATH } from "../LooMap/looIcon";
import {
  addFormView,
  addToiletHref,
  DEFAULT_MAP_VIEW,
  type MapView,
  mapViewFromSearch,
  PIN_PLACE_ZOOM,
  readMapView,
  toMapView,
  wrapLng,
} from "../LooMap/mapView";
import PlaceSearchAttribution from "../PlaceSearchAttribution";
import { distanceMeters, isValidLatLng, type LatLng } from "./geometry";
import { formatCoordinates, isNullIsland, parseCoordinates } from "./LocationPicker/coordinates";
import styles from "./LocationPicker/LocationPicker.module.css";
import {
  bigMoveText,
  GEO_BLOCKED,
  GEO_FAILED,
  GEO_UNAVAILABLE,
  type JumpKind,
  jumpAddAnnouncement,
  type Line,
  type LineState,
  lineFor,
  ZOOM_IN_LABEL,
} from "./LocationPicker/line";
import {
  describeMove,
  formatDistance,
  type MoveSummary,
  NOT_MOVED_METERS,
} from "./LocationPicker/move";
import {
  buildProximityUrl,
  DUPLICATE_RADIUS_METERS,
  findNearbyMatch,
  NEARBY_MIN_ZOOM,
  NEARBY_RADIUS_METERS,
  type NearbyLoo,
  type NearbyMatch,
  parseProximityResponse,
} from "./LocationPicker/nearby";
import { shouldOfferLocationReset } from "./pinActions";

/** The picker never keeps a location from further out than this: the pin must be accurate. */
export const MIN_CONFIRM_ZOOM = PIN_PLACE_ZOOM;
/** Zoom used for the locked preview of a placed pin. */
const PLACED_ZOOM = 17;
/** Zoom "Use my location" and "Enter coordinates" go to (at least). */
const FOCUS_ZOOM = 18;
const NEARBY_DEBOUNCE_MS = 400;
/** A device fix less accurate than this (metres) never places the pin by itself. */
const APPROXIMATE_FIX_METERS = 50;
/**
 * After "Zoom in to place the pin", the same button (now "Use this location") ignores presses for
 * this long, so a double tap can't confirm.
 */
export const ZOOM_IN_GUARD_MS = 500;
/** How long the "Choose Change location to move the pin" message stays on the map. */
const LOCKED_MESSAGE_MS = 4000;
/** A pointer that travels further than this (px) is a drag, not a tap. */
const DRAG_THRESHOLD_PX = 6;

/** The on-map button that unlocks the locked preview. */
export const CHANGE_LOCATION_LABEL = "Change location";
export const LOCKED_MESSAGE = "Choose Change location to move the pin.";
/** The map's accessible names: the line under the map describes it. */
export const LOCKED_MAP_LABEL = `Map of where the toilet is. Choose ${CHANGE_LOCATION_LABEL} to move it.`;
export const MOVING_MAP_LABEL =
  "Map with a pin in the centre. Use the arrow keys or drag to move the map.";
/** The line under the map: its id is the map's (and Change location's) aria-describedby. */
export const LINE_ID = "location-line";
/** The line's id-carrying text when it is the location's inline error (Save was blocked). */
export const LOCATION_ERROR_ID = "error-location";

/** A mouse (or trackpad) is the main pointer: dragging the locked map unlocks it. */
const DESKTOP_POINTER_QUERY = "(hover: hover) and (pointer: fine)";

/** Leaflet's interaction handlers: all off for the locked preview, all on while moving. */
const INTERACTION_HANDLERS = [
  "dragging",
  "touchZoom",
  "scrollWheelZoom",
  "doubleClickZoom",
  "boxZoom",
  "keyboard",
] as const;

/** The centre pin while the map is too far out to place it: an outline, not the solid pin. */
const HOLLOW_PIN_SVG = `<svg viewBox="-1 -1 21 33" height="33" width="21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="${PIN_PATH}" fill="white" fill-opacity="0.85" stroke="${BRAND_PINK}" stroke-width="2" stroke-dasharray="3 2"/><circle cx="10" cy="10" r="4" fill="none" stroke="${BRAND_PINK}" stroke-width="1.5"/></svg>`;

/** A crosshair: "Use my location" beside the search box. */
const LocateIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2" />
    <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    <path
      d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    />
  </svg>
);

type Phase = "locked" | "moving";
type FocusTarget = "map" | "search" | "confirm" | "movePin" | "prompt" | null;
type GeoState = { kind: "idle" } | { kind: "locating" } | { kind: "error"; message: string };

/** What moved the map last: the user, or the picker itself (and why). */
type MoveSource =
  | "user"
  | "sync"
  | "reset"
  | "zoom"
  | "search"
  | "gps"
  | "gpsApprox"
  | "coords"
  /** Putting the centre back after the map was resized (a phone rotated, a window resized). */
  | "resize"
  /** Putting the exact centre back after a zoom (Leaflet rounds it to a pixel). */
  | "restore";

/** A jump the picker made for the user: search, "Use my location" or typed coordinates. */
export type { JumpKind };

/** How a new toilet's pin was placed (add flow). */
type Placement = "pan" | JumpKind;

/** Why the picker can't keep the pin where it is without the user answering something. */
export type PickerIssue = "zoom" | "bigMove" | "jump" | "duplicate";

/** How a location reached the form: confirmed, kept automatically on moving on, or reset. */
export type LocationChangeSource = "confirmed" | "auto" | "reset";

/** The spot the pin is on while moving, not yet kept. */
export interface PendingLocation {
  location: LatLng;
  /** True when moving on (or saving) would keep it with no question asked. */
  keepable: boolean;
  issue: PickerIssue | null;
  /**
   * The duplicate check has been done for this spot (no match, or the user said it's a
   * different toilet), or it doesn't need one. Only a checked spot may be put in a draft: a
   * restored draft's location is not checked again.
   */
  checked: boolean;
}

export type PickerResolution =
  /** The form's location is settled: `location` is what it is now (null: no pin at all). */
  | { kind: "ok"; location: LatLng | null; source: LocationChangeSource | null }
  /**
   * The pin can't be kept yet: the user has to answer `issue` (`name`: the possible duplicate;
   * `jump`: what moved the map, for a jump while editing).
   */
  | { kind: "blocked"; issue: PickerIssue; name?: string; jump?: JumpKind }
  /**
   * A new toilet whose pin isn't placed: the map is where it opened, or (`accuracy`, in metres)
   * at a rough "Use my location" fix.
   */
  | { kind: "unplaced"; accuracy?: number };

export interface ResolveOptions {
  /** Resolving for Save, which checks a kept move itself (see LocationPickerHandle.resolve). */
  save?: boolean;
}

/** What the form can ask of the picker (LooForm holds it in a ref). */
export interface LocationPickerHandle {
  /**
   * Keep a pending move if it is safe to, or say what blocks it. Moving on to another question
   * resolves without options. Save passes `save: true`: a jump to typed coordinates or the
   * device's position is then kept too (the review sheet lists it, as it does a dragged move),
   * where moving on leaves it for "Use this location". A search
   * jump, a big move, too little zoom and a duplicate question still block.
   */
  resolve: (options?: ResolveOptions) => Promise<PickerResolution>;
  /** "Yes, it's on the toilet": keep a never-moved pin where the map opened. */
  placeHere: () => LatLng | null;
  /** Put focus on the map, moving if needed ("Move the map"). */
  focusMap: () => void;
  /** Take the user to (or fix) what blocks keeping the pin: the error summary's link. */
  fixIssue: (issue: PickerIssue) => void;
}

export interface LocationPickerProps {
  /** Current pin position, or null when no pin has been placed yet. */
  location: LatLng | null;
  /**
   * The saved location when editing an existing toilet: shown as a grey "ghost" pin while
   * moving, measured from by the line under the map ("Moved 23 m north-east."), and restorable
   * with "Reset to original location".
   */
  originalLocation?: LatLng | null;
  /**
   * Called when a location is kept: confirmed ("Use this location"), kept automatically when
   * the user carries on with the form or saves, or reset to the original.
   */
  onChange: (lat: number, lng: number, source?: LocationChangeSource) => void;
  /** Receives the picker's Leaflet map (and null on unmount). */
  onMapReady?: (map: L.Map | null) => void;
  mode: "add" | "edit";
  /** API origin for the nearby-toilets lookup. "" means same-origin. */
  apiUrl: string;
  /** The toilet being edited, left out of the nearby toilets and duplicate checks. */
  excludeId?: string;
  /** "Edit that toilet" on the duplicate prompt. Without it, a link to its edit page is shown. */
  onEditExisting?: (id: string) => void;
  /** "Restore it" on the removed-toilet prompt. Without it, a link to its page is shown. */
  onRestoreExisting?: (id: string) => void;
  /**
   * Where the map opens when there is no pin yet. Defaults (add mode) to `?lat&lng&zoom` in the
   * page URL, then the main map's last view, then central London.
   */
  initialView?: MapView | null;
  /** Told when the user starts (true) and stops (false) moving the pin, so a form can warn. */
  onMovingChange?: (moving: boolean) => void;
  /** Told about the spot the pin is on while moving and not yet kept (null: nothing pending). */
  onPendingChange?: (pending: PendingLocation | null) => void;
  /** Told what would stop the pin being kept where the map is now (null: nothing). */
  onIssueChange?: (issue: PickerIssue | null) => void;
  /** Filled with the picker's handle, so the form can ask it to settle before saving. */
  controllerRef?: RefObject<LocationPickerHandle | null>;
  /**
   * The user's changes go live (signed in, not blocked): a move over 50 m is then the one thing
   * a moderator checks, and the line under the map says so. Anyone else's changes are all
   * checked, which the form's own notice already says.
   */
  canWriteDirectly?: boolean;
  /** What blocked the last Save (the form's error summary lists it): the line is its inline error. */
  blockedIssue?: PickerIssue | null;
}

const round6 = (n: number) => Number(n.toFixed(6));
/** A map centre as data: Leaflet doesn't wrap it, so on another copy of the world it reads 185. */
const toLatLng = (value: { lat: number; lng: number }): LatLng => ({
  lat: value.lat,
  lng: wrapLng(value.lng),
});
const hasValidLocation = (value: LatLng | null | undefined): value is LatLng =>
  !!value && isValidLatLng(value.lat, value.lng);

function resolveStartView(mode: "add" | "edit", initialView?: MapView | null): MapView {
  const given = initialView ? toMapView(initialView.lat, initialView.lng, initialView.zoom) : null;
  const fromUrl =
    !given && mode === "add" && typeof window !== "undefined"
      ? mapViewFromSearch(window.location.search)
      : null;
  // The opening view is never a placed pin, wherever it came from (the "Add a toilet here"
  // link carries the live map view): it only decides where the user starts looking.
  return addFormView(given ?? fromUrl ?? readMapView() ?? DEFAULT_MAP_VIEW);
}

function setInteractive(map: L.Map, on: boolean, el: HTMLElement | null) {
  for (const name of INTERACTION_HANDLERS) {
    const handler = map[name] as L.Handler | undefined;
    if (!handler) continue;
    if (on) handler.enable();
    else handler.disable();
  }
  // Leaflet's keyboard handler makes the container a Tab stop (tabIndex 0) when it starts, and
  // never undoes it: the locked preview, whose arrow keys do nothing, must not be one.
  if (el) el.tabIndex = on ? 0 : -1;
}

const isDesktopPointer = () => {
  try {
    return typeof window.matchMedia === "function"
      ? window.matchMedia(DESKTOP_POINTER_QUERY).matches
      : false;
  } catch {
    return false;
  }
};

const geolocationErrorMessage = (error: GeolocationPositionError | { code?: number }) =>
  error.code === 1 ? GEO_BLOCKED : GEO_UNAVAILABLE;

/** Metres per screen pixel at `zoom` (Web Mercator), at latitude `lat`. */
const metersPerPixel = (lat: number, zoom: number) =>
  (156_543.034 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
/** A zoom that shifts the centre by no more than this many pixels only rounded it. */
const ZOOM_ROUNDING_PX = 2;

/** The name a duplicate question uses for the toilet it asks about. */
const matchName = (match: NearbyMatch) =>
  match.kind === "active" ? (match.loo.name ?? "an unnamed toilet") : "the removed toilet nearby";

/** The duplicate question, as text (the same words as on screen, for the announcement). */
const questionText = (match: NearbyMatch) =>
  match.kind === "active"
    ? `There's already a toilet ${formatDistance(match.distance)} away: ${matchName(match)}. Is it the same one?`
    : `A removed toilet was recorded ${formatDistance(match.distance)} away. Is this the same toilet, back again?`;

type Candidate =
  /** The centre is where the form's location already is: nothing new to keep. */
  | { kind: "same" }
  /** A new toilet whose pin hasn't been placed: the map is where it opened. */
  | { kind: "unplaced" }
  /** A new spot, kept when moving on unless `issue` says why not. */
  | { kind: "move"; move: MoveSummary | null; issue: PickerIssue | null };

/** What stops keeping the pin for `candidate` at `zoom` (an unplaced pin can still be blocked). */
const candidateIssue = (candidate: Candidate, zoom: number, promptOpen: boolean) =>
  candidate.kind === "move"
    ? candidate.issue
    : candidate.kind === "unplaced"
      ? zoom < MIN_CONFIRM_ZOOM
        ? "zoom"
        : promptOpen
          ? "duplicate"
          : null
      : null;

/** What keeping the pin at `at` would mean (pure, so render and async code agree). */
function assessCandidate(args: {
  at: LatLng;
  zoom: number;
  current: LatLng | null;
  original: LatLng | null;
  placed: boolean;
  jump: boolean;
  promptOpen: boolean;
  /** Adding: the map is at a rough device fix, which never places the pin by itself. */
  approximate?: boolean;
}): Candidate {
  const { at, zoom, current, original, placed, jump, promptOpen, approximate = false } = args;
  if (current && distanceMeters(current, at) <= NOT_MOVED_METERS) return { kind: "same" };
  // A rough fix leaves the pin not placed, even where an earlier spot was kept: keeping it
  // would put the toilet wherever the device guessed.
  if (!original && (approximate || (!current && !placed))) return { kind: "unplaced" };
  const move = original ? describeMove(original, at) : null;
  // Back at the saved location is always safe to keep, at any zoom.
  const issue: PickerIssue | null = move?.unmoved
    ? null
    : zoom < MIN_CONFIRM_ZOOM
      ? "zoom"
      : move?.big
        ? "bigMove"
        : promptOpen
          ? "duplicate"
          : original && jump && !move?.unmoved
            ? "jump"
            : null;
  return { kind: "move", move, issue };
}

/**
 * Where the toilet is. The pin is the centre of the map: move the map until it is on the toilet
 * and carry on with the form. The move is kept (and the map locked, so scrolling the page can't
 * move it) when the user goes on to another question or saves, unless it needs an answer first:
 * a big move, a jump while editing (a search always; "Use my location" or typed coordinates
 * unless saving), a possible duplicate, or a map zoomed out too far.
 * Editing opens locked; "Change location" (or, with a mouse, dragging the map) unlocks it. A tap on the
 * map never moves anything.
 */
export default function LocationPicker({
  location,
  originalLocation,
  onChange,
  onMapReady,
  mode,
  apiUrl,
  excludeId,
  onEditExisting,
  onRestoreExisting,
  initialView,
  onMovingChange,
  onPendingChange,
  onIssueChange,
  controllerRef,
  canWriteDirectly = false,
  blockedIssue = null,
}: LocationPickerProps) {
  const uid = useId();
  const ids = {
    search: `${uid}-search`,
    searchStatus: `${uid}-search-status`,
    coords: `${uid}-coords`,
    coordsHint: `${uid}-coords-hint`,
    coordsError: `${uid}-coords-error`,
    prompt: `${uid}-prompt`,
  };

  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pinRef = useRef<L.Marker | null>(null);
  const ghostRef = useRef<L.Marker | null>(null);
  const nearbyLayerRef = useRef<L.LayerGroup | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<FocusTarget>(null);

  // Latest props for Leaflet handlers and async callbacks, which outlive a render.
  const latest = useRef({
    location,
    originalLocation,
    onChange,
    apiUrl,
    excludeId,
    mode,
    canWriteDirectly,
  });
  latest.current = {
    location,
    originalLocation,
    onChange,
    apiUrl,
    excludeId,
    mode,
    canWriteDirectly,
  };
  /** A location kept since the last render (the prop catches up on the next one). */
  const committedRef = useRef<LatLng | null | undefined>(undefined);
  committedRef.current = undefined;
  const onMapReadyRef = useRef(onMapReady);
  onMapReadyRef.current = onMapReady;
  const onMovingChangeRef = useRef(onMovingChange);
  onMovingChangeRef.current = onMovingChange;
  const onPendingChangeRef = useRef(onPendingChange);
  onPendingChangeRef.current = onPendingChange;
  const onIssueChangeRef = useRef(onIssueChange);
  onIssueChangeRef.current = onIssueChange;

  const [phase, setPhase] = useState<Phase>(() =>
    hasValidLocation(location) ? "locked" : "moving",
  );
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const setPhaseNow = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  // The map's zoom (for the hollow pin), and where the map last came to rest. The line under
  // the map follows where it rests, never the frames in between, so nothing ticks while the
  // map is dragged.
  const [zoom, setZoom] = useState<number>(0);
  const [settled, setSettled] = useState<{ centre: LatLng; zoom: number } | null>(null);
  /** The map is moving (between movestart and moveend): the line is dimmed until it stops. */
  const [inMotion, setInMotion] = useState(false);
  /**
   * The polite status message. `n` counts messages: each one is a new node in the live region,
   * so the same words said twice (two "Move cancelled."s) are read out twice.
   */
  const [announcement, setAnnouncementState] = useState({ text: "", n: 0 });
  const announce = (text: string) => setAnnouncementState((last) => ({ text, n: last.n + 1 }));

  /** A new toilet's pin has been placed (by panning, or a search / location / coordinates). */
  const [placedBy, setPlacedByState] = useState<Placement | null>(null);
  const placedByRef = useRef(placedBy);
  placedByRef.current = placedBy;
  const setPlacedBy = (next: Placement | null) => {
    placedByRef.current = next;
    setPlacedByState(next);
  };
  /** Editing: the map jumped to a search result, the device's location or typed coordinates. */
  const [jump, setJumpState] = useState<JumpKind | null>(null);
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  const setJump = (next: JumpKind | null) => {
    jumpRef.current = next;
    setJumpState(next);
  };
  /**
   * The map is at a "Use my location" fix worse than 50 m (its accuracy, in metres), until the
   * user pans or jumps elsewhere. Adding, the pin is not placed until then, whatever was kept
   * before.
   */
  const [approximate, setApproximateState] = useState<number | null>(null);
  const approximateRef = useRef(approximate);
  approximateRef.current = approximate;
  const setApproximate = (next: number | null) => {
    approximateRef.current = next;
    setApproximateState(next);
  };
  /** Where the duplicate check last came back clear (or was answered "a different toilet"). */
  const [checkedAt, setCheckedAt] = useState<LatLng | null>(null);

  const moveSourceRef = useRef<MoveSource | null>(null);
  /** The centre at the last moveend: a later moveend further away than 0.5 m was a pan. */
  const lastSettledRef = useRef<LatLng | null>(null);
  /** The same centre as Leaflet had it (not wrapped), to put back exactly after a zoom. */
  const lastRawCentreRef = useRef<L.LatLng | null>(null);
  /** The zoom at the last moveend: going below 17 is announced once. */
  const lastZoomRef = useRef<number | null>(null);
  /** The user has panned since the map opened (add flow: a pan at zoom < 17 still counts). */
  const movedByUserRef = useRef(false);
  /** "Zoom in to place the pin" was just pressed: the same button ignores presses until then. */
  const guardUntilRef = useRef(0);
  /** Toilets the user said are not this one ("No, this is a different toilet"). */
  const dismissedRef = useRef(new Set<string>());
  const keepInFlightRef = useRef<Promise<PickerResolution> | null>(null);
  const lastPendingRef = useRef("");
  const lastIssueRef = useRef<PickerIssue | null>(null);
  /** A mouse drag on the locked map is in progress: its moves settle once, when it ends. */
  const mouseDragRef = useRef(false);
  /** Leaflet's own drag is in progress (a resize then leaves the centre alone). */
  const leafletDragRef = useRef(false);
  /** The map's top on screen before Change location, so the toolbar appearing above can't push it down. */
  const anchorTopRef = useRef<number | null>(null);
  /** Change location was pressed: once the toolbar is in, scroll the map and its buttons into view. */
  const revealRef = useRef(false);
  /** After a jump, scroll the map into view: always (search), or only if "Show on map" stays in view. */
  const revealMapRef = useRef<"always" | "ifButtonFits" | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  /** The coordinates row (its "Show on map" button keeps focus after a coordinates jump). */
  const showOnMapRef = useRef<HTMLDivElement>(null);

  const nearbyRef = useRef<{ centre: LatLng; loos: NearbyLoo[] } | null>(null);
  /** The nearby dots drawn now, by kind (for the key on the map). */
  const [nearbyShown, setNearbyShown] = useState({ active: 0, removed: 0 });
  /** The last settled spot was a big move: the warning is announced only as a move crosses 50 m. */
  const wasBigRef = useRef(false);
  /**
   * Set by onSettle after a search, "Use my location" or coordinates jump: the line it led to,
   * and whether it placed a new toilet's pin.
   */
  const jumpLineRef = useRef<{ line: Line | null; placed: boolean } | null>(null);
  /**
   * The start of the last jump's message ("Pin placed at …."), until the user pans: a duplicate
   * question the jump leads to is read out with it, as one message.
   */
  const jumpPrefixRef = useRef<string | null>(null);
  /** The search result the box shows: cleared when something else moves the map. */
  const searchLabelRef = useRef<string | null>(null);
  const nearbyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nearbyAbortRef = useRef<AbortController | null>(null);

  const [checking, setChecking] = useState(false);
  /** The duplicate question. `explicit`: asked after "Use this location", so "No" keeps the pin. */
  const [prompt, setPromptState] = useState<{
    match: NearbyMatch;
    target: LatLng;
    explicit: boolean;
  } | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const setPrompt = (next: typeof prompt) => {
    promptRef.current = next;
    setPromptState(next);
  };
  const [geo, setGeoState] = useState<GeoState>({ kind: "idle" });
  const geoRef = useRef(geo);
  geoRef.current = geo;
  const setGeo = (next: GeoState) => {
    geoRef.current = next;
    setGeoState(next);
  };

  const [lockedMessage, setLockedMessage] = useState(false);
  const lockedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [coordText, setCoordText] = useState(() => formatCoordinates(location));
  const [coordError, setCoordError] = useState<string | null>(null);
  /** True while the coordinate box holds text the user typed and hasn't used yet. */
  const coordDirtyRef = useRef(false);
  /** Text refused only by the "wrong way round?" guess: shown again unchanged, it's used as typed. */
  const coordGuessRefusedRef = useRef<string | null>(null);

  const search = usePlaceSearch({
    mapRef,
    selectZoom: FOCUS_ZOOM,
    fitResultBounds: true,
    maxZoom: FOCUS_ZOOM,
  });
  const searchRef = useRef<HTMLDivElement>(null);
  /** For the map's movestart handler, registered once: close the results when the map moves. */
  const dismissSearchRef = useRef(search.dismiss);
  dismissSearchRef.current = search.dismiss;
  /** The search box's text and its setter, for the map's handlers (registered once). */
  const searchQueryRef = useRef(search.query);
  searchQueryRef.current = search.query;
  const searchInputRef = useRef(search.handleSearchInput);
  searchInputRef.current = search.handleSearchInput;
  const searchOpen = search.suggestions.length > 0;

  const original = hasValidLocation(originalLocation) ? originalLocation : null;
  /** A new toilet, or one with no location yet: the pin starts "not placed". */
  const addFlow = !original;

  /** The location the form holds now, including a keep made since the last render. */
  const currentLocation = (): LatLng | null => {
    const value =
      committedRef.current !== undefined ? committedRef.current : latest.current.location;
    return hasValidLocation(value) ? value : null;
  };
  const originalNow = (): LatLng | null => {
    const value = latest.current.originalLocation;
    return hasValidLocation(value) ? value : null;
  };

  /** "Use this location" (or "Zoom in to place the pin"), when it is on screen. */
  const confirmButton = () =>
    rootRef.current?.querySelector<HTMLElement>('[data-focus="confirm"]') ?? null;

  /** Run a programmatic map move, so the moveend it fires is not mistaken for a pan. */
  const moveMap = (source: MoveSource, fn: () => void) => {
    const previous = moveSourceRef.current;
    moveSourceRef.current = source;
    try {
      fn();
    } finally {
      moveSourceRef.current = previous;
    }
  };

  // A tap or click anywhere outside the search box closes its results.
  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: Event) => {
      const box = searchRef.current;
      if (box && event.target instanceof Node && !box.contains(event.target)) {
        dismissSearchRef.current();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [searchOpen]);

  // ── Nearby toilets ───────────────────────────────────────────

  const drawNearby = (loos: NearbyLoo[]) => {
    const layer = nearbyLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    for (const loo of loos) {
      L.circleMarker([loo.location.lat, loo.location.lng], {
        radius: 7,
        weight: 2,
        color: "#5E6382",
        fillColor: "#5E6382",
        fillOpacity: loo.active ? 0.8 : 0,
        interactive: false,
        className: loo.active ? "picker-nearby" : "picker-nearby picker-nearby--removed",
      }).addTo(layer);
    }
    const removed = loos.filter((loo) => !loo.active).length;
    setNearbyShown({ active: loos.length - removed, removed });
  };

  const clearNearby = () => {
    if (nearbyTimerRef.current) clearTimeout(nearbyTimerRef.current);
    nearbyTimerRef.current = null;
    nearbyAbortRef.current?.abort();
    nearbyAbortRef.current = null;
    nearbyLayerRef.current?.clearLayers();
    setNearbyShown({ active: 0, removed: 0 });
  };

  /** Fetch the toilets around `at`. Null when the lookup failed (or was superseded). */
  const fetchNearby = async (at: LatLng, signal?: AbortSignal): Promise<NearbyLoo[] | null> => {
    const { apiUrl: api, excludeId: exclude } = latest.current;
    try {
      const res = await fetch(buildProximityUrl(api, at, exclude), {
        signal,
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!res.ok) return null;
      const loos = parseProximityResponse(await res.json());
      nearbyRef.current = { centre: at, loos };
      return loos;
    } catch {
      return null; // best effort (aborts land here too)
    }
  };

  /** Nearby toilets for a duplicate check at `target`: the last lookup if it covers it, else a new one. */
  const nearbyFor = async (target: LatLng): Promise<NearbyLoo[]> => {
    const cached = nearbyRef.current;
    if (
      cached &&
      distanceMeters(cached.centre, target) <= NEARBY_RADIUS_METERS - DUPLICATE_RADIUS_METERS
    ) {
      return cached.loos;
    }
    return (await fetchNearby(target)) ?? [];
  };

  /** The toilet the pin at `target` may be a duplicate of (never one the user said isn't). */
  const matchAt = (target: LatLng, nearby: NearbyLoo[]): NearbyMatch | null => {
    const saved = originalNow();
    return findNearbyMatch(
      target,
      nearby.filter((loo) => !dismissedRef.current.has(loo.id)),
      latest.current.excludeId,
      undefined,
      // Editing: only a toilet the pin was moved towards, and never a removed one ("Restore it"
      // is for someone adding a toilet that used to be there).
      { original: saved, includeRemoved: latest.current.mode !== "edit" },
    );
  };

  /** Whether a pin at `target` needs a duplicate check (not when editing and still unmoved). */
  const needsCheck = (target: LatLng) => {
    const saved = originalNow();
    return !saved || distanceMeters(saved, target) > NOT_MOVED_METERS;
  };

  /**
   * Ask the duplicate question. It is read out, unless focus is about to move into it. After a
   * jump, it is read out with where the map went, as one message.
   */
  const showPrompt = (match: NearbyMatch, target: LatLng, explicit: boolean) => {
    setPrompt({ match, target, explicit });
    const prefix = jumpPrefixRef.current;
    jumpPrefixRef.current = null;
    if (pendingFocusRef.current !== "prompt") {
      announce(prefix ? `${prefix} ${questionText(match)}` : questionText(match));
    }
  };

  /** Look up the toilets around the map centre (and check for a duplicate) once it settles. */
  const scheduleNearby = () => {
    const map = mapRef.current;
    if (nearbyTimerRef.current) clearTimeout(nearbyTimerRef.current);
    nearbyTimerRef.current = null;
    if (!map || phaseRef.current !== "moving") return;
    if (map.getZoom() < NEARBY_MIN_ZOOM) {
      clearNearby();
      return;
    }
    nearbyTimerRef.current = setTimeout(async () => {
      nearbyTimerRef.current = null;
      nearbyAbortRef.current?.abort();
      const controller = new AbortController();
      nearbyAbortRef.current = controller;
      const at = toLatLng(map.getCenter());
      const loos = await fetchNearby(at, controller.signal);
      if (controller.signal.aborted || phaseRef.current !== "moving") return;
      if (nearbyAbortRef.current === controller) nearbyAbortRef.current = null;
      if (!loos) return;
      drawNearby(loos);
      // The duplicate check runs each time the map stops at zoom 17 or closer.
      if (map.getZoom() < MIN_CONFIRM_ZOOM || promptRef.current || !needsCheck(at)) return;
      if (distanceMeters(toLatLng(map.getCenter()), at) > NOT_MOVED_METERS) return;
      const match = matchAt(at, loos);
      if (!match) {
        setCheckedAt(at);
        return;
      }
      // The question replaces "Use this location": if it has focus (a keyboard user tabbed to
      // it), move focus to the question instead of losing it.
      const active = typeof document === "undefined" ? null : document.activeElement;
      if (active && active === confirmButton()) pendingFocusRef.current = "prompt";
      showPrompt(match, at, false);
    }, NEARBY_DEBOUNCE_MS);
  };

  // ── Map setup ────────────────────────────────────────────────

  /** Something other than the search moved the map: the box no longer names where it is. */
  const clearSearchLabel = () => {
    const label = searchLabelRef.current;
    searchLabelRef.current = null;
    // Only the result's own name: words the user typed and hasn't searched for yet stay.
    if (label !== null && searchQueryRef.current === label) searchInputRef.current("");
  };

  /** What the line would say with the map stopped at `centre` (from the refs, not yet rendered). */
  const lineAt = (centre: LatLng): Line | null => {
    const saved = originalNow();
    const geoNow = geoRef.current;
    return lineFor({
      mode: saved ? "edit" : "add",
      moving: true,
      move: saved ? describeMove(saved, centre) : null,
      placedBy: placedByRef.current,
      jump: jumpRef.current,
      approximate: approximateRef.current,
      geoError: geoNow.kind === "error" ? geoNow.message : null,
      canWriteDirectly: latest.current.canWriteDirectly,
      blocked: false,
      promptOpen: false,
    });
  };

  /**
   * A moveend while moving: was it a pan, a jump, or only a zoom? Says at most one thing.
   * `zoomedOut`: the map has just gone below zoom 17.
   */
  const onSettle = (source: MoveSource, panned: boolean, z: number, zoomedOut: boolean) => {
    const saved = originalNow();
    const isAdd = !saved;
    const map = mapRef.current;
    const centre = map ? toLatLng(map.getCenter()) : null;
    const move = saved && centre ? describeMove(saved, centre) : null;
    // The big-move sentence is read out once, as a move first goes over 50 m.
    const crossedBig = !!move?.big && !wasBigRef.current;
    wasBigRef.current = !!move?.big;
    if (source === "user" && panned) {
      movedByUserRef.current = true;
      // The user has moved on from a rough fix, a geolocation error or a jump.
      if (approximateRef.current !== null) setApproximate(null);
      if (geoRef.current.kind === "error") setGeo({ kind: "idle" });
      if (jumpRef.current) setJump(null);
      jumpPrefixRef.current = null;
      clearSearchLabel();
    } else if (
      source === "search" ||
      source === "gps" ||
      source === "gpsApprox" ||
      source === "coords"
    ) {
      // Any jump replaces an earlier rough fix, a geolocation error and (unless it is the
      // search) the place the search box names.
      if (source !== "gpsApprox" && approximateRef.current !== null) setApproximate(null);
      if (geoRef.current.kind === "error") setGeo({ kind: "idle" });
      if (source !== "search") clearSearchLabel();
      if (isAdd) {
        if (source === "gpsApprox") {
          // Too rough to place a new toilet's pin: it is somewhere near, not placed (even a pin
          // kept earlier isn't replaced by this spot).
          movedByUserRef.current = false;
          setPlacedBy(null);
        } else {
          movedByUserRef.current = true;
          // Too far out to place it: it is placed once the user zooms in.
          setPlacedBy(z >= MIN_CONFIRM_ZOOM ? source : null);
        }
      } else {
        setJump(source === "gpsApprox" ? "gps" : source);
      }
      // The jump's own "Map moved to …" message ends with the line (see announceJump).
      jumpLineRef.current = {
        line: centre ? lineAt(centre) : null,
        placed: isAdd && placedByRef.current !== null,
      };
      return;
    }
    let message: string | null = null;
    if (move) {
      if (source === "user" && panned && !move.unmoved) {
        message = crossedBig
          ? bigMoveText(move, latest.current.canWriteDirectly)
          : `${move.label}.`;
      }
    } else if (movedByUserRef.current && z >= MIN_CONFIRM_ZOOM) {
      // Add flow: a pan (now or earlier) places the pin once the map stops at zoom 17 or closer.
      // Zooming alone never does: it zooms around the centre.
      if (!placedByRef.current) {
        setPlacedBy("pan");
        message = "Pin placed.";
      } else if (source === "user" && panned) {
        // Adjusted by hand after a search, "Use my location" or coordinates: the line's
        // "Check it's on the entrance." goes away, so say why.
        if (placedByRef.current !== "pan") message = "Pin placed.";
        setPlacedBy("pan");
      }
    }
    if (zoomedOut && source === "user") message = `${ZOOM_IN_LABEL}.`;
    if (message) announce(message);
  };

  useLayoutEffect(() => {
    if (!container.current || mapRef.current) return;
    const start = hasValidLocation(location)
      ? { lat: location.lat, lng: location.lng, zoom: PLACED_ZOOM }
      : resolveStartView(mode, initialView);
    const map = L.map(container.current, {
      zoomControl: false,
      // Dragging past the antimeridian jumps back to the main copy of the world, where nearby
      // toilets (drawn at -180..180) are.
      worldCopyJump: true,
      // Zooming (wheel, double-click, pinch, +/-) always keeps the centre, so it never moves the pin.
      scrollWheelZoom: "center",
      doubleClickZoom: "center",
      touchZoom: "center",
    }).setView([start.lat, start.lng], start.zoom);
    mapRef.current = map;
    setInteractive(map, phaseRef.current === "moving", container.current);

    // A resize (a phone rotated, a window or split screen resized) keeps the centre only to the
    // nearest pixel: Leaflet rounds half the map's size, which at zoom 14 is metres. Put the
    // exact centre back, so a resize is never taken for a pan (placing a new toilet's pin, or
    // "moving" an edited one by under a metre).
    if (typeof map.invalidateSize === "function") {
      const invalidateSize = map.invalidateSize.bind(map);
      map.invalidateSize = ((options?: Parameters<L.Map["invalidateSize"]>[0]) => {
        const before = map.getCenter();
        invalidateSize(options);
        const after = map.getCenter();
        // Not mid-drag or mid-zoom: resetting the view then would cut the gesture short.
        const busy =
          leafletDragRef.current || (map as unknown as { _animatingZoom?: boolean })._animatingZoom;
        if (!busy && (after.lat !== before.lat || after.lng !== before.lng)) {
          // `reset` (not in Leaflet's types) sets the view exactly: a plain setView would round
          // the shift to whole pixels, which is the problem being undone.
          const exactly = { reset: true, pan: { noMoveStart: true } } as L.ZoomPanOptions;
          moveMap("resize", () => map.setView(before, map.getZoom(), exactly));
        }
        return map;
      }) as L.Map["invalidateSize"];
    }
    L.control.zoom({ position: "topright" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    nearbyLayerRef.current = L.layerGroup().addTo(map);

    // No click/tap handler, ever: the pin is the map centre (while moving) or fixed (locked).
    // Nothing listens to "move" (every frame of a drag): the picker reads the map when it stops.
    const syncView = () => setZoom(map.getZoom());
    // Zooming keeps the centre only to the nearest pixel (Leaflet rounds the view to whole
    // pixels), which further out is metres. Put the exact centre back, so a zoom alone (the
    // +/− buttons, a wheel, a pinch, "Zoom in to place the pin") is never taken for a move.
    const restoreCentre = () => {
      const source = moveSourceRef.current;
      if (source !== null && source !== "zoom") return; // a jump or a sync sets its own centre
      if (leafletDragRef.current || mouseDragRef.current) return;
      const last = lastRawCentreRef.current;
      const lastZoom = lastZoomRef.current;
      if (!last || lastZoom === null) return;
      const now = map.getCenter();
      if (now.lat === last.lat && now.lng === last.lng) return;
      // More than a rounding (a box zoom): the map really moved.
      const pixel = metersPerPixel(last.lat, Math.min(lastZoom, map.getZoom()));
      if (distanceMeters(toLatLng(now), toLatLng(last)) > ZOOM_ROUNDING_PX * pixel) return;
      // `reset` (not in Leaflet's types) sets the view exactly, as for a resize below.
      const exactly = { reset: true, pan: { noMoveStart: true } } as L.ZoomPanOptions;
      moveMap("restore", () => map.setView(last, map.getZoom(), exactly));
    };
    map.on("zoomend", () => {
      syncView();
      restoreCentre();
    });
    map.on("movestart", () => {
      // The map didn't really move.
      if (moveSourceRef.current === "resize" || moveSourceRef.current === "restore") return;
      setInMotion(true);
      setPrompt(null);
      dismissSearchRef.current();
    });
    map.on("dragstart", () => {
      leafletDragRef.current = true;
    });
    map.on("dragend", () => {
      leafletDragRef.current = false;
    });
    map.on("moveend", () => {
      // Putting the centre back after a zoom: the zoom's own moveend follows.
      if (moveSourceRef.current === "restore") return;
      syncView();
      // Mid mouse drag (unlocking the locked map): it settles once, when the button comes up.
      if (mouseDragRef.current) return;
      setInMotion(false);
      const at = toLatLng(map.getCenter());
      const z = map.getZoom();
      const last = lastSettledRef.current;
      const panned = !last || distanceMeters(last, at) > NOT_MOVED_METERS;
      const lastZoom = lastZoomRef.current;
      const zoomedOut = lastZoom !== null && lastZoom >= MIN_CONFIRM_ZOOM && z < MIN_CONFIRM_ZOOM;
      lastSettledRef.current = at;
      lastRawCentreRef.current = map.getCenter();
      lastZoomRef.current = z;
      if (phaseRef.current === "moving") {
        onSettle(moveSourceRef.current ?? "user", panned, z, zoomedOut);
      }
      setSettled({ centre: at, zoom: z });
      scheduleNearby();
    });
    syncView();
    const at = toLatLng(map.getCenter());
    lastSettledRef.current = at;
    lastRawCentreRef.current = map.getCenter();
    lastZoomRef.current = map.getZoom();
    setSettled({ centre: at, zoom: map.getZoom() });
    onMapReadyRef.current?.(map);
    return () => {
      onMapReadyRef.current?.(null);
      if (nearbyTimerRef.current) clearTimeout(nearbyTimerRef.current);
      if (lockedTimerRef.current) clearTimeout(lockedTimerRef.current);
      nearbyAbortRef.current?.abort();
      map.remove();
      mapRef.current = null;
      pinRef.current = null;
      ghostRef.current = null;
      nearbyLayerRef.current = null;
    };
  }, []);

  // ── Phase: locked preview vs moving ──────────────────────────

  const showGhost =
    hasValidLocation(originalLocation) &&
    (phase === "moving" || shouldOfferLocationReset(originalLocation, location));

  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const moving = phase === "moving";
    setInteractive(map, moving, container.current);
    if (moving) {
      scheduleNearby();
    } else {
      clearNearby();
      setGeo({ kind: "idle" });
    }
    onMovingChangeRef.current?.(moving);
  }, [phase]);

  // The locked pin follows the kept location; the view re-centres on it.
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (phase === "moving" || !hasValidLocation(location)) {
      pinRef.current?.remove();
      pinRef.current = null;
      return;
    }
    const at: [number, number] = [location.lat, location.lng];
    if (pinRef.current) {
      pinRef.current.setLatLng(at);
    } else {
      pinRef.current = L.marker(at, {
        icon: makeIcon("default"),
        interactive: false,
        keyboard: false,
      }).addTo(map);
    }
    const centreNow = map.getCenter();
    // Also when the map is on another copy of the world (centre 185 for a pin at -175): the pin
    // would be off screen there. The jump back looks like no move at all.
    if (
      distanceMeters(toLatLng(centreNow), location) > NOT_MOVED_METERS ||
      Math.abs(centreNow.lng - location.lng) > 180
    ) {
      moveMap("sync", () =>
        map.setView(at, Math.max(map.getZoom(), PLACED_ZOOM), { animate: false }),
      );
    }
  }, [phase, location?.lat, location?.lng]);

  // The ghost pin marks the saved location while it is not where the toilet is going.
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!showGhost || !originalLocation) {
      ghostRef.current?.remove();
      ghostRef.current = null;
      return;
    }
    const at: [number, number] = [originalLocation.lat, originalLocation.lng];
    if (ghostRef.current) {
      ghostRef.current.setLatLng(at);
    } else {
      ghostRef.current = L.marker(at, {
        icon: makeIcon("muted"),
        interactive: false,
        keyboard: false,
        zIndexOffset: -1000,
      }).addTo(map);
    }
  }, [showGhost, originalLocation?.lat, originalLocation?.lng]);

  // Re-sync the coordinate box only when the location changed for another reason (a kept
  // move, a reset, a rebase), never over text the user is still typing.
  useEffect(() => {
    if (coordDirtyRef.current) return;
    setCoordText(formatCoordinates(hasValidLocation(location) ? location : null));
    setCoordError(null);
  }, [location?.lat, location?.lng]);

  // Move focus where an action said it should go, as soon as the DOM has caught up.
  useLayoutEffect(() => {
    const anchorTop = anchorTopRef.current;
    anchorTopRef.current = null;
    const target = pendingFocusRef.current;
    if (target) {
      pendingFocusRef.current = null;
      const el =
        target === "map"
          ? container.current
          : target === "search"
            ? document.getElementById(ids.search)
            : rootRef.current?.querySelector<HTMLElement>(`[data-focus="${target}"]`);
      el?.focus(anchorTop !== null || target === "search" ? { preventScroll: true } : undefined);
    }
    // Change location adds the search box above the map: scroll by as much, so the map stays
    // under the user's finger (WebKit has no scroll anchoring; where the browser already kept
    // it in place, there is nothing left to do).
    const box = anchorTop !== null ? container.current?.getBoundingClientRect() : null;
    if (box && anchorTop !== null) {
      const shift = box.top - anchorTop;
      if (Math.abs(shift) >= 1 && typeof window.scrollBy === "function") window.scrollBy(0, shift);
    }
    // Then (Change location only, not a drag that unlocked the map) bring the map's top and
    // the buttons under it into view together: on a phone "Use this location" would otherwise
    // be under the form's sticky Save bar (the buttons' scroll-margin-bottom clears it).
    if (revealRef.current && phaseRef.current === "moving") {
      revealRef.current = false;
      const wrap = container.current?.parentElement;
      const actions = actionsRef.current;
      if (typeof wrap?.scrollIntoView === "function") wrap.scrollIntoView({ block: "nearest" });
      if (typeof actions?.scrollIntoView === "function") {
        actions.scrollIntoView({ block: "nearest" });
      }
    }
    // After a jump: bring the map into view, so the user sees where the pin went. After typed
    // coordinates, only if "Show on map" (where focus is) stays on screen too.
    const revealMap = revealMapRef.current;
    revealMapRef.current = null;
    const wrap = container.current?.parentElement;
    if (revealMap && wrap && typeof wrap.scrollIntoView === "function") {
      if (revealMap === "always") {
        wrap.scrollIntoView({ block: "nearest" });
      } else {
        const top = wrap.getBoundingClientRect().top;
        const button = showOnMapRef.current?.getBoundingClientRect();
        const bar =
          Number.parseFloat(getComputedStyle(wrap).getPropertyValue("--form-action-bar-height")) ||
          0;
        if (top < 0 && button && button.bottom - top <= window.innerHeight - bar) {
          wrap.scrollIntoView({ block: "nearest" });
        }
      }
    }
  });

  // Tell the form about the spot the pin is on while it isn't kept yet: it counts as a change.
  useEffect(() => {
    const report = onPendingChangeRef.current;
    let pending: PendingLocation | null = null;
    let issue: PickerIssue | null = null;
    if (phase === "moving" && settled) {
      const candidate = assessCandidate({
        at: settled.centre,
        zoom: settled.zoom,
        current: hasValidLocation(location) ? location : null,
        original,
        placed: placedBy !== null,
        jump: jump !== null,
        promptOpen: prompt !== null,
        approximate: approximate !== null,
      });
      issue = candidateIssue(candidate, settled.zoom, prompt !== null);
      if (candidate.kind === "move") {
        const checked =
          !needsCheck(settled.centre) ||
          (!!checkedAt && distanceMeters(checkedAt, settled.centre) <= NOT_MOVED_METERS);
        pending = {
          location: { lat: round6(settled.centre.lat), lng: round6(settled.centre.lng) },
          keepable: candidate.issue === null,
          issue: candidate.issue,
          checked,
        };
      }
    }
    if (issue !== lastIssueRef.current) {
      lastIssueRef.current = issue;
      onIssueChangeRef.current?.(issue);
    }
    if (!report) return;
    const key = JSON.stringify(pending);
    if (key === lastPendingRef.current) return;
    lastPendingRef.current = key;
    report(pending);
  }, [
    phase,
    settled,
    placedBy,
    jump,
    prompt,
    approximate,
    checkedAt,
    location?.lat,
    location?.lng,
    original?.lat,
    original?.lng,
  ]);

  // ── Actions ──────────────────────────────────────────────────

  const showLockedMessage = () => {
    setLockedMessage(true);
    announce(LOCKED_MESSAGE);
    if (lockedTimerRef.current) clearTimeout(lockedTimerRef.current);
    lockedTimerRef.current = setTimeout(() => {
      lockedTimerRef.current = null;
      setLockedMessage(false);
    }, LOCKED_MESSAGE_MS);
  };

  const startMoving = (
    focus: FocusTarget = "map",
    { anchor = false, reveal = false }: { anchor?: boolean; reveal?: boolean } = {},
  ) => {
    setPrompt(null);
    setLockedMessage(false);
    setApproximate(null);
    pendingFocusRef.current = focus;
    movedByUserRef.current = false;
    if (anchor) anchorTopRef.current = container.current?.getBoundingClientRect().top ?? null;
    revealRef.current = reveal;
    const map = mapRef.current;
    if (map) {
      lastSettledRef.current = toLatLng(map.getCenter());
      lastRawCentreRef.current = map.getCenter();
    }
    const saved = originalNow();
    const current = currentLocation();
    wasBigRef.current = !!saved && !!current && describeMove(saved, current).big;
    // Adding: the next pan places the pin again (and says so), as it did the first time.
    if (!saved) setPlacedBy(null);
    if (geoRef.current.kind === "error") setGeo({ kind: "idle" });
    jumpPrefixRef.current = null;
    // Nothing is announced: focus moves to the map, whose name and description (the line) say
    // what to do. The last message is cleared, so it isn't left saying something stale.
    announce("");
    setPhaseNow("moving");
  };

  const finishMoving = ({ focus = true }: { focus?: boolean } = {}) => {
    setPrompt(null);
    jumpPrefixRef.current = null;
    setChecking(false);
    setJump(null);
    setApproximate(null);
    if (focus) pendingFocusRef.current = "movePin";
    setPhaseNow("locked");
  };

  const cancelMoving = () => {
    // Nothing was sent to the form while moving: the pin is still where it was.
    announce("Move cancelled.");
    finishMoving();
  };

  /**
   * Keep `target` in the form (exactly the original if it is back there) and lock the map.
   * Returns the location the form holds afterwards.
   */
  const commit = (
    target: LatLng,
    source: LocationChangeSource,
    { focus = true }: { focus?: boolean } = {},
  ): LatLng | null => {
    const current = currentLocation();
    const saved = originalNow();
    const emit = latest.current.onChange;
    let result = current;
    if (saved && distanceMeters(saved, target) <= NOT_MOVED_METERS) {
      if (!current || current.lat !== saved.lat || current.lng !== saved.lng) {
        emit(saved.lat, saved.lng, source); // unrounded, so the form sees no change at all
      }
      result = saved;
    } else if (!current || distanceMeters(current, target) > NOT_MOVED_METERS) {
      result = { lat: round6(target.lat), lng: round6(target.lng) };
      emit(result.lat, result.lng, source);
    }
    committedRef.current = result;
    // Kept automatically (carrying on with the form, or Save): kept silently; the review sheet
    // lists the move.
    if (source !== "auto") announce("Location set.");
    finishMoving({ focus });
    return result;
  };

  /**
   * Keep the pending move if it is safe to (the user carried on with the form, or pressed
   * Save), or say what needs answering first. Never keeps anything below zoom 17, a big move,
   * an unchecked jump while editing, or a pin with an open (or new) duplicate question.
   */
  const keep = async ({ save = false }: ResolveOptions = {}): Promise<PickerResolution> => {
    const map = mapRef.current;
    if (!map || phaseRef.current !== "moving") {
      return { kind: "ok", location: currentLocation(), source: null };
    }
    const target = toLatLng(map.getCenter());
    const z = map.getZoom();
    const candidate = assessCandidate({
      at: target,
      zoom: z,
      current: currentLocation(),
      original: originalNow(),
      placed: placedByRef.current !== null,
      jump: jumpRef.current !== null,
      promptOpen: promptRef.current !== null,
      approximate: approximateRef.current !== null,
    });
    if (candidate.kind === "same") {
      finishMoving({ focus: false });
      return { kind: "ok", location: currentLocation(), source: null };
    }
    if (candidate.kind === "move" && candidate.move?.unmoved) {
      // Back where it was saved: nothing to check, keep exactly the original.
      return { kind: "ok", location: commit(target, "auto", { focus: false }), source: "auto" };
    }
    if (z < MIN_CONFIRM_ZOOM) return { kind: "blocked", issue: "zoom" };
    if (candidate.kind === "move" && candidate.issue && candidate.issue !== "duplicate") {
      const jump = jumpRef.current;
      // Saving: typed coordinates or the device's position are kept for the form's own check.
      const saveChecksIt = save && candidate.issue === "jump" && !!jump && jump !== "search";
      if (!saveChecksIt) {
        return candidate.issue === "jump" && jump
          ? { kind: "blocked", issue: "jump", jump }
          : { kind: "blocked", issue: candidate.issue };
      }
    }
    const open = promptRef.current;
    if (open) return { kind: "blocked", issue: "duplicate", name: matchName(open.match) };
    if (needsCheck(target)) {
      const nearby = await nearbyFor(target);
      if (mapRef.current !== map) return { kind: "ok", location: currentLocation(), source: null };
      if (phaseRef.current !== "moving") {
        return { kind: "ok", location: currentLocation(), source: null };
      }
      // The map moved while we looked: start again from where it is now.
      if (distanceMeters(toLatLng(map.getCenter()), target) > NOT_MOVED_METERS) {
        return keep({ save });
      }
      const asked = promptRef.current;
      if (asked) return { kind: "blocked", issue: "duplicate", name: matchName(asked.match) };
      const match = matchAt(target, nearby);
      if (match) {
        showPrompt(match, target, false);
        return { kind: "blocked", issue: "duplicate", name: matchName(match) };
      }
    }
    if (candidate.kind === "unplaced") {
      const accuracy = approximateRef.current;
      return accuracy !== null ? { kind: "unplaced", accuracy } : { kind: "unplaced" };
    }
    const kept = commit(target, "auto", { focus: false });
    return { kind: "ok", location: kept, source: "auto" };
  };

  /** One keep at a time: moving on and pressing Save often happen together. */
  const keepOnce = (options: ResolveOptions = {}): Promise<PickerResolution> => {
    const inFlight = keepInFlightRef.current;
    if (inFlight) {
      // Save pressed while moving on was still keeping: a jump that blocked that keep is
      // Save's to check, so ask again for Save.
      if (!options.save) return inFlight;
      return inFlight.then((result) =>
        result.kind === "blocked" && result.issue === "jump" ? keepOnce(options) : result,
      );
    }
    const next = keep(options).finally(() => {
      if (keepInFlightRef.current === next) keepInFlightRef.current = null;
    });
    keepInFlightRef.current = next;
    return next;
  };

  // Moving on to another question (focus or a click outside the picker) keeps a safe move.
  useEffect(() => {
    if (phase !== "moving") return;
    // Outside the picker, and not around it either: WebKit focuses the nearest focusable
    // ancestor (the question's wrapper) when a button inside the picker is tapped.
    const outside = (target: EventTarget | null) => {
      const root = rootRef.current;
      return target instanceof Node && !!root && !root.contains(target) && !target.contains(root);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (outside(event.target)) keepOnce();
    };
    const onClick = (event: MouseEvent) => {
      if (outside(event.target)) keepOnce();
    };
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [phase]);

  // Touching the locked map explains the lock. With a mouse, dragging it unlocks it and keeps
  // panning (as the old map did); a tap or click never moves anything.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    let gesture: {
      id: number;
      x: number;
      y: number;
      lastX: number;
      lastY: number;
      mouse: boolean;
      moved: boolean;
      unlocked: boolean;
      warned: boolean;
    } | null = null;
    const onDown = (event: PointerEvent) => {
      if (phaseRef.current !== "locked" || event.button !== 0 || event.isPrimary === false) return;
      if (event.target instanceof Element && event.target.closest(".leaflet-control")) return;
      gesture = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        mouse: event.pointerType === "mouse" && isDesktopPointer(),
        moved: false,
        unlocked: false,
        warned: false,
      };
    };
    const onMove = (event: PointerEvent) => {
      const g = gesture;
      if (!g || event.pointerId !== g.id) return;
      const dx = event.clientX - g.x;
      const dy = event.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      g.moved = true;
      if (g.mouse) {
        event.preventDefault(); // no text selection while dragging
        if (!g.unlocked) {
          g.unlocked = true;
          startMoving("map", { anchor: true });
          // Its pans fire no movestart: dim the line until the drag's moveend (finishDrag).
          setInMotion(true);
        }
        const map = mapRef.current;
        // Each step fires a moveend: the drag settles once, when it ends (see finishDrag).
        mouseDragRef.current = true;
        map?.panBy([g.lastX - event.clientX, g.lastY - event.clientY], {
          animate: false,
          noMoveStart: true,
        });
        g.lastX = event.clientX;
        g.lastY = event.clientY;
      } else if (!g.warned && Math.abs(dx) > Math.abs(dy)) {
        // Sideways: an attempt to move the map (a vertical swipe scrolls the page instead).
        g.warned = true;
        showLockedMessage();
      }
    };
    /** The mouse drag that unlocked the map is over: it comes to rest, once. */
    const finishDrag = (g: NonNullable<typeof gesture>) => {
      if (!g.unlocked || !mouseDragRef.current) return;
      mouseDragRef.current = false;
      mapRef.current?.fire("moveend");
    };
    const onUp = (event: PointerEvent) => {
      const g = gesture;
      if (!g || event.pointerId !== g.id) return;
      gesture = null;
      if (!g.moved) showLockedMessage();
      finishDrag(g);
    };
    const onCancel = () => {
      const g = gesture;
      gesture = null; // the browser took over: the page is scrolling
      if (g) finishDrag(g);
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, []);

  const confirm = async () => {
    const map = mapRef.current;
    if (!map || checking) return;
    if (Date.now() < guardUntilRef.current) return; // just pressed as "Zoom in to place the pin"
    if (map.getZoom() < MIN_CONFIRM_ZOOM) return;
    const target = toLatLng(map.getCenter());
    // Not moved at all: there is nothing new to check against.
    if (!needsCheck(target)) {
      commit(target, "confirmed");
      return;
    }
    setChecking(true);
    const nearby = await nearbyFor(target);
    setChecking(false);
    if (phaseRef.current !== "moving" || mapRef.current !== map) return;
    // The user moved on while we looked: they'll confirm again from the new spot.
    if (distanceMeters(toLatLng(map.getCenter()), target) > NOT_MOVED_METERS) return;
    const match = matchAt(target, nearby);
    if (match) {
      pendingFocusRef.current = "prompt";
      showPrompt(match, target, true);
      return;
    }
    commit(target, "confirmed");
  };

  /** "No, this is a different toilet": remembered for that toilet, never asked about again. */
  const notTheSame = () => {
    const open = promptRef.current;
    if (!open) return;
    dismissedRef.current.add(open.match.loo.id);
    if (open.explicit) {
      commit(open.target, "confirmed");
      return;
    }
    setCheckedAt(open.target);
    setPrompt(null);
    pendingFocusRef.current = "confirm";
    announce("Noted: it's a different toilet.");
  };

  /** Put the pin back where it was saved, straight away, from either phase. */
  const resetToOriginal = () => {
    const map = mapRef.current;
    const saved = originalNow();
    const current = currentLocation();
    const emit = latest.current.onChange;
    if (!map || !saved) return;
    setPrompt(null);
    // Unrounded, so the form sees no location change at all.
    if (!current || current.lat !== saved.lat || current.lng !== saved.lng) {
      emit(saved.lat, saved.lng, "reset");
    }
    committedRef.current = saved;
    moveMap("reset", () =>
      map.setView([saved.lat, saved.lng], Math.max(map.getZoom(), PLACED_ZOOM), {
        animate: false,
      }),
    );
    announce("The pin is back at the original location.");
    if (phaseRef.current === "moving") {
      finishMoving(); // focus goes to Change location
    } else {
      // The focused Reset button is about to disappear: keep focus in the picker.
      pendingFocusRef.current = "movePin";
    }
  };

  const zoomIn = () => {
    const map = mapRef.current;
    if (!map) return;
    guardUntilRef.current = Date.now() + ZOOM_IN_GUARD_MS;
    moveMap("zoom", () => map.setZoom(MIN_CONFIRM_ZOOM));
    pendingFocusRef.current = "confirm";
  };

  /**
   * Announce a jump (search, "Use my location", coordinates), once: where the map went, then
   * what the line under it now says. `where`: "High Street, Testville", "your location"…
   */
  const announceJump = (where: string) => {
    const jumped = jumpLineRef.current;
    jumpLineRef.current = null;
    if (jumped?.placed) {
      jumpPrefixRef.current = `Pin placed at ${where}.`;
      announce(jumpAddAnnouncement(where));
      return;
    }
    jumpPrefixRef.current = `Map moved to ${where}.`;
    const line = jumped?.line;
    announce(line ? `Map moved to ${where}. ${line.text}` : `Map moved to ${where}.`);
  };

  const selectSuggestion = (s: (typeof search.suggestions)[number]) => {
    jumpLineRef.current = null;
    moveMap("search", () => search.handleSuggestionSelect(s));
    searchLabelRef.current = s.label;
    // Focus stays in the search box (a result button just went away), and the map comes into
    // view.
    pendingFocusRef.current = "search";
    revealMapRef.current = "always";
    announceJump(s.label);
  };

  const geolocation = typeof navigator !== "undefined" ? navigator.geolocation : undefined;

  const locateMe = () => {
    if (!geolocation || geoRef.current.kind === "locating") return;
    setGeo({ kind: "locating" });
    try {
      geolocation.getCurrentPosition(
        (position) => {
          const map = mapRef.current;
          if (!map) return;
          const { latitude, longitude, accuracy } = position.coords;
          // Anywhere in the world is fine; exactly 0,0 is a broken fix, not a position.
          if (isNullIsland(latitude, longitude)) {
            setGeo({ kind: "error", message: GEO_FAILED });
            return;
          }
          if (phaseRef.current !== "moving") startMoving(null);
          setGeo({ kind: "idle" });
          const approximate = Number.isFinite(accuracy) && accuracy > APPROXIMATE_FIX_METERS;
          // A rough fix never places a new toilet's pin, nor replaces one kept before.
          setApproximate(approximate ? accuracy : null);
          jumpLineRef.current = null;
          // Focus stays on "Use my location".
          moveMap(approximate ? "gpsApprox" : "gps", () =>
            map.setView([latitude, longitude], Math.max(map.getZoom(), FOCUS_ZOOM), {
              animate: false,
            }),
          );
          announceJump("your location");
        },
        (error) => {
          // The map was locked while it looked (Cancel move, Use this location): nothing to
          // say, and no old error left for the next Change location.
          if (phaseRef.current !== "moving") {
            setGeo({ kind: "idle" });
            return;
          }
          setGeo({ kind: "error", message: geolocationErrorMessage(error) });
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
      );
    } catch {
      setGeo({ kind: "error", message: geolocationErrorMessage({}) });
    }
  };

  const showCoordinates = () => {
    const map = mapRef.current;
    const text = coordText.trim();
    const parsed = parseCoordinates(text, {
      acceptAsTyped: text !== "" && text === coordGuessRefusedRef.current,
    });
    coordGuessRefusedRef.current = !parsed.ok && parsed.usableAsTyped ? text : null;
    if (!parsed.ok) {
      setCoordError(parsed.error);
      return;
    }
    setCoordError(null);
    coordDirtyRef.current = false;
    if (!map) return;
    if (phaseRef.current !== "moving") startMoving(null);
    setPrompt(null);
    // Focus stays on Show on map; the map comes into view if the button stays in view too.
    revealMapRef.current = "ifButtonFits";
    jumpLineRef.current = null;
    moveMap("coords", () =>
      map.setView([parsed.lat, parsed.lng], Math.max(map.getZoom(), FOCUS_ZOOM), {
        animate: false,
      }),
    );
    announceJump(formatCoordinates(parsed));
  };

  // ── The form's handle ────────────────────────────────────────

  useLayoutEffect(() => {
    if (!controllerRef) return;
    controllerRef.current = {
      resolve: keepOnce,
      placeHere: () => {
        const map = mapRef.current;
        if (!map) return null;
        if (phaseRef.current !== "moving") return currentLocation();
        setPlacedBy(placedByRef.current ?? "pan");
        return commit(toLatLng(map.getCenter()), "confirmed", { focus: false });
      },
      focusMap: () => {
        if (phaseRef.current !== "moving") {
          startMoving("map");
          return;
        }
        container.current?.focus();
      },
      fixIssue: (issue) => {
        if (phaseRef.current !== "moving") return;
        const promptEl = rootRef.current?.querySelector<HTMLElement>('[data-focus="prompt"]');
        if (issue === "zoom") {
          if ((mapRef.current?.getZoom() ?? MIN_CONFIRM_ZOOM) < MIN_CONFIRM_ZOOM) zoomIn();
          else confirmButton()?.focus();
        } else if (issue === "duplicate") {
          promptEl?.focus();
        } else {
          // "Use this location" (a big move or a jump); the question when one is open in its
          // place.
          (confirmButton() ?? promptEl)?.focus();
        }
      },
    };
  });
  useEffect(
    () => () => {
      if (controllerRef) controllerRef.current = null;
    },
    [],
  );

  // ── Render ───────────────────────────────────────────────────

  const moving = phase === "moving";
  const hasLocation = hasValidLocation(location);
  /** Where the map came to rest while moving: everything under the map is about this spot. */
  const view = moving ? settled : null;
  /** The centre pin is hollow while the map is too far out (follows the zoom as it changes). */
  const pinHollow = moving && zoom < MIN_CONFIRM_ZOOM;
  const zoomTooFar = !!view && view.zoom < MIN_CONFIRM_ZOOM;
  /** Editing: from the saved spot to where the map stopped (moving), or to the kept spot (locked). */
  const move = !original
    ? null
    : moving
      ? view
        ? describeMove(original, view.centre)
        : null
      : hasLocation
        ? describeMove(original, location)
        : null;
  /** The kept spot is not the saved one: "Reset to original location" (while moving or locked). */
  const showReset = shouldOfferLocationReset(original, location);
  const liveCandidate = view
    ? assessCandidate({
        at: view.centre,
        zoom: view.zoom,
        current: hasLocation ? location : null,
        original,
        placed: placedBy !== null,
        jump: jump !== null,
        promptOpen: prompt !== null,
        approximate: approximate !== null,
      })
    : null;
  const placed = hasLocation || placedBy !== null;
  /** Something has to be answered before the pin can be kept where it is. */
  const liveIssue =
    liveCandidate && view ? candidateIssue(liveCandidate, view.zoom, prompt !== null) : null;
  /** Save was blocked by what is on screen now (the form's error summary lists it). */
  const blocked = moving && blockedIssue !== null && blockedIssue === liveIssue;
  const lineState: LineState = {
    mode: addFlow ? "add" : "edit",
    moving,
    move,
    placedBy: liveCandidate?.kind === "move" ? placedBy : null,
    jump,
    approximate,
    geoError: geo.kind === "error" ? geo.message : null,
    canWriteDirectly,
    blocked: blocked && (liveIssue === "bigMove" || liveIssue === "jump"),
    promptOpen: prompt !== null,
  };
  const line = lineFor(lineState);
  const nearbyCount = nearbyShown.active + nearbyShown.removed;

  const promptBlocked = blocked && liveIssue === "duplicate";
  const renderPrompt = () => {
    if (!prompt) return null;
    const { match } = prompt;
    const distance = formatDistance(match.distance);
    const name = match.loo.name ?? "an unnamed toilet";
    return (
      // A group (fieldset) named by its question, focused when it appears.
      <fieldset
        class={styles.prompt}
        // Save was blocked by it: it is the location's inline error.
        id={promptBlocked ? LOCATION_ERROR_ID : undefined}
        aria-labelledby={ids.prompt}
        tabIndex={-1}
        data-focus="prompt"
      >
        <Notice
          tone={promptBlocked ? "error" : "info"}
          size="compact"
          announce="off"
          title={
            <span id={ids.prompt}>
              {match.kind === "active" ? (
                <>
                  There's already a toilet {distance} away: <strong>{name}</strong>. Is it the same
                  one?
                </>
              ) : (
                <>
                  A removed toilet was recorded {distance} away. Is this the same toilet, back
                  again?
                </>
              )}
            </span>
          }
          actions={
            <>
              {match.kind === "active" ? (
                onEditExisting ? (
                  <Button
                    htmlElement="button"
                    type="button"
                    variant="primary"
                    onClick={() => onEditExisting(match.loo.id)}
                  >
                    Edit that toilet
                  </Button>
                ) : (
                  <Button
                    htmlElement="a"
                    variant="primary"
                    href={`/loos/${encodeURIComponent(match.loo.id)}/edit`}
                  >
                    Edit that toilet
                  </Button>
                )
              ) : onRestoreExisting ? (
                <Button
                  htmlElement="button"
                  type="button"
                  variant="primary"
                  onClick={() => onRestoreExisting(match.loo.id)}
                >
                  Restore it
                </Button>
              ) : (
                <Button
                  htmlElement="a"
                  variant="primary"
                  href={`/loos/${encodeURIComponent(match.loo.id)}`}
                >
                  Restore it
                </Button>
              )}
              <Button htmlElement="button" type="button" variant="secondary" onClick={notTheSame}>
                No, this is a different toilet
              </Button>
            </>
          }
        />
      </fieldset>
    );
  };

  const mapWrapClass = [styles.mapWrap, moving ? styles.mapWrapMoving : styles.mapWrapLocked]
    .filter(Boolean)
    .join(" ");
  const showKey = moving && nearbyCount > 0;
  const describedBy = line ? LINE_ID : undefined;

  /** The one line under the map: plain text, or a compact warning / error Notice. */
  const renderLine = () => {
    if (!line) return null;
    // The inline error for a blocked Save carries the error id; a geolocation error is an alert.
    const text =
      line.tone === "error" && !line.alert ? (
        <span id={LOCATION_ERROR_ID}>{line.text}</span>
      ) : (
        line.text
      );
    return (
      <div
        id={LINE_ID}
        class={styles.line}
        data-tone={line.tone}
        // Mid-drag the line keeps its last text, dimmed, until the map stops.
        data-busy={moving && inMotion ? "true" : undefined}
      >
        {line.tone === "plain" ? (
          <p class={styles.lineText}>{text}</p>
        ) : (
          <Notice
            // A new node for an alert: an existing one that only gains role=alert isn't
            // reliably read out.
            key={line.alert ? "alert" : line.tone}
            tone={line.tone}
            size="compact"
            announce={line.alert ? "assertive" : "off"}
          >
            {text}
          </Notice>
        )}
      </div>
    );
  };

  const actions = moving && (
    <div class={styles.actions} ref={actionsRef}>
      {/* While the duplicate question is open, its answers take the place of this button. */}
      {!prompt && (
        <Button
          htmlElement="button"
          type="button"
          // Adding, it is optional (carrying on with the form keeps the pin), so it doesn't
          // look like a step everyone must take; it is the answer when something blocks.
          variant={addFlow && !zoomTooFar && liveIssue === null ? "secondary" : "primary"}
          data-focus="confirm"
          onClick={zoomTooFar ? zoomIn : confirm}
          disabled={checking}
        >
          {zoomTooFar ? ZOOM_IN_LABEL : checking ? "Checking…" : "Use this location"}
        </Button>
      )}
      {hasLocation && (
        <Button htmlElement="button" type="button" variant="secondary" onClick={cancelMoving}>
          Cancel move
        </Button>
      )}
      {showReset && (
        <button type="button" class={styles.linkButton} onClick={resetToOriginal}>
          Reset to original location
        </button>
      )}
      {move?.big && view && (
        <a
          class={styles.link}
          href={addToiletHref({ lat: view.centre.lat, lng: view.centre.lng, zoom: view.zoom })}
        >
          Add as a new toilet instead
        </a>
      )}
    </div>
  );

  return (
    <div
      class={styles.root}
      data-phase={phase}
      data-placed={placed ? "true" : undefined}
      ref={rootRef}
    >
      {moving && (
        <div class={styles.toolbar}>
          <label class={styles.label} for={ids.search}>
            Search for a place
          </label>
          <div class={styles.searchRow}>
            <div
              class={styles.search}
              ref={searchRef}
              onFocusOut={(e) => {
                // Tabbing out of the search box (and its results) closes them.
                const next = e.relatedTarget;
                if (next instanceof Node && !searchRef.current?.contains(next)) search.dismiss();
              }}
            >
              <InputField
                id={ids.search}
                type="search"
                class={styles.input}
                // Place search (/api/geocode) only covers Great Britain (the no-results message
                // says so); the map is worldwide.
                placeholder="Place or postcode"
                value={search.query}
                autoComplete="off"
                aria-describedby={ids.searchStatus}
                onInput={(e) => search.handleSearchInput((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    // Never submit the surrounding form from here. The keyboard's Go / Search
                    // key picks the first result, or searches now if there are none yet.
                    e.preventDefault();
                    const first = search.suggestions[0];
                    if (first) selectSuggestion(first);
                    else search.searchNow();
                  } else if (e.key === "Escape" && searchOpen) {
                    e.preventDefault();
                    search.dismiss();
                  }
                }}
              />
              <p id={ids.searchStatus} class={styles.searchStatus} role="status" aria-live="polite">
                {search.isSearching
                  ? "Searching…"
                  : search.noResults
                    ? "No places found. Search covers Great Britain only. Elsewhere, move the map or enter coordinates."
                    : search.failed
                      ? "Place search isn't working right now. Try again in a moment."
                      : search.awaitingSubmit
                        ? "Press Enter to search for places."
                        : ""}
              </p>
              {searchOpen && (
                <div class={styles.suggestions}>
                  <ul class={styles.suggestionList} aria-label="Search results">
                    {search.suggestions.map((s) => (
                      <li key={`${s.label}@${s.lat},${s.lng}`}>
                        <button
                          type="button"
                          class={styles.suggestion}
                          onClick={() => selectSuggestion(s)}
                        >
                          {s.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <PlaceSearchAttribution
                    attribution={search.attribution}
                    class={styles.searchAttribution}
                  />
                </div>
              )}
            </div>
            {geolocation && (
              // In the search box's row: one compact line above the map, so on a phone the map
              // and "Use this location" fit on screen together. aria-disabled, not disabled,
              // while locating: focus stays on it.
              <button
                type="button"
                class={styles.locate}
                onClick={locateMe}
                aria-disabled={geo.kind === "locating" ? "true" : undefined}
                aria-label={geo.kind === "locating" ? "Finding you…" : "Use my location"}
                title="Use my location"
              >
                <LocateIcon />
              </button>
            )}
          </div>
        </div>
      )}

      <div class={mapWrapClass}>
        {/* The container's class must never change after mount: Leaflet adds its own classes
            (leaflet-container: overflow hidden; leaflet-touch-drag: touch-action none) to it,
            and a changed `class` prop would make Preact overwrite them. */}
        <div
          class={styles.map}
          ref={container}
          role="application"
          aria-roledescription="map"
          aria-label={moving ? MOVING_MAP_LABEL : LOCKED_MAP_LABEL}
          aria-describedby={describedBy}
          tabIndex={moving ? 0 : -1}
        />
        {moving && (
          <>
            <span
              class={pinHollow ? `${styles.centrePin} ${styles.centrePinHollow}` : styles.centrePin}
              aria-hidden="true"
              data-hollow={pinHollow ? "true" : undefined}
            >
              <span
                class={styles.centrePinIcon}
                dangerouslySetInnerHTML={{
                  __html: pinHollow ? HOLLOW_PIN_SVG : getIconString("default"),
                }}
              />
            </span>
            <span class={styles.centreDot} aria-hidden="true" />
          </>
        )}
        {showKey && (
          // What the grey dots are (the duplicate question covers a toilet right by the pin).
          <span class={styles.mapKey} aria-hidden="true">
            {nearbyShown.active > 0 && (
              <span class={styles.mapKeyItem}>
                <span class={styles.mapKeyDot} />
                Other toilets
              </span>
            )}
            {nearbyShown.removed > 0 && (
              <span class={styles.mapKeyItem}>
                <span class={`${styles.mapKeyDot} ${styles.mapKeyDotRemoved}`} />
                Removed
              </span>
            )}
          </span>
        )}
        {!moving && (
          <>
            <div class={styles.mapActions}>
              <Button
                htmlElement="button"
                type="button"
                variant="primary"
                class={styles.movePin}
                data-focus="movePin"
                aria-describedby={describedBy}
                onClick={() => startMoving("map", { anchor: true, reveal: true })}
              >
                {CHANGE_LOCATION_LABEL}
              </Button>
            </div>
            {lockedMessage && (
              <p class={styles.lockedMessage} aria-hidden="true">
                {LOCKED_MESSAGE}
              </p>
            )}
          </>
        )}
      </div>

      <div class={styles.srOnly} role="status" aria-live="polite">
        {announcement.text && <span key={announcement.n}>{announcement.text}</span>}
      </div>

      {(line || (moving && prompt) || actions || (!moving && showReset)) && (
        <div class={styles.panel}>
          {renderLine()}

          {moving && renderPrompt()}

          {actions}

          {!moving && showReset && (
            <div class={styles.actions}>
              <button type="button" class={styles.linkButton} onClick={resetToOriginal}>
                Reset to original location
              </button>
            </div>
          )}
        </div>
      )}

      <details class={styles.coords}>
        <summary class={styles.coordsSummary}>Enter coordinates</summary>
        <div class={styles.coordsBody}>
          <label class={styles.label} for={ids.coords}>
            Latitude, longitude
          </label>
          <p id={ids.coordsHint} class={styles.hint}>
            For example 51.5034, -0.1276. You can also paste a Google Maps link.
          </p>
          <div class={styles.coordsRow} ref={showOnMapRef}>
            <InputField
              id={ids.coords}
              type="text"
              class={styles.input}
              autoComplete="off"
              spellcheck={false}
              value={coordText}
              aria-invalid={coordError ? "true" : undefined}
              aria-describedby={
                coordError ? `${ids.coordsError} ${ids.coordsHint}` : ids.coordsHint
              }
              onInput={(e) => {
                coordDirtyRef.current = true;
                setCoordText((e.target as HTMLInputElement).value);
                if (coordError) setCoordError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault(); // never submit the surrounding form from here
                  showCoordinates();
                }
              }}
            />
            <Button
              htmlElement="button"
              type="button"
              variant="secondary"
              onClick={showCoordinates}
            >
              Show on map
            </Button>
          </div>
          {coordError && (
            <p id={ids.coordsError} class={styles.error} role="alert">
              {coordError}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
