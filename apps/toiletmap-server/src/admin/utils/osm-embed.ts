/**
 * OpenStreetMap's embeddable map (`/export/embed.html`), as the admin shows a toilet's spot:
 * the toilet page's frame and the review queue's "Show on a map". The page's CSP allows it
 * (`frame-src`, src/middleware/security-headers.ts). The embed draws one marker, so two
 * points are two frames with the same bounds.
 */
import type { Coordinates } from "../../services/loo/types";

/** West, south, east and north edges, in degrees. */
export type MapBounds = { west: number; south: number; east: number; north: number };

/** Half the smallest span either way, in degrees: the toilet page's view of one toilet. */
const MIN_HALF_SPAN_DEGREES = 0.002;

/** Room left around the points, as a share of their span, on each side. */
const PADDING = 0.2;

/** Rounded to 6 decimal places (about 0.1 m): enough for the edges of a view. */
const round = (degrees: number) => Math.round(degrees * 1e6) / 1e6;

const span = (low: number, high: number): [number, number] => {
  const middle = (low + high) / 2;
  const half = Math.max((high - low) / 2 + (high - low) * PADDING, MIN_HALF_SPAN_DEGREES);
  return [round(middle - half), round(middle + half)];
};

/** Bounds that show every point with room around it, never closer in than the toilet page. */
export const boundsAround = (points: readonly [Coordinates, ...Coordinates[]]): MapBounds => {
  const lats = points.map(({ lat }) => lat);
  const lngs = points.map(({ lng }) => lng);
  const [south, north] = span(Math.min(...lats), Math.max(...lats));
  const [west, east] = span(Math.min(...lngs), Math.max(...lngs));
  return { west, south, east, north };
};

/** The embed URL showing `bounds`, with a marker at `marker`. */
export const osmEmbedUrl = (bounds: MapBounds, marker: Coordinates): string => {
  const bbox = [bounds.west, bounds.south, bounds.east, bounds.north].join(",");
  const params = new URLSearchParams({
    bbox,
    layer: "mapnik",
    marker: `${marker.lat},${marker.lng}`,
  });
  return `https://www.openstreetmap.org/export/embed.html?${params}`;
};
