import { useEffect, useRef, useState } from "preact/hooks";

/** Where the viewer is, from the browser's geolocation. */
export interface UserLocation {
  lat: number;
  lng: number;
  /** Radius of uncertainty in metres, when the browser reports one. */
  accuracy?: number;
}

export const GEOLOCATION_UNSUPPORTED = "Your browser can't share your location.";
export const GEOLOCATION_DENIED =
  "Location access is blocked. Allow it in your browser settings, or search for a place.";
export const GEOLOCATION_FAILED =
  "We couldn't find your location. Try again, or search for a place.";

/** The message for a geolocation error (code 1 is PERMISSION_DENIED). */
export function geolocationErrorMessage(error: { code?: number } | null | undefined): string {
  return error?.code === 1 ? GEOLOCATION_DENIED : GEOLOCATION_FAILED;
}

/** A usable fix from a GeolocationPosition, or null. */
export function toUserLocation(position: {
  coords: { latitude: number; longitude: number; accuracy?: number | null };
}): UserLocation | null {
  const { latitude, longitude, accuracy } = position.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return {
    lat: latitude,
    lng: longitude,
    ...(typeof accuracy === "number" && Number.isFinite(accuracy) ? { accuracy } : {}),
  };
}

export const WATCH_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  maximumAge: 30_000,
  timeout: 20_000,
};

/**
 * The one retry's options: many desktops can't get a high-accuracy fix but can get this. A
 * coarse lookup answers quickly or not at all, so it gets a shorter timeout: the button shows
 * nothing while it waits, and the error then comes within 30s at most, not 40s.
 */
export const COARSE_WATCH_OPTIONS: PositionOptions = {
  ...WATCH_OPTIONS,
  enableHighAccuracy: false,
  timeout: 10_000,
};

/** TIMEOUT and POSITION_UNAVAILABLE: worth one more try. PERMISSION_DENIED (1) never is. */
const RETRYABLE_CODES = new Set([2, 3]);

/**
 * Tracks the viewer's location once they ask for it ("Find a toilet near me"): the first call
 * to `locate` starts watching (so the "you are here" dot follows them and the panel can show
 * distances), and each call hands the next fix — or the current one, if already known — to
 * its `onFix` (to centre the map). Nothing is requested until `locate` is called.
 *
 * The watch asks for high accuracy. If that times out or finds nothing before the first fix,
 * it is replaced once by a watch without high accuracy before the error is shown; the next
 * `locate` after an error asks for high accuracy again.
 */
export function useUserLocation() {
  const [location, setLocation] = useState<UserLocation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const locationRef = useRef<UserLocation | null>(null);
  const watchIdRef = useRef<number | null>(null);
  const onNextFixRef = useRef<((location: UserLocation) => void) | null>(null);

  useEffect(
    () => () => {
      if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    },
    [],
  );

  const locate = (onFix?: (location: UserLocation) => void) => {
    setError(null);
    const geolocation = typeof navigator !== "undefined" ? navigator.geolocation : undefined;
    if (!geolocation) {
      setError(GEOLOCATION_UNSUPPORTED);
      return;
    }
    if (locationRef.current && watchIdRef.current !== null) {
      onFix?.(locationRef.current);
      return;
    }
    onNextFixRef.current = onFix ?? null;
    if (watchIdRef.current !== null) return;
    const watch = (options: PositionOptions, canRetry: boolean) => {
      watchIdRef.current = geolocation.watchPosition(
        (position) => {
          const fix = toUserLocation(position);
          if (!fix) return;
          locationRef.current = fix;
          setLocation(fix);
          setError(null);
          const next = onNextFixRef.current;
          onNextFixRef.current = null;
          next?.(fix);
        },
        (positionError) => {
          // Denied: stop asking. Otherwise keep the last fix (if any) and keep watching.
          if (positionError.code !== 1 && locationRef.current) {
            onNextFixRef.current = null;
            return;
          }
          if (watchIdRef.current !== null) geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
          // No fix yet: try once more without high accuracy (onNextFix still waits for it).
          if (canRetry && RETRYABLE_CODES.has(positionError.code)) {
            watch(COARSE_WATCH_OPTIONS, false);
            return;
          }
          onNextFixRef.current = null;
          locationRef.current = null;
          setLocation(null);
          setError(geolocationErrorMessage(positionError));
        },
        options,
      );
    };
    watch(WATCH_OPTIONS, true);
  };

  /** Hides the error message. Nothing else changes: a later failure shows its message again. */
  const dismissError = () => setError(null);

  return { location, error, locate, dismissError };
}
