/**
 * How the main map folds nearby toilets into numbered clusters, by zoom.
 *
 * Based on the legacy map's `useMapClusterRadius` (100px up to zoom 13, 60px at 14 to 16, 20px
 * at 17, 0 at 18), with two changes measured against the production dataset (about 16,000
 * toilets). The numbers are in the pull request "tune map clustering by zoom".
 */

/**
 * The closest the main map zooms: the OpenStreetMap tile layer's default, and the legacy map's
 * limit. Clusters seen here spread their toilets out when tapped (spiderfyOnMaxZoom).
 */
export const MAP_MAX_ZOOM = 18;

/**
 * At the closest zoom, pins closer than this (about 2m on the ground in Britain) would sit on top
 * of each other, so they share a cluster that spreads them out when tapped. Everything else is
 * its own pin.
 */
export const STACKED_PIN_RADIUS = 6;

/**
 * The largest distance, in screen pixels, between a cluster's centre and a toilet folded into it.
 *
 * - Up to zoom 13 (country to city): 100px, as legacy. The legacy map could not zoom out past
 *   11, where it used 200px; here the whole country stays at 100px so it still shows where the
 *   toilets are.
 * - 14 and 15 (neighbourhood): 60px, as legacy.
 * - 16 (streets, the "near me" zoom): 40px, down from legacy's 60px. Pins 40px apart never
 *   overlap (a pin is 21 by 33px), and far fewer toilets hide in clusters at this zoom.
 * - 17: 20px, as legacy. Only pins that would overlap are folded together.
 * - 18 (the closest zoom): only stacked pins (see STACKED_PIN_RADIUS). Legacy used 0, which
 *   still folded toilets at exactly one spot together but left pins a metre or two apart
 *   drawn on top of each other.
 */
export function clusterRadiusForZoom(zoom: number): number {
  if (zoom >= MAP_MAX_ZOOM) return STACKED_PIN_RADIUS;
  if (zoom >= 17) return 20;
  if (zoom >= 16) return 40;
  if (zoom >= 14) return 60;
  return 100;
}
