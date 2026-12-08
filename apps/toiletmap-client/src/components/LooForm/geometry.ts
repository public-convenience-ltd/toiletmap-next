export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_METERS = 6_371_008.8;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance between two points in metres (haversine formula). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * True when both coordinates are finite WGS84 degrees: latitude -90 to 90, longitude -180 to
 * 180, edges included (what the API accepts).
 */
export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** Initial great-circle bearing from `from` to `to`, in degrees clockwise from north (0–360). */
export function bearingDegrees(from: LatLng, to: LatLng): number {
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const dLng = toRadians(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

export const COMPASS_POINTS = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
] as const;

export type CompassPoint = (typeof COMPASS_POINTS)[number];

/** The nearest of the eight compass points to a bearing (each covers a 45° sector). */
export function compassPoint(bearing: number): CompassPoint {
  const normalised = ((bearing % 360) + 360) % 360;
  return COMPASS_POINTS[Math.round(normalised / 45) % 8];
}

/**
 * How one part of the site writes a distance. The styles below differ, and each caller keeps
 * its own: geometry.test.ts has them side by side.
 */
export interface DistanceStyle {
  /** A space between the number and its unit ("8 m"), or none ("8m"). */
  unitSpace: boolean;
  /**
   * Kilometres: `fixed` always has one decimal place ("1.0 km", "12.4 km"); `trimmed` has one
   * under 10 km, without a trailing ".0", and none from 10 km ("1 km", "1.2 km", "12 km");
   * `rounded` rounds to 0.1 km arithmetically ("1 km", "1.3 km" for 1,250 m, "14.4 km").
   */
  km: "fixed" | "trimmed" | "rounded";
  /** Under a metre, this text instead of "0 m" or "1 m". */
  underOneMetre?: string;
  /** Write a negative distance as "0 m", rather than as nonsense (""). */
  negativeAsZero?: boolean;
  /** After the distance, e.g. " away". */
  suffix?: string;
}

/** "8 m", "1.2 km", "12 km", "under 1 m": the location picker and the review sheet. */
export const PICKER_DISTANCE: DistanceStyle = {
  unitSpace: true,
  km: "trimmed",
  underOneMetre: "under 1 m",
};

/** "40m", "350m", "1.2km": the toilet's panel, as the legacy panel wrote it. */
export const PANEL_DISTANCE: DistanceStyle = { unitSpace: false, km: "rounded" };

/** "8 m away", "1.0 km away": the nearby toilets in "Report a problem". */
export const NEARBY_LIST_DISTANCE: DistanceStyle = {
  unitSpace: true,
  km: "fixed",
  negativeAsZero: true,
  suffix: " away",
};

const KM_TEXT: Record<DistanceStyle["km"], (metres: number) => string> = {
  fixed: (metres) => (metres / 1000).toFixed(1),
  trimmed: (metres) => {
    const km = metres / 1000;
    return km < 10 ? km.toFixed(1).replace(/\.0$/, "") : String(Math.round(km));
  },
  rounded: (metres) => String(Math.round(metres / 100) / 10),
};

/** A distance in metres, written in `style`. Empty for nonsense (NaN, infinities). */
export function formatDistance(metres: number, style: DistanceStyle): string {
  if (!Number.isFinite(metres) || (metres < 0 && !style.negativeAsZero)) return "";
  const space = style.unitSpace ? " " : "";
  let text: string;
  if (style.underOneMetre && metres < 1) text = style.underOneMetre;
  else if (metres < 1000) text = `${Math.max(0, Math.round(metres))}${space}m`;
  else text = `${KM_TEXT[style.km](metres)}${space}km`;
  return `${text}${style.suffix ?? ""}`;
}
