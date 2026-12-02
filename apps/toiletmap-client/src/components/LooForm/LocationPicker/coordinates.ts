import type { LatLng } from "../geometry";

/**
 * A generous box around the UK (incl. Northern Ireland, Scilly, Shetland and the Channel Islands).
 * The map is worldwide: this only spots UK coordinates typed longitude first.
 */
export const UK_BOUNDS = { minLat: 49, maxLat: 61, minLng: -9, maxLng: 2.5 } as const;

export const isInUk = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= UK_BOUNDS.minLat &&
  lat <= UK_BOUNDS.maxLat &&
  lng >= UK_BOUNDS.minLng &&
  lng <= UK_BOUNDS.maxLng;

/** Finite WGS84 degrees: latitude -90 to 90, longitude -180 to 180 (what the API accepts). */
export const isValidLatLng = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/**
 * Exactly 0,0 ("Null Island", in the Gulf of Guinea): what an unset or broken location looks
 * like, never a real toilet. The API refuses it from everyone but admins.
 */
export const isNullIsland = (lat: number, lng: number): boolean => lat === 0 && lng === 0;

export type ParsedCoordinates =
  | { ok: true; lat: number; lng: number }
  | { ok: false; error: string };

export const COORDINATES_EXAMPLE = "51.5034, -0.1276";

const EMPTY_ERROR = `Enter a latitude and longitude, for example ${COORDINATES_EXAMPLE}.`;
const FORMAT_ERROR = `Enter the latitude, then the longitude, separated by a comma, for example ${COORDINATES_EXAMPLE}.`;
const SWAPPED_ERROR = `Those look the wrong way round. Enter the latitude first, for example ${COORDINATES_EXAMPLE}.`;
const OUT_OF_RANGE_ERROR =
  "Those coordinates aren't valid. Latitude goes from -90 to 90 and longitude from -180 to 180.";
const NULL_ISLAND_ERROR =
  "0, 0 isn't a toilet's location (it's in the sea off West Africa). Check the coordinates, or move the map to the toilet.";

const NUMBER = String.raw`[-+−]?\d+(?:\.\d+)?`;

/** `@51.5034,-0.1276,17z` in a Google Maps URL (the map view's centre). */
const GOOGLE_AT = new RegExp(`@(${NUMBER}),(${NUMBER})`);
/** `!3d51.5034!4d-0.1276` in a Google Maps place URL (the place itself, preferred over `@`). */
const GOOGLE_PLACE = new RegExp(`!3d(${NUMBER})!4d(${NUMBER})`);
/** `?q=51.5,-0.12`, `query=`, `ll=`, `center=`, `destination=` query parameters. */
const QUERY_PARAMS = ["q", "query", "ll", "center", "destination"];

/** One coordinate with an optional degree sign and N/S/E/W hemisphere, e.g. `51.5034° N`. */
const PART = new RegExp(String.raw`^(${NUMBER})\s*°?\s*([NSEW])?$`, "i");

const toNumber = (text: string) => Number(text.replace("−", "-"));

/** Interpret "lat, lng" / "lat lng" text (with optional ° and N/S/E/W). Null when it isn't a pair. */
function parsePair(text: string): LatLng | null {
  const cleaned = text
    .trim()
    .replace(/^[([]\s*/, "")
    .replace(/\s*[)\]]$/, "");
  // Split on a comma or semicolon if there is one, else on whitespace between two numbers.
  let parts = cleaned.split(/\s*[,;]\s*/);
  if (parts.length === 1) {
    const match = cleaned.match(
      new RegExp(String.raw`^(${NUMBER}\s*°?\s*[NSEW]?)\s+(${NUMBER}\s*°?\s*[NSEW]?)$`, "i"),
    );
    if (!match) return null;
    parts = [match[1], match[2]];
  }
  if (parts.length !== 2) return null;

  const parsed = parts.map((part) => {
    const match = part.trim().match(PART);
    if (!match) return null;
    const value = toNumber(match[1]);
    const hemisphere = match[2]?.toUpperCase() ?? null;
    return { value, hemisphere };
  });
  const [first, second] = parsed;
  if (!first || !second || !Number.isFinite(first.value) || !Number.isFinite(second.value)) {
    return null;
  }

  const signed = ({ value, hemisphere }: { value: number; hemisphere: string | null }) =>
    hemisphere === "S" || hemisphere === "W" ? -Math.abs(value) : value;
  const isLngLetter = (h: string | null) => h === "E" || h === "W";
  const isLatLetter = (h: string | null) => h === "N" || h === "S";

  // Hemisphere letters say which is which: "0.1276 W, 51.5034 N" is unambiguous.
  if (isLngLetter(first.hemisphere) && (isLatLetter(second.hemisphere) || !second.hemisphere)) {
    return { lat: signed(second), lng: signed(first) };
  }
  return { lat: signed(first), lng: signed(second) };
}

function fromUrl(text: string): LatLng | null {
  const place = text.match(GOOGLE_PLACE);
  if (place) return { lat: toNumber(place[1]), lng: toNumber(place[2]) };
  const at = text.match(GOOGLE_AT);
  if (at) return { lat: toNumber(at[1]), lng: toNumber(at[2]) };
  try {
    const url = new URL(text);
    for (const name of QUERY_PARAMS) {
      const value = url.searchParams.get(name);
      if (!value) continue;
      const pair = parsePair(value);
      if (pair) return pair;
    }
  } catch {
    // not a URL
  }
  return null;
}

/**
 * Parse pasted coordinates: "51.5034, -0.1276", "51.5034 -0.1276", "51.5034° N, 0.1276° W",
 * or a Google Maps link (`…/@51.5034,-0.1276,17z`, `…!3d51.5034!4d-0.1276`, `?q=51.5,-0.12`).
 * Any valid latitude and longitude is accepted (the map is worldwide), except exactly 0, 0.
 */
export function parseCoordinates(input: string): ParsedCoordinates {
  const text = input.trim();
  if (!text) return { ok: false, error: EMPTY_ERROR };

  const looksLikeUrl = /^https?:\/\//i.test(text) || /^(www\.)?(maps\.)?google\./i.test(text);
  const pair = looksLikeUrl
    ? fromUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`)
    : parsePair(text);
  if (!pair || !Number.isFinite(pair.lat) || !Number.isFinite(pair.lng)) {
    return {
      ok: false,
      error: looksLikeUrl
        ? "We couldn't find coordinates in that link. Copy the coordinates instead, for example 51.5034, -0.1276."
        : FORMAT_ERROR,
    };
  }

  const { lat, lng } = pair;
  // Longitude first is a common mistake (GeoJSON order). Catch it when the pair only works the
  // other way round (|latitude| over 90), or when swapping it lands in the UK and as typed it
  // doesn't: "-0.1276, 51.5034" is the Indian Ocean as typed, but London swapped.
  if (!isValidLatLng(lat, lng)) {
    return { ok: false, error: isValidLatLng(lng, lat) ? SWAPPED_ERROR : OUT_OF_RANGE_ERROR };
  }
  if (!isInUk(lat, lng) && isInUk(lng, lat)) return { ok: false, error: SWAPPED_ERROR };
  if (isNullIsland(lat, lng)) return { ok: false, error: NULL_ISLAND_ERROR };
  return { ok: true, lat, lng };
}

/** "51.503400, -0.127600" trimmed of trailing zeros: "51.5034, -0.1276". */
export function formatCoordinates(location: LatLng | null): string {
  if (!location) return "";
  const fmt = (n: number) => String(Number(n.toFixed(6)));
  return `${fmt(location.lat)}, ${fmt(location.lng)}`;
}
